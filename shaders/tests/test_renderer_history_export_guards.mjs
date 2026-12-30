import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { crossLayout } from '../src/renderer/cubeExport.js'
import { EditHistory } from '../src/renderer/edit-history.js'
import { createPointView, unchargedBytes } from '../src/renderer/point-view.js'

test('crossLayout accepts cross-realm Uint8Array faces, rejects detached/shrunk face buffers, and formats Symbols', () => {
    const faces = Array.from({ length: 6 }, (_, i) => ({
        width: 1,
        height: 1,
        data: vm.runInNewContext('(v) => new Uint8Array([v, v + 1, v + 2, 255])')(i * 10),
    }))
    const out = crossLayout(faces)
    assert.equal(out.width, 4)
    assert.equal(out.height, 3)
    assert.equal(out.data.byteLength, 4 * 3 * 4)

    const detachedFaces = faces.map((f, i) => (i === 2
        ? { width: 1, height: 1, data: vm.runInNewContext('const u = new Uint8Array(4); u.buffer.transfer(); u') }
        : f))
    assert.throws(() => crossLayout(detachedFaces), /detached/i)

    const midDetachBuf = new ArrayBuffer(4)
    const midDetachFace0 = { width: 1, height: 1, data: new Uint8Array(midDetachBuf) }
    const midDetachFace1 = {
        width: 1,
        height: 1,
        get data() {
            midDetachBuf.transfer()
            return new Uint8Array(4)
        },
    }
    assert.throws(
        () => crossLayout([midDetachFace0, midDetachFace1, faces[2], faces[3], faces[4], faces[5]]),
        /detached/i
    )

    const symFaces = [{ width: Symbol('bad'), height: 1, data: new Uint8Array(4) }, ...faces.slice(1)]
    assert.throws(() => crossLayout(symFaces), /Symbol\(bad\)/)

    const rab = new ArrayBuffer(4, { maxByteLength: 8 })
    const rabFace0 = { width: 1, height: 1, data: new Uint8Array(rab) }
    const rabFace1 = {
        width: 1,
        height: 1,
        get data() {
            rab.resize(2)
            return new Uint8Array(4)
        },
    }
    assert.throws(
        () => crossLayout([rabFace0, rabFace1, faces[2], faces[3], faces[4], faces[5]]),
        RangeError
    )

    const spoofFaces = faces.map((f, i) => (i === 0
        ? {
            width: 1,
            height: 1,
            data: vm.runInNewContext('const u = new Uint8Array([9, 8, 7, 255]); Object.defineProperty(u, "byteLength", { get() { return 0 } }); Object.defineProperty(u, "buffer", { get() { throw new Error("spoof") } }); u'),
        }
        : f))
    const spoofOut = crossLayout(spoofFaces)
    assert.equal(spoofOut.data[16], 9)
})

test('EditHistory ignores inherited records outside undo and redo boundaries', async () => {
    const renderer = {
        currentDsl: 'a',
        async compile(dsl) {
            this.currentDsl = dsl
            return {}
        },
    }
    const history = new EditHistory(renderer)
    Object.defineProperty(Array.prototype, '-1', {
        configurable: true,
        value: { entry: { before: 'injected', after: 'a' } },
    })
    try {
        assert.equal(await history.undo(), null)
        assert.equal(history.cursor, 0)
        assert.equal(renderer.currentDsl, 'a')
        await history.commit('b', 'dsl')
    } finally {
        delete Array.prototype[-1]
    }
    const originalLength = Array.prototype.length
    Object.defineProperty(Array.prototype, 1, {
        configurable: true, writable: true,
        value: { entry: { before: 'b', after: 'injected' } },
    })
    try {
        assert.equal(await history.redo(), null)
        assert.equal(history.cursor, 1)
        assert.equal(renderer.currentDsl, 'b')
    } finally {
        delete Array.prototype[1]
        Array.prototype.length = originalLength
    }
})

test('unchargedBytes calls the checked budget method with its original receiver', () => {
    const handle = Symbol('texture')
    const pipeline = { backend: { textures: new Map([['t', { width: 4, height: 4, format: 'rgba8unorm', handle }]]) } }
    let reads = 0
    const budget = {
        get entries() {
            if (++reads > 1) return () => []
            return function () {
                assert.equal(this, budget)
                return [{ handle }]
            }
        },
    }
    assert.equal(unchargedBytes(pipeline, budget), 0)
    assert.equal(reads, 1)
})

test('createPointView checks attachment through the original point resource method', () => {
    const resource = { id: 'a', consumers: [] }
    let reads = 0
    const pipeline = {
        get getPointResource() {
            if (++reads > 1) return () => null
            return function (id) {
                assert.equal(this, pipeline)
                return id === resource.id ? resource : null
            }
        },
    }
    assert.throws(() => createPointView(pipeline, resource), /Select one pointsBillboardRender consumer step/)
    assert.equal(reads, 1)
})

test('EditHistory.replay captures initial entries.length before validation loop', async () => {
    const renderer = {
        currentDsl: 'a',
        async compile(dsl) {
            this.currentDsl = dsl
            return {}
        },
    }
    const history = new EditHistory(renderer)
    const entries = [
        { revision: 1, route: 'dsl', before: 'a', after: 'b' },
        { revision: 2, route: 'dsl', before: 'b', after: 'c' },
    ]
    Object.defineProperty(entries, 0, {
        enumerable: true,
        configurable: true,
        get() {
            entries.length = 1
            return { revision: 1, route: 'dsl', before: 'a', after: 'b' }
        },
    })
    await assert.rejects(() => history.replay(entries), /Invalid edit history chain/)
})

test('point-view reads resource.consumers and record.handle once and rejects non-integer matched step', () => {
    let consumersReads = 0
    const resource = {
        id: 'pts',
        disposed: false,
        ownerStep: 0,
        get consumers() {
            consumersReads += 1
            return consumersReads === 1
                ? [{ op: 'render.pointsBillboardRender', step: 'not-an-int' }]
                : []
        },
    }
    const pipeline = {
        getPointResource(id) {
            return id === 'pts' ? resource : null
        },
        graph: {
            stepStateKeys: {
                'not-an-int': { shared: { p: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' } } },
            },
        },
    }
    assert.throws(() => createPointView(pipeline, resource), RangeError)
    assert.equal(consumersReads, 1)

    let handleReads = 0
    const entry = {}
    Object.defineProperty(entry, 'handle', {
        enumerable: true,
        configurable: true,
        get() {
            handleReads += 1
            return handleReads === 1 ? 'h1' : null
        },
    })
    const budget = { entries: () => [entry] }
    const fakePipeline = {
        backend: { textures: new Map([['t0', { handle: 'h1', width: 1, height: 1 }]]) },
        graph: { textures: new Map([['t0', { width: 1, height: 1, format: 'rgba8' }]]) },
        width: 1,
        height: 1,
        resolveDimension(d) { return d },
    }
    const bytes = unchargedBytes(fakePipeline, budget)
    assert.equal(bytes, 0)
    assert.equal(handleReads, 1)
})
