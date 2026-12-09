import assert from 'node:assert/strict'
import test from 'node:test'

import {
    CanvasRenderer,
    cloneParamValue,
    getVolGeoParams,
    isStarterEffect,
    isValidIdentifier,
    needsInputTex3d,
    sanitizeEnumName,
} from '../src/renderer/canvas.js'

test('isValidIdentifier rejects null, undefined, and non-string values', () => {
    assert.equal(isValidIdentifier(null), false)
    assert.equal(isValidIdentifier(undefined), false)
    assert.equal(isValidIdentifier(123), false)
    assert.equal(isValidIdentifier({}), false)
    assert.equal(isValidIdentifier(['abc']), false)
    assert.equal(isValidIdentifier(''), false)
    assert.equal(isValidIdentifier('1abc'), false)
    assert.equal(isValidIdentifier('valid_name_1'), true)
    assert.equal(isValidIdentifier('_private'), true)
})

test('sanitizeEnumName returns null for non-string and invalid inputs', () => {
    assert.equal(sanitizeEnumName(null), null)
    assert.equal(sanitizeEnumName(undefined), null)
    assert.equal(sanitizeEnumName(42), null)
    assert.equal(sanitizeEnumName({}), null)
    assert.equal(sanitizeEnumName('   '), null)
    assert.equal(sanitizeEnumName('123'), null)
    assert.equal(sanitizeEnumName('Cell Scale'), 'CellScale')
    assert.equal(sanitizeEnumName('my-enum value!'), 'myenumValue')
})

test('cloneParamValue deep-clones nested arrays and objects without mutating caller data', () => {
    const nested = [[1, 2], [{ x: 3 }, [4, 5]]]
    const cloned = cloneParamValue(nested)
    assert.deepEqual(cloned, nested)
    assert.notEqual(cloned, nested)
    assert.notEqual(cloned[0], nested[0])
    assert.notEqual(cloned[1], nested[1])
    assert.notEqual(cloned[1][0], nested[1][0])
    assert.notEqual(cloned[1][1], nested[1][1])

    cloned[0][0] = 99
    cloned[1][0].x = 77
    cloned[1][1][0] = 88
    assert.equal(nested[0][0], 1)
    assert.equal(nested[1][0].x, 3)
    assert.equal(nested[1][1][0], 4)

    const cyclic = [1]
    cyclic.push(cyclic)
    const clonedCyclic = cloneParamValue(cyclic)
    assert.notEqual(clonedCyclic, cyclic)
    assert.equal(clonedCyclic[0], 1)
    assert.equal(clonedCyclic[1], clonedCyclic)

    assert.equal(cloneParamValue(null), null)
    assert.equal(cloneParamValue(5), 5)
    assert.equal(cloneParamValue('ok'), 'ok')
})

test('isStarterEffect guards null effects, malformed passes, and null pass entries', () => {
    assert.equal(isStarterEffect(null), false)
    assert.equal(isStarterEffect(undefined), false)
    assert.equal(isStarterEffect({}), false)
    assert.equal(isStarterEffect({ instance: null }), false)
    assert.equal(isStarterEffect({ instance: { passes: [null, { inputs: null }] } }), true)
    assert.equal(isStarterEffect({ instance: { passes: [null, { inputs: { inputTex: 'inputTex' } }] } }), false)
    assert.equal(isStarterEffect({ instance: { passes: [{ inputs: { tex: 'noiseTex' } }] } }), true)
})

test('getVolGeoParams guards null effects, non-object globals, and null global specs', () => {
    assert.deepEqual(getVolGeoParams(null), { volParam: null, geoParam: null })
    assert.deepEqual(getVolGeoParams({ instance: null }), { volParam: null, geoParam: null })
    assert.deepEqual(getVolGeoParams({ instance: { globals: null } }), { volParam: null, geoParam: null })
    assert.deepEqual(
        getVolGeoParams({ instance: { globals: { a: null, b: undefined, vol: { type: 'volume' }, geo: { type: 'geometry' } } } }),
        { volParam: 'vol', geoParam: 'geo' }
    )
})

test('needsInputTex3d guards null effects, non-array passes, and null pass entries', () => {
    assert.equal(needsInputTex3d(null), false)
    assert.equal(needsInputTex3d(undefined), false)
    assert.equal(needsInputTex3d({ instance: { passes: null } }), false)
    assert.equal(needsInputTex3d({ instance: { passes: [null, { inputs: null }] } }), false)
    assert.equal(needsInputTex3d({ instance: { passes: [null, { inputs: { vol: 'inputTex3d' } }] } }), true)
})

test('CanvasRenderer constructor normalizes null and non-object options', () => {
    const fromNull = new CanvasRenderer(null)
    assert.equal(fromNull._width, 1024)
    assert.equal(fromNull._height, 1024)
    assert.equal(fromNull.canvas, undefined)
    assert.equal(fromNull.useBundles, false)
    assert.equal(fromNull.bundlePath, '../../dist/effects')
    assert.equal(fromNull.colorOutput, 'srgb')

    const fromUndefined = new CanvasRenderer(undefined)
    assert.equal(fromUndefined._width, 1024)
    assert.equal(fromUndefined._height, 1024)
    assert.equal(fromUndefined.canvas, undefined)

    const fromPrimitive = new CanvasRenderer(42)
    assert.equal(fromPrimitive._width, 1024)
    assert.equal(fromPrimitive._height, 1024)
})
