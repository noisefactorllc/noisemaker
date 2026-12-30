import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { CasterBoxes, ShadowView } from '../src/rendering/shadow-fit.js'
import { BODIES_PER_ROW, BODY_TEXELS, NODES_PER_ROW, WorldBodies } from '../src/rendering/world-bodies.js'
import { LoopBoxes, WorldGrid } from '../src/rendering/world-grid.js'
import { WorldLight } from '../src/rendering/world-light.js'
import { mat4 } from '../src/scene/linalg.js'

function invalidSceneList() {
    return new Proxy([], {
        get(target, key, receiver) {
            return key === 'length' ? Infinity : Reflect.get(target, key, receiver)
        },
        getOwnPropertyDescriptor() { assert.fail('visited an invalid list') },
    })
}

test('shadow casters ignore foreign views as nodes, bounds and deformation records', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(16))')
    for (const key of ['middle', 'strength', 'scale', 'size']) {
        Object.defineProperty(view, key, { get() { assert.fail('read view ' + key) } })
    }
    const node = { getWorldMatrix: () => mat4.create(), meshType: 'box', meshParams: view }
    const boxes = new CasterBoxes()
    boxes.collect([node], [], () => view)
    assert.equal(boxes.count, 0)
    const bounds = { middle: [0, 0, 0], half: new Float32Array([1, 1, 1]) }
    boxes.collect([view, { ...node, deform: view }], [view], item => {
        assert.notEqual(item, view)
        return bounds
    })
    assert.equal(boxes.count, 1)
    const aside = []
    boxes.setAside([0, 1, 0], aside)
    assert.deepEqual(aside, [0])
})

test('caster collection skips invalid mesh, volume and instance counts', () => {
    const boxes = new CasterBoxes()
    const bounds = () => ({ middle: [0, 0, 0], half: [1, 1, 1] })
    boxes.collect(invalidSceneList(), invalidSceneList(), bounds)
    assert.equal(boxes.count, 0)
    boxes.collect([{ getWorldMatrix: () => mat4.create(), instances: invalidSceneList() }], [], bounds)
    assert.equal(boxes.count, 0)
})

test('world light ignores views as passes and uniform tables but tracks numeric view data', () => {
    const light = new WorldLight({}, 'glsl', { origin: [0, 0, 0], filterPasses: [{}, {}] }, false, 0)
    const view = runInNewContext('new Float32Array([1, 2])')
    Object.defineProperty(view, 'uniforms', { enumerable: true, get() { assert.fail('read view uniforms') } })
    light._alive = false
    light.keeps(view)
    light.hold()
    assert.equal(light.keeps({ uniforms: view }), true)
    assert.equal(light.keeps({ uniforms: { u_color: view } }), false)
    light.hold()
    assert.equal(light.keeps({ uniforms: { u_color: [1, 2] } }), true)
})

test('world light rejects invalid nested uniform lengths before visiting elements', () => {
    const light = new WorldLight({}, 'glsl', { origin: [0, 0, 0], filterPasses: [{}, {}] }, false, 0)
    light._alive = false
    light.keeps({ uniforms: { u_values: [invalidSceneList(), 2] } })
    light.hold()
    assert.equal(light.keeps({ uniforms: { u_values: [2] } }), true)
})

test('world light visits only bounded scene lists and reads each mesh slot once', () => {
    const light = new WorldLight({}, 'glsl', { origin: [0, 0, 0], filterPasses: [{}, {}] }, false, 0)
    const emitters = { count: 0, textureCount: 0, relativeTo() {} }
    const input = { lightCount: 0, shadowed: true, emitters, meshNodes: invalidSceneList(), volumeNodes: invalidSceneList() }
    light.prepare(input, 1)
    assert.equal(light._alive, false)
    const view = runInNewContext('new Uint8Array(1)')
    Object.defineProperty(view, 'meshType', { get() { assert.fail('read view meshType') } })
    let reads = 0
    const nodes = [view, null]
    Object.defineProperty(nodes, 1, { get() { reads++; return { meshType: 'custom' } } })
    light.prepare({ ...input, meshNodes: nodes, volumeNodes: [] }, 1)
    assert.equal(light._alive, true)
    assert.equal(reads, 1)
})

test('shadow box collection and flat selection ignore inherited array setters', () => {
    const node = { meshType: 'plane', getWorldMatrix: () => mat4.create() }
    const boxes = new CasterBoxes()
    const aside = []
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', { configurable: true, set() { throw new Error('inherited slot') } })
        boxes.collect([node], [], () => ({ middle: [0, 0, 0], half: [1, 1, 1] }))
        boxes.setAside([0, 1, 0], aside)
    } finally {
        if (previous) Object.defineProperty(Array.prototype, '0', previous)
        else delete Array.prototype[0]
    }
    assert.equal(boxes.owners[0], node)
    assert.deepEqual(aside, [0])
})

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

test('caster collection snapshots each bound before deforming or packing copies', () => {
    const node = { getWorldMatrix: () => mat4.create(), instances: [{}, {}] }
    for (const mode of [null, 'twist', 'bend', 'taper', 'height']) {
        const boxes = new CasterBoxes()
        let middleReads = 0
        let halfReads = 0
        let slotReads = 0
        const half = [1, 1, 1]
        Object.defineProperty(half, 0, { get() { slotReads++; return 1 } })
        Object.defineProperty(half, 'map', { get() { throw new Error('shadow method') } })
        Object.defineProperty(half, 'slice', { get() { throw new Error('shadow method') } })
        node.deform = mode ? { mode, strength: 0.5 } : null
        boxes.collect([node], [], () => ({
            get middle() { middleReads++; return [0, 0, 0] },
            get half() { halfReads++; return half },
        }))
        assert.equal(boxes.count, 2)
        assert.deepEqual([middleReads, halfReads, slotReads], [1, 1, 1])
    }
})

test('caster bounds skip inherited components, forged DataViews and invalid typed extents', () => {
    const node = { getWorldMatrix: () => mat4.create() }
    const boxes = new CasterBoxes()
    const view = Object.assign(new DataView(new ArrayBuffer(16)), { 0: 1, 1: 1, 2: 1, length: 3 })
    const inherited = Object.setPrototypeOf([1, 1, 1], { 1: 1 })
    delete inherited[1]
    for (const half of [view, inherited, detachTypedArray(Float64Array, [1, 1, 1], 3),
        makeShrunkRabTypedArray(Float32Array, [1, 1, 1], 3)]) {
        boxes.collect([node], [], () => ({ middle: [0, 0, 0], half }))
        assert.equal(boxes.count, 0)
    }
})

test('world light uploads the same live views it checked without reading shadow lengths', () => {
    const sent = []
    const backend = { programs: new Map(), uploadDataTexture(id, data) { sent.push(data) } }
    const light = new WorldLight(backend, 'glsl', { origin: [0, 0, 0], filterPasses: [{}, {}] }, false, 0)
    light._want = () => false
    const table = new Float32Array(BODIES_PER_ROW * BODY_TEXELS * 4)
    const nodes = new Float32Array(NODES_PER_ROW * 2 * 4)
    Object.defineProperty(table, 'length', { get() { throw new Error('shadow length') } })
    let tableReads = 0
    let nodeReads = 0
    light.bodies = {
        get table() { tableReads++; return table },
        get nodes() { nodeReads++; return nodes },
        rows: 1, nodeRows: 1,
    }
    light.allocate(2, 2)
    assert.deepEqual([tableReads, nodeReads], [1, 1])
    assert.equal(sent[0], table)
    assert.equal(sent[1], nodes)

    const fake = Object.assign(new DataView(new ArrayBuffer(16)), { length: 10 })
    const detached = detachTypedArray(Float32Array, [1, 2], 10)
    light.bodies = { table: fake, nodes: detached, rows: 1, nodeRows: 1 }
    light._sent = false
    sent.length = 0
    light.allocate(2, 2)
    assert.ok(sent[0] instanceof Float32Array)
    assert.equal(sent[0].length, BODIES_PER_ROW * BODY_TEXELS * 4)
    assert.equal(sent[1].length, NODES_PER_ROW * 2 * 4)
})

test('caster collection bounds volume visits before mesh callbacks and ignores inherited deformation', () => {
    const node = Object.assign(Object.create({
        get deform() { throw new Error('inherited deformation') },
    }), { getWorldMatrix: () => mat4.create() })
    const volumes = []
    const boxes = new CasterBoxes()
    boxes.collect([node], volumes, () => {
        volumes.push(node)
        return { middle: [0, 0, 0], half: [1, 1, 1] }
    })
    assert.equal(boxes.count, 1)
    boxes.collect([node], [], () => Object.create({ middle: [0, 0, 0], half: [1, 1, 1] }))
    assert.equal(boxes.count, 0)
})

test('shadow fitting keeps a pressed face without inherited array operations', () => {
    const world = mat4.create()
    world[10] = 0
    const mesh = { scale: [1, 1, 0], deform: { mode: 'bend', strength: 1 }, getWorldMatrix: () => world }
    const bounds = () => ({ middle: [0, 0, 0], half: [1, 1, 1] })
    const view = new ShadowView()
    const fail = () => { throw new Error('inherited shadow operation') }
    const proto = Array.prototype
    const keys = ['every', 'map', 'some', 'includes', 'pop', Symbol.iterator]
    const saved = keys.map(key => proto[key])
    let boxes, fitted
    try {
        for (let i = 0; i < keys.length; i++) proto[keys[i]] = fail
        boxes = new CasterBoxes()
        boxes.collect([mesh], [], bounds)
        fitted = view.fit([0, 0, -1], boxes)
    } finally {
        for (let i = 0; i < keys.length; i++) proto[keys[i]] = saved[i]
    }
    assert.equal(boxes.count, 1)
    assert.equal(fitted, true)
})

test('shadow fitting rejects unsafe world matrix lengths before reading slots', () => {
    const world = new Proxy(Array.from(mat4.create()), {
        get(target, key, receiver) {
            if (key === 'length') return Infinity
            return Reflect.get(target, key, receiver)
        },
        getOwnPropertyDescriptor() { assert.fail('unsafe matrix slot') }
    })
    const boxes = new CasterBoxes()
    boxes.collect([{ getWorldMatrix: () => world }], [], () => ({ middle: [0, 0, 0], half: [1, 1, 1] }))
    assert.equal(boxes.count, 0)
})
