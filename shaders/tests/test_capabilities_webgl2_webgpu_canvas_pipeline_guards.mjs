import assert from 'node:assert/strict'
import test from 'node:test'

import {
    capabilityUseOf,
    dependencyGlobals,
    dependencyTextures,
    setCapabilityUse,
} from '../src/portable/capabilities.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { Pipeline } from '../src/runtime/pipeline.js'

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

test('portable capabilities skips sparse dependency and role array holes under Array.prototype pollution', () => {
    const effect = {}
    const sparseDeps = new Array(2)
    sparseDeps[1] = 'seed'
    const sparseResources = new Array(2)
    sparseResources[1] = 'canvasTex'
    withArrayPrototypePollution({ 0: 'leaked' }, () => {
        setCapabilityUse(effect, { dependencies: sparseDeps, resources: sparseResources })
    })
    assert.deepEqual(capabilityUseOf(effect), {
        dependencies: ['seed'],
        resources: ['canvasTex'],
    })

    const declaration = {
        bindings: {
            parameters: { leaked: 'badParam', seedRole: 'seed' },
            textures: { leaked: 'badTex', texRole: 'canvasTex' },
        },
    }
    const sparseParamRoles = new Array(2)
    sparseParamRoles[1] = 'seedRole'
    const sparseTexRoles = new Array(2)
    sparseTexRoles[1] = 'texRole'
    withArrayPrototypePollution({ 0: 'leaked' }, () => {
        assert.deepEqual(
            dependencyGlobals(declaration, { dependencies: { parameters: sparseParamRoles } }),
            ['seed']
        )
        assert.deepEqual(
            dependencyTextures(declaration, { dependencies: { resources: sparseTexRoles } }),
            ['canvasTex']
        )
    })
})

test('WebGL2Backend rejects Array context and ignores Array options', () => {
    assert.throws(() => new WebGL2Backend([], null), TypeError)

    const backend = new WebGL2Backend({}, null, Object.assign([], { colorOutput: 'display-p3' }))
    assert.equal(backend.colorOutput, 'srgb')

    const destroyed = []
    backend.textures.set('t0', { handle: {} })
    backend.destroyTexture = (id) => destroyed.push(id)
    backend.destroy(Object.assign([], { skipTextures: true }))
    assert.deepEqual(destroyed, ['t0'])
})

test('WebGPUBackend rejects Array device and ignores Array options', () => {
    assert.throws(() => new WebGPUBackend([], null), TypeError)

    const backend = new WebGPUBackend({ queue: {} }, null, Object.assign([], { colorOutput: 'display-p3' }))
    assert.equal(backend.colorOutput, 'srgb')

    const queue = backend.createFrameExportQueue(Object.assign([], { slots: 5 }))
    assert.equal(queue._slots.length, 3)
})

test('CanvasRenderer ignores Array constructor options and sparse color default arrays', () => {
    const renderer = new CanvasRenderer(Object.assign([], {
        width: 320,
        height: 240,
        preferWebGPU: true,
    }))
    assert.equal(renderer._width, 1024)
    assert.equal(renderer._height, 1024)
    assert.equal(renderer._preferWebGPU, false)

    withArrayPrototypePollution({ 0: 0.9, 1: 0.8, 2: 0.7 }, () => {
        const fallback = renderer.convertParameterForUniform('#invalid', {
            type: 'color',
            default: new Array(3),
        })
        assert.deepEqual(fallback, [0, 0, 0])
    })
})

test('Pipeline ignores Array constructor options and Array resolveDimension options', () => {
    const pipeline = new Pipeline({}, null, Object.assign([], { texturePooling: true }))
    assert.equal(pipeline.texturePooling, false)

    const resolved = pipeline.resolveDimension(0, 100, {}, Object.assign([], { min: 10 }))
    assert.equal(resolved, 1)
})
