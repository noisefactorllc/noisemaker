import assert from 'node:assert/strict'
import test from 'node:test'
import { composeCatalogCapabilities } from '../src/portable/instantiate.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'

function withInheritedAccessor(key, run) {
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, key)
    try {
        Object.defineProperty(Object.prototype, key, {
            __proto__: null, configurable: true, value() { throw new Error('inherited accessor') }
        })
        return run()
    } finally {
        delete Object.prototype[key]
        if (prior) Object.defineProperty(Object.prototype, key, prior)
    }
}

test('portable field copies retain own enumerable values with an inherited descriptor getter', () => {
    const definition = { name: 'tint', func: 'tint', ['__proto__']: 'data' }
    const { fields } = withInheritedAccessor('get', () => composeCatalogCapabilities(definition))
    assert.equal(Object.getPrototypeOf(fields), Object.prototype)
    assert.equal(fields.name, 'tint')
    assert.equal(fields.__proto__, 'data')
})

test('pipeline caches the resolved viewport without exposing private fields', () => {
    const pass = { viewport: { x: 1, y: 2, w: 3, h: 4 } }
    const pipeline = Object.create(Pipeline.prototype)
    withInheritedAccessor('set', () => pipeline.resolvePassViewport(pass))
    assert.equal(pass.viewportResolved, pass.viewport)
    assert.equal(pass._viewportSpecSource, pass.viewport)
    assert.equal(pass._viewportBox, null)
    assert.deepEqual(Object.keys(pass), ['viewport', 'viewportResolved'])
})

test('global and pass uniforms store a literal prototype key as data', () => {
    const pipeline = Object.create(Pipeline.prototype)
    pipeline.globalUniforms = {}
    const uniforms = { ['__proto__']: 1 }
    pipeline.graph = { passes: [{ uniforms }] }
    withInheritedAccessor('get', () => pipeline.setUniform('__proto__', 2))
    for (const target of [pipeline.globalUniforms, uniforms]) {
        assert.equal(Object.getPrototypeOf(target), Object.prototype)
        assert.equal(target.__proto__, 2)
    }
})

test('object layout copies preserve diagnostics with inherited descriptor getters', () => {
    const definition = {
        name: 'tint', func: 'tint',
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        uniformLayout: { gain: { slot: 0, components: 'xy', extra: 1 } }
    }
    const expected = validateEffectDefinition(definition)
    assert.ok(expected.some(message => message.includes("unknown field 'extra'")))
    assert.deepEqual(withInheritedAccessor('get', () => validateEffectDefinition(definition)), expected)
})
