import assert from 'node:assert/strict'
import { test } from 'node:test'

import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { getAllEffects, getEffect, registerEffect, unregisterEffect, withEffectsMap } from '../src/runtime/registry.js'
import { extractShadersPragma } from '../src/runtime/shaders-pragma.js'
import { getNamespaceDescription, getTagDefinition, registerNamespace, validateTags } from '../src/runtime/tags.js'

test('nested effect stores restore the enclosing registration after a throw', () => {
    const original = getAllEffects()
    const outer = new Map()
    const first = { name: 'First' }
    const second = { name: 'Second' }
    const key = 'user.probe'
    const failure = new Error('interrupted registration')
    withEffectsMap(outer, () => {
        registerEffect(key, first)
        assert.throws(() => withEffectsMap(new Map(), () => {
            assert.equal(getEffect(key), undefined)
            registerEffect(key, first)
            registerEffect(key, second)
            assert.equal(getEffect(key), second)
            assert.equal(unregisterEffect(key), true)
            assert.equal(unregisterEffect(key), false)
            assert.equal(getEffect(key), undefined)
            throw failure
        }), error => error === failure)
        assert.equal(getAllEffects(), outer)
        assert.equal(getEffect(key), first)
    })
    assert.equal(getAllEffects(), original)
})

test('shader version extraction ignores comments and identifiers but reports an unsupported directive', () => {
    assert.equal(extractShadersPragma('search synth\n/* shaders 2 */\nnoise().write(o0)'), null)
    assert.equal(extractShadersPragma('search synth\nlet shaders = 4\nnoise(scaleX: shaders).write(o0)'), null)
    assert.throws(() => extractShadersPragma('search synth\nshaders 2.0.0\nnoise().write(o0)'), error => {
        assert.equal(error.diagnostic.code, 'P014')
        assert.deepEqual(error.diagnostic.location, { line: 2, column: 9 })
        return true
    })
})

test('tag validation retains invalid values in order without coercing them to tag IDs', () => {
    const unknown = Object.create(null)
    const invalid = [['color'], unknown, 'missing', null, 'missing']
    assert.equal(getTagDefinition('color').id, 'color')
    for (const id of invalid) assert.equal(getTagDefinition(id), null)
    assert.deepEqual(validateTags(['color', ...invalid, 'video']), { valid: false, invalidTags: invalid })
    assert.deepEqual(validateTags(unknown), { valid: false, invalidTags: [] })
})

test('a built-in namespace rejects even an identical registration', () => {
    const { description } = getNamespaceDescription('filter')
    assert.throws(() => registerNamespace('filter', { description }), {
        message: "Cannot register namespace 'filter': built-in namespace"
    })
})

const pass = { program: 'main', outputs: { fragColor: 'outputTex' } }
const effect = { name: 'Probe', namespace: 'filter', func: 'probe', passes: [pass] }

test('byte layouts require a safe exclusive end offset', () => {
    const check = offset => validateEffectDefinition({
        ...effect,
        uniformLayout: { type: 'byte', layout: [{ name: 'gain', type: 'float', offset, size: 4 }] }
    })
    assert.deepEqual(check(Number.MAX_SAFE_INTEGER - 4), [])
    assert.deepEqual(check(Number.MAX_SAFE_INTEGER - 3), [
        'uniformLayout.layout[0]: byte range exceeds the safe integer limit'
    ])
})

test('effect validation identifies the field responsible for each schema error', () => {
    const scalar = { type: 'float', default: 0.5, uniform: 'amount' }
    const cycle = {}
    cycle.not = cycle
    const layout = [
        { name: 'amount', type: 'vec2', offset: 0, size: 8 },
        { name: 'scale', type: 'float', offset: 4, size: 4 }
    ]
    const cases = [
        [{ externalTexture: '' }, '"externalTexture" must be a non-empty string'],
        [{ textures: { temp: { width: '0%' } } }, "Texture 'temp'.width: invalid percentage '0%'"],
        [{ uniformLayout: [{ name: 'amount', slot: 0, components: 'yx' }] },
            `uniformLayout[0]: "components" 'yx' must be in ascending xyzw order`],
        [{ uniformLayout: { type: 'byte', layout } },
            "uniformLayout: byte layout conflict: 'amount' (offset 0, size 8) overlaps 'scale' (offset 4, size 4)"],
        [{ globals: { amount: scalar, scale: { ...scalar } } },
            "Global 'scale': uniform 'amount' conflicts with global 'amount'"],
        [{ globals: { amount: { ...scalar, unset: 'named' } } },
            `Global 'amount': "unset" is only valid for surface, volume, or geometry globals`],
        [{ globals: { amount: { ...scalar, ui: { enabledBy: cycle } } } },
            `Global 'amount'.ui: "enabledBy" contains a cycle`],
        [{ globals: { amount: { ...scalar, ui: { label: '' } } } },
            `Global 'amount'.ui: "label" must be a non-empty string`],
        [{ passes: [{ ...pass, drawBuffers: 0 }] }, 'Pass 0: "drawBuffers" must be a positive integer'],
        [{ passes: [{ ...pass, countUniform: 'absent' }] },
            "Pass 0: countUniform 'absent' does not reference a declared global"]
    ]
    assert.deepEqual(validateEffectDefinition(effect), [])
    for (const [fields, message] of cases) {
        assert.deepEqual(validateEffectDefinition({ ...effect, ...fields }), [message])
    }
})

function validate(offset, output = 'outputTex') {
    return validateEffectDefinition({
        ...effect,
        globals: { offset: { type: 'vec3', default: [1, 2, 3], ...offset } },
        passes: [{ ...pass, outputs: { fragColor: output } }]
    })
}

test('vector defaults respect inclusive scalar and per-component bounds', () => {
    assert.deepEqual(validate({ min: 1, max: 3 }), [])
    assert.deepEqual(validate({ max: [1, 2, 3] }), [])
    for (const spec of [{ max: [3, 3, 2] }, { min: 0, default: [1, 2, -1] }]) {
        const errors = validate(spec)
        assert.equal(errors.length, 1)
        assert.match(errors[0], /Global 'offset': default .* is outside the declared range/)
    }
    assert.deepEqual(validate({ min: [1, 2, 3], max: 4 }), [
        `Global 'offset': "min" and "max" must both be scalars or both be arrays`
    ])
})

test('pass outputs require a name after the global or feedback prefix', () => {
    for (const prefix of ['global_', 'feedback_']) {
        assert.deepEqual(validate({}, prefix + 'trail'), [])
        assert.deepEqual(validate({}, prefix), [
            `Pass 0: outputs['fragColor'] references unsupported output '${prefix}'`
        ])
    }
})

test('texture dimension expressions validate the selected sizing mode', () => {
    const check = width => validateEffectDefinition({ ...effect, textures: { atlas: { width } } })
    for (const width of [
        { param: 'resolution', power: 2 },
        { screenDivide: 'factor', default: 1 },
        { scale: 0.5, clamp: { min: 4, max: 4 } }
    ]) assert.deepEqual(check(width), [])

    for (const [width, reason] of [
        [{ param: '' }, '"param" must be a non-empty string'],
        [{ param: 'resolution', power: Infinity }, '"power" must be a finite number'],
        [{ param: 'resolution', inherit: 1 }, '"inherit" must be a boolean'],
        [{ screenDivide: 'factor', default: 0 }, '"default" must be a positive finite number'],
        [{ scale: 0 }, '"scale" must be a positive finite number'],
        [{ scale: 1, clamp: { min: 8, max: 4 } }, '"clamp.min" must not exceed "clamp.max"'],
        [{ scale: 1, clamp: { max: 0 } }, '"clamp.max" must be a positive finite number']
    ]) {
        assert.deepEqual(check(width), [`Texture 'atlas'.width: ${reason}`])
    }
})

test('texture properties distinguish 2D caches from 3D volumes', () => {
    const cache = { mipmaps: true, persistent: true }
    const volume = { filter: 'linear', depth: 8 }
    assert.deepEqual(validateEffectDefinition({
        ...effect, textures: { cache }, textures3d: { volume }
    }), [])
    assert.deepEqual(validateEffectDefinition({ ...effect, textures: { cache: { filter: 'linear' } } }), [
        `Texture 'cache': "filter" is only supported on 3D texture specs ("textures3d")`
    ])
    for (const key of ['mipmaps', 'persistent']) {
        assert.deepEqual(validateEffectDefinition({ ...effect, textures3d: { volume: { [key]: true } } }), [
            `Texture 'volume': "${key}" is only supported on 2D texture specs ("textures")`
        ])
    }
})

test('surface defaults agree with the unset behavior', () => {
    const check = (unset, value, extra = {}) => validateEffectDefinition({
        ...effect, globals: { mask: { type: 'surface', unset, default: value, ...extra } }
    })
    assert.deepEqual(check('named', 'o1'), [])
    assert.deepEqual(check('chain', 'inputTex'), [])
    assert.deepEqual(check('chain', 'none', { colorModeUniform: 'useMask' }), [])
    assert.deepEqual(check('named', 'none'), [
        `Global 'mask': unset "named" requires a named default resource (not "none" or "inputTex")`
    ])
    assert.deepEqual(check('chain', 'none'), [
        `Global 'mask': unset "chain" requires default "inputTex" or default "none" with colorModeUniform`
    ])
    for (const unset of ['black', 'own']) {
        assert.deepEqual(check(unset, 'none'), [])
        assert.deepEqual(check(unset, 'o1'), [
            `Global 'mask': unset "${unset}" requires default "none" (got 'o1')`
        ])
    }
})

test('packed uniform components must occupy consecutive lanes', () => {
    for (const components of ['xz', 'xw', 'yw', 'xyw', 'xzw']) {
        const entry = { name: 'position', slot: 0, components }
        const message = `"components" '${components}' must be contiguous`
        const uniformLayout = [entry, { name: 'size', slot: 0, components: components.includes('y') ? 'z' : 'y' }]
        assert.deepEqual(validateEffectDefinition({ ...effect, uniformLayout }), [`uniformLayout[0]: ${message}`])
        const uniformLayouts = { main: { position: { slot: 0, components } } }
        assert.deepEqual(validateEffectDefinition({ ...effect, uniformLayouts }), [`uniformLayouts['main']['position']: ${message}`])
    }
    for (const components of ['x', 'y', 'z', 'w', 'xy', 'yz', 'zw', 'xyz', 'yzw', 'xyzw']) {
        const uniformLayout = [{ name: 'position', slot: 0, components }]
        assert.deepEqual(validateEffectDefinition({ ...effect, uniformLayout }), [])
    }
})

test('uniform layout slots can share space only across disjoint components', () => {
    const check = components => validateEffectDefinition({
        ...effect,
        uniformLayout: [
            { name: 'position', slot: 0, components: 'xy' },
            { name: 'size', slot: 0, components }
        ]
    })
    assert.deepEqual(check('zw'), [])
    assert.deepEqual(check('xy'), [
        "uniformLayout: duplicate layout entries 'position' and 'size' claim slot 0 components 'xy'"
    ])
    assert.deepEqual(check('yz'), [
        "uniformLayout: layout conflict at slot 0: 'position' (xy) overlaps 'size' (yz)"
    ])
})

test('enabledBy lists every accepted comparison when the operator is missing', () => {
    const check = comparison => validateEffectDefinition({
        ...effect,
        globals: {
            count: { type: 'int', default: 1 },
            amount: { type: 'float', default: 0, ui: { enabledBy: { param: 'count', ...comparison } } }
        }
    })
    for (const op of ['eq', 'neq', 'lt', 'gt', 'gte', 'lte']) assert.deepEqual(check({ [op]: 0 }), [])
    for (const op of ['in', 'notIn']) {
        assert.deepEqual(check({ [op]: [0, 1] }), [])
        assert.deepEqual(check({ [op]: 1 }), [`Global 'amount'.ui: "enabledBy.${op}" must be an array`])
    }
    assert.deepEqual(check({}), [
        `Global 'amount'.ui: "enabledBy" requires one of eq/neq/lt/gt/gte/lte/in/notIn`
    ])
})

test('parameter choice order requires complete, distinct choices and populated sections', () => {
    const check = displayOrder => validateEffectDefinition({
        ...effect, globals: { mode: { type: 'int', default: 0, choices: { low: 0, high: 1 }, displayOrder } }
    })
    assert.deepEqual(check(['Levels:', 'low', 'high']), [])
    for (const [order, reason] of [
        [['low'], "is missing choice 'high'"],
        [['low', 'high', 'low'], "contains duplicate choice 'low'"],
        [['low', 'high', 'other'], "references unknown choice 'other'"],
        [['A:', 'low', 'A:', 'high'], "contains duplicate header 'A:'"],
        [['A:', 'B:', 'low', 'high'], "section 'A:' has no choices"],
        [['low', 'high', 'B:'], "section 'B:' has no choices"]
    ]) {
        assert.deepEqual(check(order), [`Global 'mode': "displayOrder" ${reason}`])
    }
})

test('pass conditions resolve global names and their uniform names and accept zero', () => {
    const check = conditions => validateEffectDefinition({
        ...effect,
        globals: { amount: { type: 'float', default: 0, uniform: 'uAmount' } },
        passes: [{ ...pass, conditions }]
    })
    assert.deepEqual(check({
        runIf: [{ uniform: 'amount', equals: 0 }],
        skipIf: [{ uniform: 'uAmount', equals: 1 }]
    }), [])
    for (const [condition, reason] of [
        [{ uniform: 'amount' }, 'condition requires an "equals" value'],
        [{ uniform: 'amount', equals: 0, typo: 1 }, "unknown condition field 'typo'"],
        [{ uniform: 'absent', equals: 0 }, "uniform 'absent' does not reference a declared global"]
    ]) {
        assert.deepEqual(check({ runIf: [condition] }), [`Pass 0.conditions.runIf: ${reason}`])
    }
})

test('storage targets must resolve and viewport aliases use the same dimension grammar', () => {
    const check = fields => validateEffectDefinition({
        ...effect, textures: { cache: {} }, textures3d: { volume: { depth: 8 } },
        passes: [{ ...pass, ...fields }]
    })
    for (const target of ['outputTex', 'feedback_color', 'global_o0', 'cache', 'volume']) {
        assert.deepEqual(check({ storageTextures: { target } }), [])
    }
    for (const target of ['absent', 'global_', 'feedback_']) {
        assert.match(check({ storageTextures: { target } }).join(), /storageTextures.*unsupported/)
    }
    assert.deepEqual(check({ viewport: { x: 0, y: 0, w: '50%', h: { param: 'size' } } }), [])
    for (const [short, long] of [['w', 'width'], ['h', 'height']]) {
        for (const value of [0, -1, 'bad']) {
            const errors = check({ viewport: { [long]: value } })
            assert.ok(errors.length)
            assert.deepEqual(check({ viewport: { [short]: value } }), errors.map(e => e.replace(long, short)))
        }
    }
})

test('string choice defaults match values instead of labels or section headers', () => {
    const check = value => validateEffectDefinition({
        ...effect, globals: { family: {
            type: 'string', choices: { 'Families:': null, Sans: 'sans-serif', Serif: 'serif' }, default: value
        } }
    })
    assert.deepEqual(check('sans-serif'), [])
    assert.match(check('Sans').join(), /not among the declared choice values/)
    assert.match(check('Families:').join(), /not among the declared choice values/)
})

test('pass dispatch fields reject unusable sizes and bindings', () => {
    const check = fields => validateEffectDefinition({ ...effect, passes: [{ ...pass, ...fields }] })
    assert.deepEqual(check({ workgroups: [1, 2, 'size'], repeat: 1, viewport: { x: 0, width: '50%' } }), [])
    for (const [fields, reason] of [
        [{ workgroups: [1, 0] }, '"workgroups" must be an array of 1-3 positive integers or uniform names'],
        [{ repeat: 0 }, '"repeat" must be a positive integer or a uniform name string'],
        [{ repeat: '' }, '"repeat" string must name a uniform'],
        [{ storageTextures: { target: '' } }, "storageTextures['target'] must be a non-empty texture reference string"],
        [{ uniforms: { amount: NaN } }, "uniforms['amount'] must be a finite number or a non-empty string"],
        [{ defines: { LEVEL: Infinity } }, "defines['LEVEL'] must be a string or finite number"]
    ]) {
        assert.deepEqual(check(fields), [`Pass 0: ${reason}`])
    }
    assert.deepEqual(check({ viewport: { x: Infinity } }), ['Pass 0.viewport.x must be a finite number'])
})
