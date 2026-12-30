import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import {
    SceneInstancingError,
    checkedAdd,
    composeWorldMatrix,
    determinant3x3,
    checkedMultiply,
    computeInstanceTextureLayout,
    INSTANCE_FLOATS_PER_RECORD,
    MAX_INSTANCES_PER_ROW,
    MAX_INSTANCES_PER_SCENE,
    normalizeCullMode,
    validateSceneInstancingBudget,
    validateInstanceTransform,
    planInstancedBatches,
} from '../src/rendering/mesh-instancing.js'

import { WorldBodies } from '../src/rendering/world-bodies.js'
import { CasterBoxes } from '../src/rendering/shadow-fit.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'

const ID_MAT = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
])

test('instance matrices distinguish foreign float buffers from non-numeric views', () => {
    const [signed, unsigned, data, out] = runInNewContext(`[
        new BigInt64Array(16), new BigUint64Array(16),
        new DataView(new ArrayBuffer(64)), new Float32Array(16)
    ]`)
    for (const view of [signed, unsigned, data]) {
        assert.ok(Number.isNaN(determinant3x3(view)))
        assert.throws(
            () => validateInstanceTransform(ID_MAT, view),
            error => error instanceof SceneInstancingError && error.field === 'normalMatrix'
        )
    }
    validateInstanceTransform(ID_MAT, out)
    assert.equal(determinant3x3(out), 1)
})

test('inherited instance transforms cannot replace the parent or authored offsets', () => {
    const parent = ID_MAT.slice()
    parent[12] = 7
    const out = new Float32Array(16)
    const inherited = Object.create({ worldMatrix: ID_MAT, position: [3, 0, 0], scale: -1 })
    assert.deepEqual(composeWorldMatrix(out, parent, inherited, 'box', [0]), parent)

    const local = Object.create({
        get worldMatrix() { throw new Error('inherited world matrix') },
        get rotation() { throw new Error('inherited rotation') },
        get scale() { throw new Error('inherited scale') },
    })
    local.position = [2, 0, 0]
    const expected = parent.slice()
    expected[12] += 2
    assert.deepEqual(composeWorldMatrix(out, parent, local, 'box', [0]), expected)
    assert.deepEqual(composeWorldMatrix(out, parent, { worldMatrix: ID_MAT }, 'box', [0]), ID_MAT)
})

test('scene winding prepares the same cull modes as transformed instance draws', () => {
    const mirrored = ID_MAT.slice()
    mirrored[0] = -1
    const modes = (world, instances, animated = false) => {
        const node = { getWorldMatrix: () => world, instances }
        const renderer = Object.create(SceneRenderer.prototype)
        renderer.backend = { prepareGeometryTargets() {}, programs: new Map() }
        renderer._instancedMeshProgram = 'copies'
        const spec = {}
        const batch = { specs: new Map([['copies', spec]]), accept: [] }
        renderer._planWinding(batch, [node], animated ? [{ target: node, channel: 'scale' }] : [])
        return spec.targets.map(t => t.cullMode).sort()
    }
    assert.deepEqual(modes(ID_MAT, [{ scale: [-1, 1, 1] }]), ['front'])
    assert.deepEqual(modes(mirrored, [{}]), ['front'])
    assert.deepEqual(modes(mirrored, [{ scale: -1 }]), ['back'])
    assert.deepEqual(modes(mirrored, [{ worldMatrix: ID_MAT }]), ['back'])
    assert.deepEqual(modes(ID_MAT, [{ cullMode: 'front' }, {}, { cullMode: 'none' }]), ['back', 'front', 'none'])
    assert.deepEqual(modes(ID_MAT, [{ cullMode: 'none' }, {}], true), ['back', 'front', 'none'])
})

function makeEntry(overrides = {}) {
    return {
        node: { id: 'mesh0', getWorldMatrix: () => ID_MAT },
        handle: { meshId: 'box', vertexCount: 36 },
        material: {
            baseColor: [1, 1, 1],
            uvScale: [1, 1],
            uvOffset: [0, 0],
            metallic: 0,
            roughness: 0.5,
            emission: 0,
            albedoSurface: null,
        },
        instances: [{ worldMatrix: ID_MAT }],
        ...overrides,
    }
}

test('mesh material defaults stay finite when packed into instance records', () => {
    const renderer = new MeshRenderer(null)
    const entry = makeEntry()
    entry.node.materialId = 'surface'
    const pack = surface => {
        entry.material = renderer.resolveMaterial(entry.node, { surface })
        return planInstancedBatches([entry]).packedData
    }
    const huge = Number.MAX_VALUE
    const data = pack({
        baseColor: [0, huge, 0], emission: huge, uvScale: [huge, 2], uvOffset: [1, -huge],
        pbr: { metallic: huge, roughness: -huge },
    })
    assert.deepEqual([...data.slice(32, 38)], [1, 1, 1, 0, 1, Math.fround(0.045)])
    assert.deepEqual([...data.slice(40, 44)], [1, 1, 0, 0])

    const valid = pack({ baseColor: [2, 0, 4], emission: 1e30, uvScale: [-1, 2], uvOffset: [3, -4] })
    assert.deepEqual([...valid.slice(32, 36)], [2, 0, 4, Math.fround(1e30)])
    assert.deepEqual([...valid.slice(40, 44)], [-1, 2, 3, -4])
})

test('world light skips inherited nodes and flags and snapshots instance lists', () => {
    const node = { meshType: 'box', getWorldMatrix: () => ID_MAT }
    const sparse = Object.setPrototypeOf(new Array(1), Object.create(Array.prototype, { 0: { value: node } }))
    assert.equal(new WorldBodies().collect(sparse).count, 0)
    let reads = 0
    const mesh = { ...node, get instances() { return ++reads === 1 ? [{}] : [] } }
    const flags = Object.setPrototypeOf(new Array(1), Object.create(Array.prototype, { 0: { value: true } }))
    const result = new WorldBodies().collect([mesh], () => ({ emission: 2 }), { copies: () => flags })
    assert.equal(reads, 1)
    assert.equal(result.count, 1)
    assert.equal(result.table[20], 2)
})

test('world light rejects float texture overflow before publishing table or tree', () => {
    const world = ID_MAT.slice()
    const node = { meshType: 'box', getWorldMatrix: () => world }
    const bodies = new WorldBodies().collect([node], () => ({ emission: 2 }))
    const table = bodies.table.slice()
    const nodes = bodies.nodes.slice()
    assert.throws(() => bodies.collect([node], () => ({ emission: 1e39 })), RangeError)
    world[12] = 3.4028234663852886e38
    assert.throws(() => bodies.collect([node], () => ({ emission: 3 })), RangeError)
    assert.deepEqual(bodies.table, table)
    assert.deepEqual(bodies.nodes, nodes)
})

test('world and shadow copies reject sparse instance records like the draw planner', () => {
    const entry = makeEntry({ instances: new Array(1) })
    const node = { ...entry.node, meshType: 'box', instances: entry.instances, scale: [1, 1, 1] }
    const bounds = () => ({ middle: [0, 0, 0], half: [1, 1, 1] })
    for (const collect of [
        () => planInstancedBatches([entry]),
        () => new WorldBodies().collect([node]),
        () => new CasterBoxes().collect([node], [], bounds),
    ]) {
        assert.throws(collect, error => error instanceof SceneInstancingError &&
            error.code === 'ERR_SCENE_INSTANCE_RECORD' && error.indexPath[0] === 0)
    }
})

test('instances without material fields use the mesh color and UV defaults', () => {
    const entry = makeEntry({ material: {} })
    const { packedData } = planInstancedBatches([entry])
    assert.deepEqual([...packedData.slice(32, 44)], [1, 1, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0])
})

test('world light uses the mesh defaults when a material has no fields', () => {
    const { node, material, instances } = makeEntry({ material: {} })
    const bodies = new WorldBodies().collect([{ ...node, meshType: 'box', instances }], () => material)
    assert.deepEqual([...bodies.table.slice(16, 21)], [1, 1, 1, 0, 0])
})

test('SceneInstancingError, checked arithmetic, and layout handle null details and Symbol values safely', () => {
    const err = new SceneInstancingError('ERR_TEST', 'msg', null)
    assert.equal(err.code, 'ERR_TEST')
    assert.equal(err.message, 'msg')

    assert.throws(
        () => checkedAdd(Symbol('a'), 1, Symbol('lbl')),
        (e) => e instanceof SceneInstancingError && e.message.includes('Symbol(a)')
    )
    assert.throws(
        () => checkedMultiply(1, Symbol('b'), Symbol('lbl')),
        (e) => e instanceof SceneInstancingError && e.message.includes('Symbol(b)')
    )
    assert.throws(
        () => computeInstanceTextureLayout(Symbol('n')),
        (e) => e instanceof SceneInstancingError && e.message.includes('Symbol(n)')
    )
})

test('instance texture rows stay aligned through growth and reuse', () => {
    let currentCapacity = 0
    for (const count of [1, 16, 17, 65, 127, 128, 129, MAX_INSTANCES_PER_SCENE, 1]) {
        const layout = computeInstanceTextureLayout(count, currentCapacity)
        assert.ok(layout.capacity >= count && layout.capacity >= currentCapacity)
        assert.equal(layout.capacity, layout.height * layout.instancesPerRow)
        assert.ok(layout.instancesPerRow <= MAX_INSTANCES_PER_ROW)
        assert.equal(layout.width % 192, 0)
        assert.equal((layout.width * 4 * Float32Array.BYTES_PER_ELEMENT) % 256, 0)
        assert.equal(layout.byteLength, layout.capacity * INSTANCE_FLOATS_PER_RECORD * Float32Array.BYTES_PER_ELEMENT)
        currentCapacity = layout.capacity
    }
})

test('packing across an instance row detects edits to the last record in a reused buffer', () => {
    const entry = makeEntry({
        instances: Array.from({ length: MAX_INSTANCES_PER_ROW + 1 }, (_, i) => ({ worldMatrix: ID_MAT, emission: i }))
    })
    const { layout, packedData, totalInstances } = planInstancedBatches([entry])
    const offset = layout.width * 4 + 35
    assert.equal(packedData[offset - INSTANCE_FLOATS_PER_RECORD], MAX_INSTANCES_PER_ROW - 1)
    assert.equal(packedData[offset], MAX_INSTANCES_PER_ROW)
    const reuse = { currentCapacity: layout.capacity, reusableBuffer: packedData, previousCount: totalInstances }
    assert.equal(planInstancedBatches([entry], reuse).dirty, false)
    entry.instances.at(-1).emission = 0.5
    const changed = planInstancedBatches([entry], reuse)
    assert.equal(changed.dirty, true)
    assert.equal(changed.packedData, packedData)
    assert.equal(packedData[offset], 0.5)
    assert.equal(planInstancedBatches([entry], reuse).dirty, false)
})

test('validateSceneInstancingBudget rejects NaN/invalid budget caps instead of silently bypassing limits', () => {
    const leaf = { copies: 4, vertexCount: 36, batchKey: 'k0', nestingDepth: 1 }

    for (const [field, value] of [
        ['maxInstances', Number.NaN],
        ['maxInstances', -1],
        ['maxInstances', 1.5],
        ['maxNestingDepth', Number.NaN],
        ['maxNestingDepth', -1],
        ['maxBatchKeys', Number.NaN],
        ['maxBatchKeys', 0],
        ['maxSubmittedVertices', Number.NaN],
        ['maxSubmittedVertices', -1],
        ['maxInstanceBytes', Number.NaN],
        ['maxInstanceBytes', -1],
    ]) {
        assert.throws(
            () => validateSceneInstancingBudget({ leaves: [leaf], [field]: value }),
            (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_BUDGET',
            `${field}=${String(value)} must not silently disable budget cap`
        )
    }

    assert.throws(
        () => validateSceneInstancingBudget({ leaves: [leaf], viewCount: Symbol('v') }),
        (e) => e instanceof SceneInstancingError && e.message.includes('Symbol(v)')
    )
    assert.throws(
        () => validateSceneInstancingBudget({ leaves: [{ ...leaf, copies: Symbol('c') }] }),
        (e) => e instanceof SceneInstancingError && e.message.includes('Symbol(c)')
    )
})

test('validateInstanceTransform and planInstancedBatches reject null/malformed context, buffers, entries, and NaN/zero options', () => {
    const out = new Float32Array(16)
    assert.doesNotThrow(() => validateInstanceTransform(ID_MAT, out, null))
    assert.throws(
        () => validateInstanceTransform(ID_MAT, null),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
    )
    assert.throws(
        () => validateInstanceTransform(ID_MAT, new Float32Array(4)),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
    )

    assert.throws(
        () => planInstancedBatches(null),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_RECORD'
    )
    assert.throws(
        () => planInstancedBatches([makeEntry()], null),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_RECORD'
    )
    assert.throws(
        () => planInstancedBatches([makeEntry()], []),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_RECORD'
    )
    assert.throws(
        () => planInstancedBatches([makeEntry()], { viewCount: 0 }),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_BUDGET'
    )
    assert.throws(
        () => planInstancedBatches([makeEntry()], { maxSubmittedVertices: Number.NaN }),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_BUDGET'
    )
    assert.throws(
        () => planInstancedBatches([null]),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_RECORD'
    )
    assert.throws(
        () => planInstancedBatches([makeEntry({ node: null })]),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_RECORD'
    )
    assert.throws(
        () => planInstancedBatches([makeEntry({ handle: null })]),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_RECORD'
    )
    assert.throws(
        () => planInstancedBatches([makeEntry({ material: null })]),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_RECORD'
    )
})

test('normalizeCullMode and formatNodeId safely format null-prototype and throwing values', () => {
    const nullProto = Object.create(null)
    const bad = { toString() { throw new Error('boom') } }
    for (const value of [nullProto, bad, Symbol('x')]) {
        assert.throws(
            () => normalizeCullMode(value),
            (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_RECORD'
        )
        assert.throws(
            () => validateInstanceTransform([], new Float32Array(16), { nodeId: value }),
            (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
        )
    }
})

test('GAP-803: planInstancedBatches requires own option properties', () => {
    const inhBad = Object.create({
        viewCount: -1,
        maxSubmittedVertices: -1,
        cullMode: 'invalid',
        currentCapacity: 64,
        forceUpload: true,
        previousCount: 99,
    })
    const resInh = planInstancedBatches([], inhBad)
    assert.equal(resInh.draws.length, 0)
    assert.throws(
        () => planInstancedBatches([], { viewCount: -1 }),
        (e) => e instanceof SceneInstancingError && e.code === 'ERR_SCENE_INSTANCE_BUDGET'
    )
    const ownUndef = planInstancedBatches([], Object.assign(Object.create({ viewCount: -1 }), { viewCount: undefined }))
    assert.equal(ownUndef.draws.length, 0)
})
