import assert from 'node:assert/strict'
import test from 'node:test'

import { Effect } from '../../js/noisemaker/composer.js'
import '../../js/noisemaker/effects.js'
import { Tensor } from '../../js/noisemaker/tensor.js'

const shape = [8, 8, 3]
function makeTensor() {
    const arr = new Float32Array(shape[0] * shape[1] * shape[2])
    for (let i = 0; i < arr.length; i += 1) {
        arr[i] = ((i * 37) % 100) / 100
    }
    return Tensor.fromArray(null, arr, shape)
}

test('effects.js multires effect rejects Symbol and non-finite numeric parameters with RangeError', async () => {
    const params = [
        'freqX',
        'freqY',
        'octaves',
        'ridges',
        'sinAmount',
        'latticeDrift',
        'colorSpace',
        'hueRange',
        'hueRotation',
        'saturation',
        'octaveBlend',
    ]
    for (const param of params) {
        for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Symbol('p')]) {
            const eff = Effect('multires', { [param]: bad })
            await assert.rejects(
                () => eff(makeTensor(), shape, 0, 1),
                RangeError,
                `multires.${param}=${String(bad)} should reject with RangeError`,
            )
        }
    }

    const ok = await Effect('multires', { ridges: true })(makeTensor(), shape, 0, 1)
    assert.deepEqual(ok.shape, shape)
})

test('effects.js bloom, grain, voronoi, kaleido, conv_feedback, vortex, lens_distortion, ripple, erosion_worms, worms, wormhole, and random_hue reject Symbol and non-finite params', async () => {
    const cases = [
        ['bloom', 'alpha'],
        ['grain', 'alpha'],
        ['voronoi', 'nth'],
        ['voronoi', 'sdfSides'],
        ['voronoi', 'withRefract'],
        ['kaleido', 'sdfSides'],
        ['conv_feedback', 'iterations'],
        ['vortex', 'displacement'],
        ['lens_distortion', 'displacement'],
        ['ripple', 'freq'],
        ['ripple', 'splineOrder'],
        ['erosion_worms', 'contraction'],
        ['worms', 'kink'],
        ['worms', 'drunkenness'],
        ['wormhole', 'kink'],
        ['wormhole', 'inputStride'],
        ['random_hue', 'range'],
    ]

    for (const [effectName, param] of cases) {
        for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Symbol('p')]) {
            const eff = Effect(effectName, { [param]: bad })
            await assert.rejects(
                async () => await eff(makeTensor(), shape, 0.25, 1),
                RangeError,
                `${effectName}.${param}=${String(bad)} should reject with RangeError`,
            )
        }
    }

    await assert.rejects(
        async () => await Effect('ripple', { freq: [Symbol('f'), 2] })(makeTensor(), shape, 0.25, 1),
        RangeError,
    )
    await assert.rejects(
        async () => await Effect('worms', {})(makeTensor(), shape, Number.NaN, 1),
        RangeError,
    )
    await assert.rejects(
        async () => await Effect('worms', {})(makeTensor(), shape, 0, Number.POSITIVE_INFINITY),
        RangeError,
    )

    const voronoiBoolRefract = await Effect('voronoi', { withRefract: true, nth: true })(makeTensor(), shape, 0.25, 1)
    assert.deepEqual(voronoiBoolRefract.shape, shape)

    for (const name of ['bloom', 'grain', 'voronoi', 'kaleido', 'vortex', 'lens_distortion', 'ripple', 'wormhole', 'random_hue']) {
        const res = await Effect(name, {})(makeTensor(), shape, 0.25, 1)
        assert.deepEqual(res.shape, shape)
        const data = await res.read()
        for (let i = 0; i < data.length; i += 1) {
            assert.ok(Number.isFinite(data[i]), `${name} produced non-finite pixel at ${i}`)
        }
    }
})
