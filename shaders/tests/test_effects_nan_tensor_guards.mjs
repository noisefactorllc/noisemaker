import assert from 'node:assert/strict'
import test from 'node:test'

import { Tensor } from '../../js/noisemaker/tensor.js'
import {
    aberration,
    adjustBrightness,
    adjustContrast,
    blur,
    invert,
    lightLeak,
    reindex,
    shadow,
    sine,
    snow,
    tint,
    vaseline,
    vignette,
} from '../../js/noisemaker/effects.js'

test('effects.js rejects non-positive blur amount and non-finite parameters that previously crashed or emitted NaN tensors', async () => {
    const t = new Tensor(null, [0.5, 0.25, 0.75, 0.2, 0.4, 0.6, 0.8, 0.1, 0.3, 0.9, 0.5, 0.2], [2, 2, 3])
    const shape = [2, 2, 3]

    await assert.rejects(() => blur(t, shape, 0, 1, 0), (err) => err instanceof RangeError && /blur amount/i.test(err.message))
    await assert.rejects(() => blur(t, shape, 0, 1, -1), (err) => err instanceof RangeError && /blur amount/i.test(err.message))
    await assert.rejects(() => blur(t, shape, 0, 1, Number.NaN), (err) => err instanceof RangeError && /blur amount/i.test(err.message))
    await assert.rejects(() => blur(t, shape, 0, 1, Symbol('b')), (err) => err instanceof RangeError && /blur amount/i.test(err.message))

    await assert.rejects(() => adjustBrightness(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => adjustContrast(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => vignette(t, shape, 0, 1, Number.NaN, 1), RangeError)
    await assert.rejects(() => vignette(t, shape, 0, 1, 0, Number.NaN), RangeError)
    await assert.rejects(() => aberration(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => lightLeak(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => shadow(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => reindex(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => tint(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => vaseline(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => sine(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => snow(t, shape, 0, 1, Number.NaN), RangeError)
})

test('effects.js rejects null tensors and invalid shapes with explicit TypeError/RangeError diagnostics', async () => {
    const t = new Tensor(null, [0.5, 0.25, 0.75, 0.2, 0.4, 0.6, 0.8, 0.1, 0.3, 0.9, 0.5, 0.2], [2, 2, 3])
    const effects = [
        ['blur', blur],
        ['adjustBrightness', adjustBrightness],
        ['adjustContrast', adjustContrast],
        ['vignette', vignette],
        ['aberration', aberration],
        ['lightLeak', lightLeak],
        ['shadow', shadow],
        ['reindex', reindex],
        ['tint', tint],
        ['vaseline', vaseline],
        ['sine', sine],
        ['snow', snow],
        ['invert', invert],
    ]

    for (const [label, fn] of effects) {
        await assert.rejects(
            () => fn(null, [2, 2, 3], 0, 1),
            (err) => err instanceof TypeError && !err.message.includes('Cannot read properties'),
            `${label}(null) must throw an explicit TypeError`
        )
        await assert.rejects(
            () => fn(t, null, 0, 1),
            (err) => err instanceof TypeError && /shape/i.test(err.message),
            `${label}(t, null) must throw an explicit TypeError`
        )
        await assert.rejects(
            () => fn(t, [0, 2, 3], 0, 1),
            RangeError,
            `${label}(t, [0, 2, 3]) must throw RangeError`
        )
    }
})
