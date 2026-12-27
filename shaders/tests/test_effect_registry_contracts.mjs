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
