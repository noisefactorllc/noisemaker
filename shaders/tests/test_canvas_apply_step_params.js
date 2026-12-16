/**
 * Regression test for CanvasRenderer.applyStepParameterValues palette expansion.
 *
 * Bug: applyStepParameterValues was writing the per-param spec defaults for
 *      paletteOffset/Amp/Freq/Phase/Mode straight to pass.uniforms, clobbering
 *      the values that ProgramState._applyToPipeline had just expanded from the
 *      palette index. Net effect on noisedeck (and any consumer that calls
 *      applyStepParameterValues after fromDsl): initial render shows the
 *      default cosine palette; the correct palette only shows up after the
 *      next setValue call re-runs _applyToPipeline.
 *
 * Run:  node shaders/tests/test_canvas_apply_step_params.js
 */

import { CanvasRenderer } from '../src/renderer/canvas.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import {
    compile, registerEffect, registerOp, registerStarterOps,
    mergeIntoEnums, stdEnums, getEffect,
    createLegacyEdition, registerLegacyEffectInEdition, withLegacyEdition,
    Effect, compileGraph
} from '../src/index.js'
import { expand } from '../src/runtime/expander.js'

mergeIntoEnums(stdEnums)

let passed = 0
let failed = 0

function test(name, fn) {
    try {
        fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (err) {
        console.error(`FAIL: ${name}`)
        console.error(err)
        failed++
    }
}

async function testAsync(name, fn) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (err) {
        console.error(`FAIL: ${name}`)
        console.error(err)
        failed++
    }
}

function assertArrayClose(actual, expected, label, tol = 1e-6) {
    if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length) {
        throw new Error(`${label}: shape mismatch — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
    for (let i = 0; i < expected.length; i++) {
        if (Math.abs(actual[i] - expected[i]) > tol) {
            throw new Error(`${label}[${i}]: expected ${expected[i]}, got ${actual[i]}`)
        }
    }
}

async function loadEffect(file, namespace, name) {
    const mod = await import(file)
    const def = mod.default
    const instance = (typeof def === 'function') ? new def() : def
    registerEffect(instance.func, instance)
    registerEffect(`${namespace}.${instance.func}`, instance)
    registerEffect(`${namespace}/${name}`, instance)
    registerEffect(`${namespace}.${name}`, instance)

    const args = Object.entries(instance.globals || {}).map(([key, spec]) => {
        let enumPath = spec.enum || spec.enumPath
        if (spec.choices && !enumPath) enumPath = `${namespace}.${instance.func}.${key}`
        return {
            name: key,
            type: spec.type === 'vec4' ? 'color' : spec.type,
            default: spec.default,
            enum: enumPath,
            enumPath,
            min: spec.min,
            max: spec.max,
            uniform: spec.uniform,
            choices: spec.choices
        }
    })
    registerOp(`${namespace}.${instance.func}`, { name: instance.func, args })

    const isStarter = !((instance.passes || []).some(p =>
        p.inputs && Object.values(p.inputs).some(v =>
            ['inputTex', 'inputTex3d', 'src', 'o0', 'o1'].includes(v))))
    if (isStarter) registerStarterOps([`${namespace}.${instance.func}`])
    if (instance.enums) mergeIntoEnums(instance.enums)
    if (instance.globals) {
        const choicesEnum = {}
        for (const [key, spec] of Object.entries(instance.globals)) {
            if (spec.choices) {
                const inner = {}
                for (const [n, v] of Object.entries(spec.choices)) {
                    if (n.endsWith(':')) continue
                    inner[n] = { type: 'Number', value: v }
                }
                choicesEnum[key] = inner
            }
        }
        if (Object.keys(choicesEnum).length) {
            const top = { [namespace]: { [instance.func]: choicesEnum } }
            mergeIntoEnums(top)
        }
    }
}

await loadEffect(
    new URL('../effects/classicNoisedeck/fractal/definition.js', import.meta.url).pathname,
    'classicNoisedeck',
    'fractal'
)
await loadEffect(
    new URL('../effects/synth/solid/definition.js', import.meta.url).pathname,
    'synth',
    'solid'
)
await loadEffect(
    new URL('../effects/render/pointsEmit/definition.js', import.meta.url).pathname,
    'render',
    'pointsEmit'
)
await loadEffect(
    new URL('../effects/points/attractor/definition.js', import.meta.url).pathname,
    'points',
    'attractor'
)
await loadEffect(
    new URL('../effects/render/pointsBillboardRender/definition.js', import.meta.url).pathname,
    'render',
    'pointsBillboardRender'
)

function buildPipeline(dsl) {
    const compiled = compile(dsl)
    const graph = expand(compiled)
    const renderer = Object.create(CanvasRenderer.prototype)
    renderer._pipeline = { graph }
    return { renderer, graph }
}

function buildStepParamsFromDefaults(effectKey, overrides = {}) {
    const def = getEffect(effectKey)
    const params = {}
    for (const [name, spec] of Object.entries(def.globals)) {
        if (spec.default !== undefined) params[name] = spec.default
    }
    return Object.assign(params, overrides)
}

// ---------------------------------------------------------------------------

test('palette index expands into amp/freq/offset/phase/mode uniforms', () => {
    const { renderer, graph } = buildPipeline(
        'search classicNoisedeck, synth, filter\nfractal(colorMode: palette, palette: barstow).write(o0)\nrender(o0)'
    )

    const stepParams = buildStepParamsFromDefaults('classicNoisedeck.fractal', {
        colorMode: 4, // palette
        palette: 4,   // barstow (1-based index)
    })
    renderer.applyStepParameterValues({ step_0: stepParams })

    const pass = graph.passes.find(p => p.effectKey === 'classicNoisedeck.fractal')

    assertArrayClose(pass.uniforms.paletteOffset, [0.7, 0.2, 0.2], 'paletteOffset')
    assertArrayClose(pass.uniforms.paletteAmp, [0.45, 0.2, 0.1], 'paletteAmp')
    assertArrayClose(pass.uniforms.paletteFreq, [1, 1, 1], 'paletteFreq')
    assertArrayClose(pass.uniforms.palettePhase, [0.5, 0.4, 0], 'palettePhase')
    if (pass.uniforms.paletteMode !== 3) {
        throw new Error(`paletteMode: expected 3, got ${pass.uniforms.paletteMode}`)
    }
})

test('per-param spec defaults do not clobber expansion (regression)', () => {
    // Stress: stepParams iteration order puts paletteOffset/Amp/Freq/Phase
    // BEFORE the palette param. Without expansion-after-loop, these would win.
    const { renderer, graph } = buildPipeline(
        'search classicNoisedeck, synth, filter\nfractal(colorMode: palette, palette: barstow).write(o0)\nrender(o0)'
    )

    const stepParams = {
        paletteOffset: [0.5, 0.5, 0.5],
        paletteAmp: [0.5, 0.5, 0.5],
        paletteFreq: [1, 1, 1],
        palettePhase: [0, 0, 0],
        colorMode: 4,
        palette: 4,
    }
    renderer.applyStepParameterValues({ step_0: stepParams })

    const pass = graph.passes.find(p => p.effectKey === 'classicNoisedeck.fractal')
    assertArrayClose(pass.uniforms.paletteOffset, [0.7, 0.2, 0.2], 'paletteOffset (after defaults)')
    assertArrayClose(pass.uniforms.paletteAmp, [0.45, 0.2, 0.1], 'paletteAmp (after defaults)')
})

test('applyStepParameterValues preserves emitter stateSize across downstream particle defaults and broadcasts emitter updates', () => {
    const compiled = compile(
        'search synth, points, render\nsolid().pointsEmit(stateSize: x128).attractor().pointsBillboardRender().write(o0)\nrender(o0)'
    )
    const graph = expand(compiled)
    const renderer = Object.create(CanvasRenderer.prototype)
    let recreated = false
    const broadcasts = []
    renderer._pipeline = {
        graph,
        collectDefaultUniforms: () => ({}),
        recreateTextures: () => { recreated = true },
        broadcastChainScopedParam(sourcePass, uniformName, scopedName) {
            broadcasts.push({ uniformName, scopedName, value: sourcePass.uniforms[uniformName] })
            Pipeline.prototype.broadcastChainScopedParam.call(this, sourcePass, uniformName, scopedName)
        },
    }

    const emitPass = graph.passes.find(p => p.effectFunc === 'pointsEmit')
    const attrPass = graph.passes.find(p => p.effectFunc === 'attractor')
    const bbPass = graph.passes.find(p => p.effectFunc === 'pointsBillboardRender')
    const scoped = `stateSize_${emitPass.nodeId}`

    if (attrPass.inheritsStateSize !== true || bbPass.inheritsStateSize !== true) {
        throw new Error('downstream particle passes must set inheritsStateSize=true')
    }

    // Applying attractor's step defaults (which include hidden stateSize: 256) must not overwrite 128.
    renderer.applyStepParameterValues({
        [`step_${attrPass.stepIndex}`]: buildStepParamsFromDefaults('points.attractor'),
    })
    if (emitPass.uniforms[scoped] !== 128 || attrPass.uniforms.stateSize !== 128 || bbPass.uniforms[scoped] !== 128) {
        throw new Error(`downstream defaults overwrote stateSize: emit=${emitPass.uniforms[scoped]}, attr=${attrPass.uniforms.stateSize}, bb=${bbPass.uniforms[scoped]}`)
    }

    // Updating stateSize on pointsEmit broadcasts to scoped and inheriting downstream passes.
    renderer.applyStepParameterValues({
        [`step_${emitPass.stepIndex}`]: buildStepParamsFromDefaults('render.pointsEmit', { stateSize: 1024 }),
    })
    if (!recreated || broadcasts.length === 0) {
        throw new Error('updating emitter stateSize must broadcast and recreate textures')
    }
    if (emitPass.uniforms[scoped] !== 1024 || attrPass.uniforms.stateSize !== 1024 || attrPass.uniforms[scoped] !== 1024 || bbPass.uniforms[scoped] !== 1024) {
        throw new Error(`emitter stateSize update did not broadcast: emit=${emitPass.uniforms[scoped]}, attr=${attrPass.uniforms.stateSize}/${attrPass.uniforms[scoped]}, bb=${bbPass.uniforms[scoped]}`)
    }

    // Same inheritance holds under shaders 1 (no edition branching).
    const legacyCompiled = compile(
        'search synth, points, render\nshaders 1\nsolid().pointsEmit(stateSize: x128).attractor().pointsBillboardRender().write(o0)\nrender(o0)'
    )
    const legacyGraph = expand(legacyCompiled)
    const legacyEmit = legacyGraph.passes.find(p => p.effectFunc === 'pointsEmit')
    const legacyAttr = legacyGraph.passes.find(p => p.effectFunc === 'attractor')
    const legacyBb = legacyGraph.passes.find(p => p.effectFunc === 'pointsBillboardRender')
    const legacyScoped = `stateSize_${legacyEmit.nodeId}`
    if (legacyAttr.inheritsStateSize !== true || legacyBb.inheritsStateSize !== true) {
        throw new Error('shaders 1 downstream particle passes must set inheritsStateSize=true')
    }
    renderer._pipeline = {
        graph: legacyGraph,
        collectDefaultUniforms: () => ({}),
        recreateTextures: () => {},
        broadcastChainScopedParam(sourcePass, uniformName, scopedName) {
            Pipeline.prototype.broadcastChainScopedParam.call(this, sourcePass, uniformName, scopedName)
        },
    }
    renderer.applyStepParameterValues({
        [`step_${legacyAttr.stepIndex}`]: buildStepParamsFromDefaults('points.attractor'),
    })
    if (legacyEmit.uniforms[legacyScoped] !== 128 || legacyAttr.uniforms.stateSize !== 128 || legacyBb.uniforms[legacyScoped] !== 128) {
        throw new Error(`shaders 1 downstream defaults overwrote stateSize: emit=${legacyEmit.uniforms[legacyScoped]}, attr=${legacyAttr.uniforms.stateSize}, bb=${legacyBb.uniforms[legacyScoped]}`)
    }
})

test('convertParameterForUniform decodes #RGB, #RGBA, #RRGGBB, and #RRGGBBAA hex strings and guards malformed hex', () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    assertArrayClose(renderer.convertParameterForUniform('#fff', { type: 'color' }), [1, 1, 1], '#fff')
    assertArrayClose(renderer.convertParameterForUniform('#f0a', { type: 'color' }), [1, 0, 170 / 255], '#f0a')
    assertArrayClose(renderer.convertParameterForUniform('#f0a8', { type: 'color' }), [1, 0, 170 / 255], '#f0a8')
    assertArrayClose(renderer.convertParameterForUniform('#336699', { type: 'color' }), [0x33 / 255, 0x66 / 255, 0x99 / 255], '#336699')
    assertArrayClose(renderer.convertParameterForUniform('#336699cc', { type: 'color' }), [0x33 / 255, 0x66 / 255, 0x99 / 255], '#336699cc')

    for (const bad of ['#', '#12', '#12345', '#1234567', '#123456789', '#zzzzzz', '#ff00gg']) {
        const res = renderer.convertParameterForUniform(bad, { type: 'color' })
        assertArrayClose(res, [0, 0, 0], `malformed ${bad} without default`)
        const withArrayDefault = renderer.convertParameterForUniform(bad, { type: 'color', default: [0.2, 0.4, 0.6] })
        assertArrayClose(withArrayDefault, [0.2, 0.4, 0.6], `malformed ${bad} with array default`)
        const withHexDefault = renderer.convertParameterForUniform(bad, { type: 'color', default: '#0f0' })
        assertArrayClose(withHexDefault, [0, 1, 0], `malformed ${bad} with hex default`)
    }
})

await testAsync('CanvasRenderer guards Object.prototype keys, null parameter maps, cyclic arrays, and non-serializable recovery errors', async () => {
    const r = new CanvasRenderer({})
    const pass = { stepIndex: 0, effectKey: 'test.gap313', uniforms: { x: 1 } }
    r._pipeline = { graph: { passes: [pass] }, markEdit() {} }
    registerEffect('test.gap313', {
        globals: {
            x: { type: 'float', default: 1 },
            toStringParam: { type: 'float', uniform: 'toString', default: 1 }
        }
    })

    // 1. Null/non-object parameter maps return cleanly without throwing
    r.applyStepParameterValues(null)
    r.applyStepParameterValues(undefined)
    r.applyStepParameterValues({ step_0: null })
    r.applyParameterValues({ name: 'gap313', instance: getEffect('test.gap313') }, null)
    r.applyParameterValues({ name: 'gap313', instance: getEffect('test.gap313') }, undefined)

    // 2. Object.prototype keys are never matched or injected into pass.uniforms or _uniformBindings
    r.applyStepParameterValues({ step_0: { toString: 42, constructor: 99, toStringParam: 7 } })
    if (Object.hasOwn(pass.uniforms, 'toString') || Object.hasOwn(pass.uniforms, 'constructor')) {
        throw new Error(`Prototype key leaked into pass.uniforms: ${JSON.stringify(Object.keys(pass.uniforms))}`)
    }
    r.buildUniformBindings({ name: 'gap313', namespace: 'test', instance: getEffect('test.gap313') })
    if (r._uniformBindings.has('toStringParam')) {
        throw new Error('buildUniformBindings must not bind inherited Object.prototype key on pass.uniforms')
    }

    // 3. Cyclic arrays do not overflow stack in isAutomationControlled
    const cyc = []
    cyc.push(cyc)
    r.applyStepParameterValues({ step_0: { x: cyc } })
    r.applyParameterValues({ name: 'gap313', namespace: 'test', instance: getEffect('test.gap313') }, { x: cyc })

    // Cyclic array that also contains an Oscillator node is still recognized as automation-controlled
    pass.uniforms.x = 5
    const cycOsc = [{ type: 'Oscillator' }]
    cycOsc.push(cycOsc)
    r.applyStepParameterValues({ step_0: { x: cycOsc } })
    if (pass.uniforms.x !== 5) {
        throw new Error(`Cyclic array with Oscillator should skip uniform overwrite, got ${pass.uniforms.x}`)
    }

    // 4. Context-restore catch block safely formats null and cyclic error objects and invokes _onError
    const listeners = new Map()
    const fakeCanvas = {
        addEventListener(ev, fn) { listeners.set(ev, fn) },
        removeEventListener(ev) { listeners.delete(ev) }
    }
    const receivedErrors = []
    const r2 = new CanvasRenderer({ onError: (e) => receivedErrors.push(e) })
    r2._canvas = fakeCanvas
    r2._setupContextLossHandlers()
    r2._replaceCanvas = () => {}
    r2._currentDsl = 'search synth\nnoise().write(o0)\nrender(o0)'
    const cycErr = { code: 'BOOM' }
    cycErr.self = cycErr
    for (const thrown of [null, cycErr]) {
        r2._isContextLost = true
        r2.compile = async () => { throw thrown }
        const origErr = console.error
        const origLog = console.log
        console.error = () => {}
        console.log = () => {}
        try {
            await listeners.get('webglcontextrestored')()
        } finally {
            console.error = origErr
            console.log = origLog
        }
    }
    if (receivedErrors.length !== 2 || receivedErrors[0] !== null || receivedErrors[1] !== cycErr) {
        throw new Error(`Expected _onError to receive [null, cycErr], got ${receivedErrors.length} errors`)
    }
})

// GAP-363: Symbol and null-prototype inputs give a RangeError for int and NaN
// for float components, never a coercion TypeError.
test('convertParameterForUniform refuses Symbol and null-prototype int values with a RangeError and parses them as NaN elsewhere', () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    for (const bad of [Symbol('i'), Object.create(null)]) {
        let thrown = null
        try {
            renderer.convertParameterForUniform(bad, { type: 'int' })
        } catch (err) {
            thrown = err
        }
        if (!(thrown instanceof RangeError)) {
            throw new Error(`int ${typeof bad}: expected RangeError, got ${thrown?.constructor?.name ?? 'no error'}`)
        }
        const f = renderer.convertParameterForUniform(bad, { type: 'float' })
        if (!Number.isNaN(f)) throw new Error(`float ${typeof bad}: expected NaN, got ${String(f)}`)
        for (const type of ['color', 'vec3', 'vec4']) {
            const v = renderer.convertParameterForUniform([bad, 0, 0], { type })
            if (!Array.isArray(v) || !Number.isNaN(v[0]) || v[1] !== 0 || v[2] !== 0) {
                throw new Error(`${type} [${typeof bad}, 0, 0]: expected [NaN, 0, 0]`)
            }
        }
    }
    if (renderer.convertParameterForUniform('2.5', { type: 'float' }) !== 2.5) throw new Error('float string still parses')
    assertArrayClose(renderer.convertParameterForUniform(['0.5', 1, '2'], { type: 'vec3' }), [0.5, 1, 2], 'vec3 strings still parse')
})

test('getLoadedEffectIdsByNamespace returns [] for a non-string namespace', () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    renderer._loadedEffects = new Map([['synth/noise', {}], ['filter/warp', {}]])
    for (const bad of [Symbol('ns'), Object.create(null), null, undefined, 42]) {
        const ids = renderer.getLoadedEffectIdsByNamespace(bad)
        if (!Array.isArray(ids) || ids.length !== 0) throw new Error(`${typeof bad}: expected [], got ${JSON.stringify(ids)}`)
    }
    const synth = renderer.getLoadedEffectIdsByNamespace('synth')
    if (synth.length !== 1 || synth[0] !== 'synth/noise') throw new Error(`synth: got ${JSON.stringify(synth)}`)
})

// GAP-313: an effect with a func, so _isEffectPass admits its pass and every
// fixed lookup in buildUniformBindings, applyParameterValues and
// applyStepParameterValues is reached.
registerEffect('gap313f', {
    func: 'gap313f',
    globals: {
        x: { type: 'float', default: 1 },
        inherited: { type: 'float', uniform: 'toString', default: 1 },
        bridged: { type: 'float', default: 1 },
        pv: { type: 'float', uniform: 'valueOf', default: 1 }
    },
    passes: [{ program: 'gap313f', uniforms: { valueOf: 'bridged' } }]
})
const gap313Effect = { name: 'gap313f', instance: getEffect('gap313f') }
const gap313Broadcasts = []
const gap313Setup = () => {
    const r = new CanvasRenderer({})
    const pass = { stepIndex: 0, effectKey: 'gap313f', uniforms: { x: 1 } }
    r._pipeline = {
        graph: { passes: [pass] },
        markEdit() {},
        broadcastChainScopedParam(...args) { gap313Broadcasts.push(args) }
    }
    gap313Broadcasts.length = 0
    return { r, pass }
}
const gap313Fail = (message) => { throw new Error(message) }

test('GAP-313: buildUniformBindings binds the admitted pass but not inherited uniform or bridge names', () => {
    const { r } = gap313Setup()
    r.buildUniformBindings(gap313Effect)
    if (!r._uniformBindings.has('x')) gap313Fail('the admitted pass must bind x')
    if (r._uniformBindings.has('inherited')) gap313Fail('an inherited uniform name (toString) must not bind')
    if (r._uniformBindings.has('bridged')) gap313Fail('an inherited bridge name (valueOf) must not bind')
})

test('GAP-313: applyParameterValues returns on a null map and skips inherited values on an admitted pass', () => {
    const { r, pass } = gap313Setup()
    r.applyParameterValues(gap313Effect, null)
    r.applyParameterValues(gap313Effect, Object.create({ x: 99 }))
    if (pass.uniforms.x !== 1) gap313Fail(`an inherited parameter value must not be applied, got x=${pass.uniforms.x}`)
    r.applyParameterValues(gap313Effect, { x: 4 })
    if (pass.uniforms.x !== 4) gap313Fail(`an own parameter value must be applied, got x=${pass.uniforms.x}`)
})

test('GAP-313: applyParameterValues does not propagate an inherited scopedParams entry', () => {
    const { r, pass } = gap313Setup()
    pass.scopedParams = Object.create({ x: 'x_chain' })
    r.applyParameterValues(gap313Effect, { x: 5 })
    if (pass.uniforms.x !== 5) gap313Fail(`x must be written, got ${pass.uniforms.x}`)
    if (Object.hasOwn(pass.uniforms, 'x_chain') || gap313Broadcasts.length) gap313Fail('an inherited scopedParams entry must not propagate')
})

test('GAP-313: applyStepParameterValues skips an inherited step key', () => {
    const { r, pass } = gap313Setup()
    r.applyStepParameterValues(Object.create({ step_0: { x: 3 } }))
    if (pass.uniforms.x !== 1) gap313Fail(`an inherited step key must not be applied, got x=${pass.uniforms.x}`)
})

test('GAP-313: applyStepParameterValues does not write a uniform name that exists only on Object.prototype', () => {
    const { r, pass } = gap313Setup()
    r.applyStepParameterValues({ step_0: { pv: 5 } })
    if (Object.hasOwn(pass.uniforms, 'valueOf')) gap313Fail('an inherited uniform name (valueOf) must not be written onto pass.uniforms')
})

test('GAP-313: applyStepParameterValues does not propagate an inherited scopedParams entry', () => {
    const { r, pass } = gap313Setup()
    pass.scopedParams = Object.create({ x: 'x_chain' })
    r.applyStepParameterValues({ step_0: { x: 6 } })
    if (pass.uniforms.x !== 6) gap313Fail(`x must be written, got ${pass.uniforms.x}`)
    if (Object.hasOwn(pass.uniforms, 'x_chain') || gap313Broadcasts.length) gap313Fail('an inherited scopedParams entry must not propagate')
})

// GAP-313: the second recovery catch, in the context-loss timer of
// _scheduleContextRecovery, formats null and cyclic errors and still calls onError.
await testAsync('GAP-313: the context-loss recovery timer reports null and cyclic compile errors through onError', async () => {
    const received = []
    const cyclic = { code: 'BOOM' }
    cyclic.self = cyclic
    for (const thrown of [null, cyclic]) {
        const r = new CanvasRenderer({ onError: (e) => received.push(e) })
        const canvas = {}
        r._canvas = canvas
        r._isContextLost = true
        r._currentDsl = 'search synth\nnoise().write(o0)\nrender(o0)'
        r._compile = async () => { throw thrown }
        let timer = null
        const realSetTimeout = globalThis.setTimeout
        const realError = console.error
        globalThis.setTimeout = (fn) => { timer = fn; return 1 }
        console.error = () => {}
        try {
            r._scheduleContextRecovery()
            if (!timer) throw new Error('the recovery timer must be scheduled')
            timer()
            await r._compileQueue?.catch(() => {})
        } finally {
            globalThis.setTimeout = realSetTimeout
            console.error = realError
        }
    }
    if (received.length !== 2 || received[0] !== null || received[1] !== cyclic) {
        throw new Error(`onError must receive [null, cyclic], got ${received.length} value(s)`)
    }
})

// ---------------------------------------------------------------------------
// GAP-399: CanvasRenderer.resolveEnumValue respects active shaders 1 edition
// ---------------------------------------------------------------------------

function gap399BuildFixture() {
    const edition = createLegacyEdition('1', 'https://example.test/1', stdEnums)
    const instance = new Effect({
        name: 'LegacyEnumFx',
        namespace: 'classicNoisedeck',
        func: 'legacyEnumFx',
        starter: true,
        globals: {
            paletteMode: { type: 'int', choices: { alpha: 0, beta: 1 }, default: 0, uniform: 'paletteMode' },
            modeInt: { type: 'int', enum: 'classicNoisedeck.legacyEnumFx.paletteMode', default: 0, uniform: 'modeInt' },
            modeMember: {
                type: 'member',
                enum: 'classicNoisedeck.legacyEnumFx.paletteMode',
                default: 'classicNoisedeck.legacyEnumFx.paletteMode.alpha',
                uniform: 'modeMember',
            },
        },
        passes: [{ name: 'main', program: 'legacyEnumFx', outputs: { fragColor: 'outputTex' } }],
    })
    const fx = {
        namespace: 'classicNoisedeck',
        name: 'legacyEnumFx',
        instance,
    }
    registerLegacyEffectInEdition(edition, fx)
    return { edition, fx }
}

const gap399LegacyDsl = 'search classicNoisedeck\nshaders 1\n\nlegacyEnumFx().write(o0)\nrender(o0)'
const gap399V2Dsl = 'search synth\nsolid().write(o0)\nrender(o0)'

function gap399CompileLegacyGraph(edition) {
    const graph = withLegacyEdition(edition, () => compileGraph(gap399LegacyDsl))
    // Mirror CanvasRenderer._compile (canvas.js:2531-2538): snapshot edition.effects
    // without touching graph.shaders (populated by compileGraph at compiler.js:98).
    graph.effectRegistry = new Map(edition.effects)
    return graph
}

for (const [storeLabel, wrapEdition] of [
    ['Map', (ed) => new Map([['1', ed]])],
    ['plain object', (ed) => ({ 1: ed })],
]) {
    test(`GAP-399: resolveEnumValue and uniform application use shaders 1 edition enumStore (${storeLabel} store)`, () => {
        const { edition, fx } = gap399BuildFixture()
        const graph = gap399CompileLegacyGraph(edition)
        if (!Object.hasOwn(graph, 'shaders') || graph.shaders !== '1') {
            throw new Error(`compileGraph must populate graph.shaders === '1', got ${graph.shaders}`)
        }
        const pass = graph.passes.find(p => p.effectFunc === 'legacyEnumFx')
        if (!pass) throw new Error('compiled shaders 1 graph must include legacyEnumFx pass')

        const r = Object.create(CanvasRenderer.prototype)
        r._currentDsl = gap399LegacyDsl
        r._enums = {}
        r._legacyEditions = wrapEdition(edition)
        r._uniformBindings = new Map()
        r._pipeline = { graph, markEdit: () => {} }

        if (r.resolveEnumValue('classicNoisedeck.legacyEnumFx.paletteMode.beta') !== 1) {
            throw new Error(`expected 1 for legacy-only enum path, got ${r.resolveEnumValue('classicNoisedeck.legacyEnumFx.paletteMode.beta')}`)
        }
        if (r.convertParameterForUniform('beta', fx.instance.globals.modeInt) !== 1) {
            throw new Error('convertParameterForUniform must resolve bare int enum choice against legacy edition')
        }
        if (r.convertParameterForUniform('classicNoisedeck.legacyEnumFx.paletteMode.beta', fx.instance.globals.modeMember) !== 1) {
            throw new Error('convertParameterForUniform must resolve member path against legacy edition')
        }

        r.applyStepParameterValues({
            [`step_${pass.stepIndex}`]: {
                modeInt: 'beta',
                modeMember: 'classicNoisedeck.legacyEnumFx.paletteMode.beta',
            },
        })
        if (pass.uniforms.modeInt !== 1 || pass.uniforms.modeMember !== 1) {
            throw new Error(`applyStepParameterValues wrote wrong uniforms: modeInt=${pass.uniforms.modeInt}, modeMember=${pass.uniforms.modeMember}`)
        }

        pass.uniforms.modeInt = 0
        pass.uniforms.modeMember = 0
        r.applyParameterValues(fx, {
            modeInt: 'beta',
            modeMember: 'classicNoisedeck.legacyEnumFx.paletteMode.beta',
        })
        if (pass.uniforms.modeInt !== 1 || pass.uniforms.modeMember !== 1) {
            throw new Error(`applyParameterValues wrote wrong uniforms: modeInt=${pass.uniforms.modeInt}, modeMember=${pass.uniforms.modeMember}`)
        }
        if (Object.keys(r._enums).length !== 0) {
            throw new Error('2.x renderer._enums must remain unmutated')
        }
    })
}

test('GAP-399: compileGraph shaders pragma beats shadowed 2.x enum and stale _currentDsl, and user/proto rules hold', () => {
    const { edition } = gap399BuildFixture()
    const legacyGraph = gap399CompileLegacyGraph(edition)
    const v2Graph = compileGraph(gap399V2Dsl)
    if (legacyGraph.shaders !== '1' || v2Graph.shaders !== null) {
        throw new Error(`compileGraph shaders mismatch: legacy=${legacyGraph.shaders}, v2=${v2Graph.shaders}`)
    }
    const pass = legacyGraph.passes.find(p => p.effectFunc === 'legacyEnumFx')

    const r = Object.create(CanvasRenderer.prototype)
    r._legacyEditions = new Map([['1', edition]])
    r._enums = {
        classicNoisedeck: {
            legacyEnumFx: {
                paletteMode: {
                    alpha: { type: 'Number', value: 0 },
                    beta: { type: 'Number', value: 7 },
                },
            },
        },
        user: {
            customFx: {
                style: {
                    sharp: { type: 'Number', value: 0 },
                    soft: { type: 'Number', value: 3 },
                },
            },
        },
    }
    r._pipeline = { graph: legacyGraph, markEdit: () => {} }

    // Active compiled shaders 1 graph wins over both shadowed 2.x _enums and stale 2.x _currentDsl
    r._currentDsl = gap399V2Dsl
    if (r.resolveEnumValue('classicNoisedeck.legacyEnumFx.paletteMode.beta') !== 1) {
        throw new Error('active shaders 1 graph must resolve 1.x value (1) over shadowed 2.x value (7)')
    }
    r.applyStepParameterValues({
        [`step_${pass.stepIndex}`]: { modeInt: 'beta', modeMember: 'classicNoisedeck.legacyEnumFx.paletteMode.beta' },
    })
    if (pass.uniforms.modeInt !== 1 || pass.uniforms.modeMember !== 1) {
        throw new Error(`expected 1/1 for shadowed shaders 1 uniforms, got ${pass.uniforms.modeInt}/${pass.uniforms.modeMember}`)
    }

    // Portable user.* enums remain resolvable during shaders 1 without mutating edition.enumStore.frozen
    if (r.resolveEnumValue('user.customFx.style.soft') !== 3) {
        throw new Error(`expected user.* enum 3 under shaders 1, got ${r.resolveEnumValue('user.customFx.style.soft')}`)
    }
    if (Object.hasOwn(edition.enumStore.frozen, 'user')) {
        throw new Error('edition.enumStore.frozen must not be mutated with user enums')
    }

    // Prototype-chain keys still return null under shaders 1
    for (const badPath of ['toString', 'constructor.name', '__proto__.toString']) {
        if (r.resolveEnumValue(badPath) !== null) {
            throw new Error(`prototype path ${badPath} must return null`)
        }
    }

    // Active compiled 2.x graph (shaders: null) uses 2.x _enums even if _currentDsl is stale shaders 1
    r._pipeline = { graph: v2Graph, markEdit: () => {} }
    r._currentDsl = gap399LegacyDsl
    if (r.resolveEnumValue('classicNoisedeck.legacyEnumFx.paletteMode.beta') !== 7) {
        throw new Error('active 2.x graph must resolve 2.x value (7) despite stale shaders 1 _currentDsl')
    }
})

test('GAP-399: direct expand(compile()) graph without graph.shaders falls back to _currentDsl and handles invalid/missing edition', () => {
    const { edition } = gap399BuildFixture()
    const expandedGraph = withLegacyEdition(edition, () => expand(compile(gap399LegacyDsl)))
    if (Object.hasOwn(expandedGraph, 'shaders')) {
        throw new Error('expand() output should not carry a hand-added shaders field')
    }
    expandedGraph.effectRegistry = new Map(edition.effects)
    const pass = expandedGraph.passes.find(p => p.effectFunc === 'legacyEnumFx')

    const r = Object.create(CanvasRenderer.prototype)
    r._legacyEditions = new Map([['1', edition]])
    r._enums = {
        classicNoisedeck: {
            legacyEnumFx: {
                paletteMode: { beta: { type: 'Number', value: 9 } },
            },
        },
    }
    r._pipeline = { graph: expandedGraph, markEdit: () => {} }
    r._currentDsl = gap399LegacyDsl
    if (r.resolveEnumValue('classicNoisedeck.legacyEnumFx.paletteMode.beta') !== 1) {
        throw new Error('expand() graph without graph.shaders must fall back to shaders 1 _currentDsl (1)')
    }
    r.applyStepParameterValues({
        [`step_${pass.stepIndex}`]: { modeInt: 'beta', modeMember: 'classicNoisedeck.legacyEnumFx.paletteMode.beta' },
    })
    if (pass.uniforms.modeInt !== 1 || pass.uniforms.modeMember !== 1) {
        throw new Error(`expand() graph applyStepParameterValues wrote wrong uniforms: ${pass.uniforms.modeInt}/${pass.uniforms.modeMember}`)
    }

    r._pipeline = null
    r._currentDsl = gap399LegacyDsl
    if (r.resolveEnumValue('classicNoisedeck.legacyEnumFx.paletteMode.beta') !== 1) {
        throw new Error('no-pipeline shaders 1 _currentDsl must resolve 1.x enum value (1)')
    }

    r._currentDsl = 'search classicNoisedeck\nshaders 999\n\nlegacyEnumFx().write(o0)\nrender(o0)'
    if (r.resolveEnumValue('classicNoisedeck.legacyEnumFx.paletteMode.beta') !== 9) {
        throw new Error('invalid shaders pragma must fall back cleanly to 2.x _enums')
    }

    r._currentDsl = gap399LegacyDsl
    r._legacyEditions = new Map([['1', { enumStore: null }]])
    if (r.resolveEnumValue('classicNoisedeck.legacyEnumFx.paletteMode.beta') !== 9) {
        throw new Error('missing edition.enumStore must fall back cleanly to 2.x _enums')
    }
})

console.log()
console.log(`${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
