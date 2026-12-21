// Populate the development and CI catalog from the same immutable Hub revision.
// A local clone can supply the Git objects. Its working files are never inputs.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { extractTarArchive } from './audit-portable-migration.mjs'
import { computeDirectoryGitTreeId, hashGitBlobEntry, verifyEffectsTree } from './lib/effects-tree.mjs'
import { baselineExportShapes } from './lib/portable-catalog.mjs'
import { writeWrappers } from './migrate-portable-effects.mjs'
import { buildManifest } from '../shaders/scripts/generate-shader-manifest.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const hub = 'https://github.com/noisefactorllc/hub.git'
const effects = 'shaders/effects'
const baseline = 'shaders/tests/fixtures/portable/catalog-baseline.json'
export const inputs = [
    effects,
    'shaders/shared',
    baseline,
    'shaders/tests/fixtures/portable/render-cases.json',
    'shaders/tests/fixtures/portable/consumers/layers-source.json',
    'shaders/tests/fixtures/portable/consumers/shade-projection.json',
    'shaders/tests/fixtures/portable/pins',
    'shaders/tests/fixtures/portable/provider-pins',
    'shaders/tests/fixtures/portable/waves.json',
    'shaders/tests/fixtures/w25/waves.json',
    'shaders/tests/pin-baselines',
    'shaders/tests/pin-cases',
    'shaders/tests/test_effect_help_params.mjs',
    'shaders/tests/test_effect_strings.mjs',
    'shaders/tests/test_portable_catalog_source_render.mjs',
]

export function pinnedCommit(pin) {
    if (typeof pin?.commit !== 'string' || !/^(?!0{40}$)[0-9a-f]{40}$/.test(pin.commit) || Object.keys(pin).length !== 1) {
        throw new Error('hub.json must name a single full Hub commit')
    }
    return pin.commit
}

function git(cwd, ...args) {
    return execFileSync('git', ['--no-replace-objects', ...args], {
        cwd, maxBuffer: 256 * 1024 * 1024, timeout: 60000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
}

async function fetchCommit(repo, commit) {
    git(root, 'init', '--quiet', '--bare', repo)
    // The engine and catalog pushes can reach CI in either order.
    for (let attempt = 1; ; attempt++) {
        try {
            git(repo, '-c', 'fetch.fsckObjects=true', 'fetch', '--no-tags', '--depth=1', '--quiet', hub, commit)
            return
        } catch (error) {
            if (attempt >= 6) throw error
            await delay(10000)
        }
    }
}

function extractInputs(repo, commit, stage) {
    if (git(repo, 'rev-parse', '--verify', `${commit}^{commit}`).toString().trim() !== commit) {
        throw new Error('The Hub pin must identify a commit')
    }
    const objects = new Map(git(repo, 'ls-tree', commit, '--', ...inputs).toString().trimEnd().split('\n').map(line => {
        const [entry, name] = line.split('\t')
        return [name, entry]
    }))
    extractTarArchive(git(repo, 'archive', '--format=tar', commit, '--', ...inputs), stage)
    for (const name of inputs) {
        const file = path.join(stage, name)
        const [mode, type, id] = objects.get(name)?.split(' ') ?? []
        if (type === 'tree' && !path.extname(name)) {
            verifyEffectsTree(file, id, { gitCwd: repo })
        } else if (type !== 'blob' || !path.extname(name) || hashGitBlobEntry(file) !== `${mode} ${id}`) {
            throw new Error(`Missing or mismatched Hub input: ${name}`)
        }
    }
}

export async function generateCatalog(stage) {
    const effectsRoot = path.join(stage, effects)
    const { effectIds, shapes } = baselineExportShapes(path.join(stage, baseline))
    const ids = new Set(effectIds)
    if (!ids.size || ids.size !== effectIds.length) throw new Error('Invalid Hub catalog membership')
    for (const file of fs.readdirSync(effectsRoot, { recursive: true })) {
        if (path.basename(file) === 'definition.js' || file === 'manifest.json') {
            throw new Error(`Unexpected generated Hub input: ${file}`)
        }
        if (path.basename(file) !== 'definition.json') continue
        const def = JSON.parse(fs.readFileSync(path.join(effectsRoot, file), 'utf8'))
        const id = path.dirname(file).split(path.sep).join('/')
        if (def.format !== 'noisemaker-portable-effect' || def.version !== 2 || !ids.has(id)) {
            throw new Error(`Expected a catalogued 2.x Portable definition: ${file}`)
        }
    }
    const written = writeWrappers({ effectsRoot, shapes })
    const manifest = await buildManifest(effectsRoot, { exportShapes: shapes })
    if (written.length !== ids.size || Object.keys(manifest).length !== ids.size || effectIds.some(id => !Object.hasOwn(manifest, id))) {
        throw new Error('Generated catalog differs from the Hub baseline')
    }
    fs.writeFileSync(path.join(effectsRoot, 'manifest.json'), JSON.stringify(manifest), { flag: 'wx' })
}

export function installInputs(stage, destination, names = inputs) {
    // Check every destination before installing anything. Even a previous
    // generated catalog must reproduce byte for byte to be reused.
    const missing = []
    for (const name of names) {
        const source = path.join(stage, name)
        const target = path.join(destination, name)
        let parent = destination
        for (const component of name.split('/').slice(0, -1)) {
            parent = path.join(parent, component)
            const stat = fs.lstatSync(parent, { throwIfNoEntry: false })
            if (stat && !stat.isDirectory()) throw new Error(`Unsafe Hub input directory: ${parent}`)
        }
        if (!fs.lstatSync(target, { throwIfNoEntry: false })) {
            missing.push({ source, target })
        } else if (fs.lstatSync(source).isDirectory()) {
            verifyEffectsTree(target, computeDirectoryGitTreeId(source).treeId)
        } else if (hashGitBlobEntry(target) !== hashGitBlobEntry(source)) {
            throw new Error(`Refusing to overwrite a different Hub input: ${name}`)
        }
    }
    for (const { source, target } of missing) {
        fs.cpSync(source, target, { recursive: true, force: false, errorOnExist: true })
    }
}

// The parity source collector checks Git membership, including imports outside
// the catalog. Give only this gate a private index with the engine's entries
// and the independently verified Hub files. No working files are staged.
function parityEnvironment(stage, temp) {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(temp, 'index') }
    const { files, blobs } = computeDirectoryGitTreeId(path.join(stage, 'shaders'))
    const records = files.map(name => `${blobs.get(name)} 0\tshaders/${name}\0`).join('')
    const input = Buffer.concat([git(root, 'ls-files', '--stage', '-z'), Buffer.from(records)])
    execFileSync('git', ['-c', 'core.splitIndex=false', 'update-index', '-z', '--index-info'], { cwd: root, env, input })
    const restored = execFileSync('git', ['ls-files', '--stage', '-z', '--', ...inputs], {
        cwd: root, env, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    })
    if (restored !== records) throw new Error('Private parity index differs from the verified catalog')
    return env
}

function checkParity(stage, temp, attest) {
    const env = parityEnvironment(stage, temp)
    const run = (...args) => execFileSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
    if (attest) {
        for (const id of attest) run('scripts/attest-shader-parity.mjs', id)
        return
    }
    run('--test', '--test-concurrency=1', 'shaders/tests/test_timed_parity_case.mjs', 'shaders/tests/test_shader_parity_near.mjs')
    run('scripts/verify-shader-parity-attestations.mjs')
}

export async function prepareHubEffects(mode = null, ids = [], { parityDirectory, log = console.log } = {}) {
    if (![null, '--check', '--parity', '--pins', '--attest'].includes(mode)) throw new Error('Unexpected catalog command')
    if (mode === '--attest' ? !ids.length || ids.some(id => !/^\w+\/\w+$/.test(id)) : ids.length) {
        throw new Error('Only --attest takes a list of catalog IDs')
    }
    const commit = pinnedCommit(JSON.parse(fs.readFileSync(path.join(root, 'hub.json'), 'utf8')))
    if (git(root, 'ls-files', '--', ...inputs).length) throw new Error('Hub inputs must not be tracked by the engine')
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-hub-'))
    try {
        const local = process.env.NOISEMAKER_HUB_REPO
        const repo = local || path.join(temp, 'objects.git')
        if (!local) await fetchCommit(repo, commit)
        const stage = path.join(temp, 'catalog')
        extractInputs(repo, commit, stage)
        // The Portable loader resolves declared shared includes from the engine.
        installInputs(stage, root, ['shaders/shared'])
        await generateCatalog(stage)
        installInputs(stage, root)
        log(`Prepared effects from Hub ${commit}`)
        const effectsRoot = path.join(root, effects)
        const { treeId: effectsTreeId } = computeDirectoryGitTreeId(path.join(stage, effects))
        verifyEffectsTree(effectsRoot, effectsTreeId)
        if (parityDirectory) return parityEnvironment(stage, parityDirectory)
        if (mode === '--check' || mode === '--pins') {
            const command = mode === '--pins' ? ['--pins', '--check'] : ['--check']
            execFileSync(process.execPath, ['scripts/audit-portable-migration.mjs', ...command,
                '--effects-root', effectsRoot, '--effects-tree', effectsTreeId], { cwd: root, stdio: 'inherit' })
        }
        if (mode === '--parity' || mode === '--attest') checkParity(stage, temp, mode === '--attest' ? ids : null)
        return { effectsRoot, effectsTreeId }
    } finally {
        fs.rmSync(temp, { recursive: true, force: true })
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await prepareHubEffects(process.argv[2], process.argv.slice(3))
}
