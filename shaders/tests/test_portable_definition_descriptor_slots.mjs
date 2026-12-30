import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizePortableDefinition, toPortablePackage } from '../src/portable/definition.js'
import {
    checkCapabilityDeclarations, normalizeCapabilityDescriptor, normalizeCapabilityDescriptors, sameDescriptor
} from '../src/portable/descriptor.js'

function withGuardedSlots(run) {
    const first = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    const second = Object.getOwnPropertyDescriptor(Array.prototype, '1')
    const trap = { configurable: true, set() { throw new Error('inherited slot') } }
    try {
        Object.defineProperty(Array.prototype, '0', trap)
        Object.defineProperty(Array.prototype, '1', trap)
        return run()
    } finally {
        if (first) Object.defineProperty(Array.prototype, '0', first)
        else delete Array.prototype[0]
        if (second) Object.defineProperty(Array.prototype, '1', second)
        else delete Array.prototype[1]
    }
}

const passes = [{
    name: 'main', program: 'main', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' }
}]
const descriptor = {
    id: 'example/colors', version: 1, methods: ['sampleColor'],
    options: { color: { type: 'string', enum: ['red', 'blue'] } }
}

test('keyed passes and copied package arrays round trip with own slots', () => {
    const declaration = {
        func: 'testColor', name: 'Test Color', namespace: 'user', passes,
        globals: { tint: { type: 'vec3', default: [1, 0.5, 0.25], uniform: 'tint' } }
    }
    const pkg = withGuardedSlots(() => toPortablePackage(declaration))
    const result = withGuardedSlots(() => normalizePortableDefinition(pkg))
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(result.definition.passes, passes)
    assert.deepEqual(result.definition.globals.tint.default, [1, 0.5, 0.25])
})

test('package diagnostics retain sparse and malformed declaration paths', () => {
    const pkg = toPortablePackage({ func: 'testColor', passes })
    pkg.capabilities = [, { id: false, version: -1 }]
    pkg.cooperatingGroups = []
    pkg.pointAttributeLayout = false
    const expected = normalizePortableDefinition(pkg)
    const actual = withGuardedSlots(() => normalizePortableDefinition(pkg))
    assert.deepEqual(actual, expected)
    assert.ok(actual.diagnostics.some(d => d.path === 'capabilities.0'))
    assert.ok(actual.diagnostics.some(d => d.path.startsWith('pointAttributeLayout')))
})

test('descriptor reads preserve valid arrays and diagnose invalid ones without inherited writes', () => {
    const result = withGuardedSlots(() => normalizeCapabilityDescriptor(descriptor))
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(result.descriptor, descriptor)
    const sparse = { ...descriptor, methods: new Array(1) }
    const invalid = withGuardedSlots(() => normalizeCapabilityDescriptor(sparse))
    assert.equal(invalid.diagnostics[0].path, 'methods')
    assert.match(invalid.diagnostics[0].message, /hole/)
})

test('canonical comparison and duplicate detection preserve order and conflict paths', () => {
    const copy = { ...descriptor, methods: ['sampleColor'] }
    assert.equal(withGuardedSlots(() => sameDescriptor(copy, descriptor)), true)
    const changed = { ...copy, methods: ['otherColor'] }
    const read = withGuardedSlots(() => normalizeCapabilityDescriptors([descriptor, copy, changed]))
    assert.deepEqual(read.descriptors, [descriptor])
    assert.equal(read.diagnostics[0].code, 'conflicting-descriptor')
    assert.equal(read.diagnostics[0].path, 'capabilityDescriptors.2')
})

test('declaration diagnostics and unresolved entries use distinct own arrays', () => {
    const capabilities = [
        { id: descriptor.id, version: 1, options: { color: 'green' } },
        { id: 'example/missing', version: 2 }
    ]
    const result = withGuardedSlots(() => checkCapabilityDeclarations({ capabilities }, [descriptor, null]))
    assert.deepEqual(result.unresolved, [capabilities[1]])
    assert.deepEqual(result.diagnostics.map(d => d.path), ['capabilityDescriptors.1', 'capabilities.0.options.color'])
})

test('descriptor lists stop at the initial length and skip appended entries', () => {
    const list = [descriptor]
    const result = withGuardedSlots(() => normalizeCapabilityDescriptors(list, index => {
        if (index === 0) Object.defineProperty(list, 1, { value: null })
        return 'entry.' + index
    }))
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(result.descriptors, [descriptor])
})

test('an empty spelling search cannot inherit a suggestion from an array prototype', () => {
    const pkg = toPortablePackage({ func: 'testColor', passes })
    pkg.unrecognizedProperty = true
    pkg.globalsz = {}
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    let result
    try {
        Object.defineProperty(Array.prototype, '0', { configurable: true, value: ['bogus'], writable: true })
        result = normalizePortableDefinition(pkg)
    } finally {
        if (previous) Object.defineProperty(Array.prototype, '0', previous)
        else delete Array.prototype[0]
    }
    const messages = new Map(result.diagnostics.map(d => [d.path, d.message]))
    assert.doesNotMatch(messages.get('unrecognizedProperty'), /did you mean/)
    assert.match(messages.get('globalsz'), /did you mean globals\?/)
})
