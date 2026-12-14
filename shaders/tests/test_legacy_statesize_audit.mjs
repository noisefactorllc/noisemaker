#!/usr/bin/env node
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileGraph, registerEffect, registerOp, registerStarterOps, mergeIntoEnums, stdEnums } from '../src/index.js'
import { Effect } from '../src/runtime/effect.js'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { createLegacyEdition, withLegacyEdition } from '../src/runtime/shaders-pragma.js'
import { registerEffect as registerEffectRaw } from '../src/runtime/registry.js'
import { registerOp as registerOpRaw } from '../src/lang/ops.js'
import { registerStarterOps as registerStarterOpsRaw } from '../src/lang/validator.js'
import { mergeIntoIsolatedEnumStore } from '../src/lang/enums.js'
import {
    LEGACY_1X_STATE_SIZE_DEFAULTS,
    PARTICLE_DOWNSTREAM_EFFECTS,
    STATE_SIZE_VALUE_BY_TOKEN,
    applyLegacy1xReferenceStateSize,
    auditInheritedParticleStateSize,
    findParticleEmitterSegments,
    validateLegacy1xReferenceStateSize,
} from '../../scripts/lib/legacy-statesize-ref.mjs'

mergeIntoEnums(stdEnums)

const defs2x = new Map()

function buildOpEntry(namespace, effect) {
    const choices = {}
    const args = Object.entries(effect.globals || {}).map(([key, spec]) => {
        const enumPath = spec.choices ? `${namespace}.${effect.func}.${key}` : spec.enum || spec.enumPath
        if (spec.choices) {
            choices[key] = Object.fromEntries(
                Object.entries(spec.choices)
                    .filter(([choice]) => !choice.endsWith(':'))
                    .map(([choice, value]) => [choice, { type: 'Number', value }]),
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
    return { op: { name: effect.func, args }, choices }
}

async function load2x(namespace, name, starter = false) {
    const effect = (await import(`../effects/${namespace}/${name}/definition.js`)).default
    defs2x.set(`${namespace}/${name}`, effect)
    for (const key of [effect.func, `${namespace}.${effect.func}`, `${namespace}/${name}`]) {
        registerEffect(key, effect)
    }
    const { op, choices } = buildOpEntry(namespace, effect)
    registerOp(`${namespace}.${effect.func}`, op)
    if (starter) registerStarterOps([`${namespace}.${effect.func}`])
    mergeIntoEnums({ [namespace]: { [effect.func]: choices } })
}

await load2x('synth', 'noise', true)
await load2x('render', 'pointsEmit')
await load2x('render', 'pointsRender')
await load2x('render', 'pointsBillboardRender')
for (const name of ['attractor', 'buddhabrot', 'dla', 'flock', 'flow', 'heightGrid', 'hydraulic', 'lenia', 'life', 'physarum', 'physical']) {
    await load2x('points', name)
}

/**
 * Construct an isolated 1.x edition matching v1.5.x particle definitions where
 * `points/life` declares ONLY `global_life_data` (stateSize) + `forceMatrix`
 * (fixed 8x8) across 3 passes (`matrix`, `agent`, `passthrough`) and does NOT
 * declare 2.x's `global_life_base_color` or `baseColor` pass.
 */
function buildLegacy1xEdition() {
    const edition = createLegacyEdition('1', { kind: 'host-provider', version: '1' })
    const defs1x = new Map()

    const noise1x = new Effect({
        name: 'Noise',
        namespace: 'synth',
        func: 'noise',
        globals: {
            seed: { type: 'int', default: 1, uniform: 'seed' },
        },
        passes: [
            { name: 'render', program: 'noise', inputs: {}, outputs: { fragColor: 'outputTex' } },
        ],
    })

    const pointsEmit1x = new Effect({
        name: 'Points Emit',
        namespace: 'render',
        func: 'pointsEmit',
        globals: {
            stateSize: {
                type: 'int',
                default: 256,
                uniform: 'stateSize',
                choices: { x64: 64, x128: 128, x256: 256, x512: 512, x1024: 1024, x2048: 2048 },
            },
        },
        textures: {
            global_xyz: { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 }, format: 'rgba32f' },
            global_vel: { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 }, format: 'rgba32f' },
            global_rgba: { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 }, format: 'rgba8' },
        },
        outputXyz: 'global_xyz',
        outputVel: 'global_vel',
        outputRgba: 'global_rgba',
        passes: [
            {
                name: 'init',
                program: 'init',
                drawBuffers: 3,
                inputs: { xyzTex: 'global_xyz', velTex: 'global_vel', rgbaTex: 'global_rgba', inputTex: 'inputTex' },
                outputs: { outXYZ: 'global_xyz', outVel: 'global_vel', outRGBA: 'global_rgba' },
            },
            { name: 'passthrough', program: 'passthrough', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } },
        ],
    })

    const life1x = new Effect({
        name: 'Life',
        namespace: 'points',
        func: 'life',
        globals: {
            stateSize: { type: 'int', default: 256, uniform: 'stateSize', ui: { control: false } },
        },
        textures: {
            global_life_data: { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 }, format: 'rgba16f' },
            forceMatrix: { width: 8, height: 8, format: 'rgba16f' },
        },
        outputXyz: 'global_xyz',
        outputVel: 'global_vel',
        outputRgba: 'global_rgba',
        passes: [
            { name: 'matrix', program: 'matrix', inputs: {}, outputs: { fragColor: 'forceMatrix' } },
            {
                name: 'agent',
                program: 'agent',
                drawBuffers: 4,
                inputs: {
                    xyzTex: 'global_xyz',
                    velTex: 'global_vel',
                    rgbaTex: 'global_rgba',
                    dataTex: 'global_life_data',
                    forceMatrix: 'forceMatrix',
                    inputTex: 'inputTex',
                },
                outputs: {
                    outXYZ: 'global_xyz',
                    outVel: 'global_vel',
                    outRGBA: 'global_rgba',
                    outData: 'global_life_data',
                },
            },
            { name: 'passthrough', program: 'passthrough', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } },
        ],
    })

    const pointsRender1x = new Effect({
        name: 'Points Render',
        namespace: 'render',
        func: 'pointsRender',
        globals: {
            viewMode: { type: 'int', default: 0, uniform: 'viewMode', choices: { flat: 0, ortho: 1, perspective: 2 } },
        },
        textures: {
            global_points_trail: { width: '100%', height: '100%', format: 'rgba16f' },
        },
        passes: [
            { name: 'diffuse', program: 'diffuse', inputs: { trailTex: 'global_points_trail' }, outputs: { fragColor: 'global_points_trail' } },
            { name: 'copy', program: 'copy', inputs: { sourceTex: 'global_points_trail' }, outputs: { fragColor: 'global_points_trail' } },
            ...[0, 1, 2].map((mode) => ({
                name: `deposit_${mode}`,
                program: 'deposit',
                drawMode: 'points',
                count: 'input',
                inputs: { xyzTex: 'global_xyz', rgbaTex: 'global_rgba' },
                outputs: { fragColor: 'global_points_trail' },
            })),
            { name: 'blend', program: 'blend', inputs: { inputTex: 'inputTex', trailTex: 'global_points_trail' }, outputs: { fragColor: 'outputTex' } },
        ],
    })

    const entries = [
        ['synth', 'noise', noise1x, true],
        ['render', 'pointsEmit', pointsEmit1x, false],
        ['points', 'life', life1x, false],
        ['render', 'pointsRender', pointsRender1x, false],
    ]

    withLegacyEdition(edition, () => {
        for (const [ns, name, effect, starter] of entries) {
            defs1x.set(`${ns}/${name}`, effect)
            for (const key of [effect.func, `${ns}.${effect.func}`, `${ns}/${name}`]) {
                registerEffectRaw(key, effect)
            }
            const { op, choices } = buildOpEntry(ns, effect)
            registerOpRaw(`${ns}.${effect.func}`, op)
            if (starter) registerStarterOpsRaw([`${ns}.${effect.func}`])
            mergeIntoIsolatedEnumStore(edition.enumStore, { [ns]: { [effect.func]: choices } })
        }
    })

    return { edition, defs1x }
}

const { edition: legacy1xEdition, defs1x } = buildLegacy1xEdition()

function buildBackendTextures(graph, sizeByScopedParam) {
    const backendTextures = new Map()
    for (const [texId, spec] of graph.textures.entries()) {
        const param = spec?.width?.param
        if (param && Object.hasOwn(sizeByScopedParam, param)) {
            const dim = sizeByScopedParam[param]
            backendTextures.set(texId, { width: dim, height: dim })
        }
    }
    return backendTextures
}

function cloneGraphData(graph) {
    const passes = graph.passes.map((p) => ({
        ...p,
        inputs: p.inputs ? { ...p.inputs } : {},
        outputs: p.outputs ? { ...p.outputs } : {},
        uniforms: p.uniforms ? { ...p.uniforms } : {},
    }))
    const textures = new Map()
    for (const [k, v] of graph.textures.entries()) {
        textures.set(k, {
            ...v,
            width: v?.width && typeof v.width === 'object' ? { ...v.width } : v?.width,
            height: v?.height && typeof v.height === 'object' ? { ...v.height } : v?.height,
        })
    }
    return { passes, textures }
}

function emitterNodeIds(passes) {
    return [...new Set(passes.filter((p) => p.effectFunc === 'pointsEmit').map((p) => p.nodeId))]
}

// ---------------------------------------------------------------------------
// 1. Active-edition expected-membership derivation (1.x vs 2.x real graphs)
// ---------------------------------------------------------------------------

test('exported constants cover expected stateSize tokens, 1.x defaults, and downstream effects', () => {
    assert.equal(STATE_SIZE_VALUE_BY_TOKEN.x64, 64)
    assert.equal(STATE_SIZE_VALUE_BY_TOKEN['2048'], 2048)
    assert.equal(LEGACY_1X_STATE_SIZE_DEFAULTS.life, 256)
    assert.equal(LEGACY_1X_STATE_SIZE_DEFAULTS.buddhabrot, 512)
    assert.equal(PARTICLE_DOWNSTREAM_EFFECTS.has('life'), true)
    assert.equal(PARTICLE_DOWNSTREAM_EFFECTS.has('pointsBillboardRender'), true)
    assert.equal(PARTICLE_DOWNSTREAM_EFFECTS.has('pointsEmit'), false)
})

test('active-edition derivation for 1.x shaders 1 points/life audits exact 4 stateSize textures and 9 passes without expecting 2.x global_life_base_color', () => {
    const dsl = 'search synth, points, render\nshaders 1\n\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)'
    const graph = withLegacyEdition(legacy1xEdition, () => compileGraph(dsl))
    const [emitNode] = emitterNodeIds(graph.passes)
    const backendTextures = buildBackendTextures(graph, { [`stateSize_${emitNode}`]: 64 })

    const res = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: graph.textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs1x,
    })

    assert.deepEqual(res, {
        ok: true,
        problems: [],
        auditedEmitters: 1,
        auditedPasses: 9,
        auditedTextures: 4,
    })

    // Converse negative: auditing the 1.x graph against 2.x activeDefs fails closed
    // because 2.x life declares global_life_base_color which 1.x does not create.
    const mismatch = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: graph.textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
    })
    assert.equal(mismatch.ok, false)
    assert.ok(
        mismatch.problems.some((m) => m.includes("expected stateSize texture 'global_life_base_color' missing")),
        `expected missing global_life_base_color failure, got: ${mismatch.problems.join('; ')}`,
    )
})

test('active-edition derivation for 2.x points/life audits all 5 stateSize textures and 10 passes, and rejects stale 1.x activeDefs via reverse completeness', () => {
    const dsl = 'search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)'
    const graph = compileGraph(dsl)
    const [emitNode] = emitterNodeIds(graph.passes)
    const backendTextures = buildBackendTextures(graph, { [`stateSize_${emitNode}`]: 64 })

    const res = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: graph.textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
    })

    assert.deepEqual(res, {
        ok: true,
        problems: [],
        auditedEmitters: 1,
        auditedPasses: 10,
        auditedTextures: 5,
    })

    // Converse negative: auditing the 2.x graph against 1.x defs catches the extra
    // global_life_base_color_* texture in reverse completeness.
    const reverseFail = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: graph.textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs1x,
    })
    assert.equal(reverseFail.ok, false)
    assert.ok(
        reverseFail.problems.some((m) => m.includes('unexpected stateSize texture') && m.includes('global_life_base_color')),
        `expected reverse completeness failure for global_life_base_color, got: ${reverseFail.problems.join('; ')}`,
    )
})

test('active-edition derivation for 2.x buddhabrot + pointsBillboardRender audits global_zState, global_buddhabrot_base_color, and node-local depthOrderA/B (default and explicit _id)', () => {
    for (const bbArgs of ['', '_id: "bb1"']) {
        const dsl = `search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x128).buddhabrot().pointsBillboardRender(${bbArgs}).write(o0)\nrender(o0)`
        const graph = compileGraph(dsl)
        const [emitNode] = emitterNodeIds(graph.passes)
        const backendTextures = buildBackendTextures(graph, { [`stateSize_${emitNode}`]: 128 })

        const res = auditInheritedParticleStateSize({
            passes: graph.passes,
            textures: graph.textures,
            backendTextures,
            expectedEmitters: [{ stateSize: 128 }],
            activeDefs: defs2x,
        })

        assert.equal(res.ok, true, `bbArgs=${bbArgs} problems: ${res.problems.join('; ')}`)
        assert.equal(res.auditedEmitters, 1)
        assert.equal(res.auditedTextures, 7)
        assert.ok(res.auditedPasses > 0)
    }
})

test('active-edition audit succeeds on multi-emitter chains ([128, 512] and [128, 256]) with isolated emitter scopes', () => {
    for (const [sizeA, tokA, sizeB, tokB] of [
        [128, 'x128', 512, 'x512'],
        [128, 'x128', 256, 'x256'],
    ]) {
        const dsl = [
            'search synth, points, render',
            `noise(seed: 1).pointsEmit(stateSize: ${tokA}).life().pointsRender().write(o1)`,
            `noise(seed: 2).pointsEmit(stateSize: ${tokB}).flow().pointsBillboardRender().write(o0)`,
            'render(o0)',
        ].join('\n')
        const graph = compileGraph(dsl)
        const [emitA, emitB] = emitterNodeIds(graph.passes)
        const backendTextures = buildBackendTextures(graph, {
            [`stateSize_${emitA}`]: sizeA,
            [`stateSize_${emitB}`]: sizeB,
        })

        const res = auditInheritedParticleStateSize({
            passes: graph.passes,
            textures: graph.textures,
            backendTextures,
            expectedEmitters: [{ stateSize: sizeA }, { stateSize: sizeB }],
            activeDefs: defs2x,
        })

        assert.equal(res.ok, true, `[${sizeA}, ${sizeB}] problems: ${res.problems.join('; ')}`)
        assert.equal(res.auditedEmitters, 2)
        assert.equal(res.auditedTextures, 11)
    }
})

// ---------------------------------------------------------------------------
// 2. Non-circularity & fail-closed audit negatives
// ---------------------------------------------------------------------------

test('audit never filters by pass.inheritsStateSize: false/missing flag on downstream behavior or renderer fails closed', () => {
    const graph = compileGraph('search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)')
    const [emitNode] = emitterNodeIds(graph.passes)
    const { passes, textures } = cloneGraphData(graph)
    const backendTextures = buildBackendTextures(graph, { [`stateSize_${emitNode}`]: 64 })

    const lifePass = passes.find((p) => p.effectFunc === 'life')
    const renderPass = passes.find((p) => p.effectFunc === 'pointsRender')
    lifePass.inheritsStateSize = false
    delete renderPass.inheritsStateSize

    const failFlag = auditInheritedParticleStateSize({
        passes,
        textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
        requireInheritsFlag: true,
    })
    assert.equal(failFlag.ok, false)
    assert.equal(failFlag.auditedPasses, 10)
    assert.ok(failFlag.problems.some((m) => m.includes(lifePass.id) && m.includes('inheritsStateSize=false')))
    assert.ok(failFlag.problems.some((m) => m.includes(renderPass.id) && m.includes('inheritsStateSize=undefined')))

    // With requireInheritsFlag=false, the pass is still audited for uniform values.
    lifePass.uniforms.stateSize = 256
    const failUniform = auditInheritedParticleStateSize({
        passes,
        textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
        requireInheritsFlag: false,
    })
    assert.equal(failUniform.ok, false)
    assert.equal(failUniform.auditedPasses, 10)
    assert.ok(failUniform.problems.some((m) => m.includes(lifePass.id) && m.includes('uniforms.stateSize=256')))
})

test('audit never filters by spec.width.param.startsWith("stateSize_"): literal numeric dimensions on expected textures fail closed', () => {
    const graph = compileGraph('search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x128).buddhabrot().pointsBillboardRender().write(o0)\nrender(o0)')
    const [emitNode] = emitterNodeIds(graph.passes)
    const { passes, textures } = cloneGraphData(graph)
    const backendTextures = buildBackendTextures(graph, { [`stateSize_${emitNode}`]: 128 })

    const zStateKey = [...textures.keys()].find((k) => k.startsWith('global_zState'))
    const depthAKey = [...textures.keys()].find((k) => k.endsWith('_depthOrderA'))
    textures.set(zStateKey, { width: 256, height: 256, format: 'rgba32float' })
    textures.set(depthAKey, { width: '100%', height: '100%', format: 'rgba32f' })

    const res = auditInheritedParticleStateSize({
        passes,
        textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 128 }],
        activeDefs: defs2x,
    })

    assert.equal(res.ok, false)
    assert.equal(res.auditedTextures, 7)
    assert.ok(res.problems.some((m) => m.includes(zStateKey) && m.includes('width.param=undefined')))
    assert.ok(res.problems.some((m) => m.includes(zStateKey) && m.includes('height.param=undefined')))
    assert.ok(res.problems.some((m) => m.includes(depthAKey) && m.includes('width.param=undefined')))
    assert.ok(res.problems.some((m) => m.includes(depthAKey) && m.includes('height.param=undefined')))
})

test('audit rejects missing expected global and node-local active-edition textures', () => {
    const graph = compileGraph('search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x128).buddhabrot().pointsBillboardRender().write(o0)\nrender(o0)')
    const [emitNode] = emitterNodeIds(graph.passes)
    const { passes, textures } = cloneGraphData(graph)
    const backendTextures = buildBackendTextures(graph, { [`stateSize_${emitNode}`]: 128 })

    const zStateKey = [...textures.keys()].find((k) => k.startsWith('global_zState'))
    const depthBKey = [...textures.keys()].find((k) => k.endsWith('_depthOrderB'))
    textures.delete(zStateKey)
    textures.delete(depthBKey)

    const res = auditInheritedParticleStateSize({
        passes,
        textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 128 }],
        activeDefs: defs2x,
    })

    assert.equal(res.ok, false)
    assert.ok(res.problems.some((m) => m.includes("expected stateSize texture 'global_zState' missing")))
    assert.ok(res.problems.some((m) => m.includes("expected stateSize texture 'depthOrderB'") && m.includes('missing from graph.textures')))
})

test('audit reverse completeness rejects stray/unaccounted stateSize textures (scoped, unscoped, and height-only)', () => {
    const graph = compileGraph('search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)')
    const [emitNode] = emitterNodeIds(graph.passes)
    const { passes, textures } = cloneGraphData(graph)
    const backendTextures = buildBackendTextures(graph, { [`stateSize_${emitNode}`]: 64 })

    textures.set('global_rogue_node_1', { width: { param: `stateSize_${emitNode}` }, height: { param: `stateSize_${emitNode}` } })
    textures.set('global_unscoped_leak', { width: { param: 'stateSize' }, height: { param: 'stateSize' } })
    textures.set('height_only_leak', { width: 64, height: { param: `stateSize_${emitNode}` } })
    // Fixed non-stateSize texture must not cause a false positive.
    textures.set('fixed_lut', { width: 16, height: 16 })

    const res = auditInheritedParticleStateSize({
        passes,
        textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
    })

    assert.equal(res.ok, false)
    assert.ok(res.problems.some((m) => m.includes("unexpected stateSize texture 'global_rogue_node_1'")))
    assert.ok(res.problems.some((m) => m.includes("unexpected stateSize texture 'global_unscoped_leak'")))
    assert.ok(res.problems.some((m) => m.includes("unexpected stateSize texture 'height_only_leak'")))
    assert.ok(!res.problems.some((m) => m.includes('fixed_lut')))
})

test('audit rejects inheritsStateSize=true on emitter and wrong emitter/downstream stateSize uniforms', () => {
    const graph = compileGraph('search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)')
    const [emitNode] = emitterNodeIds(graph.passes)
    const scopedParam = `stateSize_${emitNode}`
    const { passes, textures } = cloneGraphData(graph)
    const backendTextures = buildBackendTextures(graph, { [scopedParam]: 64 })

    const emitPass = passes.find((p) => p.effectFunc === 'pointsEmit')
    const lifePasses = passes.filter((p) => p.effectFunc === 'life')
    emitPass.inheritsStateSize = true
    emitPass.uniforms.stateSize = 256
    emitPass.uniforms[scopedParam] = 128
    lifePasses[0].uniforms.stateSize = 256
    lifePasses[1].uniforms[scopedParam] = 256

    const res = auditInheritedParticleStateSize({
        passes,
        textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
    })

    assert.equal(res.ok, false)
    assert.ok(res.problems.some((m) => m.includes(emitPass.id) && m.includes('must not set inheritsStateSize=true')))
    assert.ok(res.problems.some((m) => m.includes(emitPass.id) && m.includes('uniforms.stateSize=256')))
    assert.ok(res.problems.some((m) => m.includes(emitPass.id) && m.includes(`uniforms.${scopedParam}=128`)))
    assert.ok(res.problems.some((m) => m.includes(lifePasses[0].id) && m.includes('uniforms.stateSize=256')))
    assert.ok(res.problems.some((m) => m.includes(lifePasses[1].id) && m.includes(`uniforms.${scopedParam}=256`)))
})

test('audit rejects unscoped or cross-emitter width.param/height.param and ambiguous global texture bindings', () => {
    const graph = compileGraph('search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)')
    const [emitNode] = emitterNodeIds(graph.passes)
    const scopedParam = `stateSize_${emitNode}`
    const { passes, textures } = cloneGraphData(graph)
    const backendTextures = buildBackendTextures(graph, { [scopedParam]: 64 })

    textures.get(`global_xyz_${emitNode}`).width.param = 'stateSize'
    textures.get(`global_vel_${emitNode}`).height.param = 'stateSize_node_99'

    // Ambiguous binding on life step: two matching global_life_data_* keys bound and present in graph.textures
    const lifeAgent = passes.find((p) => p.effectFunc === 'life' && p.outputs?.outData)
    textures.set('global_life_data_dup', { width: { param: scopedParam }, height: { param: scopedParam } })
    lifeAgent.inputs.extraDataTex = 'global_life_data_dup'

    const res = auditInheritedParticleStateSize({
        passes,
        textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
    })

    assert.equal(res.ok, false)
    assert.ok(res.problems.some((m) => m.includes(`global_xyz_${emitNode}`) && m.includes('width.param="stateSize"')))
    assert.ok(res.problems.some((m) => m.includes(`global_vel_${emitNode}`) && m.includes('height.param="stateSize_node_99"')))
    assert.ok(res.problems.some((m) => m.includes('texture global_life_data: ambiguous graph keys')))
})

test('audit rejects wrong or missing GPU allocation dimensions (square and asymmetric)', () => {
    const graph = compileGraph('search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)')
    const [emitNode] = emitterNodeIds(graph.passes)
    const backendTextures = buildBackendTextures(graph, { [`stateSize_${emitNode}`]: 64 })

    const lifeDataKey = [...graph.textures.keys()].find((k) => k.startsWith('global_life_data'))
    backendTextures.set(`global_xyz_${emitNode}`, { width: 256, height: 256 })
    backendTextures.set(`global_vel_${emitNode}`, { width: 64, height: 256 })
    backendTextures.set(`global_rgba_${emitNode}`, { width: 256, height: 64 })
    backendTextures.delete(lifeDataKey)

    const res = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: graph.textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
    })

    assert.equal(res.ok, false)
    assert.ok(res.problems.some((m) => m.includes(`global_xyz_${emitNode}`) && m.includes('256x256, expected 64x64')))
    assert.ok(res.problems.some((m) => m.includes(`global_vel_${emitNode}`) && m.includes('64x256, expected 64x64')))
    assert.ok(res.problems.some((m) => m.includes(`global_rgba_${emitNode}`) && m.includes('256x64, expected 64x64')))
    assert.ok(res.problems.some((m) => m.includes(lifeDataKey) && m.includes('missing GPU backend allocation')))
})

test('audit resolves ping-pong GPU textures through frameReadTextures and surfaces (Map and plain-object inputs)', () => {
    const dsl = 'search synth, points, render\nshaders 1\n\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)'
    const graph = withLegacyEdition(legacy1xEdition, () => compileGraph(dsl))
    const [emitNode] = emitterNodeIds(graph.passes)

    const backendTextures = new Map([
        ['xyz_ping', { width: 64, height: 64 }],
        ['vel_read', { width: 64, height: 64 }],
        [`global_rgba_${emitNode}`, { width: 64, height: 64 }],
        ['life_data_ping', { width: 64, height: 64 }],
    ])
    const frameReadTextures = new Map([
        [`xyz_${emitNode}`, 'xyz_ping'],
        [`life_data_${emitNode}`, 'life_data_ping'],
    ])
    const surfaces = new Map([
        [`vel_${emitNode}`, { read: 'vel_read', write: 'vel_write' }],
    ])

    const okMap = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: graph.textures,
        backendTextures,
        surfaces,
        frameReadTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs1x,
    })
    assert.equal(okMap.ok, true, okMap.problems.join('; '))
    assert.equal(okMap.auditedTextures, 4)

    // Plain-object representation passes identically
    const okPlain = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: Object.fromEntries(graph.textures.entries()),
        backendTextures: Object.fromEntries(backendTextures.entries()),
        surfaces: Object.fromEntries(surfaces.entries()),
        frameReadTextures: Object.fromEntries(frameReadTextures.entries()),
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: Object.fromEntries(defs1x.entries()),
    })
    assert.equal(okPlain.ok, true, okPlain.problems.join('; '))

    // Wrong dimensions behind ping-pong surface or frameReadTextures fail closed
    backendTextures.set('xyz_ping', { width: 256, height: 256 })
    backendTextures.set('vel_read', { width: 128, height: 128 })
    const badPingPong = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: graph.textures,
        backendTextures,
        surfaces,
        frameReadTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs1x,
    })
    assert.equal(badPingPong.ok, false)
    assert.ok(badPingPong.problems.some((m) => m.includes(`global_xyz_${emitNode}`) && m.includes('256x256, expected 64x64')))
    assert.ok(badPingPong.problems.some((m) => m.includes(`global_vel_${emitNode}`) && m.includes('128x128, expected 64x64')))
})

test('audit fails closed on missing activeDefs, orphan leading downstream pass, missing downstream passes, and empty inputs', () => {
    assert.equal(auditInheritedParticleStateSize({ passes: [], textures: new Map(), expectedEmitters: [{ stateSize: 64 }], activeDefs: defs2x }).ok, false)

    const graph = compileGraph('search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)')
    const [emitNode] = emitterNodeIds(graph.passes)
    const backendTextures = buildBackendTextures(graph, { [`stateSize_${emitNode}`]: 64 })

    assert.equal(auditInheritedParticleStateSize({ passes: graph.passes, textures: graph.textures, backendTextures, expectedEmitters: [], activeDefs: defs2x }).ok, false)

    // Missing active-edition definition for life
    const partialDefs = new Map([...defs2x.entries()].filter(([k]) => k !== 'points/life'))
    const missingDef = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: graph.textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: partialDefs,
    })
    assert.equal(missingDef.ok, false)
    assert.ok(missingDef.problems.some((m) => m.includes('active edition definition missing for') && m.includes('life')))

    // Downstream particle pass before any pointsEmit
    const { passes: orphanPasses, textures: orphanTextures } = cloneGraphData(graph)
    orphanPasses.unshift({
        id: 'orphan_life_pass_0',
        nodeId: 'node_orphan',
        effectKey: 'points.life',
        effectFunc: 'life',
        inheritsStateSize: true,
        uniforms: { stateSize: 64 },
    })
    const orphanRes = auditInheritedParticleStateSize({
        passes: orphanPasses,
        textures: orphanTextures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
    })
    assert.equal(orphanRes.ok, false)
    assert.ok(orphanRes.problems.some((m) => m.includes('orphan_life_pass_0') && m.includes('appears before any pointsEmit')))

    // Emitter with zero downstream particle passes
    const emitOnly = graph.passes.filter((p) => p.effectFunc === 'pointsEmit')
    const emitOnlyRes = auditInheritedParticleStateSize({
        passes: emitOnly,
        textures: graph.textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: defs2x,
    })
    assert.equal(emitOnlyRes.ok, false)
    assert.ok(emitOnlyRes.problems.some((m) => m.includes('expected at least one downstream particle pass')))
})

test('audit rejects multi-emitter count mismatch and cross-emitter contamination', () => {
    const dsl = [
        'search synth, points, render',
        'noise(seed: 1).pointsEmit(stateSize: x128).life().pointsRender().write(o1)',
        'noise(seed: 2).pointsEmit(stateSize: x512).flow().pointsBillboardRender().write(o0)',
        'render(o0)',
    ].join('\n')
    const graph = compileGraph(dsl)
    const [emitA, emitB] = emitterNodeIds(graph.passes)
    const backendTextures = buildBackendTextures(graph, {
        [`stateSize_${emitA}`]: 128,
        [`stateSize_${emitB}`]: 512,
    })

    // Emitter count mismatch
    const wrongCount = auditInheritedParticleStateSize({
        passes: graph.passes,
        textures: graph.textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 128 }],
        activeDefs: defs2x,
    })
    assert.equal(wrongCount.ok, false)
    assert.ok(wrongCount.problems.some((m) => m.includes('emitter count mismatch')))

    // Cross-emitter contamination: emitter B's flow pass and depthOrderA read emitter A's scope/size
    const { passes, textures } = cloneGraphData(graph)
    const flowPass = passes.find((p) => p.effectFunc === 'flow')
    flowPass.uniforms.stateSize = 128
    flowPass.uniforms[`stateSize_${emitB}`] = 128

    const depthAKey = [...textures.keys()].find((k) => k.endsWith('_depthOrderA'))
    textures.get(depthAKey).width.param = `stateSize_${emitA}`
    backendTextures.set(`global_xyz_${emitB}`, { width: 128, height: 128 })

    const contam = auditInheritedParticleStateSize({
        passes,
        textures,
        backendTextures,
        expectedEmitters: [{ stateSize: 128 }, { stateSize: 512 }],
        activeDefs: defs2x,
    })
    assert.equal(contam.ok, false)
    assert.ok(contam.problems.some((m) => m.includes(flowPass.id) && m.includes('uniforms.stateSize=128, expected 512')))
    assert.ok(contam.problems.some((m) => m.includes(flowPass.id) && m.includes(`uniforms.stateSize_${emitB}=128, expected 512`)))
    assert.ok(contam.problems.some((m) => m.includes(depthAKey) && m.includes(`width.param="stateSize_${emitA}", expected 'stateSize_${emitB}'`)))
    assert.ok(contam.problems.some((m) => m.includes(`global_xyz_${emitB}`) && m.includes('128x128, expected 512x512')))
})

// ---------------------------------------------------------------------------
// 3. Isolated 1.x reference rewrite & fail-closed AST validator tests
// ---------------------------------------------------------------------------

test('findParticleEmitterSegments skips _skip: true calls, parses xN/numeric/default sizes, from() calls, and multi-plan segments', () => {
    const dsl = [
        'search synth, points, render',
        'noise(seed: 1).pointsEmit(stateSize: x64, _skip: true).life().write(o1)',
        'noise(seed: 2).pointsEmit(stateSize: 128, _skip: false).life(_skip: true).from(points, attractor()).pointsRender().write(o2)',
        'noise(seed: 3).pointsEmit().buddhabrot(_skip: false).write(o0)',
        'render(o0)',
    ].join('\n')
    const segments = findParticleEmitterSegments(parse(lex(dsl)))
    assert.equal(segments.length, 2)
    assert.equal(segments[0].writtenValue, 128)
    assert.deepEqual(segments[0].downstreamCalls.map((c) => c.base), ['attractor', 'pointsRender'])
    assert.equal(segments[1].writtenValue, 256)
    assert.deepEqual(segments[1].downstreamCalls.map((c) => c.base), ['buddhabrot'])

    // Dotted effect names on synthetic AST call nodes resolve via their base name.
    const synthSegments = findParticleEmitterSegments({
        plans: [[
            { type: 'Call', name: 'render.pointsEmit', kwargs: { stateSize: { type: 'Ident', name: 'x64' } }, loc: { line: 1, col: 1 } },
            { type: 'Call', name: 'points.life', kwargs: {}, loc: { line: 1, col: 30 } },
        ]],
    })
    assert.equal(synthSegments.length, 1)
    assert.equal(synthSegments[0].writtenValue, 64)
    assert.deepEqual(synthSegments[0].downstreamCalls.map((c) => c.base), ['life'])
})

test('applyLegacy1xReferenceStateSize injects matching downstream stateSize on clobbering behaviors only and preserves emitters/non-clobbering calls', () => {
    // Empty kwargs, non-empty kwargs, trailing comma, and non-clobbering renderer
    const dsl = [
        'search synth, points, render',
        'noise(seed: 1).pointsEmit(stateSize: x64).life().flow(speed: 2).attractor(strength: 1,).flock().pointsRender().write(o0)',
        'render(o0)',
    ].join('\n')
    const res = applyLegacy1xReferenceStateSize(dsl)
    assert.equal(res.edits.length, 3)
    assert.deepEqual(res.edits.map((e) => [e.effect, e.stateSize]), [
        ['life', 64],
        ['flow', 64],
        ['attractor', 64],
    ])
    assert.ok(res.dsl.includes('.life(stateSize: 64)'))
    assert.ok(res.dsl.includes('.flow(speed: 2, stateSize: 64)'))
    assert.ok(res.dsl.includes('.attractor(strength: 1, stateSize: 64)'))
    assert.ok(res.dsl.includes('.flock().pointsRender()'))
    assert.deepEqual(validateLegacy1xReferenceStateSize(dsl, res.dsl), [])

    // buddhabrot default is 512: x256 clobbers -> injects 256; x512 matches -> no edit
    const bb256 = 'search synth, points, render\nnoise().pointsEmit(stateSize: x256).buddhabrot().pointsRender().write(o0)\nrender(o0)'
    const bb256Res = applyLegacy1xReferenceStateSize(bb256)
    assert.equal(bb256Res.edits.length, 1)
    assert.ok(bb256Res.dsl.includes('.buddhabrot(stateSize: 256)'))

    const bb512 = 'search synth, points, render\nnoise().pointsEmit(stateSize: x512).buddhabrot().pointsRender().write(o0)\nrender(o0)'
    const bb512Res = applyLegacy1xReferenceStateSize(bb512)
    assert.equal(bb512Res.edits.length, 0)
    assert.equal(bb512Res.dsl, bb512)

    // Already-explicit downstream stateSize is untouched
    const alreadyExplicit = 'search synth, points, render\nnoise().pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender().write(o0)\nrender(o0)'
    const explicitRes = applyLegacy1xReferenceStateSize(alreadyExplicit)
    assert.equal(explicitRes.edits.length, 0)
    assert.equal(explicitRes.dsl, alreadyExplicit)

    // Multi-emitter selective emitterLines edits only the named emitter line
    const multi = [
        'search synth, points, render',
        'noise(seed: 1).pointsEmit(stateSize: x128).life().pointsRender().write(o1)',
        'noise(seed: 2).pointsEmit(stateSize: x512).flow().pointsRender().write(o0)',
        'render(o0)',
    ].join('\n')
    const selective = applyLegacy1xReferenceStateSize(multi, { emitterLines: [2] })
    assert.equal(selective.edits.length, 1)
    assert.ok(selective.dsl.includes('.life(stateSize: 128)'))
    assert.ok(selective.dsl.includes('.flow().pointsRender()'))

    // Skipped (_skip: true) emitters and downstream calls are never rewritten
    const skippedEmitterDsl = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64, _skip: true).life().pointsRender().write(o0)\nrender(o0)'
    const skippedEmitterRes = applyLegacy1xReferenceStateSize(skippedEmitterDsl)
    assert.equal(skippedEmitterRes.edits.length, 0)
    assert.equal(skippedEmitterRes.dsl, skippedEmitterDsl)

    const mixedSkipDsl = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x128).life(_skip: true).attractor().pointsRender().write(o0)\nrender(o0)'
    const mixedSkipRes = applyLegacy1xReferenceStateSize(mixedSkipDsl)
    assert.equal(mixedSkipRes.edits.length, 1)
    assert.deepEqual([mixedSkipRes.edits[0].effect, mixedSkipRes.edits[0].stateSize], ['attractor', 128])
    assert.ok(mixedSkipRes.dsl.includes('.life(_skip: true).attractor(stateSize: 128)'))
    assert.deepEqual(validateLegacy1xReferenceStateSize(mixedSkipDsl, mixedSkipRes.dsl), [])

    // from() call rewrite passes whole-AST equality check
    const fromDsl = 'search synth, render\nnoise(seed: 1).pointsEmit(stateSize: x64).from(points, life()).pointsRender().write(o0)\nrender(o0)'
    const fromRes = applyLegacy1xReferenceStateSize(fromDsl)
    assert.equal(fromRes.edits.length, 1)
    assert.ok(fromRes.dsl.includes('.from(points, life(stateSize: 64))'))
    assert.deepEqual(validateLegacy1xReferenceStateSize(fromDsl, fromRes.dsl), [])
})

test('applyLegacy1xReferenceStateSize rejects empty input, missing emitterLines, and non-clobbering emitterLines', () => {
    assert.throws(() => applyLegacy1xReferenceStateSize('   '), /non-empty DSL string/)

    const dsl = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)'
    assert.throws(() => applyLegacy1xReferenceStateSize(dsl, { emitterLines: [99] }), /Expected pointsEmit on line 99/)

    const nonClobberDefault = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x256).life().pointsRender().write(o0)\nrender(o0)'
    assert.throws(() => applyLegacy1xReferenceStateSize(nonClobberDefault, { emitterLines: [2] }), /no clobbering downstream 1\.x behavior/)

    const nonClobberEffect = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).flock().pointsRender().write(o0)\nrender(o0)'
    assert.throws(() => applyLegacy1xReferenceStateSize(nonClobberEffect, { emitterLines: [2] }), /no clobbering downstream 1\.x behavior/)
})

test('validateLegacy1xReferenceStateSize fails closed on every unauthorized rewrite', () => {
    const orig = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)'

    // 1. Wrong downstream stateSize value
    const wrongVal = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 256).pointsRender().write(o0)\nrender(o0)',
    )
    assert.ok(wrongVal.some((m) => m.includes('does not match emitter stateSize=64')), wrongVal.join('; '))

    // 2. pointsEmit x256 normalization / emitter edit
    const normEmitter = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x256).life(stateSize: 256).pointsRender().write(o0)\nrender(o0)',
    )
    assert.ok(normEmitter.some((m) => m.includes('pointsEmit arguments must not be modified')), normEmitter.join('; '))

    // 3. Adding stateSize to a non-clobbering effect
    const nonClobber = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender(stateSize: 64).write(o0)\nrender(o0)',
    )
    assert.ok(nonClobber.some((m) => m.includes('added stateSize on non-clobbering effect')), nonClobber.join('; '))

    // 4. Adding stateSize outside a pointsEmit segment (no emitter or _skip: true emitter)
    const noEmitterOrig = 'search synth, points, render\nnoise(seed: 1).life().write(o0)\nrender(o0)'
    const noEmitterCand = 'search synth, points, render\nnoise(seed: 1).life(stateSize: 64).write(o0)\nrender(o0)'
    assert.ok(validateLegacy1xReferenceStateSize(noEmitterOrig, noEmitterCand).some((m) => m.includes('outside a pointsEmit segment')))

    const skippedEmitterOrig = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64, _skip: true).life().write(o0)\nrender(o0)'
    const skippedEmitterCand = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64, _skip: true).life(stateSize: 64).write(o0)\nrender(o0)'
    assert.ok(validateLegacy1xReferenceStateSize(skippedEmitterOrig, skippedEmitterCand).some((m) => m.includes('outside a pointsEmit segment')))

    // 4b. Adding stateSize onto a skipped (_skip: true) downstream call inside an active segment
    const skippedDownOrig = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x128).life(_skip: true).attractor().write(o0)\nrender(o0)'
    const skippedDownCand = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x128).life(_skip: true, stateSize: 128).attractor(stateSize: 128).write(o0)\nrender(o0)'
    assert.ok(validateLegacy1xReferenceStateSize(skippedDownOrig, skippedDownCand).some((m) => m.includes('cannot add stateSize to skipped (_skip: true) call')))

    // 5. Modifying an already-present stateSize kwarg
    const existingOrig = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender().write(o0)\nrender(o0)'
    const existingCand = 'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 128).pointsRender().write(o0)\nrender(o0)'
    assert.ok(validateLegacy1xReferenceStateSize(existingOrig, existingCand).some((m) => m.includes("argument 'stateSize' changed")))

    // 6. Modifying any non-stateSize kwarg
    const kwargEdit = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nnoise(seed: 2).pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender().write(o0)\nrender(o0)',
    )
    assert.ok(kwargEdit.some((m) => m.includes("non-stateSize argument 'seed' changed")), kwargEdit.join('; '))

    // 7. Modifying positional arguments
    const posOrig = 'search synth, points, render\nnoise(1).pointsEmit(stateSize: x64).life().pointsRender().write(o0)\nrender(o0)'
    const posCand = 'search synth, points, render\nnoise(2).pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender().write(o0)\nrender(o0)'
    assert.ok(validateLegacy1xReferenceStateSize(posOrig, posCand).some((m) => m.includes('positional arguments changed')))

    // 8. Effect rename, call count change, plan count change
    const renamed = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).flow(stateSize: 64).pointsRender().write(o0)\nrender(o0)',
    )
    assert.ok(renamed.some((m) => m.includes('effect changed')))

    const extraCall = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 64).flow().pointsRender().write(o0)\nrender(o0)',
    )
    assert.ok(extraCall.some((m) => m.includes('call count changed')))

    const extraPlan = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nnoise(seed: 1).write(o1)\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender().write(o0)\nrender(o0)',
    )
    assert.ok(extraPlan.some((m) => m.includes('plan count changed')))

    // 9. No-op candidate fails with requireChange=true and passes with requireChange=false
    assert.ok(validateLegacy1xReferenceStateSize(orig, orig).some((m) => m.includes('expected at least one matching downstream stateSize injection')))
    assert.deepEqual(validateLegacy1xReferenceStateSize(orig, orig, { requireChange: false }), [])

    // 10. Parse errors fail closed
    assert.ok(validateLegacy1xReferenceStateSize('noise(', orig).some((m) => m.includes('originalDsl failed to parse')))
    assert.ok(validateLegacy1xReferenceStateSize(orig, 'noise(').some((m) => m.includes('candidateRefDsl failed to parse')))

    // 11. Top-level AST directives, plan write targets, and whole-AST structural differences fail closed
    const addedShaders = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nshaders 1\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender().write(o0)\nrender(o0)',
    )
    assert.ok(addedShaders.some((m) => m.includes("top-level AST property 'shaders' changed")), addedShaders.join('; '))

    const changedSearch = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render, filter\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender().write(o0)\nrender(o0)',
    )
    assert.ok(changedSearch.some((m) => m.includes("top-level AST property 'namespace' changed")), changedSearch.join('; '))

    const changedRender = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender().write(o0)\nrender(o1)',
    )
    assert.ok(changedRender.some((m) => m.includes("top-level AST property 'render' changed")), changedRender.join('; '))

    const changedWrite = validateLegacy1xReferenceStateSize(
        orig,
        'search synth, points, render\nnoise(seed: 1).pointsEmit(stateSize: x64).life(stateSize: 64).pointsRender().write(o1)\nrender(o0)',
    )
    assert.ok(changedWrite.some((m) => m.includes("plan 0: property 'write' changed")), changedWrite.join('; '))

    // Whole-AST structural check catches a from() namespace swap even when call name & kwargs match
    const fromOrig = 'search synth, render\nnoise(seed: 1).pointsEmit(stateSize: x64).from(points, life()).pointsRender().write(o0)\nrender(o0)'
    const fromSwap = 'search synth, render\nnoise(seed: 1).pointsEmit(stateSize: x64).from(filter, life(stateSize: 64)).pointsRender().write(o0)\nrender(o0)'
    const fromProblems = validateLegacy1xReferenceStateSize(fromOrig, fromSwap)
    assert.ok(fromProblems.some((m) => m.includes('differs from originalDsl outside allowed matching downstream stateSize kwargs')), fromProblems.join('; '))
})

test('applyLegacy1xReferenceStateSize and auditInheritedParticleStateSize handle function-valued stateSize emitters', () => {
    const dsl = [
        'search synth, points, render',
        'noise(seed: 1).pointsEmit(stateSize: () => 128).physarum().pointsRender().write(o0)',
        'render(o0)',
    ].join('\n')
    const res = applyLegacy1xReferenceStateSize(dsl, { emitterLines: [2] })
    assert.equal(res.dsl, dsl)
    assert.deepEqual(res.edits, [])
    assert.deepEqual(res.emitters, [{ line: 2, stateSize: 256, isFunctionSource: true }])
    assert.deepEqual(validateLegacy1xReferenceStateSize(dsl, res.dsl, { requireChange: false }), [])

    const snapshot = {
        passes: [
            {
                id: 'node_1_pass_0',
                nodeId: 'node_1',
                stateId: 'node_1',
                effectKey: 'render/pointsEmit',
                effectFunc: 'pointsEmit',
                inheritsStateSize: false,
                uniforms: { stateSize: '__function__', stateSize_node_1: '__function__' },
                inputs: {},
                outputs: { xyz: 'global_xyz_node_1' },
            },
            {
                id: 'node_2_pass_0',
                nodeId: 'node_2',
                stateId: 'node_2',
                effectKey: 'points/physarum',
                effectFunc: 'physarum',
                inheritsStateSize: true,
                uniforms: { stateSize: '__function__', stateSize_node_1: '__function__' },
                inputs: { xyzTex: 'global_xyz_node_1' },
                outputs: { baseColor: 'global_physarum_base_color_node_1' },
            },
            {
                id: 'node_3_pass_0',
                nodeId: 'node_3',
                stateId: 'node_3',
                effectKey: 'render/pointsRender',
                effectFunc: 'pointsRender',
                inheritsStateSize: true,
                uniforms: { stateSize: '__function__', stateSize_node_1: '__function__' },
                inputs: { xyzTex: 'global_xyz_node_1' },
                outputs: {},
            },
        ],
        textures: {
            global_xyz_node_1: { width: { param: 'stateSize_node_1', default: 256 }, height: { param: 'stateSize_node_1', default: 256 } },
            global_physarum_base_color_node_1: { width: { param: 'stateSize_node_1', default: 256 }, height: { param: 'stateSize_node_1', default: 256 } },
        },
        backendTextures: {
            global_xyz_node_1: { width: 256, height: 256 },
            global_physarum_base_color_node_1: { width: 256, height: 256 },
        },
        surfaces: {},
        frameReadTextures: {},
        activeDefs: {
            'render/pointsEmit': { func: 'pointsEmit', textures: { global_xyz: { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 } } } },
            'points/physarum': { func: 'physarum', textures: { global_physarum_base_color: { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 } } } },
            'render/pointsRender': { func: 'pointsRender', textures: {} },
        },
        expectedEmitters: res.emitters,
        requireInheritsFlag: true,
    }
    const okAudit = auditInheritedParticleStateSize(snapshot)
    assert.equal(okAudit.ok, true, okAudit.problems.join('; '))

    // Numeric uniform or mismatched GPU texture dimension fails closed
    const badUniform = structuredClone(snapshot)
    badUniform.passes[0].uniforms.stateSize = 128
    assert.equal(auditInheritedParticleStateSize(badUniform).ok, false)

    const badTex = structuredClone(snapshot)
    badTex.backendTextures.global_xyz_node_1 = { width: 128, height: 128 }
    assert.equal(auditInheritedParticleStateSize(badTex).ok, false)
})
