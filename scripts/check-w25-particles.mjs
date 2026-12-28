#!/usr/bin/env node
/**
 * Particle surface propagation check.
 *
 * Verifies the emitter-surface contract across the catalog:
 *   1. render/pointsEmit declares heightTex and diffuseTex (heightTex before
 *      diffuseTex) under the input-texture surface scheme with unset: "chain" and
 *      wires diffuseTex into its init pass.
 *   2. Surfaces set on render/pointsEmit alone reach every downstream particle
 *      behavior (heightTex to height-aware behaviors, diffuseTex to all
 *      behaviors) and both particle renderers (pointsRender and
 *      pointsBillboardRender via pointsEmit's outRGBA).
 *   3. Inline surface subchains on render/pointsEmit stay live in downstream
 *      pass inputs until the last consumer pass.
 *   4. Unset surfaces fall back to the chained input texture and reset cleanly
 *      on a second emitter; behavior-side overrides stay local to that behavior;
 *      borrowed surfaces are never recorded as emitter-owned state.
 *   5. Ratchet against shaders/tests/fixtures/w25/waves.json expectedFailures.particles.
 *
 * Usage:
 *   node scripts/check-w25-particles.mjs
 *   node scripts/check-w25-particles.mjs --fixture <path-to-pointsEmit-definition.json>
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
    compileGraph,
    registerEffect,
    registerOp,
    registerStarterOps,
    mergeIntoEnums,
    stdEnums,
} from '../shaders/src/index.js'
import { analyzeLiveness } from '../shaders/src/runtime/resources.js'
import { validateW25Ratchet } from './lib/w25-waves.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const PARTICLE_HEIGHT_BEHAVIORS = Object.freeze([
    'points/dla',
    'points/flow',
    'points/heightGrid',
    'points/hydraulic',
    'points/physarum',
])

const POINT_BEHAVIORS = Object.freeze([
    'points/attractor',
    'points/buddhabrot',
    'points/dla',
    'points/flock',
    'points/flow',
    'points/heightGrid',
    'points/hydraulic',
    'points/lenia',
    'points/life',
    'points/physarum',
    'points/physical',
])

export function readParticleBehaviors(repoRoot = REPO_ROOT) {
    const file = path.join(repoRoot, 'shaders/effects/manifest.json')
    const flows = Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).filter(id => id.startsWith('flows/'))
    return [...flows, ...POINT_BEHAVIORS]
}

export const PARTICLE_RENDERERS = Object.freeze([
    'render/pointsRender',
    'render/pointsBillboardRender',
])

const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const hasOwn = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key))
const ownProp = (obj, key) => (isPlainObject(obj) && hasOwn(obj, key) ? obj[key] : undefined)

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function isRegularFile(targetPath) {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

function formatDiagnosticValue(value) {
    if (typeof value === 'string') return value
    if (value === null) return 'null'
    if (value === undefined) return 'undefined'
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    if (typeof value === 'bigint') return `${value}n`
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[object]'
        }
    }
}

function formatDiagnosticJson(value) {
    if (typeof value === 'symbol') return formatDiagnosticValue(value)
    try {
        const serialized = JSON.stringify(value)
        return serialized === undefined ? 'undefined' : serialized
    } catch {
        return formatDiagnosticValue(value)
    }
}

export function checkPointsEmitDefinition(def) {
    if (!isPlainObject(def)) {
        return ['render/pointsEmit: definition must be a plain object']
    }
    const problems = []
    const rawGlobals = ownProp(def, 'globals')
    const globals = isPlainObject(rawGlobals) ? rawGlobals : {}
    const keys = Object.keys(globals)

    for (const [param, activeUniform] of [['heightTex', 'fieldActive'], ['diffuseTex', 'diffuseActive']]) {
        const spec = ownProp(globals, param)
        if (!isPlainObject(spec) || ownProp(spec, 'type') !== 'surface') {
            problems.push(`render/pointsEmit: missing surface global '${param}'`)
            continue
        }
        const unset = ownProp(spec, 'unset')
        if (unset !== 'chain') {
            problems.push(`render/pointsEmit.${param}: unset must be 'chain' (got ${formatDiagnosticJson(unset)})`)
        }
        const colorModeUniform = ownProp(spec, 'colorModeUniform')
        if (colorModeUniform !== activeUniform) {
            problems.push(`render/pointsEmit.${param}: colorModeUniform must be '${activeUniform}' (got ${formatDiagnosticJson(colorModeUniform)})`)
        }
        const ui = ownProp(spec, 'ui')
        if (!isPlainObject(ui) || ownProp(ui, 'category') !== 'input') {
            problems.push(`render/pointsEmit.${param}: ui.category must be 'input'`)
        }
        if (!isPlainObject(ui) || ownProp(ui, 'control') !== 'surface') {
            problems.push(`render/pointsEmit.${param}: ui.control must be 'surface'`)
        }
    }

    if (keys.includes('heightTex') && keys.includes('diffuseTex') && keys.indexOf('heightTex') > keys.indexOf('diffuseTex')) {
        problems.push('render/pointsEmit: heightTex must be declared before diffuseTex')
    }

    const rawPasses = ownProp(def, 'passes')
    const passes = Array.isArray(rawPasses)
        ? rawPasses
        : isPlainObject(rawPasses)
            ? Object.values(rawPasses)
            : []
    let initPass = null
    for (let i = 0; i < passes.length; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const p = passes[i]
        if (isPlainObject(p) && ownProp(p, 'program') === 'init') {
            initPass = p
            break
        }
    }
    if (!initPass) {
        problems.push('render/pointsEmit: missing init pass')
    } else {
        const initInputs = ownProp(initPass, 'inputs')
        const boundDiffuse = isPlainObject(initInputs)
            ? ownProp(initInputs, 'diffuseTex')
            : undefined
        if (boundDiffuse !== 'diffuseTex') {
            problems.push(`render/pointsEmit: init pass must bind diffuseTex (got ${formatDiagnosticJson(boundDiffuse)})`)
        }
    }

    return problems
}

export function checkDownstreamParticleStateSize(id, def) {
    const idLabel = formatDiagnosticValue(id)
    if (!isPlainObject(def)) {
        return [`${idLabel}: definition must be a plain object`]
    }
    const problems = []
    const rawGlobals = ownProp(def, 'globals')
    const globals = isPlainObject(rawGlobals) ? rawGlobals : {}
    const spec = ownProp(globals, 'stateSize')
    if (!isPlainObject(spec)) {
        problems.push(`${idLabel}: missing hidden global 'stateSize'`)
    } else {
        const specType = ownProp(spec, 'type')
        if (specType !== 'int') {
            problems.push(`${idLabel}.stateSize: type must be 'int' (got ${formatDiagnosticJson(specType)})`)
        }
        const specDefault = ownProp(spec, 'default')
        if (specDefault !== 256) {
            problems.push(`${idLabel}.stateSize: default must be 256 (got ${formatDiagnosticJson(specDefault)})`)
        }
        const specUniform = ownProp(spec, 'uniform')
        if (specUniform !== 'stateSize') {
            problems.push(`${idLabel}.stateSize: uniform must be 'stateSize' (got ${formatDiagnosticJson(specUniform)})`)
        }
        const ui = ownProp(spec, 'ui')
        const uiControl = isPlainObject(ui) ? ownProp(ui, 'control') : undefined
        if (uiControl !== false) {
            problems.push(`${idLabel}.stateSize: ui.control must be false (hidden; got ${formatDiagnosticJson(uiControl)})`)
        }
    }

    const rawTextures = ownProp(def, 'textures')
    const textures = isPlainObject(rawTextures) ? rawTextures : {}
    for (const [texName, texSpec] of Object.entries(textures)) {
        if (!isPlainObject(texSpec)) continue
        for (const axis of ['width', 'height']) {
            const dim = ownProp(texSpec, axis)
            if (isPlainObject(dim) && ownProp(dim, 'param') === 'stateSize') {
                if (ownProp(dim, 'inherit') !== undefined) {
                    problems.push(`${idLabel}.textures.${texName}.${axis}: stateSize dimension must not set inherit (always inherited)`)
                }
                const dimDefault = ownProp(dim, 'default')
                if (dimDefault !== 256) {
                    problems.push(`${idLabel}.textures.${texName}.${axis}: stateSize dimension default must be 256 (got ${formatDiagnosticJson(dimDefault)})`)
                }
                if (ownProp(dim, 'paramDefault') !== undefined) {
                    problems.push(`${idLabel}.textures.${texName}.${axis}: must use default: 256, not paramDefault`)
                }
            }
        }
    }

    return problems
}

export async function registerCatalogEffect(repoRoot, id, starter = false) {
    const [namespace, name] = id.split('/')
    const modPath = path.join(repoRoot, 'shaders/effects', namespace, name, 'definition.js')
    if (!isRegularFile(modPath)) {
        throw new Error(`registerCatalogEffect requires a regular effect module file: ${modPath}`)
    }
    const exported = (await import(pathToFileURL(modPath).href)).default
    const effect = typeof exported === 'function' ? new exported() : exported
    for (const key of [effect.func, `${namespace}.${effect.func}`, `${namespace}/${name}`]) {
        registerEffect(key, effect)
    }
    const choices = Object.create(null)
    const effectGlobals = isPlainObject(effect.globals) ? effect.globals : {}
    const args = Object.entries(effectGlobals).map(([key, spec]) => {
        const specChoices = ownProp(spec, 'choices')
        const enumPath = isPlainObject(specChoices)
            ? `${namespace}.${effect.func}.${key}`
            : ownProp(spec, 'enum') || ownProp(spec, 'enumPath')
        if (isPlainObject(specChoices)) {
            choices[key] = Object.fromEntries(
                Object.entries(specChoices)
                    .filter(([choice]) => !choice.endsWith(':'))
                    .map(([choice, value]) => [choice, { type: 'Number', value }])
            )
        }
        const specType = ownProp(spec, 'type')
        return {
            name: key,
            type: specType === 'vec4' ? 'color' : specType,
            default: ownProp(spec, 'default'),
            enum: enumPath,
            enumPath,
            min: ownProp(spec, 'min'),
            max: ownProp(spec, 'max'),
            uniform: ownProp(spec, 'uniform'),
            choices: specChoices,
        }
    })
    registerOp(`${namespace}.${effect.func}`, { name: effect.func, args })
    if (starter) registerStarterOps([`${namespace}.${effect.func}`])
    mergeIntoEnums({ [namespace]: { [effect.func]: choices } })
}

export async function checkCatalogParticles(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('checkCatalogParticles requires a non-empty repoRoot path without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`checkCatalogParticles requires an existing repoRoot directory: ${repoRoot}`)
    }
    const behaviors = readParticleBehaviors(repoRoot)
    const failingById = new Map()
    const addFailure = (id, reason) => {
        if (!failingById.has(id)) failingById.set(id, [])
        failingById.get(id).push(reason)
    }

    const emitDefPath = path.join(repoRoot, 'shaders/effects/render/pointsEmit/definition.json')
    if (!isRegularFile(emitDefPath)) {
        throw new Error(`checkCatalogParticles requires a regular pointsEmit definition file: ${emitDefPath}`)
    }
    const emitDef = JSON.parse(fs.readFileSync(emitDefPath, 'utf8'))
    for (const problem of checkPointsEmitDefinition(emitDef)) {
        addFailure('render/pointsEmit', problem)
    }

    for (const id of [...behaviors, ...PARTICLE_RENDERERS]) {
        const [ns, name] = id.split('/')
        const defPath = path.join(repoRoot, 'shaders/effects', ns, name, 'definition.json')
        if (!isRegularFile(defPath)) {
            throw new Error(`checkCatalogParticles requires a regular effect definition file: ${defPath}`)
        }
        const def = JSON.parse(fs.readFileSync(defPath, 'utf8'))
        for (const problem of checkDownstreamParticleStateSize(id, def)) {
            addFailure(id, problem)
        }
    }

    mergeIntoEnums(stdEnums)
    await registerCatalogEffect(repoRoot, 'synth/solid', true)
    await registerCatalogEffect(repoRoot, 'synth/noise', true)
    await registerCatalogEffect(repoRoot, 'render/pointsEmit')
    for (const id of PARTICLE_RENDERERS) await registerCatalogEffect(repoRoot, id)
    for (const id of behaviors) await registerCatalogEffect(repoRoot, id)

    // 1. Emitter alone -> both particle renderers via outRGBA
    for (const rendererId of PARTICLE_RENDERERS) {
        const rendererFunc = rendererId.split('/')[1]
        const setGraph = compileGraph(
            `search synth, render\nsolid(color: #ff0000).write(o1)\nsolid(color: #00ff00).pointsEmit(diffuseTex: read(o1)).${rendererFunc}().write(o0)\nrender(o0)`
        )
        const initPass = setGraph.passes.find((p) => p.effectFunc === 'pointsEmit' && p.program.endsWith('_init'))
        const depositPass = setGraph.passes.find((p) => p.effectFunc === rendererFunc && p.program.includes('_deposit'))
        if (!initPass || initPass.inputs?.diffuseTex !== 'global_o1' || initPass.uniforms?.diffuseActive !== 1) {
            addFailure('render/pointsEmit', `${rendererId}: pointsEmit(diffuseTex: read(o1)) failed to bind diffuseTex/diffuseActive`)
        }
        if (!depositPass || !depositPass.inputs?.rgbaTex || depositPass.inputs.rgbaTex !== initPass?.outputs?.outRGBA) {
            addFailure(rendererId, `deposit pass does not read pointsEmit's outRGBA`)
        }

        const unsetGraph = compileGraph(
            `search synth, render\nsolid(color: #00ff00).pointsEmit().${rendererFunc}().write(o0)\nrender(o0)`
        )
        const unsetInit = unsetGraph.passes.find((p) => p.effectFunc === 'pointsEmit' && p.program.endsWith('_init'))
        if (!unsetInit || unsetInit.uniforms?.diffuseActive !== 0 || !unsetInit.inputs?.inputTex?.startsWith('node_')) {
            addFailure('render/pointsEmit', `${rendererId}: unset pointsEmit() failed to fall back to chained inputTex`)
        }
    }

    // 2. Emitter-only surfaces reaching every behavior downstream (both read(oN) and inline subchains)
    for (const id of behaviors) {
        const [namespace, func] = id.split('/')
        const agentSuffix = namespace === 'flows' ? '_advect' : func === 'lenia' ? '_agentField' : '_agent'
        const expectsHeight = PARTICLE_HEIGHT_BEHAVIORS.includes(id)
        const usesActiveFlags = func !== 'heightGrid'

        const dslSet = [
            `search synth, render, ${namespace}`,
            'noise(seed: 1).write(o1)',
            'solid(color: #0000ff).write(o2)',
            `noise(seed: 2).pointsEmit(heightTex: read(o1), diffuseTex: read(o2)).${func}().pointsRender().write(o0)`,
            'render(o0)',
        ].join('\n')
        const gSet = compileGraph(dslSet)
        const agentSet = gSet.passes.find((p) => p.effectFunc === func && p.program.endsWith(agentSuffix))
        if (!agentSet) {
            addFailure(id, 'missing agent pass when downstream of pointsEmit')
            continue
        }
        if (agentSet.inputs?.diffuseTex !== 'global_o2') {
            addFailure(id, `expected diffuseTex 'global_o2' from pointsEmit, got ${JSON.stringify(agentSet.inputs?.diffuseTex)}`)
        }
        if (usesActiveFlags && agentSet.uniforms?.diffuseActive !== 1) {
            addFailure(id, `expected diffuseActive 1 from pointsEmit, got ${JSON.stringify(agentSet.uniforms?.diffuseActive)}`)
        }
        if (expectsHeight) {
            if (agentSet.inputs?.heightTex !== 'global_o1') {
                addFailure(id, `expected heightTex 'global_o1' from pointsEmit, got ${JSON.stringify(agentSet.inputs?.heightTex)}`)
            }
            if (usesActiveFlags && agentSet.uniforms?.fieldActive !== 1) {
                addFailure(id, `expected fieldActive 1 from pointsEmit, got ${JSON.stringify(agentSet.uniforms?.fieldActive)}`)
            }
        }

        // Unset on pointsEmit -> chained input fallback
        const gUnset = compileGraph(
            `search synth, render, ${namespace}\nnoise(seed: 2).pointsEmit().${func}().pointsRender().write(o0)\nrender(o0)`
        )
        const agentUnset = gUnset.passes.find((p) => p.effectFunc === func && p.program.endsWith(agentSuffix))
        if (!agentUnset) {
            addFailure(id, 'missing agent pass when unset on pointsEmit')
            continue
        }
        if (usesActiveFlags) {
            if (agentUnset.uniforms?.diffuseActive !== 0) {
                addFailure(id, `expected diffuseActive 0 when unset on pointsEmit, got ${agentUnset.uniforms?.diffuseActive}`)
            }
            if (expectsHeight && agentUnset.uniforms?.fieldActive !== 0) {
                addFailure(id, `expected fieldActive 0 when unset on pointsEmit, got ${agentUnset.uniforms?.fieldActive}`)
            }
        } else {
            if (!agentUnset.inputs?.heightTex?.startsWith('node_') || !agentUnset.inputs?.diffuseTex?.startsWith('node_')) {
                addFailure(id, 'heightGrid must bind chained inputTex for both heightTex and diffuseTex when unset on pointsEmit')
            }
        }
    }

    // 3. Inline surface subchain liveness + multi-emitter reset + borrowed-state isolation
    const inlineGraph = compileGraph(
        'search synth, render, points\nnoise(seed: 2).pointsEmit(_id: "em", heightTex: noise(seed: 1), diffuseTex: solid(color: #ff0000)).flow().pointsRender().write(o0)\nrender(o0)'
    )
    const flowIdx = inlineGraph.passes.findIndex((p) => p.effectFunc === 'flow' && p.program.endsWith('_agent'))
    const flowPass = inlineGraph.passes[flowIdx]
    const liveness = analyzeLiveness(inlineGraph.passes)
    for (const inputName of ['heightTex', 'diffuseTex']) {
        const texId = flowPass?.inputs?.[inputName]
        const live = liveness.get(texId)
        if (!texId || !texId.startsWith('node_') || !live || live.end < flowIdx) {
            addFailure('points/flow', `inline ${inputName} (${texId}) did not stay live through flow agent pass ${flowIdx}`)
        }
    }
    const emState = Object.values(inlineGraph.elementKeys?.em?.state || {})
    if (emState.includes(flowPass?.inputs?.heightTex) || emState.includes(flowPass?.inputs?.diffuseTex)) {
        addFailure('render/pointsEmit', 'borrowed emitter surfaces must not be recorded as emitter-owned state')
    }

    const multiGraph = compileGraph([
        'search synth, render, points',
        'noise(seed: 1).write(o1)',
        'solid(color: #0000ff).write(o2)',
        'noise(seed: 2).pointsEmit(heightTex: read(o1), diffuseTex: read(o2)).flow().pointsRender().pointsEmit().flow().pointsRender().write(o0)',
        'render(o0)',
    ].join('\n'))
    const flowAgents = multiGraph.passes.filter((p) => p.effectFunc === 'flow' && p.program.endsWith('_agent'))
    if (flowAgents.length !== 2 || flowAgents[0].uniforms.fieldActive !== 1 || flowAgents[0].uniforms.diffuseActive !== 1 ||
        flowAgents[1].uniforms.fieldActive !== 0 || flowAgents[1].uniforms.diffuseActive !== 0) {
        addFailure('render/pointsEmit', 'second pointsEmit() in chain must reset forwarded heightTex/diffuseTex active flags')
    }

    // 3. Every downstream particle behavior and renderer always inherits stateSize
    //    from its upstream emitter under both 2.x and shaders 1 (no edition branching).
    for (const pragmaLine of ['', 'shaders 1\n']) {
        const editionLabel = pragmaLine ? 'shaders 1' : '2.x'
        for (const id of [...behaviors, ...PARTICLE_RENDERERS]) {
            const func = id.split('/')[1]
            const tail = PARTICLE_RENDERERS.includes(id)
                ? `.${func}()`
                : `.${func}().pointsRender()`
            const g = compileGraph(`search synth, render, points, flows\n${pragmaLine}noise(seed: 2).pointsEmit(stateSize: x64)${tail}.write(o0)\nrender(o0)`)
            const emitPass = g.passes.find((p) => p.effectFunc === 'pointsEmit')
            if (!emitPass) {
                addFailure('render/pointsEmit', `${editionLabel}: missing compiled pointsEmit pass for ${id}`)
                continue
            }
            const scoped = `stateSize_${emitPass.nodeId}`
            const targetPasses = g.passes.filter((p) => p.effectFunc === func)
            if (targetPasses.length === 0) {
                addFailure(id, `${editionLabel}: missing compiled passes for ${func}`)
                continue
            }
            for (const pass of targetPasses) {
                if (pass.inheritsStateSize !== true) {
                    addFailure(id, `${editionLabel}: ${pass.id} must set inheritsStateSize=true`)
                }
                if (pass.uniforms.stateSize !== 64) {
                    addFailure(id, `${editionLabel}: ${pass.id} overwrote stateSize (${pass.uniforms.stateSize} !== 64)`)
                }
                if (pass.uniforms[scoped] !== 64) {
                    addFailure(id, `${editionLabel}: ${pass.id} overwrote ${scoped} (${pass.uniforms[scoped]} !== 64)`)
                }
            }
        }
    }

    const failingEffects = [...failingById.keys()].sort()
    const violations = failingEffects.map((id) => ({ id, problems: failingById.get(id) }))
    return {
        checkedEffects: 1 + behaviors.length + PARTICLE_RENDERERS.length,
        failingEffects,
        violations,
    }
}

export function parseParticleArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseParticleArgs requires an argument array')
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i)) continue
        if (typeof args[i] !== 'string') {
            throw new TypeError('parseParticleArgs requires string arguments')
        }
        if (args[i].includes('\0')) {
            throw new Error('CLI arguments must not contain NUL bytes')
        }
    }
    let fixture = null
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('parseParticleArgs requires string arguments')
        }
        const arg = args[i]
        if (arg === '--fixture' || arg.startsWith('--fixture=')) {
            if (fixture !== null) {
                throw new Error('--fixture may only be passed once')
            }
            let value
            if (arg === '--fixture') {
                i += 1
                if (i < args.length && Object.hasOwn(args, i)) {
                    if (typeof args[i] !== 'string') {
                        throw new TypeError('parseParticleArgs requires string arguments')
                    }
                    value = args[i]
                }
            } else {
                value = arg.slice('--fixture='.length)
            }
            if (typeof value !== 'string' || !value.trim() || value.startsWith('-')) {
                throw new Error('--fixture requires a path')
            }
            if (value.includes('\0')) {
                throw new Error('--fixture path must not contain NUL bytes')
            }
            fixture = value
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    return { fixture }
}

export function particleProblems(report, ratchetProblems) {
    if (!ratchetProblems.length) return []
    const details = report.violations.flatMap(({ id, problems }) => problems.map(problem => `${id}: ${problem}`))
    return [...details, ...ratchetProblems]
}

async function main() {
    let fixture
    try {
        ;({ fixture } = parseParticleArgs(process.argv.slice(2)))
    } catch (err) {
        console.error(typeof err?.message === 'string' && err.message ? err.message : formatDiagnosticValue(err))
        process.exit(2)
    }

    if (fixture) {
        const fixturePath = path.resolve(fixture)
        if (!isRegularFile(fixturePath)) {
            console.error(`FAIL: --fixture path is not a regular file: ${fixture}`)
            process.exit(1)
        }
        const def = JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
        const problems = checkPointsEmitDefinition(def)
        if (problems.length) {
            for (const p of problems) console.error(`FAIL: ${p}`)
            process.exit(1)
        }
        console.log('PASS: fixture render/pointsEmit passes particle surface contract')
        return
    }

    const report = await checkCatalogParticles(REPO_ROOT)
    const ratchetProblems = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { particles: report.failingEffects },
    })

    const problems = particleProblems(report, ratchetProblems)
    if (problems.length) {
        for (const problem of problems) console.error(`FAIL: ${problem}`)
        process.exit(1)
    }

    console.log(
        `PASS: checked ${report.checkedEffects} particle-pipeline effects (${report.failingEffects.length} in expectedFailures.particles)`
    )
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    await main()
}
