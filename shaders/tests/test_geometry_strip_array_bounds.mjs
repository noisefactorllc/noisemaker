import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { Geometry, packLoadedMesh } from '../src/geometry/geometry.js'
import { buildBillboardQuad, buildLineStripGeometry, buildRibbonGeometry, buildWireframeEdgesGeometry } from '../src/geometry/non-solid.js'

function without(key, run) {
    const length = Array.prototype.length
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    const fail = () => { throw new Error('unexpected array access ' + String(key)) }
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            ...(old ? { value: fail } : { get: fail, set: fail })
        })
        return run()
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
        Array.prototype.length = length
    }
}

test('texture packing reads source positions and indices only once', () => {
    const mesh = new Geometry({ positions: [1, 2, 3], indices: [0, 9, 0] })
    for (const name of ['positions', 'indices', 'normals', 'uvs']) {
        const data = mesh[name]
        let reads = 0
        Object.defineProperty(mesh, name, { get() {
            if (++reads > 1) throw new Error('repeated ' + name)
            return data
        } })
    }
    const packed = mesh.toPackedTextures(3, 1)
    assert.deepEqual([...packed.positionData], [1, 2, 3, 1, 0, 0, 0, 0, 1, 2, 3, 1])
})

test('custom expansion runs once with its original receiver', () => {
    const mesh = new Geometry({ positions: [1, 2, 3], indices: [0] })
    let calls = 0
    mesh.deindex = function () {
        assert.equal(this, mesh)
        calls++
        const result = Geometry.prototype.deindex.call(this)
        result.positions[0] = 42
        return result
    }
    assert.equal(mesh.toPackedTextures(1, 1).positionData[0], 42)
    assert.equal(calls, 1)
})

test('foreign views cannot supply geometry records or options', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(12))')
    for (const field of ['positions', 'width', 'points']) {
        Object.defineProperty(view, field, { get() { throw new Error('read ' + field) } })
    }
    assert.equal(new Geometry(view).vertexCount, 0)
    assert.deepEqual(buildBillboardQuad(view), buildBillboardQuad())
    assert.equal(buildLineStripGeometry(view).vertexCount, 0)
    assert.equal(buildRibbonGeometry(view).vertexCount, 0)
    assert.equal(buildWireframeEdgesGeometry(view).vertexCount, 0)
})

test('loaded textures require own data at every array slot', () => {
    const grid = new Array(12).fill(0)
    const positions = [...grid]
    delete positions[5]
    const packed = { vertexCount: 3, positionData: positions, normalData: grid, uvData: grid }
    const mesh = { toPackedTextures: () => packed }
    assert.throws(() => without('5', () => packLoadedMesh(mesh, 3, 3, 1)), /Incomplete/)
    positions[5] = 1
    assert.equal(packLoadedMesh(mesh, 3, 3, 1).positionData, positions)
})

test('fractional array lengths cannot be truncated into attributes', () => {
    const values = new Proxy([1, 2, 3], { get(target, key) {
        return key === 'length' ? 3.5 : target[key]
    } })
    assert.throws(() => new Geometry({ positions: values }), RangeError)
    assert.throws(() => new Geometry({ indices: values }), RangeError)
})

test('ribbon point getters cannot append widths beyond their original range', () => {
    const widths = [2]
    const points = [[0, 0, 0], [1, 0, 0]]
    const expected = buildRibbonGeometry({ points, widths, width: 4 })
    Object.defineProperty(points, 0, { get() {
        Object.defineProperty(widths, 1, { get() { throw new Error('new width') } })
        return [0, 0, 0]
    } })
    assert.deepEqual(buildRibbonGeometry({ points, widths, width: 4 }), expected)
})

test('ribbon points reject non-numeric views with own coordinate properties', () => {
    const point = runInNewContext('new DataView(new ArrayBuffer(12))')
    Object.assign(point, { 0: 1, 1: 2, 2: 3 })
    assert.throws(() => buildRibbonGeometry({ points: [[0, 0, 0], point] }), RangeError)
})

test('strip and edge output survives inherited methods, iterators and index setters', () => {
    const points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0]]
    const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0]
    const ribbon = () => buildRibbonGeometry({ points, closed: true })
    const edges = () => buildWireframeEdgesGeometry({ positions })
    for (const make of [ribbon, edges]) {
        const expected = make()
        assert.equal(expected.vertexCount, 18)
        for (const key of ['push', 'pop', 'map', 'join', Symbol.iterator, '0']) {
            assert.deepEqual(without(key, make), expected)
        }
    }
})
