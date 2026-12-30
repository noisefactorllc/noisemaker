import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { scatterGrid, scatterPath } from '../src/scene/scatter.js'
import { lowerSignalBinary } from '../src/scene/signal-shaders.js'
import {
    clearProgramCameraWrites,
    ProgramCamera,
    programCameraWrites,
} from '../src/scene/camera-contract.js'
import { NAMESPACE_DESCRIPTIONS, registerNamespace, unregisterNamespace } from '../src/runtime/tags.js'
import { computeProgramOverlap } from '../src/runtime/tiling.js'

const TEST_DIR = fileURLToPath(new URL('.', import.meta.url))

function withDescriptors(target, patches, fn) {
    const keys = Reflect.ownKeys(patches)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        Object.defineProperty(saved, saved.length, {
            __proto__: null,
            value: { key, prev: Object.getOwnPropertyDescriptor(target, key) },
            writable: true,
            enumerable: true,
            configurable: true,
        })
        const patch = patches[key]
        const descriptor = patch && typeof patch === 'object' && ('get' in patch || 'set' in patch || 'value' in patch)
            ? Object.assign(Object.create(null), { configurable: true }, patch)
            : Object.assign(Object.create(null), { configurable: true, writable: true, value: patch })
        Object.defineProperty(target, key, descriptor)
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const { key, prev } = saved[i]
            if (prev) Object.defineProperty(target, key, Object.assign(Object.create(null), prev))
            else delete target[key]
        }
    }
}

function withObjectProtoGet(fn) {
    const prev = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    try {
        Object.defineProperty(Object.prototype, 'get', {
            __proto__: null,
            configurable: true,
            writable: true,
            value() { return undefined },
        })
        return fn()
    } finally {
        if (prev) Object.defineProperty(Object.prototype, 'get', Object.assign(Object.create(null), prev))
        else delete Object.prototype.get
    }
}

test('scatter.js scatterPath and scatterGrid survive Array.from, Array.prototype slot setter, and Object.prototype.get pollution', () => {
    const iterablePoints = new Set([
        [0, 0, 0],
        [1, 0, 0],
        [2, 0, 0],
    ])
    const savedFrom = Array.from
    try {
        Array.from = () => { throw new Error('Array.from poisoned') }
        const samples = withDescriptors(Array.prototype, {
            0: { set() { throw new Error('Array slot 0 setter poisoned') } },
        }, () => scatterPath({
            points: iterablePoints,
            count: 3,
            mode: 'even',
        }))
        assert.equal(samples.length, 3)

        const gridSamples = withObjectProtoGet(() => scatterGrid({ count: 2 }))
        assert.equal(gridSamples.length, 2)
    } finally {
        Array.from = savedFrom
    }
})

test('signal-shaders.js lowerSignalBinary survives Array.prototype.includes pollution', () => {
    const out = withDescriptors(Array.prototype, {
        includes() { throw new Error('Array.prototype.includes poisoned') },
    }, () => ({
        glsl: lowerSignalBinary('glsl', '+', 'a', 'b'),
        wgsl: lowerSignalBinary('wgsl', '*', 'x', 'y'),
    }))
    assert.equal(out.glsl, '(float(a) + float(b))')
    assert.equal(out.wgsl, '(f32(x) * f32(y))')
})

test('camera-contract.js ProgramCamera set, clearProgramCameraWrites, and toJSON survive Set.prototype and Object.prototype setter pollution', () => {
    const cam = new ProgramCamera()
    const json = withDescriptors(Set.prototype, {
        add() { throw new Error('Set.prototype.add poisoned') },
        clear() { throw new Error('Set.prototype.clear poisoned') },
    }, () => withDescriptors(Object.prototype, {
        fov: { set() { throw new Error('Object.prototype.fov setter poisoned') } },
        propertyIsEnumerable() { throw new Error('Object.prototype.propertyIsEnumerable poisoned') },
    }, () => {
        cam.set({ fov: 60 })
        const snapshot = cam.toJSON()
        clearProgramCameraWrites(cam)
        return snapshot
    }))

    assert.equal(json.fov, 60)
    assert.equal(programCameraWrites(cam).size, 0)
})

test('tags.js initializes VALID_NAMESPACES without Map.prototype.keys and survives Object.prototype.get pollution', () => {
    const script = `
        const origKeys = Map.prototype.keys
        const origIter = Map.prototype[Symbol.iterator]
        try {
            Map.prototype.keys = () => { throw new Error('Map.prototype.keys poisoned') }
            Map.prototype[Symbol.iterator] = () => { throw new Error('Map iterator poisoned') }
            const mod = await import('../src/runtime/tags.js?fresh')
            console.log(mod.VALID_NAMESPACES.includes('filter'))
        } finally {
            Map.prototype.keys = origKeys
            Map.prototype[Symbol.iterator] = origIter
        }
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'true')

    const nsName = 'protoProbeNs'
    try {
        registerNamespace(nsName, { description: 'Temporary probe namespace' })
        withObjectProtoGet(() => {
            const keys = Object.keys(NAMESPACE_DESCRIPTIONS)
            assert.ok(keys.includes(nsName))
            unregisterNamespace(nsName)
        })
    } finally {
        try { unregisterNamespace(nsName) } catch { /* already unregistered */ }
    }
})

test('tiling.js analyzeTiling survives Map.prototype, Set.prototype, and Object.prototype.get pollution across branches', () => {
    const compiled = {
        plans: [
            {
                type: 'Branch',
                cond: { type: 'Dynamic' },
                then: [
                    {
                        chain: [{ op: 'test.blur', args: {}, temp: 0 }],
                        write: 'o0',
                    },
                ],
                else: [
                    {
                        chain: [{ op: 'test.blur', args: {}, temp: 0 }],
                        write: 'o0',
                    },
                ],
            },
        ],
    }
    const effectDefs = {
        'test.blur': {
            tiling: 'overlap',
            samplingRadius: { px: 4 },
        },
    }

    const report = withDescriptors(Map.prototype, {
        [Symbol.iterator]() { throw new Error('Map iterator poisoned') },
        forEach() { throw new Error('Map.prototype.forEach poisoned') },
        get() { throw new Error('Map.prototype.get poisoned') },
        set() { throw new Error('Map.prototype.set poisoned') },
        has() { throw new Error('Map.prototype.has poisoned') },
    }, () => withDescriptors(Set.prototype, {
        [Symbol.iterator]() { throw new Error('Set iterator poisoned') },
        forEach() { throw new Error('Set.prototype.forEach poisoned') },
        add() { throw new Error('Set.prototype.add poisoned') },
        has() { throw new Error('Set.prototype.has poisoned') },
        delete() { throw new Error('Set.prototype.delete poisoned') },
    }, () => withObjectProtoGet(() => computeProgramOverlap(compiled, {
        getEffect: op => effectDefs[op] ?? null,
    }))))

    assert.equal(report.canTile, true)
    assert.equal(report.overlap, 4)
})
