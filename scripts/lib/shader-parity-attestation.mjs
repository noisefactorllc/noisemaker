import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Linter } from 'eslint'

import { jumpLimit, stepsPerLoop } from '../../shaders/src/runtime/simulation-clock.js'
import { normalizePortableDefinition } from '../../shaders/src/portable/definition.js'
import { LIGHT_KERNEL, renderLightKernel } from '../../shaders/scripts/generate-light-kernel.mjs'
import { MARCHER_RECIPES } from '../../shaders/scripts/generate-marcher-shaders.mjs'
import { resolveEffectsRootOptions } from './effects-tree.mjs'

export const PARITY_ATTESTATION_SCHEMA_VERSION = 2

const renderCasesPath = 'shaders/tests/fixtures/portable/render-cases.json'
const sharedEntrypoints = [
    'shaders/src/index.js',
    'scripts/lib/portable-catalog.mjs',
    'scripts/attest-shader-parity.mjs',
]
const marcherGenerator = 'shaders/scripts/generate-marcher-shaders.mjs'
const moduleParser = new Linter()
const parsedModules = new Map()
const trackedIndexes = new Map()

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isDenseArray(value) {
    if (!Array.isArray(value)) return false
    for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) return false
    }
    return true
}

function formatDiag(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return Object.prototype.toString.call(value)
    }
}

function trackedSourceFiles(repoRoot) {
    const marker = path.join(repoRoot, '.git')
    if (!fs.existsSync(marker)) return null // Standalone package/contract fixtures have no Git index.
    const directory = fs.statSync(marker).isDirectory() ? marker
        : path.resolve(repoRoot, fs.readFileSync(marker, 'utf8').trim().replace(/^gitdir: /, ''))
    const index = path.join(directory, 'index')
    const stat = fs.statSync(index, { bigint: true, throwIfNoEntry: false })
    const identity = stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}` : 'empty'
    const previous = trackedIndexes.get(repoRoot)
    if (previous?.identity === identity) return previous.files
    const result = spawnSync('git', ['ls-files', '--cached', '-z'], { cwd: repoRoot, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`Cannot enumerate tracked source: ${result.stderr || result.error?.message}`)
    const files = new Set(result.stdout.split('\0').filter(Boolean))
    trackedIndexes.set(repoRoot, { identity, files })
    return files
}

function requireTrackedSource(repoRoot, file, tracked = trackedSourceFiles(repoRoot)) {
    const relative = path.relative(repoRoot, file).split(path.sep).join('/')
    if (tracked && !tracked.has(relative)) {
        // Git ignores this module. It is source while it is what the shared shaders generate.
        if (relative === LIGHT_KERNEL) {
            if (fs.readFileSync(file, 'utf8') === renderLightKernel(path.join(repoRoot, 'shaders/shared'))) return
            throw new Error(`stale generated source ${relative}: run npm run prepare:effects before collecting evidence`)
        }
        throw new Error(`untracked source ${relative}: stage intended source files or remove incidental files before collecting evidence`)
    }
}

// JSON formatting is not source behavior. Declaration order is: globals,
// choices and named passes retain insertion order through normalization.
function sourceBytes(file) {
    const bytes = fs.readFileSync(file)
    return file.endsWith('.json') ? Buffer.from(JSON.stringify(JSON.parse(bytes.toString('utf8')))) : bytes
}

function hashEntry(hash, name, bytes) {
    hash.update(name).update('\0').update(String(bytes.length)).update('\0').update(bytes).update('\0')
}

function moduleDependencies(file) {
    const source = fs.readFileSync(file, 'utf8')
    const previous = parsedModules.get(file)
    if (previous?.source === source) return previous.dependencies
    const dependencies = new Set()
    const add = node => {
        if (node?.type === 'Literal' && typeof node.value === 'string' && node.value.startsWith('.')) dependencies.add(node.value)
    }
    const messages = moduleParser.verify(source, [{
        languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
        plugins: { parity: { rules: { dependencies: { create: () => ({
            ImportDeclaration: node => add(node.source),
            ExportNamedDeclaration: node => add(node.source),
            ExportAllDeclaration: node => add(node.source),
            ImportExpression: node => add(node.source),
            NewExpression: node => {
                const base = node.arguments[1]
                if (node.callee.type === 'Identifier' && node.callee.name === 'URL' &&
                    base?.type === 'MemberExpression' && base.object.type === 'MetaProperty' &&
                    base.object.meta.name === 'import' && base.property.name === 'url') add(node.arguments[0])
            },
        }) } } } },
        rules: { 'parity/dependencies': 'error' },
    }], { allowInlineConfig: false, reportUnusedDisableDirectives: 'off' })
    if (messages.length) throw new Error(`Cannot parse source dependency ${file}: ${messages.map(message => message.message).join('; ')}`)
    const result = [...dependencies]
    parsedModules.set(file, { source, dependencies: result })
    return result
}

export function canonicalSourceKey(repoRoot, file, effects) {
    if (effects?.explicit) {
        const prefix = `${effects.effectsRoot}${path.sep}`
        if (file.startsWith(prefix)) {
            return `shaders/effects/${path.relative(effects.effectsRoot, file).split(path.sep).join('/')}`
        }
    }
    return path.relative(repoRoot, file).split(path.sep).join('/')
}

/** Static module/resource closure, plus the catalog's explicit runtime entry points. */
export function paritySourceFiles(repoRoot, parityCase, options = {}) {
    const effects = ownProp(parityCase, 'effects')
    if (!isDenseArray(effects) || effects.length === 0) throw new Error('parity case must list at least one effect')
    const root = fs.realpathSync(repoRoot)
    const effectsSpec = resolveEffectsRootOptions(options, path.join(root, 'shaders/effects'), { gitCwd: root })
    const tracked = trackedSourceFiles(root)
    const seeds = effects.flatMap(id => effectSourceFilesResolved(root, id, effectsSpec, tracked))
    for (const entry of sharedEntrypoints) {
        const file = path.join(root, entry)
        if (fs.existsSync(file)) seeds.push(file)
    }
    if (MARCHER_RECIPES.some(recipe => effects.includes(recipe.effect))) {
        seeds.push(path.join(root, marcherGenerator))
    }
    const meshInputs = ownProp(parityCase, 'meshInputs')
    if (isDenseArray(meshInputs)) {
        for (const mesh of meshInputs) {
            const meshPath = ownProp(mesh, 'path')
            if (typeof meshPath === 'string') seeds.push(path.join(root, meshPath))
        }
    }
    const files = new Set()
    const effectsPrefix = effectsSpec.explicit ? `${effectsSpec.effectsRoot}${path.sep}` : null
    function visit(file) {
        const resolved = fs.realpathSync(file)
        if (effectsPrefix && resolved.startsWith(effectsPrefix)) {
            const rel = path.relative(effectsSpec.effectsRoot, resolved).split(path.sep).join('/')
            if (!effectsSpec.files.has(rel)) {
                throw new Error(`Effects file not present in Git tree ${effectsSpec.effectsTreeId}: ${rel}`)
            }
        } else {
            if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error(`Source dependency escapes repository: ${file}`)
            requireTrackedSource(root, resolved, tracked)
        }
        if (files.has(resolved)) return
        files.add(resolved)
        if (/\.[cm]?js$/.test(resolved)) {
            for (const dependency of moduleDependencies(resolved)) {
                let target = path.resolve(path.dirname(resolved), dependency)
                if (effectsPrefix && resolved.startsWith(effectsPrefix) && !target.startsWith(effectsPrefix)) {
                    const key = canonicalSourceKey(root, resolved, effectsSpec)
                    target = path.resolve(path.dirname(path.join(root, key)), dependency)
                }
                visit(target)
            }
        }
    }
    for (const file of seeds) visit(file)
    return [...files].sort((a, b) => {
        const keyA = canonicalSourceKey(root, a, effectsSpec)
        const keyB = canonicalSourceKey(root, b, effectsSpec)
        return keyA < keyB ? -1 : keyA > keyB ? 1 : 0
    })
}

export function isReadbackPerformanceWarning(type, message) {
    // Pixel certification deliberately performs synchronous GPU readback.
    // Chrome's driver reports that synchronization as a performance warning.
    return type === 'warning' && /^\[\.WebGL-[^\]]+\]GL Driver Message \(OpenGL, Performance, [^)]+\): GPU stall due to ReadPixels(?: \(this message will no longer repeat\))?$/.test(message)
}

function assertEffectId(effectId) {
    if (!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(effectId)) {
        throw new Error(`Invalid effect ID: ${effectId}`)
    }
}

function filesRecursively(dir) {
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(dir, entry.name)
        return entry.isDirectory() ? filesRecursively(entryPath) : [entryPath]
    })
}

export function effectDirectory(repoRoot, effectId, effectsRoot = null) {
    assertEffectId(effectId)
    const base = effectsRoot && typeof effectsRoot === 'string'
        ? effectsRoot
        : isRecord(effectsRoot) && typeof ownProp(effectsRoot, 'effectsRoot') === 'string'
            ? ownProp(effectsRoot, 'effectsRoot')
            : path.join(repoRoot, 'shaders/effects')
    return path.join(base, ...effectId.split('/'))
}

function effectSourceFilesResolved(repoRoot, effectId, effectsSpec, tracked = null) {
    const dir = effectDirectory(repoRoot, effectId, effectsSpec.effectsRoot)
    const evidence = new Set(['parity-case.json', 'parity-attestation.json', 'help.md'])
    const files = filesRecursively(dir).filter(file => !evidence.has(path.relative(dir, file)))
    if (effectsSpec.explicit) {
        for (const file of files) {
            const rel = path.relative(effectsSpec.effectsRoot, file).split(path.sep).join('/')
            if (!effectsSpec.files.has(rel)) {
                throw new Error(`Effects file not present in Git tree ${effectsSpec.effectsTreeId}: ${rel}`)
            }
        }
    } else {
        const index = tracked ?? trackedSourceFiles(repoRoot)
        for (const file of files) requireTrackedSource(repoRoot, file, index)
    }

    if (!fs.existsSync(path.join(dir, 'definition.js')) ||
        !fs.existsSync(path.join(dir, 'glsl')) ||
        !fs.existsSync(path.join(dir, 'wgsl'))) {
        throw new Error(`${effectId} is not a dual-language shader effect`)
    }
    return files.sort()
}

export function effectSourceFiles(repoRoot, effectId, options = {}) {
    repoRoot = fs.realpathSync(repoRoot)
    const effectsSpec = resolveEffectsRootOptions(options, path.join(repoRoot, 'shaders/effects'), { gitCwd: repoRoot })
    return effectSourceFilesResolved(repoRoot, effectId, effectsSpec)
}

export function computeEffectSourceHash(repoRoot, effectId, options = {}) {
    repoRoot = fs.realpathSync(repoRoot)
    const effectsSpec = resolveEffectsRootOptions(options, path.join(repoRoot, 'shaders/effects'), { gitCwd: repoRoot })
    const hash = crypto.createHash('sha256')
    hashEntry(hash, 'schema', Buffer.from(String(PARITY_ATTESTATION_SCHEMA_VERSION)))
    for (const file of effectSourceFilesResolved(repoRoot, effectId, effectsSpec)) {
        hashEntry(hash, canonicalSourceKey(repoRoot, file, effectsSpec), sourceBytes(file))
    }
    return hash.digest('hex')
}

export function computeParitySourceHash(repoRoot, parityCase, options = {}) {
    repoRoot = fs.realpathSync(repoRoot)
    const effectsSpec = resolveEffectsRootOptions(options, path.join(repoRoot, 'shaders/effects'), { gitCwd: repoRoot })
    const hash = crypto.createHash('sha256')
    const files = paritySourceFiles(repoRoot, parityCase, options)
    hashEntry(hash, 'schema', Buffer.from(String(PARITY_ATTESTATION_SCHEMA_VERSION)))
    for (const file of files) {
        hashEntry(hash, canonicalSourceKey(repoRoot, file, effectsSpec), sourceBytes(file))
    }
    hashEntry(hash, 'parity-case', Buffer.from(JSON.stringify(parityCase)))
    for (const effectId of [...new Set(parityCase.effects)].sort()) {
        const definitionPath = path.join(effectDirectory(repoRoot, effectId, effectsSpec.effectsRoot), 'definition.json')
        if (fs.existsSync(definitionPath)) {
            const definition = JSON.parse(fs.readFileSync(definitionPath, 'utf8'))
            const normalized = normalizePortableDefinition(definition)
            hashEntry(hash, `normalized:${effectId}`, Buffer.from(JSON.stringify(normalized)))
        }
    }
    const casesFile = path.join(repoRoot, renderCasesPath)
    if (fs.existsSync(casesFile)) {
        const { cases, ...policy } = JSON.parse(fs.readFileSync(casesFile, 'utf8'))
        hashEntry(hash, 'render-policy', Buffer.from(JSON.stringify(policy)))
        for (const effectId of [...new Set(ownProp(parityCase, 'effects'))].sort()) {
            const renderCase = ownProp(cases, effectId)
            if (!renderCase) throw new Error(`${effectId}: render case is missing`)
            hashEntry(hash, `render-case:${effectId}`, Buffer.from(JSON.stringify(renderCase)))
        }
    }
    return hash.digest('hex')
}

export function computeFileHash(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export function comparePixelFrames(webgl, webgpu) {
    if (webgl.width !== webgpu.width || webgl.height !== webgpu.height) {
        throw new Error('backend frame dimensions differ')
    }
    if (webgl.data.length !== webgpu.data.length) {
        throw new Error('backend frame byte lengths differ')
    }
    if ((Array.isArray(webgl.data) && !isDenseArray(webgl.data)) ||
        (Array.isArray(webgpu.data) && !isDenseArray(webgpu.data))) {
        throw new Error('missing RGBA frame channel')
    }

    const rowBytes = webgl.width * 4
    const expected = rowBytes * webgl.height
    if (!Number.isSafeInteger(webgl.width) || webgl.width < 1 || !Number.isSafeInteger(webgl.height) ||
        webgl.height < 1 || !Number.isSafeInteger(expected) || webgl.data.length !== expected) {
        throw new Error('invalid RGBA frame dimensions or length')
    }
    let maxDiff = 0
    let mismatchCount = 0
    let totalDiff = 0
    // Both backends read back top row first, so the rows align as they are.
    for (let y = 0; y < webgl.height; y++) {
        const offset = y * rowBytes
        for (let channel = 0; channel < rowBytes; channel++) {
            const left = webgl.data[offset + channel]
            const right = webgpu.data[offset + channel]
            if (!Number.isFinite(left) || !Number.isFinite(right)) throw new Error('non-finite frame channel')
            const diff = Math.abs(left - right)
            maxDiff = Math.max(maxDiff, diff)
            totalDiff += diff
            if (diff !== 0) mismatchCount++
        }
    }
    return {
        epsilon: 0,
        maxDiff,
        meanDiff: totalDiff / webgl.data.length,
        mismatchCount,
        mismatchPercent: mismatchCount / webgl.data.length * 100,
    }
}

export function matchesTargetEffectPass(pass, effectId) {
    const separator = effectId.indexOf('/')
    const namespace = effectId.slice(0, separator)
    const func = effectId.slice(separator + 1)
    const identityMatches = pass.effectFunc === func ||
        pass.effectKey === func || pass.effectKey === effectId
    return identityMatches &&
        (pass.effectNamespace == null || pass.effectNamespace === namespace)
}

export function normalizeParityPath(file) {
    return path.posix.normalize(file.replaceAll('\\', '/'))
}

export function changedEffectIds(files) {
    const ids = new Set()
    for (const file of files) {
        const normalized = normalizeParityPath(file)
        const match = normalized.match(/^shaders\/effects\/([^/]+)\/([^/]+)\/(.+)/)
        if (match?.[3] === 'help.md') continue
        if (match) ids.add(`${match[1]}/${match[2]}`)
    }
    return [...ids].sort()
}

export function affectedParityEffectIds(repoRoot, files, options = {}) {
    repoRoot = fs.realpathSync(repoRoot)
    const effectsSpec = resolveEffectsRootOptions(options, path.join(repoRoot, 'shaders/effects'), { gitCwd: repoRoot })
    const changed = changedEffectIds(files)
    const affected = new Set(changed)
    const changedPaths = new Set(files.map(normalizeParityPath))

    const effectsRoot = effectsSpec.effectsRoot
    for (const casePath of filesRecursively(effectsRoot).filter((file) => path.basename(file) === 'parity-case.json')) {
        const parityCase = JSON.parse(fs.readFileSync(casePath, 'utf8'))
        const caseEffects = ownProp(parityCase, 'effects')
        const directlyChanged = isDenseArray(caseEffects) && caseEffects.some(effectId => changed.includes(effectId))
        const sharedChanged = changedPaths.has(renderCasesPath) || sharedEntrypoints.some(file => changedPaths.has(file))
        if (!directlyChanged && !sharedChanged && !paritySourceFiles(repoRoot, parityCase, options)
            .some(file => changedPaths.has(canonicalSourceKey(repoRoot, file, effectsSpec)))) continue

        const relative = path.relative(effectsRoot, casePath).split(path.sep)
        if (relative.length === 3) affected.add(`${relative[0]}/${relative[1]}`)
    }
    return [...affected].sort()
}

export function registeredParityEffectIds(repoRoot, options = {}) {
    const resolvedRepo = fs.realpathSync(repoRoot)
    const effectsSpec = resolveEffectsRootOptions(options, path.join(resolvedRepo, 'shaders/effects'), { gitCwd: resolvedRepo })
    const effectsRoot = effectsSpec.effectsRoot
    const effectIds = []
    for (const casePath of filesRecursively(effectsRoot).filter((file) => path.basename(file) === 'parity-case.json')) {
        const relative = path.relative(effectsRoot, casePath).split(path.sep)
        if (relative.length === 3) effectIds.push(`${relative[0]}/${relative[1]}`)
    }
    return [...new Set(effectIds)].sort()
}

/**
 * The note-on messages that feed a parity case's midiInputs, in case order:
 * [status, key, velocity] for each note, on its channel 1 to 16. Fed through
 * MidiState.handleMessage, they reach every reader of the MIDI state, as a
 * real note-on message does.
 */
export function midiNoteOnMessages(midiInputs = []) {
    return midiInputs.flatMap((midiInput) => midiInput.notes.map((note) => [0x90 | (note.channel - 1), note.key, note.velocity]))
}

/**
 * Feeds a parity case's midi inputs into a renderer through a shared MIDI state,
 * each note as a note-on message. A note-on message stamps its note with
 * Date.now(); a recording must not depend on the clock, so every fed note
 * carries the fixed time 0 instead. The recorder runs this function's own
 * source in its page, so it uses no import and no outside name.
 * @param {{ setMidiState: () => { handleMessage: (data: Uint8Array) => void } }} renderer
 * @param {number[][][]} inputMessages - midiNoteOnMessages([input]) for each input
 */
export function feedMidiInputs(renderer, inputMessages) {
    if (inputMessages.length === 0) return
    const now = Date.now
    Date.now = () => 0
    try {
        const midi = renderer.setMidiState()
        for (const messages of inputMessages) {
            for (const bytes of messages) midi.handleMessage(new Uint8Array(bytes))
        }
    } finally {
        Date.now = now
    }
}

const CASE_KEYS = new Set(['schemaVersion', 'effects', 'dsl', 'surface', 'resolution', 'epsilon',
    'requireColorVariation', 'settleMs', 'tiles', 'textureInputs', 'meshInputs', 'timeline', 'control', 'midiMessages', 'midiInputs'])
const TEXTURE_INPUT_KEYS = new Set(['effect', 'uniform', 'width', 'height', 'data', 'afterFrame'])
const MESH_INPUT_KEYS = new Set(['mesh', 'path'])
const TILES_KEYS = new Set(['size', 'renderScale'])
const MIDI_MESSAGE_KEYS = new Set(['afterFrame', 'data'])
const MIDI_INPUT_KEYS = new Set(['effect', 'notes'])
const MIDI_NOTE_KEYS = new Set(['channel', 'key', 'velocity'])

// A misspelt field must not silently change what a case records: a misspelt
// timeline would record an untimed case, and a misspelt afterFrame would
// upload after the first frame.
function unknownKeys(value, known, where) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return []
    return Object.keys(value).filter((key) => !known.has(key)).map((key) => `${where} has an unknown field ${key}`)
}

export function validateParityCase(parityCase, effectId) {
    const errors = [...unknownKeys(parityCase, CASE_KEYS, 'parity case')]
    const textureInputs = ownProp(parityCase, 'textureInputs')
    const meshInputs = ownProp(parityCase, 'meshInputs')
    const tiles = ownProp(parityCase, 'tiles')
    const midiMessages = ownProp(parityCase, 'midiMessages')
    const midiInputs = ownProp(parityCase, 'midiInputs')
    const effects = ownProp(parityCase, 'effects')
    const dsl = ownProp(parityCase, 'dsl')
    const surface = ownProp(parityCase, 'surface')
    const resolution = ownProp(parityCase, 'resolution')
    const epsilon = ownProp(parityCase, 'epsilon')
    const requireColorVariation = ownProp(parityCase, 'requireColorVariation')
    const settleMs = ownProp(parityCase, 'settleMs')
    const timeline = ownProp(parityCase, 'timeline')
    const control = ownProp(parityCase, 'control')
    for (const texture of Array.isArray(textureInputs) ? textureInputs : []) {
        errors.push(...unknownKeys(texture, TEXTURE_INPUT_KEYS, 'parity case texture input'))
    }
    for (const mesh of Array.isArray(meshInputs) ? meshInputs : []) {
        errors.push(...unknownKeys(mesh, MESH_INPUT_KEYS, 'parity case mesh input'))
    }
    errors.push(...unknownKeys(tiles, TILES_KEYS, 'parity case tiles'))
    for (const message of Array.isArray(midiMessages) ? midiMessages : []) {
        errors.push(...unknownKeys(message, MIDI_MESSAGE_KEYS, 'parity case MIDI message'))
    }
    for (const midiInput of Array.isArray(midiInputs) ? midiInputs : []) {
        errors.push(...unknownKeys(midiInput, MIDI_INPUT_KEYS, 'parity case midi input'))
        const notes = ownProp(midiInput, 'notes')
        for (const note of Array.isArray(notes) ? notes : []) {
            errors.push(...unknownKeys(note, MIDI_NOTE_KEYS, 'parity case midi note'))
        }
    }
    if (ownProp(parityCase, 'schemaVersion') !== 1) errors.push('parity case schemaVersion must equal 1')
    const validEffects = isDenseArray(effects) && effects.length > 0
    if (!validEffects) {
        errors.push('parity case effects must be a non-empty array')
    } else {
        if (!effects.includes(effectId)) {
            errors.push(`parity case effects must include ${formatDiag(effectId)}`)
        }
        if (effects.some((id) => typeof id !== 'string' ||
            !/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(id))) {
            errors.push('parity case effects contain an invalid effect ID')
        }
    }
    if (typeof dsl !== 'string' || dsl.trim().length === 0) {
        errors.push('parity case DSL must be non-empty')
    }
    if (typeof surface !== 'string' || surface.trim().length === 0) {
        errors.push('parity case surface must be non-empty')
    }
    if (!isDenseArray(resolution) || resolution.length !== 2 ||
        !resolution.every((value) => integerInRange(value, 1, Number.MAX_SAFE_INTEGER))) {
        errors.push('parity case resolution must contain two positive integers')
    }
    if (epsilon !== 0) errors.push('parity case epsilon must be zero')
    if (requireColorVariation !== true) {
        errors.push('parity case must require color variation')
    }
    if (settleMs !== undefined &&
        (!Number.isInteger(settleMs) || !integerInRange(settleMs, 0, 60000))) {
        errors.push('parity case settleMs must be an integer between 0 and 60000')
    }
    if (textureInputs !== undefined) {
        if (!isDenseArray(textureInputs)) {
            errors.push('parity case texture inputs must be an array')
        } else {
            for (const texture of textureInputs) {
                const texEffect = ownProp(texture, 'effect')
                const texUniform = ownProp(texture, 'uniform')
                const texWidth = ownProp(texture, 'width')
                const texHeight = ownProp(texture, 'height')
                const texData = ownProp(texture, 'data')
                if (!isRecord(texture) || !validEffects || !effects.includes(texEffect) ||
                    typeof texUniform !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(texUniform) ||
                    !integerInRange(texWidth, 1, 64) || !integerInRange(texHeight, 1, 64) ||
                    !isDenseArray(texData) || texData.length !== texWidth * texHeight * 4 ||
                    !texData.every((value) => integerInRange(value, 0, 255))) {
                    errors.push('parity case texture input must name a loaded effect and uniform, with valid dimensions and RGBA bytes')
                }
            }
        }
    }
    if (meshInputs !== undefined) {
        if (!isDenseArray(meshInputs)) {
            errors.push('parity case mesh inputs must be an array')
        } else {
            for (const mesh of meshInputs) {
                const meshName = ownProp(mesh, 'mesh')
                const meshPath = ownProp(mesh, 'path')
                if (!isRecord(mesh) || typeof meshName !== 'string' || !/^mesh[0-7]$/.test(meshName) ||
                    typeof meshPath !== 'string' || !/^share\/meshes\/[A-Za-z0-9_-]+\.obj$/.test(meshPath)) {
                    errors.push('parity case mesh input must name mesh0-mesh7 and a share/meshes OBJ file')
                }
            }
        }
    }
    if (midiInputs !== undefined) {
        if (!isDenseArray(midiInputs)) {
            errors.push('parity case midi inputs must be an array')
        } else {
            for (const midiInput of midiInputs) {
                const inputEffect = ownProp(midiInput, 'effect')
                const notes = ownProp(midiInput, 'notes')
                if (!isRecord(midiInput) || !validEffects || !effects.includes(inputEffect) ||
                    !isDenseArray(notes) || notes.length === 0) {
                    errors.push('parity case midi input must name a loaded effect and at least one note')
                    continue
                }
                for (const note of notes) {
                    // MidiState keys its channels 1 to 16, as MIDI names them.
                    if (!isRecord(note) || !integerInRange(ownProp(note, 'channel'), 1, 16) ||
                        !integerInRange(ownProp(note, 'key'), 0, 127) ||
                        !integerInRange(ownProp(note, 'velocity'), 1, 127)) {
                        errors.push('parity case midi note must give channel 1-16, key 0-127 and velocity 1-127')
                    }
                }
            }
        }
    }
    if (tiles !== undefined) {
        const size = ownProp(tiles, 'size')
        const renderScale = ownProp(tiles, 'renderScale')
        if (!isRecord(tiles) || !isDenseArray(size) || size.length !== 2 ||
            !size.every((value) => integerInRange(value, 1, Number.MAX_SAFE_INTEGER)) ||
            !isDenseArray(resolution) || resolution.length !== 2 ||
            resolution[0] % size[0] !== 0 || resolution[1] % size[1] !== 0 ||
            (resolution[0] / size[0]) * (resolution[1] / size[1]) < 2) {
            errors.push('parity case tiles must give a tile size that divides the resolution into at least two tiles')
        }
        if (renderScale !== undefined &&
            (typeof renderScale !== 'number' || !Number.isFinite(renderScale) || renderScale <= 0)) {
            errors.push('parity case tiles renderScale must be a positive number')
        }
    }
    if (timeline !== undefined) errors.push(...validateTimeline(timeline))
    errors.push(...validateScheduledInputs(parityCase))
    if (control !== undefined || timeline !== undefined) {
        errors.push(...validateControl(parityCase))
    }
    return errors
}

export const TIMELINE_DEFAULT_LOOP_SECONDS = 10
const TIMELINE_KEYS = new Set(['frames', 'loopSeconds'])

function timelineLoopSeconds(timeline) {
    return ownProp(timeline, 'loopSeconds') ?? TIMELINE_DEFAULT_LOOP_SECONDS
}

// A timed case renders its frames in order on the fixed-step clock: frame k of a
// loop of N steps renders at the normalized time k / N, and runs every grid step
// after the previous frame, so the frames need not be consecutive.
export function timelineTimes(timeline) {
    const frames = ownProp(timeline, 'frames')
    if (!isDenseArray(frames)) throw new TypeError('timeline requires a dense frames array')
    const steps = stepsPerLoop(timelineLoopSeconds(timeline))
    return frames.map((frame) => frame / steps)
}

function validateTimeline(timeline) {
    const errors = []
    if (!isRecord(timeline)) {
        return ['parity case timeline must be an object']
    }
    for (const key of Object.keys(timeline)) {
        if (!TIMELINE_KEYS.has(key)) errors.push(`parity case timeline has an unknown field ${key}`)
    }
    const loopSeconds = ownProp(timeline, 'loopSeconds')
    if (loopSeconds !== undefined && (typeof loopSeconds !== 'number' || !Number.isFinite(loopSeconds) ||
        loopSeconds <= 0 || loopSeconds > 600)) {
        errors.push('parity case timeline loopSeconds must be a number above 0 and at most 600')
        return errors
    }
    const frames = ownProp(timeline, 'frames')
    const steps = stepsPerLoop(timelineLoopSeconds(timeline))
    // A render due more steps than the clock's jump limit re-anchors the clock
    // instead of stepping it, so no gap between frames may exceed the limit.
    const limit = jumpLimit(steps)
    if (!isDenseArray(frames) || frames.length < 2 || frames[0] !== 0 ||
        !frames.every((frame, index) => integerInRange(frame, 0, steps - 1) &&
            (index === 0 || (frame > frames[index - 1] && frame - frames[index - 1] <= limit)))) {
        errors.push(`parity case timeline frames must start at 0 and step strictly upward on the grid of ${steps} steps, at most ${limit} steps apart`)
    }
    return errors
}

// A timed case schedules each texture upload and MIDI message after one of its
// frames. An untimed case uploads after its only render, as before.
function validateScheduledInputs(parityCase) {
    const errors = []
    const timeline = ownProp(parityCase, 'timeline')
    const rawFrames = ownProp(timeline, 'frames')
    const frames = isDenseArray(rawFrames) ? rawFrames : null
    const textureInputs = ownProp(parityCase, 'textureInputs')
    for (const texture of isDenseArray(textureInputs) ? textureInputs : []) {
        const afterFrame = ownProp(texture, 'afterFrame')
        if (afterFrame === undefined) continue
        if (!frames || !frames.includes(afterFrame)) {
            errors.push('parity case texture input afterFrame must be one of the timeline frames')
        }
    }
    // A timed case gives its notes as midiMessages, at the frames they reach.
    if (ownProp(parityCase, 'midiInputs') !== undefined && timeline !== undefined) {
        errors.push('parity case midi inputs are the untimed form; a timed case gives its notes as midiMessages')
    }
    const midiMessages = ownProp(parityCase, 'midiMessages')
    if (midiMessages === undefined) return errors
    if (!frames) return [...errors, 'parity case MIDI messages need a timeline']
    if (!isDenseArray(midiMessages) || midiMessages.length === 0) {
        return [...errors, 'parity case MIDI messages must be a non-empty array']
    }
    for (const message of midiMessages) {
        const afterFrame = ownProp(message, 'afterFrame')
        const data = ownProp(message, 'data')
        if (!isRecord(message) || !frames.includes(afterFrame) || !isHandledMidiMessage(data)) {
            errors.push('parity case MIDI message must give afterFrame, one of the timeline frames, and a message the engine handles: ' +
                'a note off, note on, polyphonic pressure, control change or pitch bend of three bytes, a channel pressure of two, or a clock of one')
        }
    }
    return errors
}

// The messages MidiState.handleMessage acts on (shaders/src/runtime/external-input.js).
// It ignores others, so a case that states them would claim activity that never
// reaches the note grid.
const MIDI_THREE_BYTE_TYPES = new Set([0x80, 0x90, 0xa0, 0xb0, 0xe0])
function isHandledMidiMessage(data) {
    if (!isDenseArray(data) || data.length === 0 || !data.every((value) => integerInRange(value, 0, 255))) return false
    const [status, ...rest] = data
    if (!rest.every((value) => value <= 127)) return false
    if (status === 0xf8) return data.length === 1
    const type = status & 0xf0
    if (MIDI_THREE_BYTE_TYPES.has(type)) return data.length === 3
    if (type === 0xd0) return data.length === 2
    return false
}

// A control is the case with its target's contribution disabled: its time-
// dependence for a timed case, or its output for a producer observed through a
// consumer. The recorder fails unless the control renders a different frame.
function validateControl(parityCase) {
    const control = ownProp(parityCase, 'control')
    const dsl = ownProp(parityCase, 'dsl')
    const dslText = typeof dsl === 'string' ? dsl.trim() : ''
    if (typeof control !== 'string' || control.trim().length === 0 ||
        control.trim() === dslText) {
        return ['parity case control must be a DSL that differs from the case: the case with its target\'s contribution disabled (a timed case needs one)']
    }
    return []
}

function stripWgslComments(source) {
    let stripped = ''
    let blockDepth = 0
    for (let index = 0; index < source.length;) {
        const char = source[index]
        const next = source[index + 1]
        if (blockDepth > 0) {
            if (char === '/' && next === '*') {
                stripped += '  '
                blockDepth++
                index += 2
            } else if (char === '*' && next === '/') {
                stripped += '  '
                blockDepth--
                index += 2
            } else {
                stripped += char === '\n' ? '\n' : ' '
                index++
            }
        } else if (char === '/' && next === '/') {
            stripped += '  '
            index += 2
            while (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
                stripped += ' '
                index++
            }
        } else if (char === '/' && next === '*') {
            stripped += '  '
            blockDepth = 1
            index += 2
        } else {
            stripped += char
            index++
        }
    }
    return stripped
}

function sampledTextureBindings(source) {
    const bindings = []
    const bindingRegex = /(?:@group\s*\(\s*(\d+)\s*\)\s*@binding\s*\(\s*\d+\s*\)|@binding\s*\(\s*\d+\s*\)\s*@group\s*\(\s*(\d+)\s*\))\s*var(?:<([^>]+)>)?\s+(\w+)\s*:\s*([^;]+)/g
    let match
    while ((match = bindingRegex.exec(stripWgslComments(source))) !== null) {
        const type = match[5].trim()
        if (Number(match[1] ?? match[2]) === 0 && type.startsWith('texture_') &&
            !type.startsWith('texture_storage_')) {
            bindings.push(match[4])
        }
    }
    return bindings
}

export function validateWgslTextureBindings(repoRoot, effectId, definition, effectsRoot = null) {
    const effect = typeof definition === 'function' ? new definition() : definition
    const dir = effectDirectory(repoRoot, effectId, effectsRoot)
    const errors = []

    const passes = ownProp(effect, 'passes')
    if (!isDenseArray(passes)) return errors
    for (const pass of passes) {
        const program = ownProp(pass, 'program')
        if (typeof program !== 'string') continue
        const passName = ownProp(pass, 'name') || program
        if (!program || path.win32.basename(program) !== program || program.includes('\0')) {
            errors.push(`invalid program name for pass ${formatDiag(passName)}`)
            continue
        }
        const file = path.join(dir, 'wgsl', `${program}.wgsl`)
        if (!fs.existsSync(file)) {
            errors.push(`${program}.wgsl is missing for pass ${formatDiag(passName)}`)
            continue
        }

        const inputs = ownProp(pass, 'inputs')
        const inputNames = isRecord(inputs) ? Object.keys(inputs) : []
        for (const bindingName of sampledTextureBindings(fs.readFileSync(file, 'utf8'))) {
            let inputName = inputNames.includes(bindingName) ? bindingName : null
            if (!inputName && bindingName === 'inputColor' && inputNames.includes('inputTex')) {
                inputName = 'inputTex'
            }
            const positional = /^tex(\d+)$/.exec(bindingName)
            if (!inputName && positional && Number(positional[1]) < inputNames.length) {
                inputName = inputNames[Number(positional[1])]
            }

            if (!inputName) {
                const expected = inputNames.length > 0 ? inputNames.join(', ') : '(none)'
                errors.push(`${path.basename(file)} declares texture ${bindingName}, but pass ${formatDiag(passName)} inputs are ${expected}`)
            }
        }
    }

    return errors
}

export function validateFrameEvidence(frames, requireColorVariation = false) {
    const errors = []
    for (const [backend, label] of [['webgl2', 'WebGL2'], ['webgpu', 'WebGPU']]) {
        const frame = ownProp(frames, backend)
        if (!isRecord(frame)) {
            errors.push(`${label} frame evidence is missing`)
        } else if (!(ownProp(frame, 'nonzeroRgbPixels') > 0)) {
            errors.push(`${label} frame is empty (zero non-black RGB pixels)`)
        } else if (!(ownProp(frame, 'nonzeroAlphaPixels') > 0)) {
            errors.push(`${label} frame is fully transparent`)
        } else if (requireColorVariation && !(ownProp(frame, 'uniqueColors') > 1)) {
            errors.push(`${label} frame is flat (fewer than two RGB colors)`)
        }
    }
    return errors
}

function integerInRange(value, minimum, maximum) {
    return Number.isInteger(value) && value >= minimum && value <= maximum
}

function validateFrameSchema(frame, label, width, height) {
    if (!isRecord(frame)) return [`${label} frame evidence is missing`]
    const errors = []
    const pixelCount = width * height
    if (ownProp(frame, 'width') !== width) errors.push(`${label} frame width must equal ${width}`)
    if (ownProp(frame, 'height') !== height) errors.push(`${label} frame height must equal ${height}`)
    if (!integerInRange(ownProp(frame, 'nonzeroRgbPixels'), 0, pixelCount)) {
        errors.push(`${label} nonzeroRgbPixels must be an integer from 0 to ${pixelCount}`)
    }
    if (!integerInRange(ownProp(frame, 'nonzeroAlphaPixels'), 0, pixelCount)) {
        errors.push(`${label} nonzeroAlphaPixels must be an integer from 0 to ${pixelCount}`)
    }
    if (!integerInRange(ownProp(frame, 'uniqueColors'), 0, pixelCount)) {
        errors.push(`${label} uniqueColors must be an integer from 0 to ${pixelCount}`)
    }
    return errors
}

export function validateParityAttestation(attestation, expected) {
    const errors = []
    const schemaVersion = ownProp(attestation, 'schemaVersion')
    const effect = ownProp(attestation, 'effect')
    const sourceHash = ownProp(attestation, 'sourceHash')
    const caseHash = ownProp(attestation, 'caseHash')
    const expectedEffectId = ownProp(expected, 'effectId')
    if (schemaVersion !== PARITY_ATTESTATION_SCHEMA_VERSION) {
        errors.push(`unsupported schema version ${schemaVersion === undefined || schemaVersion === null ? 'missing' : formatDiag(schemaVersion)}`)
    }
    if (effect !== expectedEffectId) {
        errors.push(`effect is ${effect === undefined || effect === null ? 'missing' : formatDiag(effect)}, expected ${formatDiag(expectedEffectId)}`)
    }
    if (sourceHash !== ownProp(expected, 'sourceHash')) {
        errors.push('source hash is stale')
    }
    if (caseHash !== ownProp(expected, 'caseHash')) {
        errors.push('parity case hash is stale')
    }
    if (errors.length > 0) return errors

    const expectedResolution = ownProp(expected, 'resolution')
    const [width, height] = isDenseArray(expectedResolution) ? expectedResolution : []
    if (!integerInRange(width, 1, Number.MAX_SAFE_INTEGER) ||
        !integerInRange(height, 1, Number.MAX_SAFE_INTEGER)) {
        return ['expected parity resolution is invalid']
    }
    if (ownProp(expected, 'epsilon') !== 0) {
        errors.push('parity case epsilon must be zero')
    }
    const resolution = ownProp(attestation, 'resolution')
    if (!isDenseArray(resolution) || resolution.length !== 2 ||
        resolution[0] !== width || resolution[1] !== height) {
        errors.push(`attestation resolution must equal ${width}x${height}`)
    }

    const frames = ownProp(attestation, 'frames')
    const execution = ownProp(attestation, 'execution')
    errors.push(...validateFrameSchema(ownProp(frames, 'webgl2'), 'WebGL2', width, height))
    errors.push(...validateFrameSchema(ownProp(frames, 'webgpu'), 'WebGPU', width, height))
    if (!integerInRange(ownProp(execution, 'webgl2TargetPasses'), 1, Number.MAX_SAFE_INTEGER) ||
        !integerInRange(ownProp(execution, 'webgpuTargetPasses'), 1, Number.MAX_SAFE_INTEGER)) {
        errors.push(`attestation must show ${formatDiag(expectedEffectId)} executed on WebGL2 and WebGPU`)
    }
    if (errors.length > 0) return errors

    errors.push(...validateFrameEvidence(frames, ownProp(expected, 'requireColorVariation')))
    if (errors.length > 0) return errors

    const parity = ownProp(attestation, 'parity')
    if (!isRecord(parity)) return ['pixel parity evidence is missing']
    if (ownProp(parity, 'epsilon') !== 0) errors.push('attestation parity epsilon must be zero')
    if (ownProp(parity, 'maxDiff') !== 0) errors.push('attestation maximum channel difference must be zero')
    if (ownProp(parity, 'meanDiff') !== 0) errors.push('attestation mean channel difference must be zero')
    if (ownProp(parity, 'mismatchCount') !== 0) errors.push('attestation mismatch count must be zero')
    if (ownProp(parity, 'mismatchPercent') !== 0) errors.push('attestation mismatch percent must be zero')
    const expectedTimeline = ownProp(expected, 'timeline')
    errors.push(...validateTimelineEvidence(ownProp(attestation, 'timeline'), expectedTimeline))
    errors.push(...validateControlEvidence(ownProp(attestation, 'control'), ownProp(expected, 'control'), expectedTimeline))
    return errors
}

// A timed case's attestation records the frames it rendered. A case without a
// timeline carries no such block, so its attestation keeps its earlier form.
function validateTimelineEvidence(evidence, timeline) {
    if (timeline === undefined) {
        return evidence === undefined ? [] : ['an untimed parity case carries no timeline evidence']
    }
    if (!isRecord(evidence)) return ['a timed parity case needs timeline evidence']
    const errors = []
    const evidenceFrames = ownProp(evidence, 'frames')
    const timelineFrames = ownProp(timeline, 'frames')
    if (!isDenseArray(evidenceFrames) || !isDenseArray(timelineFrames) ||
        evidenceFrames.length !== timelineFrames.length ||
        evidenceFrames.some((frame, index) => frame !== timelineFrames[index])) {
        errors.push('timeline evidence frames must equal the case timeline frames')
    }
    if (ownProp(evidence, 'loopSeconds') !== timelineLoopSeconds(timeline)) {
        errors.push('timeline evidence loopSeconds must equal the case timeline')
    }
    return errors
}

// A case with a control records that the control rendered a different frame on
// each backend, and how many target passes the control ran. A timed case's
// control disables the target's time-dependence, so it must still run the
// target: another program that merely renders a different frame proves nothing.
// A producer's control may replace the target.
function validateControlEvidence(evidence, control, timeline) {
    if (control === undefined) {
        return evidence === undefined ? [] : ['a parity case without a control carries no control evidence']
    }
    const errors = []
    const differs = ownProp(evidence, 'differs')
    if (ownProp(differs, 'webgl2') !== true || ownProp(differs, 'webgpu') !== true) {
        errors.push('control evidence must show the control renders a different frame from the case on WebGL2 and WebGPU')
    }
    const passes = ownProp(evidence, 'targetPasses')
    const webgl2Passes = ownProp(passes, 'webgl2')
    const webgpuPasses = ownProp(passes, 'webgpu')
    if (!integerInRange(webgl2Passes, 0, Number.MAX_SAFE_INTEGER) || !integerInRange(webgpuPasses, 0, Number.MAX_SAFE_INTEGER)) {
        errors.push('control evidence must record the target passes the control ran on WebGL2 and WebGPU')
    } else if (timeline !== undefined && (webgl2Passes < 1 || webgpuPasses < 1)) {
        errors.push('a timed case control must run the target on WebGL2 and WebGPU, with its time-dependence disabled')
    }
    return errors
}
