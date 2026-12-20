import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { GpuMemoryBudget, measurePipelineBytes } from '../src/runtime/gpu-memory-budget.js'
import { bareMemberName, enumArguments } from '../src/lang/enumPaths.js'
import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'
import { binderSignal } from '../src/scene/signals.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('gpu-memory-budget reattaches transaction JSDoc and ignores Array.prototype holes in plannedRecords/releaseIds', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'shaders/src/runtime/gpu-memory-budget.js'), 'utf8')
    assert.match(
        source,
        /\*   context\?: string\n     \* \}\} callbacks\n     \*\/\n    transaction\(plannedRecords, callbacks\)/
    )

    const budget = new GpuMemoryBudget({ limitBytes: 1024 })
    budget.reserve({ id: 'keep', category: 'object', bytes: 16 })

    const sparseRelease = new Array(1)
    withArrayPrototypePollution({ 0: 'keep' }, () => {
        budget.transaction([{ id: 'next', category: 'object', bytes: 16 }], {
            releaseIds: sparseRelease,
            allocate: () => 'ok',
        })
    })
    assert.equal(budget.has('keep'), true)

    const sparsePlanned = new Array(1)
    withArrayPrototypePollution({ 0: { id: 'leaked', category: 'object', bytes: 16 } }, () => {
        assert.throws(
            () => budget.transaction(sparsePlanned, { allocate: () => 'ok' }),
            TypeError
        )
        assert.throws(
            () => budget.reserve(sparsePlanned),
            TypeError
        )
    })
    assert.equal(budget.has('leaked'), false)
})

test('measurePipelineBytes ignores inherited Object.prototype fields on pipeline, backend, and texture records', () => {
    const sharedHandle = { id: 'polluted-handle' }
    const restore = []
    const pollute = (key, value) => {
        restore.push([key, Object.getOwnPropertyDescriptor(Object.prototype, key)])
        Object.defineProperty(Object.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }

    try {
        pollute('handle', sharedHandle)
        pollute('format', 'rgba32f')
        pollute('gpuFormat', 'rgba32f')
        pollute('mipmaps', true)
        pollute('depth', 8)
        pollute('width', 64)
        pollute('height', 64)

        const pipeline = {
            backend: {
                textures: new Map([
                    ['tex_1', { width: 4, height: 4 }],
                    ['tex_2', { width: 4, height: 4 }],
                    ['tex_bad_arr', []],
                    ['tex_bad_prim', 42],
                ]),
            },
        }
        const measured = measurePipelineBytes(pipeline)
        assert.equal(measured.liveHandles, 2)
        assert.equal(measured.totalBytes, 128)
        assert.deepEqual(measured.textures.map(t => ({
            id: t.id, format: t.format, depth: t.depth, mipmaps: t.mipmaps, bytes: t.bytes,
        })), [
            { id: 'tex_1', format: 'rgba8', depth: 1, mipmaps: false, bytes: 64 },
            { id: 'tex_2', format: 'rgba8', depth: 1, mipmaps: false, bytes: 64 },
        ])
        assert.equal(measured.handleMap.get('tex_1'), null)
        assert.equal(measured.handleMap.get('tex_2'), null)

        // Inherited Object.prototype.backend / textures / entries must be ignored on plain objects
        pollute('backend', pipeline.backend)
        pollute('textures', pipeline.backend.textures)
        pollute('entries', () => pipeline.backend.textures.entries())
        assert.equal(measurePipelineBytes({}).totalBytes, 0)
        assert.equal(measurePipelineBytes({ backend: {} }).totalBytes, 0)
        assert.equal(measurePipelineBytes({ backend: { textures: {} } }).totalBytes, 0)

        // Class prototype getters (e.g. CanvasRenderer.backend) still work under Object.prototype pollution
        class RendererWrapper {
            constructor(b) { this._backend = b }
            get backend() { return this._backend }
        }
        assert.equal(measurePipelineBytes(new RendererWrapper(pipeline.backend)).totalBytes, 128)
    } finally {
        for (const [key, desc] of restore.reverse()) {
            if (desc) Object.defineProperty(Object.prototype, key, desc)
            else delete Object.prototype[key]
        }
    }
})

test('enumPaths bareMemberName and enumArguments ignore Array.prototype entries on sparse arrays', () => {
    const sparsePath = new Array(2)
    sparsePath[0] = 'oscKind'
    withArrayPrototypePollution({ 1: 'saw' }, () => {
        assert.equal(
            bareMemberName({ type: 'Member', path: sparsePath }, { enum: 'oscKind' }),
            undefined
        )
    })

    const sparseSearchOrder = new Array(1)
    const call = {
        type: 'Call',
        name: 'noise',
        args: [],
        kwargs: { type: { type: 'Ident', name: 'simplex' } },
    }
    withArrayPrototypePollution({ 0: 'synth' }, () => {
        const slots = enumArguments(call, sparseSearchOrder, {
            'synth.noise': [{ name: 'type', choices: { simplex: 0 } }],
        })
        assert.equal(slots.size, 0)
    })
})

test('validateEvaluatedSceneBindings does not let Array.prototype binder pollution skip singular parent validation', () => {
    const sparsePosition = new Array(3)
    sparsePosition[1] = 0
    sparsePosition[2] = 0
    const singularParent = {
        id: 'parent',
        parent: null,
        children: [{}],
        _position: sparsePosition,
        _scale: [0, 1, 1],
        getWorldMatrix() {
            return [
                0, 0, 0, 0,
                0, 1, 0, 0,
                0, 0, 1, 0,
                0, 0, 0, 1,
            ]
        },
    }
    const leakedBinder = binderSignal('i', 'x', { line: 1, col: 1 })
    withArrayPrototypePollution({ 0: leakedBinder }, () => {
        assert.throws(
            () => validateEvaluatedSceneBindings(null, [{
                target: singularParent,
                channel: 'scale',
                index: 0,
                kind: 'transform',
                scope: 'parent',
                field: 'scale',
            }]),
            (err) => err instanceof RangeError && /singular parent transform/.test(err.message)
        )
    })
})
