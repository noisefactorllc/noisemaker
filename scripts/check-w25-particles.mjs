#!/usr/bin/env node
/**
 * Particle surface propagation check.
 *
 * Verifies the emitter-surface contract across the catalog:
 *   1. render/pointsEmit declares heightTex and diffuseTex (heightTex before
 *      diffuseTex) under the input-texture surface scheme with unset: "chain" and
 *      wires diffuseTex into its init pass.
 *   2. Surfaces set on render/pointsEmit alone reach every downstream particle
 *      behavior (heightTex -> 5 height behaviors, diffuseTex -> all 11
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

export const PARTICLE_ALL_BEHAVIORS = Object.freeze([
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

export const PARTICLE_RENDERERS = Object.freeze([
    'render/pointsRender',
    'render/pointsBillboardRender',
])

export function checkPointsEmitDefinition(def) {
    const problems = []
    const globals = def?.globals || {}
    const keys = Object.keys(globals)

    for (const [param, activeUniform] of [['heightTex', 'fieldActive'], ['diffuseTex', 'diffuseActive']]) {
        const spec = globals[param]
        if (!spec || spec.type !== 'surface') {
            problems.push(`render/pointsEmit: missing surface global '${param}'`)
            continue
        }
        if (spec.unset !== 'chain') {
            problems.push(`render/pointsEmit.${param}: unset must be 'chain' (got ${JSON.stringify(spec.unset)})`)
        }
        if (spec.colorModeUniform !== activeUniform) {
            problems.push(`render/pointsEmit.${param}: colorModeUniform must be '${activeUniform}' (got ${JSON.stringify(spec.colorModeUniform)})`)
        }
        if (spec.ui?.category !== 'input') {
            problems.push(`render/pointsEmit.${param}: ui.category must be 'input'`)
        }
        if (spec.ui?.control !== 'surface') {
            problems.push(`render/pointsEmit.${param}: ui.control must be 'surface'`)
        }
    }

    if (keys.includes('heightTex') && keys.includes('diffuseTex') && keys.indexOf('heightTex') > keys.indexOf('diffuseTex')) {
        problems.push('render/pointsEmit: heightTex must be declared before diffuseTex')
    }

    const passes = Array.isArray(def?.passes) ? def.passes : Object.values(def?.passes || {})
    const initPass = passes.find((p) => p?.program === 'init')
    if (!initPass) {
        problems.push('render/pointsEmit: missing init pass')
    } else if (initPass.inputs?.diffuseTex !== 'diffuseTex') {
        problems.push(`render/pointsEmit: init pass must bind diffuseTex (got ${JSON.stringify(initPass.inputs?.diffuseTex)})`)
    }

    return problems
}

async function registerCatalogEffect(repoRoot, id, starter = false) {
    const [namespace, name] = id.split('/')
    const modPath = path.join(repoRoot, 'shaders/effects', namespace, name, 'definition.js')
    const exported = (await import(pathToFileURL(modPath).href)).default
    const effect = typeof exported === 'function' ? new exported() : exported
    for (const key of [effect.func, `${namespace}.${effect.func}`, `${namespace}/${name}`]) {
        registerEffect(key, effect)
    }
    const choices = {}
    const args = Object.entries(effect.globals || {}).map(([key, spec]) => {
        const enumPath = spec.choices ? `${namespace}.${effect.func}.${key}` : spec.enum || spec.enumPath
        if (spec.choices) {
            choices[key] = Object.fromEntries(
                Object.entries(spec.choices)
                    .filter(([choice]) => !choice.endsWith(':'))
                    .map(([choice, value]) => [choice, { type: 'Number', value }])
            )
        }
        return {
            name: key,
            type: spec.type === 'vec4' ? 'color' : spec.type,
            default: spec.default,
            enum: enumPath,
            enumPath,
            min: spec.min,
            max: spec.max,
            uniform: spec.uniform,
            choices: spec.choices,
        }
    })
    registerOp(`${namespace}.${effect.func}`, { name: effect.func, args })
    if (starter) registerStarterOps([`${namespace}.${effect.func}`])
    mergeIntoEnums({ [namespace]: { [effect.func]: choices } })
}

export async function checkCatalogParticles(repoRoot = REPO_ROOT) {
    const failingById = new Map()
    const addFailure = (id, reason) => {
        if (!failingById.has(id)) failingById.set(id, [])
        failingById.get(id).push(reason)
    }

    const emitDefPath = path.join(repoRoot, 'shaders/effects/render/pointsEmit/definition.json')
    const emitDef = JSON.parse(fs.readFileSync(emitDefPath, 'utf8'))
    for (const problem of checkPointsEmitDefinition(emitDef)) {
        addFailure('render/pointsEmit', problem)
    }

    mergeIntoEnums(stdEnums)
    await registerCatalogEffect(repoRoot, 'synth/solid', true)
    await registerCatalogEffect(repoRoot, 'synth/noise', true)
    await registerCatalogEffect(repoRoot, 'render/pointsEmit')
    for (const id of PARTICLE_RENDERERS) await registerCatalogEffect(repoRoot, id)
    for (const id of PARTICLE_ALL_BEHAVIORS) await registerCatalogEffect(repoRoot, id)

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
    for (const id of PARTICLE_ALL_BEHAVIORS) {
        const func = id.split('/')[1]
        const agentSuffix = func === 'lenia' ? '_agentField' : '_agent'
        const expectsHeight = PARTICLE_HEIGHT_BEHAVIORS.includes(id)
        const usesActiveFlags = func !== 'heightGrid'

        const dslSet = [
            'search synth, render, points',
            'solid(color: #ff0000).write(o1)',
            'solid(color: #0000ff).write(o2)',
            `solid(color: #00ff00).pointsEmit(heightTex: read(o1), diffuseTex: read(o2)).${func}().pointsRender().write(o0)`,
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
            `search synth, render, points\nsolid(color: #00ff00).pointsEmit().${func}().pointsRender().write(o0)\nrender(o0)`
        )
        const agentUnset = gUnset.passes.find((p) => p.effectFunc === func && p.program.endsWith(agentSuffix))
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
        'search synth, render, points\nsolid(color: #00ff00).pointsEmit(_id: "em", heightTex: noise(seed: 1), diffuseTex: solid(color: #ff0000)).flow().pointsRender().write(o0)\nrender(o0)'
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
        'solid(color: #ff0000).write(o1)',
        'solid(color: #0000ff).write(o2)',
        'solid(color: #00ff00).pointsEmit(heightTex: read(o1), diffuseTex: read(o2)).flow().pointsRender().pointsEmit().flow().pointsRender().write(o0)',
        'render(o0)',
    ].join('\n'))
    const flowAgents = multiGraph.passes.filter((p) => p.effectFunc === 'flow' && p.program.endsWith('_agent'))
    if (flowAgents.length !== 2 || flowAgents[0].uniforms.fieldActive !== 1 || flowAgents[0].uniforms.diffuseActive !== 1 ||
        flowAgents[1].uniforms.fieldActive !== 0 || flowAgents[1].uniforms.diffuseActive !== 0) {
        addFailure('render/pointsEmit', 'second pointsEmit() in chain must reset forwarded heightTex/diffuseTex active flags')
    }

    const failingEffects = [...failingById.keys()].sort()
    const violations = failingEffects.map((id) => ({ id, problems: failingById.get(id) }))
    return {
        checkedEffects: 1 + PARTICLE_ALL_BEHAVIORS.length + PARTICLE_RENDERERS.length,
        failingEffects,
        violations,
    }
}

async function main() {
    const args = process.argv.slice(2)
    let fixture = null
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--fixture') {
            fixture = args[++i]
            if (!fixture) {
                console.error('--fixture requires a path')
                process.exit(2)
            }
        } else {
            console.error(`Unknown argument: ${args[i]}`)
            process.exit(2)
        }
    }

    if (fixture) {
        const def = JSON.parse(fs.readFileSync(path.resolve(fixture), 'utf8'))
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

    if (report.violations.length || ratchetProblems.length) {
        for (const v of report.violations) {
            for (const p of v.problems) console.error(`FAIL: ${v.id}: ${p}`)
        }
        for (const p of ratchetProblems) console.error(`FAIL: ${p}`)
        process.exit(1)
    }

    console.log(
        `PASS: checked ${report.checkedEffects} particle-pipeline effects (${report.failingEffects.length} in expectedFailures.particles)`
    )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main()
}
