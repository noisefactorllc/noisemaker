import assert from 'node:assert/strict'
import test from 'node:test'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'

function without(key, definition) {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, key)
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            value() { throw new Error('unexpected array method ' + String(key)) }
        })
        return validateEffectDefinition(definition)
    } finally {
        Object.defineProperty(Array.prototype, key, descriptor)
    }
}

const pass = { name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }
const effect = { name: 'tint', func: 'tint', passes: [pass] }

test('portable pass validation works without includes', () => {
    assert.deepEqual(without('includes', effect), [])
})

test('validating fields and texture names does not iterate arrays', () => {
    const definition = { ...effect, textures: { temp: { format: 'rgba8' } } }
    const expected = validateEffectDefinition(definition)
    assert.ok(!expected.some(message => message.includes('could not be read')))
    assert.deepEqual(without(Symbol.iterator, definition), expected)
})

test('invalid loop and sampler options preserve all diagnostic text and ordering', () => {
    const definition = { ...effect, loopLevel: 'invalid', passes: [{ ...pass, samplerTypes: { source: 'bad' } }] }
    const expected = validateEffectDefinition(definition)
    assert.ok(expected.some(message => message.includes('loopLevel')))
    assert.ok(expected.some(message => message.includes('samplerTypes')))
    for (const key of ['join', 'includes', Symbol.iterator]) assert.deepEqual(without(key, definition), expected)
})
