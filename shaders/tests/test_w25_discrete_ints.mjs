import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
    CanvasRenderer,
    MIGRATION_REVISION,
    ProgramState,
    compile,
    migrate,
    registerOp,
    registerStarterOps,
    unparse,
} from '../src/index.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { DISCRETE_INT_LIMIT, coerceDiscreteInt } from '../src/lang/discrete-int.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { expand } from '../src/runtime/expander.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import solidEffect from '../effects/synth/solid/definition.js'
import perlinEffect from '../effects/synth/perlin/definition.js'
import noiseEffect from '../effects/synth/noise/definition.js'
import seamlessEffect from '../effects/filter/seamless/definition.js'
import tileEffect from '../effects/filter/tile/definition.js'
import tetraCosineEffect from '../effects/filter/tetraCosine/definition.js'
import lifeEffect from '../effects/points/life/definition.js'
import physarumEffect from '../effects/points/physarum/definition.js'
import pointsEmitEffect from '../effects/render/pointsEmit/definition.js'
import pointsRenderEffect from '../effects/render/pointsRender/definition.js'
import noise3dEffect from '../effects/synth3d/noise3d/definition.js'
import render3dEffect from '../effects/render/render3d/definition.js'
import reactionDiffusionEffect from '../effects/synth/reactionDiffusion/definition.js'
import {
    APPROVED_DISCRETE_INT_PARAMS,
    auditEffectDiscreteInts,
    checkW25DiscreteInts,
} from '../../scripts/check-w25-discrete-ints.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

async function registerCatalogFixtureEffects() {
    const renderer = new CanvasRenderer()
    for (const [id, Def] of [
        ['synth/solid', solidEffect],
        ['synth/perlin', perlinEffect],
        ['synth/noise', noiseEffect],
        ['filter/seamless', seamlessEffect],
        ['filter/tile', tileEffect],
        ['filter/tetraCosine', tetraCosineEffect],
        ['points/life', lifeEffect],
        ['points/physarum', physarumEffect],
        ['render/pointsEmit', pointsEmitEffect],
        ['render/pointsRender', pointsRenderEffect],
        ['synth3d/noise3d', noise3dEffect],
        ['render/render3d', render3dEffect],
        ['synth/reactionDiffusion', reactionDiffusionEffect],
    ]) {
        const instance = typeof Def === 'function' ? new Def() : Def
        const [namespace] = id.split('/')
        const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
        if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
        if (namespace === 'synth' || namespace === 'synth3d' || instance.starter === true) {
            registerStarterOps([`${namespace}.${instance.func}`, instance.func])
        }
        renderer.loadedEffects.set(id, instance)
    }

    // Synthetic op in the `user` namespace with signed range [-10, 10] to verify
    // negative half tie-breaking and canonical +0 directly through the validator.
    registerOp('user.signedInt', {
        name: 'signedInt',
        starter: false,
        args: [
            { name: 'val', type: 'int', default: 0, min: -10, max: 10, step: 1 },
        ],
    })
    return renderer
}

const renderer = await registerCatalogFixtureEffects()

function firstStepArgs(compiled, opName) {
    for (const plan of compiled.plans || []) {
        for (const step of plan.chain || []) {
            if (step.op === opName) return step.args
        }
    }
    throw new Error(`step ${opName} not found`)
}

test('coerceDiscreteInt enforces binary64 rounding, exact f32 integer bounds, clamping, and +0', () => {
    assert.deepEqual(coerceDiscreteInt(2.4, { min: 1, max: 10 }), { ok: true, rounded: 2, value: 2, outOfRange: false })
    assert.deepEqual(coerceDiscreteInt(2.5, { min: 1, max: 10 }), { ok: true, rounded: 3, value: 3, outOfRange: false })
    assert.deepEqual(coerceDiscreteInt(-2.5, { min: -10, max: 10 }), { ok: true, rounded: -2, value: -2, outOfRange: false })
    assert.deepEqual(coerceDiscreteInt(-1.5, { min: -10, max: 10 }), { ok: true, rounded: -1, value: -1, outOfRange: false })

    const negHalf = coerceDiscreteInt(-0.5, { min: -10, max: 10 })
    assert.equal(negHalf.ok, true)
    assert.equal(Object.is(negHalf.value, 0), true, '-0.5 must canonicalize to +0')
    assert.equal(Object.is(negHalf.rounded, 0), true)

    const negFrac = coerceDiscreteInt(-0.4, { min: 0, max: 1000 })
    assert.equal(negFrac.ok, true)
    assert.equal(Object.is(negFrac.value, 0), true, '-0.4 must canonicalize to +0')
    assert.equal(negFrac.outOfRange, false)

    // Rounded value inside range does not flag outOfRange.
    assert.deepEqual(coerceDiscreteInt(0.936, { min: 1, max: 10 }), { ok: true, rounded: 1, value: 1, outOfRange: false })
    // Rounded value outside range flags outOfRange and clamps.
    assert.deepEqual(coerceDiscreteInt(0.168, { min: 1, max: 10 }), { ok: true, rounded: 0, value: 1, outOfRange: true })

    // Largest exact f32 integer and values rounding into it pass (including -16777215.5 -> -16777215).
    assert.equal(coerceDiscreteInt(DISCRETE_INT_LIMIT - 1, { min: 0, max: 10 }).ok, true)
    assert.equal(coerceDiscreteInt(16777215.4, { min: 0, max: 10 }).ok, true)
    assert.deepEqual(coerceDiscreteInt(-16777215.5, { min: -16777215, max: 10 }), {
        ok: true,
        rounded: -16777215,
        value: -16777215,
        outOfRange: false,
    })

    // Values >= 2^24 or rounding to +-2^24 and non-finite inputs fail closed without clamping.
    for (const bad of [16777215.5, -16777215.6, DISCRETE_INT_LIMIT, -DISCRETE_INT_LIMIT, NaN, Infinity, -Infinity]) {
        const res = coerceDiscreteInt(bad, { min: -10, max: 10 })
        assert.equal(res.ok, false, `expected rejection for ${bad}`)
    }

    assert.equal(coerceDiscreteInt(-DISCRETE_INT_LIMIT, { min: -10 }, true).value, -10)
    assert.equal(coerceDiscreteInt(DISCRETE_INT_LIMIT, {}, true).ok, false)
    assert.equal(coerceDiscreteInt(Infinity, { max: 10 }, true).ok, false)

    // Null / non-object bounds normalize to {} without throwing TypeError.
    assert.deepEqual(coerceDiscreteInt(1, null), { ok: true, rounded: 1, value: 1, outOfRange: false })
    assert.deepEqual(coerceDiscreteInt(2.6, 'bad-bounds'), { ok: true, rounded: 3, value: 3, outOfRange: false })

    // Invalid fractional or out-of-precision bounds (>= 2^24) are never applied,
    // so value always stays an exact discrete integer strictly inside |n| < 2^24.
    assert.deepEqual(coerceDiscreteInt(10, { max: 5.5 }), { ok: true, rounded: 10, value: 10, outOfRange: false })
    assert.deepEqual(coerceDiscreteInt(0, { min: 2.5 }), { ok: true, rounded: 0, value: 0, outOfRange: false })
    assert.deepEqual(coerceDiscreteInt(0, { min: 1e20 }), { ok: true, rounded: 0, value: 0, outOfRange: false })
    assert.deepEqual(coerceDiscreteInt(0, { min: DISCRETE_INT_LIMIT }), { ok: true, rounded: 0, value: 0, outOfRange: false })
    assert.deepEqual(coerceDiscreteInt(0, { max: -DISCRETE_INT_LIMIT }), { ok: true, rounded: 0, value: 0, outOfRange: false })
    // Valid bound still applies when paired with an invalid bound on the opposite side.
    assert.deepEqual(coerceDiscreteInt(0, { min: 2, max: 5.5 }), { ok: true, rounded: 0, value: 2, outOfRange: true })
})

test('validator rounds literals and let variables, preserves _varRef, and rejects non-finite or >= 2^24 with error S016', () => {
    const rounded = compile('search synth, filter\nsolid().seamless(repeat: 2.5).tile(repeat: 3.4).write(o0)\nrender(o0)')
    assert.deepEqual(rounded.diagnostics, [])
    assert.equal(firstStepArgs(rounded, 'filter.seamless').repeat, 3)
    assert.equal(firstStepArgs(rounded, 'filter.tile').repeat, 3)

    const signed = compile('search synth, user\nsolid().signedInt(val: -2.5).write(o0)\nrender(o0)')
    assert.deepEqual(signed.diagnostics, [])
    assert.equal(firstStepArgs(signed, 'user.signedInt').val, -2)

    const negZero = compile('search synth, user\nsolid().signedInt(val: -0.4).write(o0)\nrender(o0)')
    assert.deepEqual(negZero.diagnostics, [])
    assert.equal(Object.is(firstStepArgs(negZero, 'user.signedInt').val, 0), true)

    // let variable keeps _varRef for unparse while delivering rounded integer value.
    const withLet = compile('search synth, filter\nlet r = 2.6\nsolid().seamless(repeat: r).write(o0)\nrender(o0)')
    assert.deepEqual(withLet.diagnostics, [])
    const letArg = firstStepArgs(withLet, 'filter.seamless').repeat
    assert.deepEqual(letArg, { _varRef: 'r', value: 3 })
    assert.match(unparse(withLet), /repeat:\s*r/)

    // Rounded in-range value produces no S002; rounded out-of-range value produces S002 warning.
    const inRange = compile('search synth, filter\nsolid().seamless(repeat: 0.6).write(o0)\nrender(o0)')
    assert.deepEqual(inRange.diagnostics, [])
    assert.equal(firstStepArgs(inRange, 'filter.seamless').repeat, 1)

    const outOfRange = compile('search synth, filter\nsolid().seamless(repeat: 0.4).write(o0)\nrender(o0)')
    assert.equal(outOfRange.diagnostics.length, 1)
    assert.equal(outOfRange.diagnostics[0].code, 'S002')
    assert.equal(outOfRange.diagnostics[0].severity, 'warning')
    assert.equal(firstStepArgs(outOfRange, 'filter.seamless').repeat, 1)

    // Non-finite and |round(x)| >= 2^24 produce error-severity S016 with source location and no S002.
    for (const expr of ['16777215.5', '16777216', '-16777216', '1 / 0', '0 / 0']) {
        const res = compile(`search synth, filter\nsolid().seamless(repeat: ${expr}).write(o0)\nrender(o0)`)
        const s016 = res.diagnostics.filter((d) => d.code === 'S016')
        const s002 = res.diagnostics.filter((d) => d.code === 'S002')
        assert.equal(s016.length, 1, `expected S016 for ${expr}, got ${JSON.stringify(res.diagnostics)}`)
        assert.equal(s016[0].severity, 'error', `S016 must be error severity for ${expr}`)
        assert.equal(s016[0].location.line, 2, `S016 must carry source line for ${expr}`)
        assert.equal(s002.length, 0, `must not silently clamp with S002 for ${expr}`)
    }
})

test('validator handles all 12 random cases (RR1-RR4, RP1-RP2, RA1-RA6) and preserves unparse source', () => {
    // RR1: rand(1, 5) on filter/seamless.repeat
    const rr1 = compile('search synth, filter\nseed 7\nsolid().seamless(repeat: rand(1, 5)).write(o0)\nrender(o0)')
    assert.deepEqual(rr1.diagnostics, [])
    const rr1Val = firstStepArgs(rr1, 'filter.seamless').repeat
    assert.equal(Number.isInteger(rr1Val), true)
    assert.ok(rr1Val >= 1 && rr1Val <= 5)
    assert.match(unparse(rr1), /repeat:\s*rand\(1,\s*5\)/)

    // RR2: rand(0, 1000) on points/life.matrixSeed
    const rr2 = compile('search synth, points, render\nseed 7\nsolid().life(matrixSeed: rand(0, 1000)).pointsRender().write(o0)\nrender(o0)')
    assert.deepEqual(rr2.diagnostics, [])
    const rr2Val = firstStepArgs(rr2, 'points.life').matrixSeed
    assert.equal(Number.isInteger(rr2Val), true)
    assert.ok(rr2Val >= 0 && rr2Val <= 1000)
    assert.match(unparse(rr2), /matrixSeed:\s*rand\(0,\s*1000\)/)

    // RR3: rand(0.5, 1.0) draws in [0.5, 1.0) -> rounds to 1 (in [1, 10]) -> NO S002
    const rr3 = compile('search synth, filter\nseed 7\nsolid().seamless(repeat: rand(0.5, 1.0)).write(o0)\nrender(o0)')
    assert.deepEqual(rr3.diagnostics, [])
    assert.equal(firstStepArgs(rr3, 'filter.seamless').repeat, 1)

    // RR4: rand(0, 0.4) draws in [0, 0.4) -> rounds to 0 -> clamped to 1 WITH S002 warning
    const rr4 = compile('search synth, filter\nseed 7\nsolid().seamless(repeat: rand(0, 0.4)).write(o0)\nrender(o0)')
    assert.equal(rr4.diagnostics.length, 1)
    assert.equal(rr4.diagnostics[0].code, 'S002')
    assert.equal(rr4.diagnostics[0].severity, 'warning')
    assert.equal(firstStepArgs(rr4, 'filter.seamless').repeat, 1)

    // RP1: pick(1.2, 2.6, 3.5) rounds drawn float choice
    const rp1 = compile('search synth, filter\nseed 7\nsolid().seamless(repeat: pick(1.2, 2.6, 3.5)).write(o0)\nrender(o0)')
    assert.deepEqual(rp1.diagnostics, [])
    assert.ok([1, 3, 4].includes(firstStepArgs(rp1, 'filter.seamless').repeat))
    assert.match(unparse(rp1), /repeat:\s*pick\(1\.2,\s*2\.6,\s*3\.5\)/)

    // RP2: pick(-2.5, -1.5, -0.5) on signed int parameter rounds ties toward +Infinity and canonicalizes -0 to +0
    const seenSigned = new Set()
    for (let seed = 1; seed <= 25; seed++) {
        const rp2 = compile(`search synth, user\nseed ${seed}\nsolid().signedInt(val: pick(-2.5, -1.5, -0.5)).write(o0)\nrender(o0)`)
        assert.deepEqual(rp2.diagnostics, [])
        const v = firstStepArgs(rp2, 'user.signedInt').val
        assert.equal(Number.isInteger(v), true)
        if (v === 0) assert.equal(Object.is(v, 0), true, '-0.5 must canonicalize to +0')
        seenSigned.add(v)
    }
    assert.deepEqual([...seenSigned].sort((a, b) => a - b), [-2, -1, 0])

    // RA1-RA4: random arithmetic expressions round to whole numbers and keep authored expression
    for (const [label, expr] of [
        ['RA1', 'rand(1, 5) + 0.5'],
        ['RA2', 'rand(1, 5) * 0.5'],
        ['RA3', 'rand(1, 5) - 2.5'],
        ['RA4', 'rand(1, 5) / 2'],
    ]) {
        const res = compile(`search synth, user\nseed 7\nsolid().signedInt(val: ${expr}).write(o0)\nrender(o0)`)
        assert.deepEqual(res.diagnostics, [], `${label}: unexpected diagnostics`)
        const v = firstStepArgs(res, 'user.signedInt').val
        assert.equal(Number.isInteger(v), true, `${label}: expected integer, got ${v}`)
        if (v === 0) assert.equal(Object.is(v, 0), true)
    }

    // RA5: division by zero produces Infinity -> rejected with S016
    const ra5 = compile('search synth, filter\nseed 7\nsolid().seamless(repeat: rand(1, 5) / 0).write(o0)\nrender(o0)')
    assert.equal(ra5.diagnostics.some((d) => d.code === 'S016' && d.severity === 'error'), true)
    assert.equal(ra5.diagnostics.some((d) => d.code === 'S002'), false)

    // RA6: overflow >= 2^24 (including rounding up to 2^24) -> rejected with S016
    for (const expr of ['rand(1, 2) * 16777216', '16777215 + rand(0.5, 0.9)']) {
        const ra6 = compile(`search synth, filter\nseed 7\nsolid().seamless(repeat: ${expr}).write(o0)\nrender(o0)`)
        assert.equal(ra6.diagnostics.some((d) => d.code === 'S016' && d.severity === 'error'), true, `expected S016 for ${expr}`)
        assert.equal(ra6.diagnostics.some((d) => d.code === 'S002'), false, `must not emit S002 for ${expr}`)
    }
})

test('ProgramState reseed across seeds 7, 8, 9 keeps authored rand() and produces integers; setValue rounds floats', () => {
    const dsl = 'search synth, filter\nseed 7\nsolid().seamless(repeat: rand(1, 10)).write(o0)\nrender(o0)'
    const host = { currentDsl: dsl, pipeline: null, enums: {} }
    const state = new ProgramState({ renderer: host })
    state.fromDsl(dsl)
    const stepKey = state.getStepKeys().find((k) => state.getEffectDef(k)?.func === 'seamless')
    assert.ok(stepKey)

    const observed = []
    for (const seed of [7, 8, 9]) {
        const nextDsl = state.setSeed(seed)
        const val = state.getValue(stepKey, 'repeat')
        assert.equal(Number.isInteger(val), true, `seed ${seed}: expected integer, got ${val}`)
        assert.ok(val >= 1 && val <= 10, `seed ${seed}: expected in [1, 10], got ${val}`)
        observed.push(val)
        assert.match(nextDsl, /repeat:\s*rand\(1,\s*10\)/)
    }
    assert.equal(new Set(observed).size > 1, true, `expected varied integer draws across seeds 7, 8, 9, got ${observed}`)

    // setValue rounds instead of truncating via parseInt.
    state.setValue(stepKey, 'repeat', 2.7)
    assert.equal(state.getValue(stepKey, 'repeat'), 3)
    state.setValue(stepKey, 'repeat', '4.6')
    assert.equal(state.getValue(stepKey, 'repeat'), 5)
})

test('expander uniformSpecs and pipeline resolveUniformValue round osc(), midi(), and audio() on int params', () => {
    const compiled = compile(
        'search synth, filter\n' +
        'solid().seamless(repeat: osc(type: sine, min: 0, max: 1)).tile(repeat: midi(channel: 1, min: 0, max: 1)).write(o0)\n' +
        'render(o0)'
    )
    assert.deepEqual(compiled.diagnostics, [])
    const graph = expand(compiled)
    const seamlessPass = graph.passes.find((p) => p.effectFunc === 'seamless' || p.effectKey === 'seamless')
    const tilePass = graph.passes.find((p) => p.effectFunc === 'tile' || p.effectKey === 'tile')
    assert.deepEqual(seamlessPass.uniformSpecs.repeat, { type: 'int', min: 1, max: 10 })
    assert.deepEqual(tilePass.uniformSpecs.repeat, { type: 'int', min: 1, max: 10 })

    const pipeline = Object.create(Pipeline.prototype)
    pipeline.externalState = {
        midi: {
            getChannel: () => ({ key: 60, velocity: 90, gate: 1, time: 0, cc: { 1: 47 } }),
        },
        audio: { low: 0.64, mid: 0.32, high: 0.15, vol: 0.5 },
    }
    for (const t of [0, 0.13, 0.25, 0.41, 0.73, 0.99]) {
        const oscVal = pipeline.resolveUniformValue(seamlessPass.uniforms.repeat, t, seamlessPass.uniformSpecs.repeat)
        assert.equal(Number.isInteger(oscVal), true)
        assert.ok(oscVal >= 1 && oscVal <= 10)
    }
    const midiVal = pipeline.resolveUniformValue(tilePass.uniforms.repeat, 0, tilePass.uniformSpecs.repeat)
    assert.equal(Number.isInteger(midiVal), true)
    assert.ok(midiVal >= 1 && midiVal <= 10)

    const audioCompiled = compile(
        'search synth, points, render\n' +
        'solid().life(matrixSeed: audio(band: low, min: 0, max: 1)).pointsRender().write(o0)\n' +
        'render(o0)'
    )
    assert.deepEqual(audioCompiled.diagnostics, [])
    const audioGraph = expand(audioCompiled)
    const lifePass = audioGraph.passes.find((p) => (p.effectFunc === 'life' || p.effectKey === 'life') && p.uniformSpecs?.matrixSeed)
    assert.deepEqual(lifePass.uniformSpecs.matrixSeed, { type: 'int', min: 0, max: 1000 })
    const audioVal = pipeline.resolveUniformValue(lifePass.uniforms.matrixSeed, 0, lifePass.uniformSpecs.matrixSeed)
    assert.equal(Number.isInteger(audioVal), true)
    assert.ok(audioVal >= 0 && audioVal <= 1000)
})

for (const [expression, first, next] of [
    ['frame', 3, 10],
    ['() => frame + 0.5', 4, 10],
    ['seed', 5, 5],
    ['() => seed + 1', 6, 6],
]) {
    test(`stored integer ${expression} resolves with the authored state`, () => {
        const dsl = `search synth, filter\nseed 5\nsolid().seamless(repeat: ${expression}).write(o0)\nrender(o0)`
        const compiled = compile(dsl)
        assert.deepEqual(compiled.diagnostics, [])
        const graph = expand(compiled)
        const pipeline = new Pipeline(graph, null)
        pipeline.globalUniforms.frame = 3
        const pass = graph.passes.find(pass => pass.effectFunc === 'seamless')
        const authored = pass.uniforms.repeat

        const host = new CanvasRenderer()
        host._currentDsl = dsl
        host._pipeline = pipeline
        const state = new ProgramState({ renderer: host })
        state.fromDsl(dsl)
        host.applyStepParameterValues(state.getAllStepValues())

        assert.equal(pipeline.resolvePassUniforms(pass, 0).uniforms.repeat, first)
        pipeline.globalUniforms.frame = DISCRETE_INT_LIMIT
        assert.equal(pipeline.resolvePassUniforms(pass, 0).uniforms.repeat, next)
        assert.equal(pass.uniforms.repeat, authored)
        assert.throws(() => host.applyStepParameterValues({
            [`step_${pass.stepIndex}`]: { repeat: DISCRETE_INT_LIMIT },
        }), RangeError)
    })
}

test('an authored allocation dimension remains scoped to the particle textures', () => {
    const dsl = fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/camera/framing-corpus/98aa54a00f8e7aba.dsl'), 'utf8')
    const compiled = compile(dsl)
    assert.deepEqual(compiled.diagnostics, [])
    const graph = expand(compiled)
    const pipeline = new Pipeline(graph, null)
    const emitter = graph.passes.find(pass => pass.effectFunc === 'pointsEmit')
    const consumers = graph.passes.filter(pass => pass.inheritsStateSize && pass.effectFunc === 'pointsRender')
    const authored = emitter.uniforms.stateSize
    assert.equal(authored._ast.src, '128')
    assert.ok(consumers.length > 0)

    for (const pass of [emitter, ...consumers]) {
        assert.equal(pipeline.resolvePassUniforms(pass, 0).uniforms.stateSize, authored, pass.program)
    }

    // Once createSurfaces() runs, the function evaluates a single time at
    // allocation and every pass (emitter + inheriting consumers) shares that
    // integer without re-evaluating on later frames.
    let callCount = 0
    const origFn = authored.fn
    authored.fn = (globals) => {
        callCount++
        return origFn(globals)
    }
    const stubBackend = {
        textures: new Map(),
        capabilities: {},
        createTexture(id, spec) { this.textures.set(id, { ...spec }) },
        destroyTexture(id) { this.textures.delete(id) },
    }
    pipeline.backend = stubBackend
    pipeline.width = 256
    pipeline.height = 256
    pipeline.createSurfaces()
    pipeline.recreateTextures(pipeline.collectDefaultUniforms())
    assert.equal(callCount, 1, 'allocation-time sizing function must evaluate exactly once')
    for (const pass of [emitter, ...consumers]) {
        assert.equal(pipeline.resolvePassUniforms(pass, 0).uniforms.stateSize, 128, pass.program)
    }
    pipeline.globalUniforms.frame = 999
    for (const pass of [emitter, ...consumers]) {
        assert.equal(pipeline.resolvePassUniforms(pass, 0.5).uniforms.stateSize, 128, pass.program)
    }
    assert.equal(callCount, 1, 'subsequent frames must not re-evaluate allocation-time sizing function')
})

test('function-valued volumeSize and scopedParams zoom evaluate once at allocation, honor device clamps and shaders 1, and reject non-finite values', () => {
    const makeStub = (capabilities = {}) => ({
        textures: new Map(),
        capabilities,
        createTexture(id, spec) { this.textures.set(id, { ...spec }) },
        destroyTexture(id) { this.textures.delete(id) },
    })

    // volumeSize: () => 16 evaluates once, sizes atlas 16x256, and propagates to inheriting render3d
    {
        const graph = compileGraph('search synth3d, render\nnoise3d(volumeSize: () => 16).render3d().write(o0)\nrender(o0)')
        const producer = graph.passes.find(p => p.effectFunc === 'noise3d')
        const consumer = graph.passes.find(p => p.effectFunc === 'render3d')
        let calls = 0
        const origFn = producer.uniforms.volumeSize.fn
        producer.uniforms.volumeSize.fn = (g) => { calls++; return origFn(g) }
        const pipeline = new Pipeline(graph, makeStub())
        pipeline.width = 128
        pipeline.height = 128
        pipeline.createSurfaces()
        pipeline.recreateTextures(pipeline.collectDefaultUniforms())
        const vol = [...pipeline.backend.textures.entries()].find(([k]) => k.endsWith('volumeCache'))
        assert.deepEqual([vol[1].width, vol[1].height], [16, 256])
        assert.equal(calls, 1)
        assert.equal(pipeline.resolvePassUniforms(producer, 0).uniforms.volumeSize, 16)
        assert.equal(pipeline.resolvePassUniforms(consumer, 0).uniforms.volumeSize, 16)
    }

    // volumeSize: () => 128 under maxTextureSize 4096 clamps once to 64 across producer and consumer
    {
        const graph = compileGraph('search synth3d, render\nnoise3d(volumeSize: () => 128).render3d().write(o0)\nrender(o0)')
        const pipeline = new Pipeline(graph, makeStub({ maxTextureSize: 4096 }))
        pipeline.width = 128
        pipeline.height = 128
        pipeline.createSurfaces()
        pipeline.recreateTextures(pipeline.collectDefaultUniforms())
        const vol = [...pipeline.backend.textures.entries()].find(([k]) => k.endsWith('volumeCache'))
        assert.deepEqual([vol[1].width, vol[1].height], [64, 4096])
        for (const p of graph.passes.filter(p => p.effectFunc === 'noise3d' || p.effectFunc === 'render3d')) {
            assert.equal(pipeline.resolvePassUniforms(p, 0).uniforms.volumeSize, 64)
        }
    }

    // scopedParams zoom: () => 4 evaluates once across multi-pass reactionDiffusion
    {
        const graph = compileGraph('search synth\nreactionDiffusion(zoom: () => 4).write(o0)\nrender(o0)')
        const rdPasses = graph.passes.filter(p => p.effectFunc === 'reactionDiffusion')
        assert.ok(rdPasses.length >= 2)
        let calls = 0
        const origFn = rdPasses[0].uniforms.zoom.fn
        rdPasses[0].uniforms.zoom.fn = (g) => { calls++; return origFn(g) }
        const pipeline = new Pipeline(graph, makeStub())
        pipeline.width = 128
        pipeline.height = 128
        pipeline.createSurfaces()
        pipeline.recreateTextures(pipeline.collectDefaultUniforms())
        const rdTex = [...pipeline.backend.textures.entries()].find(([k]) => /rd_state.*_read$/.test(k))
        assert.deepEqual([rdTex[1].width, rdTex[1].height], [32, 32])
        assert.equal(calls, 1)
        for (const p of rdPasses) {
            assert.equal(pipeline.resolvePassUniforms(p, 0).uniforms.zoom, 4)
        }
    }

    // shaders 1 keeps legacy behavior without evaluating function-valued stateSize
    {
        const graph = compileGraph('search synth, render\nshaders 1\nnoise().pointsEmit(stateSize: () => 128).write(o0)\nrender(o0)')
        const pipeline = new Pipeline(graph, makeStub())
        pipeline.width = 128
        pipeline.height = 128
        pipeline.createSurfaces()
        pipeline.recreateTextures(pipeline.collectDefaultUniforms())
        const xyz = [...pipeline.backend.textures.entries()].find(([k]) => /^global_xyz.*_read$/.test(k))
        assert.deepEqual([xyz[1].width, xyz[1].height], [256, 256])
        const emit = graph.passes.find(p => p.effectFunc === 'pointsEmit')
        assert.equal(typeof pipeline.resolvePassUniforms(emit, 0).uniforms.stateSize, 'object')
    }

    // Non-finite function result rejects with RangeError
    {
        const graph = compileGraph('search synth, render\nnoise().pointsEmit(stateSize: () => 1 / 0).write(o0)\nrender(o0)')
        const pipeline = new Pipeline(graph, makeStub())
        pipeline.width = 128
        pipeline.height = 128
        assert.throws(() => pipeline.createSurfaces(), RangeError)
    }
})

test('CanvasRenderer.convertParameterForUniform and backend integer uploads round consistently and reject invalid values', () => {
    const spec = { type: 'int', min: -10, max: 10, default: 2 }
    assert.equal(renderer.convertParameterForUniform(2.4, spec), 2)
    assert.equal(renderer.convertParameterForUniform(2.5, spec), 3)
    assert.equal(renderer.convertParameterForUniform(-2.5, spec), -2)
    assert.equal(Object.is(renderer.convertParameterForUniform(-0.4, spec), 0), true)
    assert.equal(renderer.convertParameterForUniform('3.6', spec), 4)
    assert.equal(renderer.convertParameterForUniform(99, spec), 10)
    assert.equal(renderer.convertParameterForUniform(true, spec), 1)
    for (const bad of [NaN, Infinity, -Infinity, 16777215.5, 16777216, -16777216, 'not-a-number']) {
        assert.throws(() => renderer.convertParameterForUniform(bad, spec), RangeError, `expected RangeError for ${bad}`)
    }

    // WebGL2Backend._setUniform rounds instead of truncating via WebIDL.
    const glCalls = []
    const mockGl = {
        FLOAT: 1,
        INT: 2,
        BOOL: 3,
        uniform1i(loc, v) { glCalls.push([loc, v]) },
    }
    const glBackend = Object.create(WebGL2Backend.prototype)
    glBackend._setUniform(mockGl, { location: 'locA', type: mockGl.INT }, 2.7)
    glBackend._setUniform(mockGl, { location: 'locB', type: mockGl.INT }, -2.5)
    assert.deepEqual(glCalls, [['locA', 3], ['locB', -2]])

    // WebGPUBackend.packBindingStruct rounds i32 instead of truncating via | 0.
    const gpuBackend = Object.create(WebGPUBackend.prototype)
    const packed = gpuBackend.packBindingStruct(
        {
            structSize: 16,
            entries: [
                { name: 'a', offset: 0, kind: 'i32', count: 1 },
                { name: 'b', offset: 4, kind: 'i32', count: 1 },
            ],
        },
        { a: 2.7, b: -2.5 },
    )
    const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength)
    assert.equal(view.getInt32(0, true), 3)
    assert.equal(view.getInt32(4, true), -2)
})

test('validateEffectDefinition rejects non-integer or out-of-precision int global bounds and steps', () => {
    const base = {
        name: 'TestInt',
        namespace: 'filter',
        func: 'testInt',
        globals: {
            count: { type: 'int', default: 2, min: 1, max: 10, step: 1, uniform: 'count' },
        },
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    }
    assert.deepEqual(validateEffectDefinition(base), [])

    const fractionalMin = structuredClone(base)
    fractionalMin.globals.count.min = 1.5
    assert.ok(validateEffectDefinition(fractionalMin).some((e) => /"min" must be a finite integer/.test(e)))

    const fractionalStep = structuredClone(base)
    fractionalStep.globals.count.step = 0.5
    assert.ok(validateEffectDefinition(fractionalStep).some((e) => /"step" must be a positive integer/.test(e)))

    const hugeMax = structuredClone(base)
    hugeMax.globals.count.max = DISCRETE_INT_LIMIT
    assert.ok(validateEffectDefinition(hugeMax).some((e) => /"max" must be a finite integer/.test(e)))
})

test('migration revision 3 rewrites saved float literals on discrete int parameters and preserves expressions and shaders 1', () => {
    const input = [
        'search synth, filter, points, render',
        'modPattern(repeat3: 1.5).blur(radiusX: 2.5, radiusY: 3.4).seamless(repeat: 2.5).tile(angle: 45.6, repeat: -2.5).tetraColorArray(repeat: 1.49).life(matrixSeed: 42.4).pointsRender().write(o0)',
        'solid().from(filter, seamless(0.2, 3.6)).write(o1)',
        'render(o0)',
    ].join('\n')
    const migrated = migrate(input)
    assert.equal(migrated.changed, true)
    assert.deepEqual(migrated.revision, { from: 0, to: MIGRATION_REVISION })
    assert.match(migrated.source, /modPattern\(repeat3: 2\)/)
    assert.match(migrated.source, /blur\(radiusX: 3, radiusY: 3\)/)
    assert.match(migrated.source, /seamless\(repeat: 3\)/)
    assert.match(migrated.source, /tile\(angle: 46, repeat: 1\)/)
    assert.match(migrated.source, /tetraColorArray\(repeat: 1\)/)
    assert.match(migrated.source, /life\(matrixSeed: 42\)/)
    assert.match(migrated.source, /from\(filter, seamless\(0\.2, 4\)\)/)
    assert.equal(migrated.report.filter((e) => e.kind === 'discreteInt').length, 9)

    // Idempotent on second migration.
    const again = migrate(migrated.source)
    assert.equal(again.changed, false)
    assert.equal(again.source, migrated.source)

    // Dynamic expressions, variables, and non-representable values stay untouched.
    const dynamic = [
        'search synth, filter',
        'migration 2',
        'let r = 2.5',
        'solid().seamless(repeat: rand(1, 5)).tile(repeat: osc()).seamless(repeat: r).tile(repeat: 16777215.5).write(o0)',
        'render(o0)',
    ].join('\n')
    const dynRes = migrate(dynamic)
    assert.match(dynRes.source, /seamless\(repeat: rand\(1, 5\)\)/)
    assert.match(dynRes.source, /tile\(repeat: osc\(\)\)/)
    assert.match(dynRes.source, /seamless\(repeat: r\)/)
    assert.match(dynRes.source, /tile\(repeat: 16777215\.5\)/)

    // shaders 1 programs are not migrated.
    const legacy = 'search synth, filter\nshaders 1\nsolid().seamless(repeat: 2.5).write(o0)\nrender(o0)'
    const legRes = migrate(legacy)
    assert.equal(legRes.changed, false)
    assert.equal(legRes.source, legacy)
})

test('migration revision 3 binds mixed keyword and positional calls identically to the validator', () => {
    // 1. Leading keyword shifts subsequent positionals into unfilled slots:
    // tile args: [symmetry, scale, offsetX, offsetY, angle, repeat, aspectLens]
    // symmetry: 0 fills slot 0 -> positionals fill scale(0), offsetX(0), offsetY(0), angle(10.4 -> 10), repeat(3.6 -> 4)
    const tileMixed = migrate('search synth, filter\nsolid().tile(symmetry: 0, 0, 0, 0, 10.4, 3.6).write(o0)\nrender(o0)')
    assert.match(tileMixed.source, /tile\(symmetry: 0, 0, 0, 0, 10, 4\)/)
    const tileCompiled = compile(tileMixed.source)
    assert.deepEqual(tileCompiled.diagnostics.filter((d) => d.severity === 'error'), [])
    const tileStep = tileCompiled.plans[0].chain[1]
    assert.equal(tileStep.args.angle, 10)
    assert.equal(tileStep.args.repeat, 4)

    // 2. Trailing keyword also claims its slot before positionals are bound:
    const tileTrailing = migrate('search synth, filter\nsolid().tile(0, 0, 0, 10.4, 3.6, symmetry: 0).write(o0)\nrender(o0)')
    assert.match(tileTrailing.source, /tile\(0, 0, 0, 10, 4, symmetry: 0\)/)

    // 3. Leading keyword on tetraCosine must NOT round continuous offset (0.75) while rounding repeat if fractional:
    // tetraCosine args: [colorMode, offsetR..offsetB, ampR..ampB, freqR..freqB, phaseR..phaseB, rotation, repeat, offset, alpha]
    const tetraMixed = migrate(
        'search synth, filter\n' +
        'solid().tetraCosine(colorMode: 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1, 1, 1, 0, 0.33, 0.67, 0, 1, 0.75).write(o0)\n' +
        'render(o0)'
    )
    assert.match(tetraMixed.source, /tetraCosine\(colorMode: 0, 0\.5, 0\.5, 0\.5, 0\.5, 0\.5, 0\.5, 1, 1, 1, 0, 0\.33, 0\.67, 0, 1, 0\.75\)/)
    const tetraCompiled = compile(tetraMixed.source)
    assert.deepEqual(tetraCompiled.diagnostics, [])
    assert.equal(tetraCompiled.plans[0].chain[1].args.offset, 0.75)

    // 4. Same mixed tetraCosine with fractional repeat (2.6) rounds repeat to 3 and keeps offset 0.75:
    const tetraMixedFrac = migrate(
        'search synth, filter\n' +
        'solid().tetraCosine(colorMode: 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1, 1, 1, 0, 0.33, 0.67, 0, 2.6, 0.75).write(o0)\n' +
        'render(o0)'
    )
    assert.match(tetraMixedFrac.source, /tetraCosine\(colorMode: 0, 0\.5, 0\.5, 0\.5, 0\.5, 0\.5, 0\.5, 1, 1, 1, 0, 0\.33, 0\.67, 0, 3, 0\.75\)/)

    // 5. Element identity _id: does not consume a positional parameter slot:
    // seamless args: [blendWidth, repeat, aspectLens]
    const idMixed = migrate('search synth, filter\nsolid().seamless(_id: "s1", 0.25, 2.6).write(o0)\nrender(o0)')
    assert.match(idMixed.source, /seamless\(_id: "s1", 0\.25, 3\)/)

    // 6. Aliased keyword (points/flow fieldTex -> heightTex at slot 0) fills slot 0 so positionals shift cleanly:
    // flow args: [heightTex, behavior, speed, behaviorScale, stride, ... , inputWeight]
    const flowMixed = migrate('search synth, points, render\nnoise().write(o1)\npointsEmit().flow(fieldTex: read(o1), 0, 50, 1, 12.6, 0.5, 0.5, 0.2, 40.4).pointsRender().write(o0)\nrender(o0)')
    assert.match(flowMixed.source, /flow\(fieldTex: read\(o1\), 0, 50, 1, 13, 0\.5, 0\.5, 0\.2, 40\)/)
})

test('catalog discrete-int check passes on live catalog and fails on mutation fixture', async () => {
    const result = await checkW25DiscreteInts(REPO_ROOT)
    assert.equal(result.ok, true, JSON.stringify(result.violations))
    assert.equal(result.approvedCount, 38)
    assert.equal(result.approvedCount, APPROVED_DISCRETE_INT_PARAMS.length)

    // Verify rounded default & step on synth/modPattern.repeat3 and tetra repeat params.
    const modDef = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/synth/modPattern/definition.json'), 'utf8'))
    assert.equal(modDef.globals.repeat3.type, 'int')
    assert.equal(modDef.globals.repeat3.default, 2)
    assert.equal(modDef.globals.repeat3.step, 1)
    for (const id of ['filter/tetraColorArray', 'filter/tetraCosine']) {
        const d = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects', id, 'definition.json'), 'utf8'))
        assert.equal(d.globals.repeat.type, 'int')
        assert.equal(d.globals.repeat.step, 1)
    }

    // Mutation fixture: flipping filter/seamless.repeat back to float must fail both API and CLI.
    const defPath = path.join(REPO_ROOT, 'shaders/effects/filter/seamless/definition.json')
    const mutated = JSON.parse(fs.readFileSync(defPath, 'utf8'))
    mutated.globals.repeat.type = 'float'
    const apiAudit = auditEffectDiscreteInts('filter/seamless', mutated, { requiredIntParams: ['repeat'] })
    assert.equal(apiAudit.violations.length, 1)
    assert.match(apiAudit.violations[0].reason, /type 'float' instead of 'int'/)

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-discrete-int-'))
    const fixtureFile = path.join(tmpDir, 'seamless-mutated.json')
    try {
        fs.writeFileSync(fixtureFile, JSON.stringify(mutated, null, 4))
        assert.throws(() => {
            execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/check-w25-discrete-ints.mjs'), '--fixture', fixtureFile], {
                stdio: 'pipe',
            })
        })
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('checkW25DiscreteInts reads the catalog under its repoRoot argument', async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-discrete-int-root-'))
    try {
        // A scratch root that holds one catalog effect, read from definition.json.
        const source = path.join(REPO_ROOT, 'shaders/effects/filter/bloom')
        const target = path.join(scratch, 'shaders/effects/filter/bloom')
        fs.cpSync(source, target, { recursive: true, filter: (file) => path.basename(file) !== 'definition.js' })
        const approvedParams = [{ effectId: 'filter/bloom', param: 'radius' }]

        const unchanged = await checkW25DiscreteInts(scratch, { approvedParams })
        assert.equal(unchanged.effectCount, 1)
        assert.deepEqual(unchanged.violations, [])

        // The same parameter changed back to float in the scratch root only.
        const definitionPath = path.join(target, 'definition.json')
        const definition = JSON.parse(fs.readFileSync(definitionPath, 'utf8'))
        definition.globals.radius.type = 'float'
        fs.writeFileSync(definitionPath, JSON.stringify(definition, null, 4))

        const changed = await checkW25DiscreteInts(scratch, { approvedParams })
        assert.equal(changed.effectCount, 1)
        assert.deepEqual(
            changed.violations.map((v) => `${v.effectId}.${v.param}: ${v.reason}`),
            ["filter/bloom.radius: approved discrete parameter 'radius' has type 'float' instead of 'int'"],
        )
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true })
    }
})
