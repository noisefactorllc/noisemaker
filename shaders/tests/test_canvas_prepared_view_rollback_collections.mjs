import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import {
    clearProgramCameraWrites,
    commitProgramCamera,
    programCameraWrites
} from '../src/scene/camera-contract.js'

const SET_VALUES = Set.prototype.values

function makeRenderer() {
    const renderer = new CanvasRenderer()
    renderer._pipeline = { writeViewGlobals() {} }
    return renderer
}

function withSetMutations(mutations, fn) {
    const saved = mutations.map(([key]) => [key, Object.getOwnPropertyDescriptor(Set.prototype, key)])
    try {
        for (const [key, descriptor] of mutations) {
            Object.defineProperty(Set.prototype, key, descriptor)
        }
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const [key, descriptor] = saved[i]
            if (descriptor) Object.defineProperty(Set.prototype, key, descriptor)
        }
    }
}

function runRollbackScenario(mutations) {
    const renderer = makeRenderer()
    renderer.camera.fov = 77
    const restore = withSetMutations(mutations, () => renderer._keepPreparedView({}))

    // Simulate failed prepared draw committing a new camera sample and clearing pending writes.
    commitProgramCamera(renderer.camera, { fov: 48, near: 0.2 })
    clearProgramCameraWrites(renderer.camera)

    // Host edits near concurrently while the failed draw is in flight.
    renderer.camera.near = 0.25

    withSetMutations(mutations, () => {
        restore()
    })

    return {
        fov: renderer.camera.fov,
        near: renderer.camera.near,
        writes: [...SET_VALUES.call(programCameraWrites(renderer.camera))].sort()
    }
}

test('_keepPreparedView preserves concurrent host edits and pre-draw pending writes when Set.values and Set.add change', () => {
    const baseline = runRollbackScenario([])
    assert.deepEqual(baseline, { fov: 77, near: 0.25, writes: ['fov', 'near'] })

    const cases = [
        [['values', { value: () => [][Symbol.iterator](), writable: true, configurable: true }]],
        [['add', { value() { return this }, writable: true, configurable: true }]],
        [
            ['values', { value: () => [][Symbol.iterator](), writable: true, configurable: true }],
            ['add', { value() { return this }, writable: true, configurable: true }]
        ]
    ]

    for (const mutations of cases) {
        assert.deepEqual(runRollbackScenario(mutations), baseline)
    }
})

test('_keepPreparedView keeps valid host camera on coinciding-target RangeError when Set.prototype.size reports zero', () => {
    const zeroSize = [
        ['size', { get: () => 0, configurable: true }],
        ['values', { value: () => [][Symbol.iterator](), writable: true, configurable: true }],
        ['add', { value() { return this }, writable: true, configurable: true }]
    ]

    const runCollision = (mutations) => {
        const renderer = makeRenderer()
        // Initial committed camera: pos [0, 0, 5], target [0, 0, 0]; host has a pending fov override.
        renderer.camera.fov = 72
        const restore = withSetMutations(mutations, () => renderer._keepPreparedView({}))

        // Failed draw moves pos to [0, 0, 10] and clears writes; host then aims target at [0, 0, 5].
        commitProgramCamera(renderer.camera, { pos: [0, 0, 10] })
        clearProgramCameraWrites(renderer.camera)
        renderer.camera.target = [0, 0, 5]

        // Restoring old pos=[0,0,5] collides with the host's new target=[0,0,5] (RangeError).
        // With a concurrent host edit present, rollback must swallow RangeError and keep the host's valid camera.
        withSetMutations(mutations, () => {
            restore()
        })

        return {
            pos: [...renderer.camera.pos],
            target: [...renderer.camera.target],
            writes: [...SET_VALUES.call(programCameraWrites(renderer.camera))].sort()
        }
    }

    const baseline = runCollision([])
    assert.deepEqual(baseline, {
        pos: [0, 0, 10],
        target: [0, 0, 5],
        writes: ['fov', 'target']
    })
    assert.deepEqual(runCollision([['size', { get: () => 0, configurable: true }]]), baseline)
    assert.deepEqual(runCollision(zeroSize), baseline)
})
