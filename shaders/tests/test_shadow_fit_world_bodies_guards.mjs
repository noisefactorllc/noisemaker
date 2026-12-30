import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CasterBoxes, ShadowView } from '../src/rendering/shadow-fit.js'
import { BODY_TEXELS, WorldBodies } from '../src/rendering/world-bodies.js'
import { LoopBoxes, WorldGrid } from '../src/rendering/world-grid.js'
import { mat4 } from '../src/scene/linalg.js'

function detachTypedArray(Ctor, values, spoofLength) {
    const view = new Ctor(values)
    view.buffer.transfer()
    if (spoofLength !== undefined) {
        Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
    }
    return view
}

function makeShrunkRabTypedArray(Ctor, values, spoofLength) {
    const bpe = Ctor.BYTES_PER_ELEMENT
    const rab = new ArrayBuffer(bpe + values.length * bpe, { maxByteLength: bpe + values.length * bpe })
    const view = new Ctor(rab, bpe, values.length)
    view.set(values)
    rab.resize(0)
    if (spoofLength !== undefined) {
        Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
    }
    return view
}

test('world-bodies.js caches meshNodes and instances loop lengths and tolerates non-array meshNodes', () => {
    const world = mat4.create()
    const makeBox = (id) => ({
        id,
        meshType: 'box',
        meshParams: { size: [2, 2, 2] },
        getWorldMatrix: () => world,
    })

    // 1. Growing meshNodes stops at initial length.
    const node0 = makeBox('b0')
    const meshNodes = [node0]
    Object.defineProperty(meshNodes, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (meshNodes.length < 3) meshNodes.push(makeBox('extra'))
            return node0
        },
    })
    const bodies = new WorldBodies()
    bodies.collect(meshNodes)
    assert.equal(bodies.count, 1)

    // 2. Growing node.instances stops at initial length and reads node.id once per node.
    const inst0 = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
    const instances = [inst0]
    Object.defineProperty(instances, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (instances.length < 3) instances.push({ position: [2, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })
            return inst0
        },
    })
    let idReads = 0
    const instNode = {
        get id() {
            idReads++
            return idReads === 1 ? 'inst' : 'mutated'
        },
        meshType: 'box',
        meshParams: { size: [2, 2, 2] },
        getWorldMatrix: () => world,
        instances,
    }
    const bodies2 = new WorldBodies()
    bodies2.collect([instNode])
    assert.equal(bodies2.count, 1)
    assert.equal(idReads, 1)

    // 3. Non-array meshNodes produces 0 bodies without throwing.
    const bodies3 = new WorldBodies()
    assert.doesNotThrow(() => bodies3.collect(null))
    assert.equal(bodies3.count, 0)
})

test('shadow-fit.js reads direction/scale once, guards parent cycles, and rejects detached/shrunk-RAB vectors', () => {
    // 1. ShadowView.aim reads each direction component once.
    const dirReads = [0, 0, 0]
    const dir = [0, -1, 0]
    for (let k = 0; k < 3; k++) {
        const v = dir[k]
        Object.defineProperty(dir, k, {
            enumerable: true,
            configurable: true,
            get() {
                dirReads[k]++
                return dirReads[k] === 1 ? v : Number.NaN
            },
        })
    }
    const view = new ShadowView()
    view.aim(dir)
    assert.deepEqual(dirReads, [1, 1, 1])
    assert.deepEqual(view.forward, [0, -1, 0])

    // 2. keepsFace tolerates cyclic parent chains without infinite loop and snapshots scale once per ancestor.
    let scaleReads = 0
    const world = mat4.create()
    const cyclicNode = {
        id: 'cyc',
        meshType: 'box',
        meshParams: { size: [2, 2, 2] },
        get scale() {
            scaleReads++
            return [1, 0, 1]
        },
        rotation: [0, 0, 0],
        getWorldMatrix: () => world,
    }
    cyclicNode.parent = cyclicNode
    const boxes = new CasterBoxes()
    boxes.collect([cyclicNode], [], () => ({ middle: [0, 0, 0], half: [1, 1, 1] }))
    assert.equal(scaleReads, 1)

    // 3. Detached / shrunk-RAB TypedArray world matrix is skipped cleanly instead of throwing or corrupting boxes.
    const badMatrices = [
        detachTypedArray(Float32Array, Array.from(world), 16),
        makeShrunkRabTypedArray(Float32Array, Array.from(world), 16),
    ]
    for (const badMatrix of badMatrices) {
        const b = new CasterBoxes()
        b.collect([{
            id: 'bad',
            meshType: 'box',
            meshParams: { size: [2, 2, 2] },
            scale: [1, 1, 1],
            rotation: [0, 0, 0],
            getWorldMatrix: () => badMatrix,
        }], [], () => ({ middle: [0, 0, 0], half: [1, 1, 1] }))
        assert.equal(b.count, 0)
    }
})

test('world grids reject invalid views and counts without replacing valid bounds', () => {
    const good = { count: 1, boxes: [0, 0, 0, 1, 1, 1], flats: [0] }
    const grid = new WorldGrid()
    const loop = new LoopBoxes().copy(good)
    grid.fit(good)
    for (const boxes of [new DataView(new ArrayBuffer(48)), new BigInt64Array(6),
        detachTypedArray(Float64Array, good.boxes, 6), makeShrunkRabTypedArray(Float64Array, good.boxes, 6),
        new Float64Array(5), { ...good.boxes, length: 6 }]) {
        const invalid = { ...good, boxes }
        assert.throws(() => grid.fit(invalid), RangeError)
        assert.throws(() => loop.holds(invalid), RangeError)
        assert.throws(() => loop.copy(invalid), RangeError)
        assert.deepEqual([...loop.boxes], good.boxes)
        assert.equal(grid.fit(good), false)
    }
    for (const count of [-1, 0.5, '1', NaN]) {
        assert.throws(() => loop.widen({ ...good, count }), RangeError)
        assert.throws(() => grid.fit({ ...good, count }), RangeError)
    }
    const boxes = new Float64Array(good.boxes)
    Object.defineProperty(boxes, 'length', { get() { throw new Error('shadow length') } })
    assert.equal(loop.holds({ count: 1, boxes }), true)
})

test('world loop checks typed bounds after a flatness getter detaches them', () => {
    const good = { count: 1, boxes: [0, 0, 0, 1, 1, 1], flats: [0] }
    const loop = new LoopBoxes().copy(good)
    const boxes = new Float64Array(good.boxes)
    const flats = [0]
    Object.defineProperty(flats, 0, { get() { boxes.buffer.transfer(); return 1 } })
    assert.throws(() => loop.copy({ count: 1, boxes, flats }), RangeError)
    assert.deepEqual([...loop.boxes], good.boxes)
    assert.deepEqual([...loop.flats], good.flats)
})

test('world bodies pack the validated color and share material reads across copies', () => {
    let reads = 0
    let colors = 0
    let metals = 0
    let surfaces = 0
    const color = [1, 0, 0]
    Object.defineProperty(color, 0, { get() { return ++reads === 1 ? 0.25 : 0.75 } })
    const node = {
        meshType: 'box', meshParams: { size: [2, 2, 2] }, getWorldMatrix: () => mat4.create(),
        instances: [{ baseColor: color }, {}, { metallic: 0.75 }],
    }
    const material = {
        get baseColor() { colors++; return [0.5, 1, 1] },
        get metallic() { return ++metals === 1 ? 0.5 : 0.125 },
        get albedoSurface() { surfaces++; return 'o1' },
    }
    const bodies = new WorldBodies().collect([node], () => material, null, () => 2)
    const stride = BODY_TEXELS * 4
    assert.deepEqual([0, 1, 2].map(i => bodies.table[i * stride + 16]), [0.25, 0.5, 0.5])
    assert.deepEqual([0, 1, 2].map(i => bodies.table[i * stride + 19]), [0.5, 0.5, 0.75])
    assert.deepEqual([reads, colors, metals, surfaces], [1, 1, 1, 1])
})

test('world bodies ignore inherited mesh fields and bound copies before emitter lookup', () => {
    const node = {
        meshType: 'box', meshParams: { size: [2, 2, 2] }, getWorldMatrix: () => mat4.create(),
        instances: [{}],
    }
    const fake = Object.create(node)
    assert.equal(new WorldBodies().collect([fake]).count, 0)
    const emitters = { copies() { node.instances.push({}); return [] } }
    assert.equal(new WorldBodies().collect([node], null, emitters).count, 1)
    Object.setPrototypeOf(node, { deform: true })
    assert.equal(new WorldBodies().collect([node]).count, 2)
})
