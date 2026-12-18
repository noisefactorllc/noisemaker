/**
 * W26 Phase 1 signal and analytic math tests.
 *
 * Covers §3.4 fog distance metrics (`radial`, `plane`, `planeAbs`), off-axis
 * and synthetic negative forward projections, `linear`/`exp`/`exp2` blend
 * weights, linear-light mixing prior to tone mapping, and live descriptor
 * evaluation on `FogNode`.
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { SceneTree } from '../src/scene/tree.js'
import { worldDirection, worldPoint } from '../src/scene/hierarchy.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import {
    FogNode,
    computeFogDistance,
    computeFogWeight,
    applyFogLinear
} from '../src/scene/fog.js'

test('the composed group transforms points and inverse-transposes directions every frame', () => {
    const tree = SceneTree.fromIR(compileScene(compile(`search synth
scene(group(pos: [2, 3, 4], group(id: "rig", scale: [-2, 1, 1],
  camera(pos: [1, 0, 5], target: [1, 0, 0], up: [1, 1, 0]),
  light(type: "spot", pos: [1, 2, 3], dir: [1, -1, 0], intensity: 4)))).write(o0)`)))
    tree.updateWorldMatrices()
    const m = tree.cameraParent.getWorldMatrix()
    assert.deepEqual(worldPoint([], m, tree.camera.pos), [0, 3, 9])
    assert.deepEqual(worldPoint([], m, tree.camera.target), [0, 3, 4])
    const up = worldDirection([], m, tree.camera.up)
    approx(up[0], -1 / Math.sqrt(5))
    approx(up[1], 2 / Math.sqrt(5))
    const [light] = tree.lights
    assert.deepEqual(light.worldPosition, [0, 5, 7])
    approx(light.worldDirection[0], -1 / Math.sqrt(5))
    approx(light.worldDirection[1], -2 / Math.sqrt(5))
    assert.equal(light.intensity, 4)
    assert.deepEqual(light.position, [1, 2, 3])
    tree.camera.pos = [2, 0, 6]
    assert.deepEqual(worldPoint([], m, tree.camera.pos), [-2, 3, 10])
    tree.getById('rig').scale = [1, 2, 1]
    tree.updateWorldMatrices()
    assert.deepEqual(light.worldPosition, [3, 7, 7])
    tree.cameraParent.scale = [1, 0, 1]
    assert.throws(() => light.worldDirection, /singular/i)
})

function approx(actual, expected, eps = 1e-6, label = '') {
    assert.ok(
        Math.abs(actual - expected) <= eps,
        `${label}: expected ${expected} (±${eps}), got ${actual}`
    )
}

function tonemapPixel(linearRgb, exposure = 1) {
    return linearRgb.map(c => {
        const hdr = c * exposure
        const mapped = hdr / (hdr + 1)
        return Math.pow(mapped, 1 / 2.2)
    })
}

describe('W26 P1-4 fog() analytic distance, weight, and linear mix', () => {
    test('radial, plane, and planeAbs distance on on-axis, off-axis, and synthetic negative projections', () => {
        // On-axis sample 4 units in front of camera (viewPos.z = -4)
        approx(computeFogDistance([0, 0, -4], 'radial'), 4, 1e-6, 'on-axis radial')
        approx(computeFogDistance([0, 0, -4], 'plane'), 4, 1e-6, 'on-axis plane')
        approx(computeFogDistance([0, 0, -4], 'planeAbs'), 4, 1e-6, 'on-axis planeAbs')

        // Off-axis sample at (3, 0, -4): radial=5, plane=4, planeAbs=4
        approx(computeFogDistance([3, 0, -4], 'radial'), 5, 1e-6, 'off-axis radial')
        approx(computeFogDistance([3, 0, -4], 'plane'), 4, 1e-6, 'off-axis plane')
        approx(computeFogDistance([3, 0, -4], 'planeAbs'), 4, 1e-6, 'off-axis planeAbs')

        // Synthetic negative forward projection (viewPos.z = +4, behind camera plane)
        approx(computeFogDistance([3, 0, 4], 'radial'), 5, 1e-6, 'negative-proj radial')
        approx(computeFogDistance([3, 0, 4], 'plane'), 0, 1e-6, 'negative-proj plane clamped at 0')
        approx(computeFogDistance([3, 0, 4], 'planeAbs'), 4, 1e-6, 'negative-proj planeAbs')
    })

    test('linear, exp, and exp2 fog weights match §3.4 formulas and clamp cleanly', () => {
        // linear: clamp((d - near) / (far - near), 0, 1)
        approx(computeFogWeight(1, { mode: 'linear', near: 2, far: 10 }), 0, 1e-6, 'linear below near')
        approx(computeFogWeight(2, { mode: 'linear', near: 2, far: 10 }), 0, 1e-6, 'linear at near')
        approx(computeFogWeight(4, { mode: 'linear', near: 2, far: 10 }), 0.25, 1e-6, 'linear d=4')
        approx(computeFogWeight(6, { mode: 'linear', near: 2, far: 10 }), 0.5, 1e-6, 'linear d=6')
        approx(computeFogWeight(10, { mode: 'linear', near: 2, far: 10 }), 1, 1e-6, 'linear at far')
        approx(computeFogWeight(25, { mode: 'linear', near: 2, far: 10 }), 1, 1e-6, 'linear above far')
        approx(computeFogWeight(5, { mode: 'linear', near: 10, far: 10 }), 0, 1e-6, 'degenerate span')

        // exp: 1 - exp(-density * d)
        approx(computeFogWeight(0, { mode: 'exp', density: 0.2 }), 0, 1e-6, 'exp d=0')
        approx(computeFogWeight(4, { mode: 'exp', density: 0.2 }), 1 - Math.exp(-0.8), 1e-6, 'exp d=4')
        approx(computeFogWeight(8, { mode: 'exp', density: 0.2 }), 1 - Math.exp(-1.6), 1e-6, 'exp d=8')

        // exp2: 1 - exp(-(density * d)^2)
        approx(computeFogWeight(0, { mode: 'exp2', density: 0.18 }), 0, 1e-6, 'exp2 d=0')
        approx(computeFogWeight(4, { mode: 'exp2', density: 0.18 }), 1 - Math.exp(-Math.pow(0.18 * 4, 2)), 1e-6, 'exp2 d=4')
        approx(computeFogWeight(8, { mode: 'exp2', density: 0.18 }), 1 - Math.exp(-Math.pow(0.18 * 8, 2)), 1e-6, 'exp2 d=8')
    })

    test('fog mixes in linear light before tone mapping and gamma output', () => {
        const lit = [0.8, 0.2, 0.1]
        const fogColor = [0.2, 0.5, 0.9]
        const w = 0.5
        const mixedLinear = applyFogLinear(lit, fogColor, w)
        approx(mixedLinear[0], 0.5, 1e-6, 'linear R')
        approx(mixedLinear[1], 0.35, 1e-6, 'linear G')
        approx(mixedLinear[2], 0.5, 1e-6, 'linear B')

        const linearThenTonemap = tonemapPixel(mixedLinear, 1)
        const tonemapThenMix = tonemapPixel(lit, 1).map((c, i) => c * (1 - w) + tonemapPixel(fogColor, 1)[i] * w)
        assert.ok(
            Math.abs(linearThenTonemap[2] - tonemapThenMix[2]) > 0.02,
            'mixing in linear light before output transform differs measurably from post-tonemap mixing'
        )
    })

    test('FogNode bindings evaluate osc, midi, and audio descriptors consistently', () => {
        const dsl = `
search synth
scene(
  fog(
    mode: "exp",
    distance: "plane",
    color: [osc(type: oscKind.saw, min: 0, max: 1, speed: 1), midi(channel: 1, min: 0, max: 1), audio(band: audioBand.low, min: 0, max: 1)],
    density: osc(type: oscKind.saw, min: 0.01, max: 0.05, speed: 1)
  ),
  mesh("sphere")
).write(o0)
render(o0)
`
        const compiled = compile(dsl)
        assert.deepEqual(compiled.diagnostics, [])
        const tree = SceneTree.fromIR(compileScene(compiled))
        assert.ok(tree.fog instanceof FogNode)
        const bindings = collectBindings(tree)
        assert.equal(bindings.length, 4)

        const ext = {
            midi: { getChannelValue: () => 0.5, channels: new Map([[1, { value: 0.5, gate: 1 }]]) },
            audio: { bands: { low: 0.5 }, low: 0.5, getBand: () => 0.5 }
        }
        evaluateBindings(bindings, 0.5, ext)
        approx(tree.fog.color[0], 0.5, 1e-5, 'osc saw at t=0.5')
        approx(tree.fog.density, 0.3, 1e-5, 'osc density at t=0.5')
        assert.ok(Number.isFinite(tree.fog.color[1]), 'midi color[1] finite')
        assert.ok(Number.isFinite(tree.fog.color[2]), 'audio color[2] finite')
    })
})
