import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DISCRETE_INT_LIMIT } from '../src/lang/discrete-int.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'

const main = { program: 'main', outputs: { fragColor: 'outputTex' } }
const scalar = { type: 'float', default: 0.5 }

function validate(fields) {
    return validateEffectDefinition({
        name: 'Probe', namespace: 'filter', func: 'probe', passes: [main], ...fields
    })
}

function checkCases(check, cases) {
    for (const [fields, message] of cases) {
        assert.deepEqual(check(fields), [message])
    }
}

test('shader programs and layouts must be maps keyed by program name', () => {
    assert.deepEqual(validate({
        shaders: { main: {} },
        passes: [{ ...main, type: 'compute', entryPoint: 'update' }],
        uniformLayouts: { main: [{ name: 'amount', slot: 0, components: 'x' }] }
    }), [])
    checkCases(validate, [
        [{ shaders: [] }, '"shaders" must be an object mapping program names to shader maps'],
        [{ shaders: { main: [] } }, "shaders['main'] must be an object"],
        [{ uniformLayouts: [] }, '"uniformLayouts" must be an object mapping program names to layouts'],
        [{ defaultProgram: false }, '"defaultProgram" must be a string']
    ])
})

test('pass metadata and binding errors identify the offending pass', () => {
    const check = fields => validate({ passes: [main, { ...main, ...fields }] })
    assert.deepEqual(check({ name: 'copy', type: 'render', drawMode: 'triangles', count: 'auto' }), [])
    checkCases(check, [
        [{ typo: true }, "Pass 1: unknown field 'typo'"],
        [{ name: '' }, 'Pass 1: "name" must be a non-empty string'],
        [{ entryPoint: '' }, 'Pass 1: "entryPoint" must be a non-empty string'],
        [{ type: 'vertex' }, "Pass 1: unknown pass type 'vertex'"],
        [{ drawMode: 'lines' }, "Pass 1: unknown drawMode 'lines'"],
        [{ count: 0 }, `Pass 1: "count" must be a positive integer, 'auto', 'screen', or 'input'`],
        [{ viewport: { size: 1 } }, "Pass 1.viewport: unknown field 'size'"],
        [{ conditions: [] }, 'Pass 1: "conditions" must be an object'],
        [{ conditions: { runIf: {} } }, 'Pass 1.conditions.runIf must be an array'],
        [{ conditions: { skipIf: [false] } }, 'Pass 1.conditions.skipIf: condition must be an object'],
        [{ inputs: { mask: '' } }, "Pass 1: inputs['mask'] must be a non-empty texture reference string"],
        [{ outputs: { fragColor: null } }, "Pass 1: outputs['fragColor'] must be a non-empty texture reference string"]
    ])
    for (const key of ['inputs', 'outputs', 'uniforms', 'defines', 'storageBuffers', 'storageTextures']) {
        assert.deepEqual(check({ [key]: [] }), [`Pass 1: "${key}" must be an object`])
    }
})

test('texture inputs resolve declared and external names, output surfaces and sampler types', () => {
    const check = (mask, samplerTypes) => validate({
        textures: { cache: { format: 'rgba16f' } },
        textures3d: { volume: { depth: 8 } },
        externalTexture: 'cameraFrame',
        passes: [{ ...main, inputs: { mask }, samplerTypes }]
    })
    for (const mask of ['cache', 'volume', 'cameraFrame', 'o0', 'o7']) {
        assert.deepEqual(check(mask, { mask: 'nearest' }), [])
    }
    assert.deepEqual(check('o8'), ["Pass 0: inputs['mask'] references unsupported texture 'o8'"])
    assert.deepEqual(check('cache', []), [
        'Pass 0: "samplerTypes" must be an object mapping sampler names to sampler types'
    ])
    assert.deepEqual(check('cache', { mask: 'linear' }), [
        "Pass 0: samplerTypes 'mask' must be one of default, nearest, repeat, mipmap"
    ])
    checkCases(validate, [
        [{ textures: [] }, '"textures" must be an object'],
        [{ textures: { cache: false } }, "Texture 'cache': must be an object"],
        [{ textures: { cache: { format: 'invalid' } } }, "Texture 'cache': unknown format 'invalid'"],
        [{ textures3d: { volume: { is3D: 1 } } }, `Texture 'volume': "is3D" must be a boolean`]
    ])
})

function validateValue(value) {
    return validate({ globals: { value } })
}

test('uniform defaults match the declared type', () => {
    for (const [type, value, reason] of [
        ['float', Infinity, 'a finite number'],
        ['int', DISCRETE_INT_LIMIT, `a finite integer with |value| < ${DISCRETE_INT_LIMIT}`],
        ['boolean', 0, 'a boolean'],
        ['color', '#ff0', "a 3-component color array or '#rrggbb' string"],
        ['string', 0, 'a string'],
        ['surface', false, 'a string']
    ]) {
        assert.deepEqual(validateValue({ type, default: value }), [`Global 'value': "default" must be ${reason}`])
    }
    assert.deepEqual(validateValue({ type: 'member', default: 'std.missing' }), [
        `Global 'value': "default" 'std.missing' does not resolve to a std enum value`
    ])
})

test('numeric controls enforce integer precision and scalar range endpoints', () => {
    const limit = DISCRETE_INT_LIMIT
    assert.deepEqual(validateValue({ type: 'int', min: 1 - limit, default: limit - 1, max: limit - 1, step: 1 }), [])
    checkCases(validateValue, [
        [{ type: 'int', max: limit }, `Global 'value': "max" must be a finite integer with |value| < ${limit} for type 'int'`],
        [{ type: 'int', step: 0 }, `Global 'value': "step" must be a positive integer with value < ${limit} for type 'int'`],
        [{ ...scalar, step: NaN }, `Global 'value': "step" must be a finite number`],
        [{ ...scalar, min: [0] }, `Global 'value': "min" must be a finite number for scalar type 'float'`],
        [{ ...scalar, max: Infinity }, `Global 'value': "max" must be a finite number`],
        [{ ...scalar, min: 1 }, "Global 'value': default 0.5 is below the declared min 1"],
        [{ ...scalar, max: 0 }, "Global 'value': default 0.5 is above the declared max 0"],
        [{ ...scalar, min: 1, max: 2 }, "Global 'value': default 0.5 is outside the declared range [1, 2]"],
        [{ type: 'vec2', min: [1, 3], max: [2, 2] }, `Global 'value': "min" must not exceed "max"`]
    ])
})

test('control metadata validates control kinds, labels and boolean flags', () => {
    const check = ui => validateValue({ ...scalar, ui })
    assert.deepEqual(check({ control: 'slider', hidden: false, hint: 'Amount' }), [])
    checkCases(check, [
        [[], "Global 'value'.ui: must be an object"],
        [{ typo: true }, "Global 'value'.ui: unknown field 'typo'"],
        [{ control: 'dial' }, "Global 'value'.ui: unknown control 'dial'"],
        [{ control: 'surface' }, `Global 'value': ui.control "surface" is only valid for surface, volume, or geometry globals`]
    ])
    for (const key of ['hidden', 'multiline', 'resetOnChange']) {
        assert.deepEqual(check({ [key]: 1 }), [`Global 'value'.ui: "${key}" must be a boolean`])
    }
    for (const key of ['category', 'hint', 'format', 'buttonLabel']) {
        assert.deepEqual(check({ [key]: '' }), [`Global 'value'.ui: "${key}" must be a non-empty string`])
    }
})

test('parameter aliases bind to declared globals', () => {
    const check = paramAliases => validate({ globals: { amount: scalar }, paramAliases })
    assert.deepEqual(check({ strength: 'amount' }), [])
    checkCases(check, [
        [[], '"paramAliases" must be an object mapping aliases to global names'],
        [{ strength: '' }, "paramAliases['strength'] must be a non-empty string"],
        [{ strength: 'absent' }, "paramAliases['strength'] references unknown global 'absent'"]
    ])
})
