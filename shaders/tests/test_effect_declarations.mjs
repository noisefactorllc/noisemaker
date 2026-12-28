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

test('dimension expressions reject fields belonging to a different form', () => {
    for (const width of [
        { param: 'size', scale: -1 },
        { param: 'size', screenDivide: '' },
        { screenDivide: 'size', clamp: false },
        { scale: 1, multiply: NaN }
    ]) {
        assert.ok(validate({ textures: { cache: { width } } }).some(e => e.includes("Texture 'cache'.width")))
    }
})

test('slot layout map keys cannot be renamed by an embedded name', () => {
    const amount = { name: 'amount', slot: 0, components: 'x' }
    assert.deepEqual(validate({ uniformLayout: { amount } }), [])
    const errors = validate({ uniformLayout: { amount, other: { ...amount, slot: 1 } } })
    assert.ok(errors.some(e => e.includes("uniformLayout['other']") && e.includes('name')))
})

test('sampler inputs require texture globals', () => {
    const passes = [{ ...main, inputs: { mask: 'amount' } }]
    assert.deepEqual(validate({ globals: { amount: { type: 'surface', default: 'none' } }, passes }), [])
    assert.ok(validate({ globals: { amount: scalar }, passes }).some(e => e.includes("inputs['mask']")))
})

test('integer choices require integer values', () => {
    const choices = { first: 1, half: 1.5 }
    assert.ok(validate({ globals: { count: { type: 'int', default: 1, choices } } })
        .some(e => e.includes("choices['half']")))
})

test('dimension expressions check texture parameters, screen divisors and clamps', () => {
    const check = width => validate({ textures: { cache: { width } } })
    const param = { param: 'size', multiply: 2, default: 16, paramDefault: 8, inputOverride: 'inputTex' }
    for (const width of [1, '50%', param, { screenDivide: 'size' }, { scale: 1, clamp: { min: 1 } }]) {
        assert.deepEqual(check(width), [])
    }
    const label = "Texture 'cache'.width"
    checkCases(check, [
        [0, `${label}: dimension must be a positive finite number, keyword, percentage, or dimension expression`],
        ['wide', `${label}: invalid dimension 'wide'`],
        [false, `${label}: invalid dimension specification`],
        [{ ...param, typo: 1 }, `${label}: unknown dimension field 'typo'`],
        [{ ...param, inputOverride: '' }, `${label}: "inputOverride" must be a non-empty string`],
        [{ screenDivide: '' }, `${label}: "screenDivide" must be a non-empty string`],
        [{ scale: 1, clamp: [] }, `${label}: "clamp" must be an object`],
        [{ scale: 1, clamp: { min: 0 } }, `${label}: "clamp.min" must be a positive finite number`],
        [{ scale: 1, clamp: { typo: 1 } }, `${label}: unknown clamp field 'typo'`]
    ])
    for (const key of ['multiply', 'default', 'paramDefault']) {
        assert.deepEqual(check({ ...param, [key]: NaN }), [`${label}: "${key}" must be a finite number`])
    }
})

test('byte layouts validate their container, entries and duplicate names', () => {
    const check = uniformLayout => validate({ uniformLayout })
    const first = { name: 'amount', offset: 0, size: 4, type: 'float' }
    const next = { ...first, name: 'scale', offset: 4 }
    const bytes = { type: 'byte', layout: [first, next] }
    assert.deepEqual(check(bytes), [])
    checkCases(check, [
        [false, 'uniformLayout: must be an object or array layout'],
        [{ type: 'byte' }, 'uniformLayout: byte layout requires a "layout" array'],
        [{ ...bytes, typo: 1 }, "uniformLayout: unknown byte-layout field 'typo'"],
        [{ ...bytes, layout: [first, null] }, 'uniformLayout.layout[1]: entry must be an object'],
        [{ ...bytes, layout: [first, { ...next, typo: 1 }] }, "uniformLayout.layout[1]: unknown field 'typo'"],
        [{ ...bytes, layout: [{ offset: 0, size: 4, type: 'float' }] }, 'uniformLayout.layout[0]: missing "name" string'],
        [{ ...bytes, layout: [{ ...first, size: 0 }] }, 'uniformLayout.layout[0]: "size" must be a positive integer'],
        [{ ...bytes, layout: [{ name: 'amount', offset: 0, size: 4 }] }, 'uniformLayout.layout[0]: missing "type" string'],
        [{ ...bytes, layout: [first, { ...next, name: 'amount' }] },
            "uniformLayout: duplicate byte-layout entries 'amount' (offsets 0 and 4)"]
    ])
})

test('slot layouts check named entries and reject duplicate names across slots', () => {
    const check = uniformLayout => validate({ uniformLayout })
    const slot = { slot: 0, components: 'x' }
    const named = { name: 'amount', ...slot }
    assert.deepEqual(check({ amount: slot, scale: { ...slot, components: 'y' } }), [])
    checkCases(check, [
        [{ amount: null }, "uniformLayout['amount']: layout entry must be an object"],
        [{ amount: { ...slot, typo: 0 } }, "uniformLayout['amount']: unknown field 'typo'"],
        [{ amount: { ...slot, components: 'q' } }, `uniformLayout['amount']: "components" must be 1-4 characters from xyzw`],
        [[named, { ...named, slot: 1 }],
            "uniformLayout: duplicate layout entries 'amount' (slot 0 'x' and slot 1 'x')"]
    ])
})

test('enabledBy conditions check global references and fields inside each branch', () => {
    const check = enabledBy => validate({
        globals: { amount: scalar, value: { ...scalar, ui: { enabledBy } } }
    })
    const condition = { param: 'amount', gt: 0 }
    const label = "Global 'value'.ui"
    assert.deepEqual(check({ and: ['amount', { not: { or: [condition] } }] }), [])
    checkCases(check, [
        ['missing', `${label}: enabledBy references unknown global 'missing'`],
        [{ not: false }, `${label}: "enabledBy" must be a global name or condition object`],
        [{ not: condition, typo: 1 }, `${label}: unknown enabledBy field 'typo'`],
        [{ and: [condition], typo: 1 }, `${label}: unknown enabledBy field 'typo'`],
        [{ or: condition }, `${label}: "enabledBy.or" must be an array`],
        [{ ...condition, typo: 1 }, `${label}: unknown enabledBy field 'typo'`],
        [{ or: [{ param: 'absent', eq: 1 }] }, `${label}: enabledBy references unknown global 'absent'`]
    ])
})

test('global declarations require known types, binding names and resource behaviors', () => {
    assert.deepEqual(validate({ globals: [] }), ['"globals" must be an object'])
    assert.deepEqual(validateValue({ ...scalar, inheritsSeed: true, uniform: 'uValue', define: 'VALUE' }), [])
    assert.deepEqual(validateValue({ type: 'surface', unset: 'chain', default: 'inputTex' }), [])
    checkCases(validateValue, [
        [null, "Global 'value': must be an object"],
        [{ ...scalar, typo: 1 }, "Global 'value': unknown field 'typo'"],
        [{ type: 'unknown' }, "Global 'value': Unknown type 'unknown'"],
        [{ ...scalar, inheritsSeed: false }, `Global 'value': "inheritsSeed" must be true when present`],
        [{ type: 'surface', unset: 'empty' }, `Global 'value': "unset" must be one of chain, black, own, named`]
    ])
    for (const key of ['uniform', 'define', 'colorModeUniform']) {
        assert.deepEqual(validateValue({ ...scalar, [key]: '' }), [`Global 'value': "${key}" must be a non-empty string`])
    }
})

test('choice menus validate value types, enum tables and display order', () => {
    const menu = { ...scalar, choices: { 'Size:': null, half: 0.5, full: 1 } }
    assert.deepEqual(validateValue({ ...menu, displayOrder: ['Size:', 'half', 'full'] }), [])
    assert.deepEqual(validateValue({ type: 'string', choices: { red: 'r' } }), [])
    assert.deepEqual(validateValue({ type: 'int', enum: 'oscKind' }), [])
    checkCases(validateValue, [
        [{ ...scalar, choices: [] }, `Global 'value': "choices" must be an object mapping names to values`],
        [{ type: 'string', choices: { red: 1 } }, "Global 'value': choices['red'] must be a string for type 'string'"],
        [{ ...scalar, choices: { half: '0.5' } }, "Global 'value': choices['half'] must be a number or null"],
        [{ ...menu, default: 0 }, "Global 'value': default 0 is not among the declared choice values"],
        [{ ...scalar, enum: '' }, `Global 'value': "enum" must be a non-empty string`],
        [{ type: 'int', enum: 'oscKind.sine' }, "Global 'value': enum 'oscKind.sine' does not resolve to a std enum table"],
        [{ ...menu, displayOrder: [] }, `Global 'value': "displayOrder" must be a non-empty array of strings`],
        [{ ...scalar, displayOrder: ['half'] }, `Global 'value': "displayOrder" requires "choices" or "enum"`],
        [{ ...menu, displayOrder: [':', 'half', 'full'] }, `Global 'value': "displayOrder" header ':' must have a non-empty label`]
    ])
})

test('effect metadata checks definition shape, mesh names, loop levels and tiling', () => {
    checkCases(validateEffectDefinition, [
        [[], 'Effect definition must be a plain object or Effect instance, not an array'],
        [42, 'Effect definition must be a plain object or Effect instance, not number']
    ])
    assert.deepEqual(validate({
        description: 'Probe', tags: [], loopLevel: 'exact', hidden: false,
        externalMesh: 'model', builtinMeshes: { plane: 'quad' }
    }), [])
    assert.deepEqual(validate({ tiling: 'exact' }), [])
    for (const key of ['namespace', 'func', 'deprecatedBy', 'externalMesh']) {
        assert.deepEqual(validate({ [key]: '' }), [`"${key}" must be a non-empty string`])
    }
    checkCases(validate, [
        [{ description: false }, '"description" must be a string'],
        [{ feature: 'missing' }, '"feature" must be a feature ID of the stability registry, got "missing"'],
        [{ tags: 'filter' }, '"tags" must be an array of tag strings'],
        [{ tags: ['not-a-tag'] }, "Unknown tag 'not-a-tag'"],
        [{ loopLevel: 'invalid' }, '"loopLevel" must be one of: noise, exact'],
        [{ hidden: 1 }, '"hidden" must be a boolean'],
        [{ builtinMeshes: [] }, '"builtinMeshes" must be an object'],
        [{ builtinMeshes: { plane: '' } }, "builtinMeshes['plane'] must be a non-empty string"],
        [{ tiling: 'invalid' }, 'tiling must be one of exact, overlap, none'],
        [{ tiling: 'exact', externalMesh: 'model' },
            `tiling "exact" contradicts effect state/history: reads host-filled mesh geometry ('model')`]
    ])
})

test('cooperating groups use unique names and declare global texture access', () => {
    const check = cooperatingGroups => validate({ cooperatingGroups })
    const owner = { group: 'trail', role: 'owner', resources: { global_trail: 'write' } }
    assert.deepEqual(check([owner]), [])
    checkCases(check, [
        [[], '"cooperatingGroups" must be a non-empty array'],
        [[null], 'cooperatingGroups[0]: must be an object'],
        [[{ ...owner, typo: 1 }], "cooperatingGroups[0]: unknown field 'typo'"],
        [[owner, { ...owner, role: 'reader' }], "cooperatingGroups[1]: duplicate group 'trail'"],
        [[{ ...owner, resources: { global_: 'write' } }],
            "cooperatingGroups[0]: resource 'global_' must be a global_* texture name"],
        [[{ ...owner, resources: { global_trail: 'invalid' } }],
            "cooperatingGroups[0]: resource 'global_trail' role 'invalid' must be one of read, write, read-write, host-filled"]
    ])
})
