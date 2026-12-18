import assert from 'node:assert/strict'
import test from 'node:test'

import { Tensor } from '../../js/noisemaker/tensor.js'
import { OpenSimplex, fromSeed, random as simplexRandom, setSeed as setSimplexSeed, simplex } from '../../js/noisemaker/simplex.js'
import { PRESETS, mapEffect, setPresetsPath } from '../../js/noisemaker/presets.js'

test('tensor.js rejects non-numeric elements (Symbol, BigInt, null-prototype, string) in plain array data with an explicit TypeError', () => {
    for (const bad of [Symbol('x'), 1n, Object.create(null), 'not-a-number']) {
        assert.throws(
            () => new Tensor(null, [bad], [1, 1, 1]),
            (err) => err instanceof TypeError && /Tensor data.*number/i.test(err.message)
        )
    }

    const ok = new Tensor(null, [0.25, 0.5, 0.75], [1, 1, 3])
    assert.deepEqual(Array.from(ok.read()), [0.25, 0.5, 0.75])
})

test('simplex.js rejects Symbol, BigInt, and null-prototype seeds with explicit TypeErrors across setSeed, fromSeed, OpenSimplex, random, and simplex', () => {
    for (const badSeed of [Symbol('s'), 1n, Object.create(null)]) {
        assert.throws(
            () => setSimplexSeed(badSeed),
            (err) => err instanceof TypeError && /seed/i.test(err.message)
        )
        assert.throws(
            () => fromSeed(badSeed),
            (err) => err instanceof TypeError && /seed/i.test(err.message)
        )
        assert.throws(
            () => new OpenSimplex(badSeed),
            (err) => err instanceof TypeError && /seed/i.test(err.message)
        )
        assert.throws(
            () => simplexRandom(0, badSeed, 1),
            (err) => err instanceof TypeError && /seed/i.test(err.message)
        )
        assert.throws(
            () => simplex([2, 2, 1], { seed: badSeed }),
            (err) => err instanceof TypeError && /seed/i.test(err.message)
        )
    }
})

test('presets.js validates setPresetsPath strings, handles non-string PRESETS lookups safely, and guards mapEffect malformed params', async () => {
    for (const badPath of [123, '', '   ', Symbol('p'), {}]) {
        await assert.rejects(
            () => setPresetsPath(badPath),
            (err) => err instanceof TypeError && /setPresetsPath/i.test(err.message)
        )
    }

    assert.deepEqual(PRESETS(Object.create(null)), {})
    assert.deepEqual(PRESETS([Object.create(null), Symbol('p')]), {})

    assert.throws(
        () => mapEffect({ __effectName: 'invert', __paramNames: 123, __params: {} }, {}),
        (err) => err instanceof TypeError && /paramNames/i.test(err.message)
    )
    assert.throws(
        () => mapEffect({ __effectName: 'invert', __paramNames: ['a'], __params: null }, {}),
        (err) => err instanceof TypeError && /params/i.test(err.message)
    )
})
