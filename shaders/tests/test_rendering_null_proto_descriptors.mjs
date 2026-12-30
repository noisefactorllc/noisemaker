import assert from 'node:assert/strict'
import test from 'node:test'

import { createGaussianGL } from '../src/rendering/gaussian-passes.js'
import { EmitterSet, MAX_EMITTERS } from '../src/rendering/gi-emitters.js'
import { finiteVector } from '../src/rendering/mesh-renderer.js'
import { rayShapeOf } from '../src/rendering/ray-shapes.js'
import { CasterBoxes } from '../src/rendering/shadow-fit.js'

function withObjectProtoAccessor(key, fn) {
    const prev = Object.getOwnPropertyDescriptor(Object.prototype, key)
    try {
        Object.defineProperty(Object.prototype, key, {
            __proto__: null,
            configurable: true,
            writable: true,
            value() { return undefined },
        })
        return fn()
    } finally {
        if (prev) Object.defineProperty(Object.prototype, key, Object.assign(Object.create(null), prev))
        else delete Object.prototype[key]
    }
}

test('gaussian-passes.js createGaussianGL survives Object.prototype.get/set descriptor pollution', () => {
    const makeBackend = () => ({
        gl: {
            VERTEX_SHADER: 1,
            FRAGMENT_SHADER: 2,
            LINK_STATUS: 3,
            BLEND: 4,
            CULL_FACE: 5,
            DEPTH_TEST: 6,
            SCISSOR_TEST: 7,
            STENCIL_TEST: 8,
            RASTERIZER_DISCARD: 9,
            createVertexArray: () => ({}),
            createFramebuffer: () => ({}),
            createProgram: () => ({}),
            attachShader() {},
            linkProgram() {},
            getProgramParameter: () => true,
            getProgramInfoLog: () => '',
            getUniformLocation: (_prog, name) => ({ name }),
            deleteProgram() {},
            deleteShader() {},
            deleteVertexArray() {},
            deleteFramebuffer() {},
        },
        compileShader: (_type, src) => ({ src }),
    })

    const g1 = withObjectProtoAccessor('get', () => createGaussianGL(makeBackend()))
    assert.equal(typeof g1.run, 'function')
    g1.dispose()

    const g2 = withObjectProtoAccessor('set', () => createGaussianGL(makeBackend()))
    assert.equal(typeof g2.run, 'function')
    g2.dispose()
})

test('gi-emitters.js EmitterSet construction survives Object.prototype.get/set descriptor pollution', () => {
    const e1 = withObjectProtoAccessor('get', () => new EmitterSet())
    assert.equal(e1.owners.length, MAX_EMITTERS)
    assert.equal(e1.textures.length, MAX_EMITTERS)

    const e2 = withObjectProtoAccessor('set', () => new EmitterSet())
    assert.equal(e2.owners.length, MAX_EMITTERS)
    assert.equal(e2.textures.length, MAX_EMITTERS)
})

test('mesh-renderer.js finiteVector survives Object.prototype.get/set descriptor pollution', () => {
    const v1 = withObjectProtoAccessor('get', () => finiteVector([1, 2, 3], 3, [0, 0, 0]))
    assert.deepEqual(v1, [1, 2, 3])

    const v2 = withObjectProtoAccessor('set', () => finiteVector([4, 5, 6], 3, [0, 0, 0]))
    assert.deepEqual(v2, [4, 5, 6])
})

test('ray-shapes.js rayShapeOf survives Object.prototype.get/set descriptor pollution', () => {
    const out1 = { kind: 0, measures: [], half: [], depth: 0, upright: false }
    const ok1 = withObjectProtoAccessor('get', () => rayShapeOf('box', { size: [2, 4, 6] }, out1))
    assert.equal(ok1, true)
    assert.deepEqual(out1.measures, [2, 4, 6])
    assert.deepEqual(out1.half, [1, 2, 3])

    const out2 = { kind: 0, measures: [], half: [], depth: 0, upright: false }
    const ok2 = withObjectProtoAccessor('set', () => rayShapeOf('plane', { width: 4, height: 6 }, out2))
    assert.equal(ok2, true)
    assert.deepEqual(out2.measures, [4, 6, 0])
    assert.deepEqual(out2.half, [2, 0, 3])
})

test('shadow-fit.js CasterBoxes.collect survives Object.prototype.get/set descriptor pollution', () => {
    const identity = [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
    ]
    const meshNode = { id: 'm0', getWorldMatrix: () => identity }
    const boundsOf = () => ({ middle: [0, 0, 0], half: [1, 1, 1] })

    const b1 = new CasterBoxes()
    withObjectProtoAccessor('get', () => b1.collect([meshNode], [], boundsOf))
    assert.equal(b1.count, 1)
    assert.equal(b1.owners[0], meshNode)

    const b2 = new CasterBoxes()
    withObjectProtoAccessor('set', () => b2.collect([meshNode], [], boundsOf))
    assert.equal(b2.count, 1)
    assert.equal(b2.owners[0], meshNode)
})
