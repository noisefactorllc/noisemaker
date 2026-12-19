import test from 'node:test'
import assert from 'node:assert/strict'

import { nearOutput, currentLightInView } from './camera-migration-projection.mjs'

test('camera-migration-projection rejects non-finite pixels in nearOutput and zero or non-finite light vectors', () => {
    const out = { width: 1024, height: 1024 }
    assert.equal(nearOutput([512, 512], out), true)
    assert.throws(() => nearOutput([NaN, 0], out), RangeError)
    assert.throws(() => nearOutput([0, Infinity], out), RangeError)
    assert.throws(() => nearOutput([-Infinity, 10], out), RangeError)

    const baseCamera = { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 4, near: 0.1, far: 100 }
    assert.throws(() => currentLightInView({ camera: baseCamera, lightDirection: [0, 0, 0] }), RangeError)
    assert.throws(() => currentLightInView({ camera: baseCamera, lightDirection: [NaN, 1, 0] }), RangeError)
    const dir = currentLightInView({ camera: baseCamera, lightDirection: [0, 1, 0] })
    assert.equal(dir.length, 3)
    assert.ok(dir.every(Number.isFinite))
})
