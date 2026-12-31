import assert from 'node:assert/strict'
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
Object.assign(ui, {
    _dependentControls: [{ element, effectKey: 'step_0', enabledBy: focal }],
    _programState: {
        getStepValues: key => ({ ...states[key], aperture: states[key].aperture.value }),
        getAllStepValues: () => states
    }
})
ui._updateDependentControls()
assert.equal(element.classList.has('disabled'), false, 'a variable-bound aperture keeps focal dist live')
assert.equal(element.inert, false)
states.step_0.aperture = 0
ui._updateDependentControls()
assert.equal(element.classList.has('disabled'), true, 'aperture 0 closes focal dist')
assert.equal(element.inert, true)

// Particle maps can be inherited even when the argument says "none".
const none = { kind: 'output', name: 'none' }
const binding = { stepIndex: 1, effectNamespace: 'points', inputs: { diffuseTex: 'global_o1' }, uniforms: { diffuseActive: 0 } }
states.step_1 = { diffuseTex: none }
ui._renderer = { pipeline: { graph: { passes: [null, {}, binding] } } }
ui._dependentControls = [{ element, effectKey: 'step_1', enabledBy: { param: 'diffuseTex', neq: 'none' } }]
for (const active of [0, 1, 0]) {
    binding.uniforms.diffuseActive = active
    ui._updateDependentControls()
    assert.equal(element.inert, !active)
    assert.equal(states.step_1.diffuseTex, none)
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
