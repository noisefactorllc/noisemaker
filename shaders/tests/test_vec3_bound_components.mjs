/**
 * vec3 values with bound components.
 *
 * A vec3 value, in an effect parameter or a scene node's pos, rot or scale,
 * accepts vec3(a, b, c) whose components are number literals or bindings:
 * osc(), midi(), audio(), or a name that let binds to one of them. A name that
 * let binds to a vec3 value is accepted wherever a vec3 is.
 *
 * - The validator keeps each bound component's descriptor, and still raises
 *   S002 for a component that is neither a number nor a binding.
 * - A bound effect component evaluates each frame to
 *   range.min + value * (range.max - range.min) for its own component, and the
 *   vector reaching the uniform upload is three finite numbers.
 * - Scene nodes keep their own binding rule. Only pos, rot and scale take the
 *   constructor; light and camera keywords are unchanged.
 * - Parse, unparse and parse give the same IR for every form, and a second
 *   unparse is byte-identical.
 * - A vec3 with bound components is expressible in the version 2 Portable
 *   format.
 */

import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { compiledRecompileKey } from '../src/lang/seeding.js'
import { registerEffect } from '../src/runtime/registry.js'
import { expand } from '../src/runtime/expander.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { AudioState } from '../src/runtime/external-input.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { SceneTree } from '../src/scene/tree.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { normalizePortableDefinition } from '../src/portable/definition.js'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'

// A probe effect: one vec3 with a range of ±1 per component, as
// renderLandscape3d's lightDirection has; one with a range per component; one
// with no range; a float control; and a pass that reads `dir` under another
// uniform name.
const GLOBALS = {
    dir: { type: 'vec3', default: [0, 1, 0], min: -1, max: 1, uniform: 'dir' },
    spread: { type: 'vec3', default: [0, 0, 0], min: [-1, -2, -3], max: [1, 2, 3], uniform: 'spreadU' },
    raw: { type: 'vec3', default: [0, 0, 0], uniform: 'raw' },
    amount: { type: 'float', default: 0, min: -1, max: 1, uniform: 'amount' }
}
registerOp('synth.vecBound', {
    name: 'vecBound',
    args: Object.entries(GLOBALS).map(([name, g]) => ({ name, ...g }))
})
registerStarterOps(['synth.vecBound'])
registerEffect('synth.vecBound', {
    name: 'vecBound',
    globals: GLOBALS,
    passes: [
        { type: 'render', program: 'vecBound', outputs: { color: 'outputTex' } },
        { type: 'render', program: 'vecBoundRenamed', uniforms: { renamedDir: 'dir' }, outputs: { color: 'outputTex' } }
    ]
})

let passed = 0
let failed = 0
function test(name, fn) {
    try {
        fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (error) {
        console.error(`FAIL: ${name}`)
        console.error(error.stack || error.message)
        failed++
    }
}
function assert(condition, message) {
    if (!condition) throw new Error(message || 'Assertion failed')
}
function assertEqual(actual, expected, message) {
    if (actual !== expected) throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}
function assertClose(actual, expected, message, tolerance = 1e-9) {
    assert(Array.isArray(actual) && actual.length === expected.length, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    for (let i = 0; i < expected.length; i++) {
        if (!Number.isFinite(actual[i]) || Math.abs(actual[i] - expected[i]) > tolerance) {
            throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
        }
    }
}

const H = 'search synth\n'
const isDescriptor = (v) => !!v && typeof v === 'object' && ['Oscillator', 'Midi', 'Audio'].includes(v.type)
// The IR as the tests compare it: no source locations or parser nodes.
const ir = (value) => JSON.stringify(value, (key, v) => (key === '_ast' || key === 'loc' ? undefined : v))
function compileClean(src) {
    const result = compile(src)
    assertEqual(JSON.stringify(result.diagnostics), '[]', `diagnostics for ${JSON.stringify(src)}`)
    return result
}
const argsOf = (result) => result.plans[0].chain[0].args

// One frame's resolved uniforms for the first and second pass of the probe.
function frame(src, time, externalState) {
    const graph = expand(compileClean(src))
    const pipeline = new Pipeline(graph, null)
    if (externalState?.audio) pipeline.setAudioState(externalState.audio)
    const passes = graph.passes.filter(p => p.effectKey === 'synth.vecBound' || p.effectFunc === 'vecBound')
    const resolve = (pass) => ({ ...pipeline.resolvePassUniforms(pass, time).uniforms })
    return { graph, pipeline, passes, first: resolve(passes[0]), second: resolve(passes[1]) }
}

// ---------------------------------------------------------------------------
// The validator

test('each binding kind is accepted as a vec3 component and keeps its descriptor', () => {
    const forms = {
        'osc()': 'osc(type: oscKind.saw)',
        'midi()': 'midi(channel: 2)',
        'audio()': 'audio(band: audioBand.low)'
    }
    for (const [label, binding] of Object.entries(forms)) {
        const dir = argsOf(compileClean(`${H}vecBound(dir: vec3(0, ${binding}, 0.5)).write(o0)`)).dir
        assertEqual(dir.length, 3, `${label} vector length`)
        assertEqual(dir[0], 0, `${label} literal neighbour x`)
        assert(isDescriptor(dir[1]), `${label} component keeps its descriptor, got ${ir(dir[1])}`)
        assertEqual(dir[2], 0.5, `${label} literal neighbour z`)
    }
    const named = argsOf(compileClean(`${H}let sweep = osc(type: oscKind.saw)\nvecBound(dir: vec3(0, sweep, 0)).write(o0)`)).dir
    assertEqual(named[1].type, 'Oscillator', 'a let name resolves to its oscillator')
    assertEqual(named[1]._varRef, 'sweep', 'the let name is kept for the unparser')
})

test('one, two and three bound components, and a nested min binding', () => {
    for (const [src, bound] of [
        ['vec3(osc(type: oscKind.saw), 0, 0)', [true, false, false]],
        ['vec3(osc(type: oscKind.saw), midi(channel: 1), 0)', [true, true, false]],
        ['vec3(osc(type: oscKind.saw), midi(channel: 1), audio(band: audioBand.mid))', [true, true, true]]
    ]) {
        const dir = argsOf(compileClean(`${H}vecBound(dir: ${src}).write(o0)`)).dir
        assertEqual(JSON.stringify(dir.map(isDescriptor)), JSON.stringify(bound), `bound components of ${src}`)
    }
    const nested = argsOf(compileClean(`${H}vecBound(dir: vec3(osc(type: oscKind.sine, min: osc(type: oscKind.saw), max: 1), 0, 0)).write(o0)`)).dir
    assertEqual(nested[0].min.type, 'Oscillator', 'a nested min binding is kept')
})

test('a component that is neither a number nor a binding still raises S002', () => {
    for (const component of ['"a"', 'undefinedName', 'true']) {
        const result = compile(`${H}vecBound(dir: vec3(0, ${component}, 0)).write(o0)`)
        assert(result.diagnostics.some(d => d.code === 'S002'), `S002 for ${component}, got ${JSON.stringify(result.diagnostics)}`)
        assertEqual(JSON.stringify(argsOf(result).dir), '[0,0,0]', `the rejected component of ${component} becomes 0`)
    }
})

test('a name that let binds to a vec3 value is accepted where a vec3 is', () => {
    assertEqual(JSON.stringify(argsOf(compileClean(`${H}let d = vec3(0.1, 0.2, 0.3)\nvecBound(dir: d).write(o0)`)).dir),
        '[0.1,0.2,0.3]', 'a numeric vec3 let')
    const bound = argsOf(compileClean(`${H}let d = vec3(0, osc(type: oscKind.saw), 0)\nvecBound(dir: d).write(o0)`)).dir
    assert(isDescriptor(bound[1]) && bound[0] === 0 && bound[2] === 0, `a bound vec3 let, got ${ir(bound)}`)
})

// ---------------------------------------------------------------------------
// Evaluation

test('a bound component evaluates to range.min + value * (range.max - range.min) for its component', () => {
    // A saw at time t has the value t.
    const quarter = frame(`${H}vecBound(dir: vec3(0, osc(type: oscKind.saw), 0.5)).write(o0)`, 0.25).first.dir
    assertClose(quarter, [0, -1 + 0.25 * 2, 0.5], '±1 range at a quarter')
    const threeQuarters = frame(`${H}vecBound(dir: vec3(0, osc(type: oscKind.saw), 0.5)).write(o0)`, 0.75).first.dir
    assertClose(threeQuarters, [0, -1 + 0.75 * 2, 0.5], '±1 range at three quarters')
    const spread = frame(`${H}vecBound(spread: vec3(osc(type: oscKind.saw), osc(type: oscKind.saw), osc(type: oscKind.saw))).write(o0)`, 0.25).first.spreadU
    assertClose(spread, [-0.5, -1, -1.5], 'a range per component, under a renamed uniform')
    const raw = frame(`${H}vecBound(raw: vec3(osc(type: oscKind.saw), 7, 0)).write(o0)`, 0.25).first.raw
    assertClose(raw, [0.25, 7, 0], 'a vec3 with no range takes the 0..1 value as it is')
})

test('one, two and three bound components each select in their own range', () => {
    const one = frame(`${H}vecBound(spread: vec3(osc(type: oscKind.saw), 0.5, 0.25)).write(o0)`, 0.5).first.spreadU
    assertClose(one, [0, 0.5, 0.25], 'one bound component')
    const two = frame(`${H}vecBound(spread: vec3(osc(type: oscKind.saw), osc(type: oscKind.saw), 0.25)).write(o0)`, 0.5).first.spreadU
    assertClose(two, [0, 0, 0.25], 'two bound components at the midpoint')
    const three = frame(`${H}vecBound(spread: vec3(osc(type: oscKind.saw), osc(type: oscKind.saw), osc(type: oscKind.saw))).write(o0)`, 0.75).first.spreadU
    assertClose(three, [-1 + 0.75 * 2, -2 + 0.75 * 4, -3 + 0.75 * 6], 'three bound components at three quarters of a saw')
})

test('nested min and max bindings evaluate in the unit range before one consumer mapping', () => {
    const binding = 'osc(type: oscKind.sine, min: osc(type: oscKind.saw, max: 0.5), max: osc(type: oscKind.tri, min: 0.5))'
    for (const time of [0, 0.125, 0.3, 0.5, 0.9]) {
        const vector = frame(`${H}vecBound(dir: vec3(${binding}, 0, 0)).write(o0)`, time).first.dir
        const scalar = frame(`${H}vecBound(amount: ${binding}).write(o0)`, time).first.amount
        assertClose([vector[0]], [scalar], `the vector component equals the same binding on a ±1 float at ${time}`)
    }
})

test('MIDI and audio components with absent and changing input', () => {
    const absent = frame(`${H}vecBound(dir: vec3(midi(channel: 3), audio(band: audioBand.low), 0)).write(o0)`, 0.4).first.dir
    assertClose(absent, [-1, -1, 0], 'absent MIDI and audio select their min')
    const audio = new AudioState()
    audio.setBands(0.75, 0, 0)
    const live = frame(`${H}vecBound(dir: vec3(0, audio(band: audioBand.low), 0)).write(o0)`, 0.4, { audio })
    // Without a range, resolveUniformValue gives the binding's 0..1 value; the vector maps it once.
    const fraction = live.pipeline.resolveUniformValue(live.passes[0].uniforms.dir[1], 0.4)
    assert(fraction > 0, `the audio binding follows its input, got ${fraction}`)
    assertClose(live.first.dir, [0, -1 + 2 * fraction, 0], 'audio input maps through the component range')
    audio.setBands(0.25, 0, 0)
    const changed = live.pipeline.resolvePassUniforms(live.passes[0], 0.4).uniforms.dir[1]
    assert(changed < live.first.dir[1], `a lower input gives a lower component, got ${changed} after ${live.first.dir[1]}`)
})

test('the uniform upload receives three finite numbers, and the descriptors stay for later frames', () => {
    const { pipeline, passes } = frame(`${H}let s = osc(type: oscKind.saw)\nvecBound(dir: vec3(s, midi(channel: 1), audio(band: audioBand.high))).write(o0)`, 0)
    const pass = passes[0]
    const before = ir(pass.uniforms.dir)
    const seen = []
    for (const time of [0.1, 0.6, 0.1]) {
        const values = pipeline.resolvePassUniforms(pass, time).uniforms.dir
        assert(values.length === 3 && values.every(Number.isFinite), `finite upload at ${time}, got ${JSON.stringify(values)}`)
        seen.push(values.slice())
    }
    assertClose(seen[2], seen[0], 'a seek back gives the same vector')
    assertEqual(ir(pass.uniforms.dir), before, 'the compiled descriptors are unchanged by evaluation')
    assert(pipeline.isAutomationConfig(pass.uniforms.dir), 'a bound vector is not overwritten by setUniform')
    assert(!pipeline.isAutomationConfig([0, 1, 0]), 'a numeric vector still is')
})

test('a renamed pass uniform takes its parameter\'s component ranges', () => {
    const { first, second, passes } = frame(`${H}vecBound(dir: vec3(osc(type: oscKind.saw), 0, osc(type: oscKind.saw))).write(o0)`, 0.25)
    assertEqual(JSON.stringify(passes[1].uniformSpecs.renamedDir), JSON.stringify({ type: 'vec3', min: [-1, -1, -1], max: [1, 1, 1] }),
        'the renamed uniform carries the vec3 range')
    assertClose(second.renamedDir, first.dir, 'the renamed uniform evaluates as the parameter does')
})

test('audio components of a vec3 are capture requirements', () => {
    const { pipeline } = frame(`${H}vecBound(dir: vec3(0, audio(band: audioBand.raw, channel: 2, name: "Desk", id: "desk-1"), 0)).write(o0)`, 0)
    const requirements = pipeline.getAudioInputRequirements()
    assertEqual(JSON.stringify(requirements.selected.map(r => [r.id, r.channel, r.needsRaw])), '[["desk-1",2,true]]',
        'the selected device of a vec3 audio component is required')
})

test('a change to a component binding changes the recompile key', () => {
    const key = (src) => compiledRecompileKey(compileClean(src))
    const saw = key(`${H}vecBound(dir: vec3(0, osc(type: oscKind.saw), 0)).write(o0)`)
    assertEqual(key(`${H}vecBound(dir: vec3(0, osc(type: oscKind.saw), 0)).write(o0)`), saw, 'the same binding keeps the key')
    assert(key(`${H}vecBound(dir: vec3(0, osc(type: oscKind.sine), 0)).write(o0)`) !== saw, 'another oscillator kind changes the key')
    assert(key(`${H}vecBound(dir: vec3(0, 0.5, 0)).write(o0)`) !== saw, 'dropping the binding changes the key')
})

// ---------------------------------------------------------------------------
// Scene keywords

function sceneBuild(src) {
    const irValue = compileScene(compileClean(src))
    const tree = SceneTree.fromIR(irValue)
    return { ir: irValue, tree, bindings: collectBindings(tree) }
}

test('a node\'s pos, rot and scale accept vec3() with bound components beside the array form', () => {
    const array = sceneBuild(`${H}scene(group(id: "g", pos: [osc(type: oscKind.saw), 0, 0], rot: [0, osc(type: oscKind.saw), 0], scale: [1, 1, osc(type: oscKind.saw)], mesh("box"))).write(o0)`)
    const vector = sceneBuild(`${H}scene(group(id: "g", pos: vec3(osc(type: oscKind.saw), 0, 0), rot: vec3(0, osc(type: oscKind.saw), 0), scale: vec3(1, 1, osc(type: oscKind.saw)), mesh("box"))).write(o0)`)
    assertEqual(ir(vector.ir.nodes), ir(array.ir.nodes), 'the vec3 form compiles to the array form\'s nodes')
    assertEqual(vector.bindings.length, 3, 'three scene bindings')
    evaluateBindings(array.bindings, 0.25)
    evaluateBindings(vector.bindings, 0.25)
    const a = array.tree.getById('g'), v = vector.tree.getById('g')
    assertClose(v.position, a.position, 'position under the scene rule')
    assertClose(v.rotation, a.rotation, 'rotation under the scene rule')
    assertClose(v.scale, a.scale, 'scale under the scene rule')
    assertClose(v.position, [0.25, 0, 0], 'a position receives the 0..1 value as it is')
    assertClose(v.rotation, [0, 90, 0], 'a rotation maps 0..1 onto 0..360 degrees')
    const named = sceneBuild(`${H}let m = osc(type: oscKind.saw)\nscene(group(id: "g", rot: vec3(0, m, 0), mesh("box"))).write(o0)`)
    evaluateBindings(named.bindings, 0.5)
    assertClose(named.tree.getById('g').rotation, [0, 180, 0], 'a let name in a scene vec3 component')
    const numeric = sceneBuild(`${H}scene(mesh("box", pos: vec3(1, 2, 3))).write(o0)`)
    assertClose(numeric.tree.getMeshNodes()[0].position, [1, 2, 3], 'a numeric vec3 position')
})

test('keywords that take no descriptor, and a short vec3, are unchanged or refused', () => {
    const refused = (src, pattern) => {
        let message = null
        try { compileScene(compileClean(src)) } catch (error) { message = error.message }
        assert(message && pattern.test(message), `expected ${pattern} for ${src}, got ${message}`)
    }
    // Non-bindable scene keywords refuse vec3() calls; bindable light/camera vectors accept vec3().
    refused(`${H}scene(light(type: "point", falloff: vec3(1, 2, 3)), mesh("box")).write(o0)`, /Unsupported scene value 'Call'/)
    refused(`${H}scene(mesh("box", size: vec3(1, 2, 3))).write(o0)`, /Unsupported scene value 'Call'/)
    compileScene(compileClean(`${H}scene(light(type: "point", pos: vec3(0, 4, 0)), mesh("box")).write(o0)`))
    compileScene(compileClean(`${H}scene(light(type: "directional", dir: vec3(0, -1, 0)), mesh("box")).write(o0)`))
    // The camera keywords take vec3(), as the program camera's fields.
    compileScene(compileClean(`${H}scene(camera(pos: vec3(0, osc(type: oscKind.saw), 5)), mesh("box")).write(o0)`))
    refused(`${H}scene(mesh("box", pos: vec3(0, 1))).write(o0)`, /pos must contain exactly 3 values/)
    refused(`${H}scene(mesh("box", pos: vec3(0, "a", 0))).write(o0)`, /pos values must be finite numbers or osc\(\), midi\(\) or audio\(\)/)
})

// ---------------------------------------------------------------------------
// Round trip

test('every form round-trips: same IR after parse, unparse and parse, and a byte-identical second unparse', () => {
    const forms = [
        `${H}vecBound(dir: vec3(0, osc(type: oscKind.saw), 0.5)).write(o0)`,
        `${H}let sweep = osc(type: oscKind.saw, speed: 2)\nvecBound(dir: vec3(0, sweep, 0)).write(o0)`,
        `${H}vecBound(dir: vec3(midi(channel: 2, mode: midiMode.velocity), 0, 0)).write(o0)`,
        `${H}vecBound(dir: vec3(0, 0, audio(band: audioBand.low, min: 0.25))).write(o0)`,
        `${H}vecBound(dir: vec3(osc(type: oscKind.sine, min: osc(type: oscKind.saw)), osc(type: oscKind.tri), audio(band: audioBand.mid))).write(o0)`,
        `${H}let d = vec3(0.1, 0.2, 0.3)\nvecBound(dir: d).write(o0)`,
        `${H}let d = vec3(0, osc(type: oscKind.saw), 0)\nvecBound(dir: d).write(o0)`,
        `${H}let s = osc(type: oscKind.saw)\nlet d = vec3(s, 0, s)\nvecBound(spread: d).write(o0)`,
        `${H}scene(group(id: "g", rot: vec3(0, osc(type: oscKind.saw), 0), mesh("box", pos: vec3(1, 2, 3)))).write(o0)`,
        `${H}let m = osc(type: oscKind.saw)\nscene(group(id: "g", pos: vec3(m, 0, 0), mesh("box"))).write(o0)`
    ]
    for (const src of forms) {
        const first = compileClean(src)
        const once = unparse(first)
        const second = compileClean(once)
        const resolved = plans => JSON.stringify(plans, (key, value) =>
            key === '_ast' || key === 'loc' || key === 'rawKwargs' ? undefined : value)
        assertEqual(resolved(second.plans), resolved(first.plans), `preserve resolved bindings in ${JSON.stringify(src)}`)
        // rawKwargs records the authored spelling. Compare it with the same
        // program written using bare enum members, keeping the whole IR.
        const bare = compileClean(src.replace(/(?:oscKind|midiMode|audioBand)\./g, ''))
        assertEqual(ir(second.plans), ir(bare.plans), `the same IR for ${JSON.stringify(src)} after ${JSON.stringify(once)}`)
        if (/scene\(/.test(src)) {
            assertEqual(ir(compileScene(second)), ir(compileScene(first)), `the same scene IR for ${JSON.stringify(src)}`)
        }
        assertEqual(unparse(second), once, `a byte-identical second unparse for ${JSON.stringify(src)}`)
        assert(!once.includes('[object Object]'), `no object text in ${JSON.stringify(once)}`)
    }
})

test('the unparser writes each component back in its source form', () => {
    const once = unparse(compileClean(`${H}let sweep = osc(type: oscKind.saw)\nvecBound(dir: vec3(0, sweep, midi(channel: 2))).write(o0)`))
    assert(once.includes('vec3(0, sweep, midi(channel: 2))'), `the component forms are kept, got ${JSON.stringify(once)}`)
    const named = unparse(compileClean(`${H}let d = vec3(0, osc(type: oscKind.saw), 0)\nvecBound(dir: d).write(o0)`))
    assert(named.includes('let d = vec3(0, osc(type: saw), 0)') && named.includes('dir: d'),
        `a bound vec3 let is written back as itself, got ${JSON.stringify(named)}`)
})

// ---------------------------------------------------------------------------
// The demo's ProgramState, which loads every program the demo runs

// The real synth/solid and filter/grade, as the demo registers them.
for (const [namespace, name] of [['synth', 'solid'], ['filter', 'grade']]) {
    const exported = (await import(`../effects/${namespace}/${name}/definition.js`)).default
    const instance = typeof exported === 'function' ? new exported() : exported
    for (const key of [instance.func, `${namespace}.${instance.func}`, `${namespace}/${name}`]) registerEffect(key, instance)
    registerOp(`${namespace}.${instance.func}`, {
        name: instance.func,
        args: Object.entries(instance.globals || {}).map(([arg, spec]) => ({ name: arg, ...spec }))
    })
    if (namespace === 'synth') registerStarterOps([`${namespace}.${instance.func}`])
}

test('ProgramState keeps a bound vec3 when it loads a program, and later frames still evaluate it', () => {
    const times = [0, 0.25, 0.5]
    const load = (tint) => {
        const dsl = `search synth, filter\nsolid(color: [0.25, 0.25, 0.25]).grade(shadowTint: ${tint}).write(o0)\nrender(o0)`
        const graph = expand(compileClean(dsl))
        const pipeline = new Pipeline(graph, null)
        const renderer = Object.create(CanvasRenderer.prototype)
        renderer._pipeline = pipeline
        renderer._currentDsl = dsl
        const pass = graph.passes.find(p => p.effectKey === 'filter.grade' && 'shadowTint' in (p.uniforms || {}))
        assert(pass, 'the grade pass reads shadowTint')
        const at = (t) => Array.from(pipeline.resolvePassUniforms(pass, t).uniforms.shadowTint)
        const before = times.map(at)
        const state = new ProgramState({ renderer })
        state.fromDsl(dsl)
        return { state, at, before }
    }
    const numeric = load('vec3(0.9, 0.2, 0)')
    times.forEach((t, i) => assertClose(numeric.at(t), numeric.before[i], `the numeric vec3 after the load, at ${t}`))
    const bound = load('vec3(osc(type: oscKind.saw, offset: 0.9), osc(type: oscKind.saw, offset: 0.2), midi(channel: 1))')
    assert(ir(bound.before[0]) !== ir(bound.before[1]), `the binding moves between frames, got ${ir(bound.before)}`)
    times.forEach((t, i) => assertClose(bound.at(t), bound.before[i], `the bound vec3 after the load, at ${t}`))
    // A step's values written back, as an undo or a preset does, keep the binding.
    bound.state.setStepValues('step_1', bound.state.getStepValues('step_1'))
    times.forEach((t, i) => assertClose(bound.at(t), bound.before[i], `the bound vec3 after setStepValues, at ${t}`))
})

// ---------------------------------------------------------------------------
// The version 2 Portable format

test('a vec3 with bound components is expressible in a version 2 Portable package', () => {
    const pkg = JSON.parse(JSON.stringify({
        format: PORTABLE_FORMAT,
        version: PORTABLE_VERSION,
        name: 'Bound Vector Probe',
        func: 'boundVectorProbe',
        namespace: 'user',
        globals: {
            direction: { type: 'vec3', default: [0, 1, 0], min: [-1, -2, -3], max: [1, 2, 3], uniform: 'direction' }
        },
        passes: { main: { program: 'probe', outputs: { fragColor: 'outputTex' } } },
        defaultProgram: 'search user\nlet sweep = osc(type: oscKind.saw)\nboundVectorProbe(direction: vec3(sweep, 0, midi(channel: 1))).write(o0)'
    }))
    const { profile, definition, diagnostics } = normalizePortableDefinition(pkg)
    assertEqual(JSON.stringify(diagnostics), '[]', 'the package normalizes without diagnostics')
    assertEqual(profile, 'v2', 'a version 2 package')
    assertEqual(definition.defaultProgram, pkg.defaultProgram, 'the bound program text is kept')
    const direction = definition.globals.direction
    registerOp('user.boundVectorProbe', { name: 'boundVectorProbe', args: [{ name: 'direction', ...direction }] })
    registerStarterOps(['user.boundVectorProbe'])
    registerEffect('user.boundVectorProbe', { name: 'boundVectorProbe', globals: definition.globals, passes: [{ type: 'render', program: 'probe', outputs: { color: 'outputTex' } }] })
    const graph = expand(compileClean(definition.defaultProgram))
    const pass = graph.passes.find(p => p.uniforms?.direction)
    const values = new Pipeline(graph, null).resolvePassUniforms(pass, 0.5).uniforms.direction
    assertClose(values, [0, 0, -3], 'the package\'s per-component ranges apply to its bound components')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
