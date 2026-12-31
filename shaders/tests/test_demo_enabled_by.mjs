import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compileGraph, mergeIntoEnums, stdEnums } from '../src/index.js'
import { UIController } from '../../demo/shaders/lib/demo-ui.js'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'
import { ControlFactory } from '../../demo/shaders/lib/control-factory.js'
import { HandfishControlFactory } from '../../demo/shaders/lib/handfish-control-factory.js'

// A condition on a parameter that an oscillator, MIDI, audio or a variable
// drives has no single value to test, so the gate stays open while the
// source moves the parameter.
const ui = Object.create(UIController.prototype)
const enabled = (condition, params) => ui._evaluateEnableCondition(condition, params)

const lfo = { type: 'Oscillator', min: 1, max: 5 }
const knob = { type: 'Midi', channel: 1 }
const beat = { _ast: { type: 'Audio' } }
const bound = { _varRef: 'osc1', value: 0 }
const focal = { and: ['viewMode', { param: 'aperture', gt: 0 }] }
const refract = { and: [{ param: 'refractAAmt', gt: 0 }, { param: 'blendMode', neq: 100 }] }

assert.equal(enabled(focal, { viewMode: 2, aperture: 1.5 }), true)
assert.equal(enabled(focal, { viewMode: 2, aperture: 0 }), false)
assert.equal(enabled(focal, { viewMode: 0, aperture: 1.5 }), false)
for (const aperture of [lfo, knob, beat, bound]) {
    assert.equal(enabled(focal, { viewMode: 2, aperture }), true, `focal dist is live under ${JSON.stringify(aperture)}`)
}
assert.equal(enabled(focal, { viewMode: 0, aperture: lfo }), false, 'the flat view still closes focal dist')
assert.equal(enabled(refract, { refractAAmt: lfo, blendMode: 100 }), false, 'cloak still closes refract direction')
assert.equal(enabled(refract, { refractAAmt: lfo, blendMode: 10 }), true)
assert.equal(enabled({ not: { param: 'a', eq: 1 } }, { a: lfo }), true)
assert.equal(enabled({ or: [{ param: 'a', eq: 1 }, { param: 'b', gt: 2 }] }, { a: 0, b: lfo }), true)
assert.equal(enabled('flag', { flag: bound }), true)

// The demo binds a let-variable as { _varRef, value }; getStepValues unwraps it
// to the sampled value, so the dependent controls must read the stored binding.
const element = { classList: new Set(), setAttribute() {} }
element.classList.remove = element.classList.delete
const states = { step_0: { viewMode: 2, aperture: bound } }
const passes = [null, {}]
const state = new ProgramState({ renderer: { pipeline: { graph: { passes } } } })
state._stepStates.set('step_0', { stepIndex: 0, effectKey: 'render.pointsRender', values: states.step_0 })
Object.assign(ui, {
    _dependentControls: [{ element, effectKey: 'step_0', enabledBy: focal }],
    _programState: state
})
ui._updateDependentControls()
assert.equal(element.classList.has('disabled'), false, 'a variable-bound aperture keeps focal dist live')
assert.equal(element.inert, false)
states.step_0.aperture = 0
ui._updateDependentControls()
assert.equal(element.classList.has('disabled'), true, 'aperture 0 closes focal dist')
assert.equal(element.inert, true)

// A validated literal alias can close a gate. The same sampled value on
// a live driver cannot. Reading the condition must not rewrite either one.
states.step_0.aperture = { _varRef: 'k', value: 0 }
for (const [arg, closed] of [
    [{ _varRef: 'k', value: 0 }, true],
    [{ _varRef: 'k', ...lfo }, false],
    [{ _varRef: 'k', value: 0, ...beat }, false],
    [{ _varRef: 'k', value: 0, ...knob }, false],
    [{ _varRef: 'other', value: 0 }, false],
]) {
    state._structure[0] = { args: { aperture: arg } }
    ui._updateDependentControls()
    assert.equal(element.inert, closed, JSON.stringify(arg))
    assert.equal(states.step_0.aperture._varRef, 'k')
}

// Particle maps can be inherited even when the argument says "none".
const none = { kind: 'output', name: 'none' }
const binding = { stepIndex: 1, effectKey: 'points.life', inputs: { diffuseTex: 'global_o1' }, uniforms: { diffuseActive: 0 } }
states.step_1 = { diffuseTex: none }
passes.push(binding)
ui._dependentControls = [{ element, effectKey: 'step_1', enabledBy: { param: 'diffuseTex', neq: 'none' } }]
for (const effectKey of ['points.life', 'flows.apertureInk']) {
    state._stepStates.set('step_1', { effectKey, stepIndex: 1, values: states.step_1 })
    binding.effectKey = effectKey
    for (const active of [0, 1, 0]) {
        binding.uniforms.diffuseActive = active
        ui._updateDependentControls()
        assert.equal(element.inert, !active)
        assert.equal(states.step_1.diffuseTex, none)
    }
}

// An explicit none remains empty when a different input is wired inline.
state._stepStates.set('step_2', { stepIndex: 2, effectKey: 'mixer.channelCombine', values: { rTex: none, gTex: none } })
passes.push({ stepIndex: 2, effectKey: 'mixer.channelCombine', inlineInputs: { gTex: 'node_0_out' } })
passes.push({ stepIndex: 2, effectKey: 'other.effect', inlineInputs: { rTex: 'node_0_out' } })
for (const param of ['rTex', 'gTex']) {
    const enabledBy = { param, neq: 'none' }
    ui._dependentControls = [{ element, effectKey: 'step_2', enabledBy }]
    ui._updateDependentControls()
    assert.equal(element.inert, param === 'rTex', param)
    assert.equal(UIController.evaluateEnableCondition(enabledBy, state.getControlValues('step_2')), !element.inert)
    assert.equal(state.getAllStepValues().step_2[param], none)
}

// An inline surface can be present in the DSL but resolve to no texture.
{
    const root = fileURLToPath(new URL('../../', import.meta.url))
    mergeIntoEnums(stdEnums)
    for (const id of ['synth/solid', 'mixer/channelCombine', 'synth/subdivide', 'synth/navierStokes',
        'render/pointsEmit', 'flows/catherineWheel', 'render/pointsRender']) {
        await registerCatalogEffect(root, id, id.startsWith('synth/') || id === 'mixer/channelCombine')
    }
    for (const [chain, input, control] of [
        ['channelCombine(rTex: SOURCE)', 'rTex', 'rLevel'],
        ['subdivide(colorTex: SOURCE, inputMix: 40)', 'colorTex', 'wrap'],
        ['navierStokes(forceTex: SOURCE)', 'forceTex', 'inputDye'],
        ['solid().pointsEmit().catherineWheel(forceTex: SOURCE).pointsRender()', 'forceTex', 'inputDye'],
    ]) {
        for (const skip of [false, true]) {
            const source = skip ? 'solid(_skip: true)' : 'solid()'
            const dsl = 'search synth, mixer, render, flows\n' + chain.replace('SOURCE', source) + '.write(o0)\nrender(o0)'
            const renderer = { currentDsl: dsl, pipeline: { graph: compileGraph(dsl), broadcastChainScopedParam() {} } }
            const program = new ProgramState({ renderer })
            program.fromDsl(dsl)
            const key = program.getStepKeys().find(k => program.getEffectDef(k)?.globals?.[control])
            const before = program.toDsl()
            const gate = program.getEffectDef(key).globals[control].ui.enabledBy
            assert.equal(enabled(gate, program.getControlValues(key)), !skip, dsl)
            assert.equal(program.getValue(key, input).kind, 'temp')
            assert.equal(program.toDsl(), before)
        }
    }
}

// An own pass identity never authorizes inherited shader bindings.
state._stepStates.set('step_3', { stepIndex: 3, effectKey: 'flows.riptide', values: { diffuseTex: none } })
passes.push(Object.assign(Object.create({
    inputs: { diffuseTex: 'other' }, outputs: { outXYZ: 'xyz' }, uniforms: { diffuseActive: 1, particleAdvanced: 1 },
}), { stepIndex: 3, effectKey: 'flows.riptide' }))
assert.equal(state.getControlValues('step_3').diffuseTex, 'none')
assert.equal(state.isControlActiveInChain('step_3', 'sourceMix'), true)

// Only the first writer can use source width, even with a live source mix.
const flow = { stepIndex: 4, effectKey: 'flows.riptide' }
state._stepStates.set('step_4', { ...flow, values: { sourceMix: bound, diffuseTex: none } })
const uniforms = { particleAdvanced: 0, diffuseActive: 1 }
passes.push({ ...flow, inputs: { diffuseTex: 'global_o1' }, outputs: { outXYZ: 'xyz' }, uniforms })
ui._dependentControls = [{ element, effectKey: 'step_4', paramKey: 'width', enabledBy: { param: 'sourceMix', gt: 0 } }]
for (const advanced of [0, 1, 0]) {
    uniforms.particleAdvanced = advanced
    ui._updateDependentControls()
    assert.equal(element.inert, advanced === 1)
    const values = state.getControlValues('step_4')
    assert.equal(values.sourceMix, advanced ? 0 : bound)
    assert.equal(values.diffuseTex, 'global_o1')
    assert.equal(state.getAllStepValues().step_4.sourceMix, bound)
}

// A Z-only width needs both source placement and emitter depth. Unknown
// depth must leave the control editable until the graph supplies it.
const column = { stepIndex: 5, effectKey: 'flows.fluorescentColumn' }
const columnValues = { sourceMix: 1 }
state._stepStates.set('step_5', { ...column, values: columnValues })
const writer = { ...column, outputs: { outXYZ: 'xyz' } }
passes.push(writer)
ui._dependentControls = [{ element, effectKey: 'step_5', paramKey: 'width', enabledBy: { param: 'sourceMix', gt: 0 } }]
for (const [particleDepth, sourceMix, particleAdvanced, active] of [
    [undefined, 1, 0, true], [0, 1, 0, false], [0.4, 1, 0, true],
    [0.4, 0, 0, false], [0.4, 1, 1, false], [beat, 1, 0, true],
]) {
    writer.uniforms = { particleDepth, particleAdvanced }
    columnValues.sourceMix = sourceMix
    ui._updateDependentControls()
    assert.equal(element.inert, !active)
}

// A chain dependency also applies when the control has no local gate.
ui._dependentControls = [{ element, effectKey: 'step_0', paramKey: 'sourceMix' }]
for (const active of [false, true]) {
    ui._programState.isControlActiveInChain = (step, key) => {
        assert.equal(step, 'step_0')
        assert.equal(key, 'sourceMix')
        return active
    }
    ui._updateDependentControls()
    assert.equal(element.inert, !active)
    assert.equal(element.classList.has('disabled'), !active)
}

// Prototype isolation, null params, non-string condition.param, and cycle safety (GAP-358)
const np = Object.create(null)
assert.equal(enabled('toString', {}), false, 'inherited Object.prototype.toString must not satisfy string condition')
assert.equal(enabled('constructor', {}), false, 'inherited Object.prototype.constructor must not satisfy string condition')
assert.equal(enabled({ param: 'toString' }, {}), false, 'inherited Object.prototype.toString must not satisfy object condition')
assert.equal(enabled('a', null), false, 'null params must not throw on string condition')
assert.equal(enabled('a', undefined), false, 'undefined params must not throw on string condition')
assert.equal(enabled({ param: 'a', eq: 1 }, null), false, 'null params must not throw on object condition')
assert.equal(enabled({ param: np, eq: 1 }, {}), true, 'null-prototype condition.param must not throw TypeError')
assert.equal(enabled({ param: Symbol('p'), eq: 1 }, {}), true, 'Symbol condition.param must not throw TypeError')

const cycNot = {}
cycNot.not = cycNot
assert.equal(typeof enabled(cycNot, {}), 'boolean', 'cyclic not condition must terminate without stack overflow')

const cycAnd = {}
cycAnd.and = [cycAnd]
assert.equal(typeof enabled(cycAnd, {}), 'boolean', 'cyclic and condition must terminate without stack overflow')

const cycOr = {}
cycOr.or = [cycOr]
assert.equal(typeof enabled(cycOr, {}), 'boolean', 'cyclic or condition must terminate without stack overflow')

// Non-cyclic shared DAG sub-condition must evaluate accurately in both branches
const shared = { param: 'a', eq: 1 }
assert.equal(enabled({ and: [shared, shared] }, { a: 0 }), false, 'shared DAG sub-condition must not false-positive as cycle')
assert.equal(enabled({ and: [shared, shared] }, { a: 1 }), true, 'shared DAG sub-condition evaluates true when satisfied')

// GAP-354: ProgramState non-string paramName guards and a safe ControlFactory _valuesEqual
{
    const ps = new ProgramState()
    ps.setValue('step_0', 'x', 1)
    assert.equal(ps.getValue('step_0', 'x'), 1)
    const np = Object.create(null)
    assert.equal(ps.getValue('step_0', np), undefined)
    assert.equal(ps.getValue('step_0', Symbol('x')), undefined)
    assert.equal(ps.getValue('step_0', 123), undefined)
    assert.doesNotThrow(() => ps.setValue('step_0', np, 2))
    assert.doesNotThrow(() => ps.setValue('step_0', Symbol('y'), 3))
    assert.doesNotThrow(() => ps.setValue('step_0', 123, 4))
    assert.equal(ps.getValue('step_0', 'x'), 1)

    const prevDoc = globalThis.document
    globalThis.document = {
        createElement(tag) {
            return {
                tagName: tag,
                type: '',
                className: '',
                value: '',
                dataset: {},
                setAttribute(k, v) { this[k] = v },
                addEventListener() {}
            }
        }
    }
    try {
        const cf = new ControlFactory()
        const hcf = new HandfishControlFactory()

        const c1 = cf.createColorPicker({ value: [0, 0.5, 1] })
        assert.equal(c1.element.value, '#0080ff')
        assert.equal(cf.createColorPicker({ value: [2, -1, Infinity] }).element.value, '#ff0000')
        assert.equal(cf.createColorPicker({ value: [-Infinity, NaN, 1.5] }).element.value, '#0000ff')
        assert.equal(cf.createColorPicker({ value: [Object.create(null), Symbol('g'), 1n] }).element.value, '#000000')
        assert.equal(cf.createColorPicker({ value: null }).element.value, '#000000')
        c1.setValue([2, -1, Infinity])
        assert.equal(c1.element.value, '#ff0000')
        c1.setValue([-Infinity, NaN, 0.5])
        assert.equal(c1.element.value, '#000080')

        const h1 = hcf.createColorPicker({ value: [0, 0.5, 1] })
        assert.equal(h1.element.value, '#0080ff')
        assert.equal(hcf.createColorPicker({ value: [2, -1, Infinity] }).element.value, '#ff0000')
        assert.equal(hcf.createColorPicker({ value: [-Infinity, NaN, 1.5] }).element.value, '#0000ff')
        assert.equal(hcf.createColorPicker({ value: [Object.create(null), Symbol('g'), 1n] }).element.value, '#000000')
        assert.equal(hcf.createColorPicker({ value: null }).element.value, '#000000')
        h1.setValue([2, -1, Infinity])
        assert.equal(h1.element.value, '#ff0000')
        h1.setValue([-Infinity, NaN, 0.5])
        assert.equal(h1.element.value, '#000080')

        const cycA = { label: 'loop' }
        cycA.self = cycA
        const cycB = { label: 'loop' }
        cycB.self = cycB
        const cycDiff = { label: 'other' }
        cycDiff.self = cycDiff

        assert.equal(cf._valuesEqual(cycA, {}), false)
        assert.equal(cf._valuesEqual(cycA, cycB), true)
        assert.equal(cf._valuesEqual(cycA, cycDiff), false)
        assert.equal(cf._valuesEqual({ a: 1n }, { a: 1n }), true)
        assert.equal(cf._valuesEqual({ a: 1n }, { a: 2n }), false)
        assert.equal(cf._valuesEqual([1, 2n], [1, 2n]), true)
        assert.equal(cf._valuesEqual([1, 2n], [1, 3n]), false)
        assert.equal(cf._valuesEqual(Object.create(null), Object.create(null)), true)
    } finally {
        if (prevDoc === undefined) {
            delete globalThis.document
        } else {
            globalThis.document = prevDoc
        }
    }
}

console.log('PASS demo enabledBy gates stay open while an automation drives their condition')
