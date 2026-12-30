import assert from 'node:assert/strict'
import test from 'node:test'
import { mat4 } from '../src/scene/math.js'
import { worldDirection, worldPoint } from '../src/scene/hierarchy.js'
import { SceneTree } from '../src/scene/tree.js'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { countCopies, countGlowing } from '../src/scene/gi.js'
import { MAX_INSTANCES_PER_SCENE, SceneInstancingError } from '../src/rendering/mesh-instancing.js'

function validReplicateIR(overrides = {}, meshOverrides = {}) {
  return {
    settings: {},
    materials: {},
    nodes: [
      {
        id: 'rep',
        type: 'replicate',
        parent: null,
        copies: 2,
        mode: 'lerp',
        curve: 'linear',
        origin: [0, 0, 0],
        translation: [1, 0, 0],
        rotation: [0, 0, 0],
        orientation: [0, 0, 0],
        scale: [1, 1, 1],
        children: [1],
        ...overrides,
      },
      {
        id: 'box',
        type: 'mesh',
        parent: 0,
        meshType: 'box',
        meshParams: {},
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        children: [],
        ...meshOverrides,
      },
    ],
  }
}

test('glowing mesh counts allow scenes without a material table', () => {
  const { nodes } = validReplicateIR()
  assert.equal(countGlowing({ nodes }, () => true), 0)
})

test('GI counts use the same children-only ancestry as replicated instances', () => {
  const ir = validReplicateIR({ children: [0] }, { material: 'lamp' })
  ir.materials.lamp = { emission: 1 }
  ir.nodes.reverse()
  delete ir.nodes[0].parent
  const tree = SceneTree.fromIR(ir)
  const copies = tree.expandReplicatedInstances().get(tree.getById('box')).length
  assert.equal(countCopies(ir, () => true), copies)
  assert.equal(countGlowing(ir, () => true), copies)
})

test('GI counts reject parent cycles and invalid copy counts before enumeration', () => {
  for (const count of [countCopies, countGlowing]) {
    const ir = validReplicateIR({}, { material: 'lamp' })
    ir.materials.lamp = { emission: 1 }
    const read = () => count(ir, () => true)
    let reads = 0
    Object.defineProperty(ir.nodes[0], 'parent', { configurable: true, get() {
      if (++reads > ir.nodes.length) throw new Error('unbounded traversal')
      return 0
    } })
    assert.throws(read, /parent cycle/)
    delete ir.nodes[0].parent
    ir.nodes[1].parent = 4
    assert.throws(read, /out of bounds/)
    ir.nodes[1].parent = 0
    for (const copies of [0, NaN, Infinity, 1.5]) {
      ir.nodes[0].copies = copies
      assert.throws(read, /copies|multiplier/)
    }
    ir.nodes[0].copies = 2
    assert.equal(read(), 2)
    ir.nodes.push({ type: 'iterate', binder: 'i', count: 3 })
    ir.nodes[0].parent = 2
    assert.equal(read(), 6)
    ir.nodes[2].count = MAX_INSTANCES_PER_SCENE
    assert.throws(read, /instance limit/)
  }
})

test('a mesh listed before its replicate parent still contributes both copies', () => {
  const ir = validReplicateIR({ children: [0] }, { parent: 1 })
  ir.nodes.reverse()
  assert.deepEqual(createReplicationPlan(ir).budget, createReplicationPlan(validReplicateIR()).budget)
  const tree = SceneTree.fromIR(ir)
  const copies = tree.expandReplicatedInstances().get(tree.getById('box'))
  assert.deepEqual(copies.map(copy => copy.worldMatrix[12]), [0, 1])
})

test('replicated meshes inherit group transforms through children when parent is omitted', () => {
  const ir = validReplicateIR()
  const mesh = ir.nodes.pop()
  delete mesh.parent
  ir.nodes.push({ id: 'offset', type: 'group', transform: { position: [3, 0, 0] }, children: [2] }, mesh)
  const tree = SceneTree.fromIR(ir)
  const box = tree.getById('box')
  assert.equal(box.parent, tree.getById('offset'))
  assert.deepEqual(tree.expandReplicatedInstances().get(box).map(copy => copy.worldMatrix[12]), [3, 4])
  assert.deepEqual(createReplicationPlan(ir).budget, createReplicationPlan(validReplicateIR()).budget)
  ir.nodes[1].children = []
  assert.throws(() => createReplicationPlan(ir), /requires a mesh descendant/)
})

test('worldPoint and worldDirection reject DataView, BigInt typed arrays, short typed-array out, and non-finite entries atomically', () => {
  const identity = mat4.create()
  const dv = new DataView(new ArrayBuffer(64))
  const bi64 = new BigInt64Array(16)
  const bu64 = new BigUint64Array(16)

  for (const badOut of [dv, bi64, bu64, {}, new Float32Array(2)]) {
    assert.throws(() => worldPoint(badOut, identity, [1, 2, 3]), TypeError)
    assert.throws(() => worldDirection(badOut, identity, [0, 1, 0]), TypeError)
  }

  for (const badM of [dv, bi64, bu64, { length: 16 }]) {
    const out = [7, 8, 9]
    assert.throws(() => worldPoint(out, badM, [1, 2, 3]), TypeError)
    assert.deepEqual(out, [7, 8, 9])
    assert.throws(() => worldDirection(out, badM, [0, 1, 0]), TypeError)
    assert.deepEqual(out, [7, 8, 9])
  }

  for (const badV of [dv, new BigInt64Array(3), new BigUint64Array(3), { length: 3 }]) {
    const out = [7, 8, 9]
    assert.throws(() => worldPoint(out, identity, badV), TypeError)
    assert.deepEqual(out, [7, 8, 9])
    assert.throws(() => worldDirection(out, identity, badV), TypeError)
    assert.deepEqual(out, [7, 8, 9])
  }

  const nonFiniteM = Array.from(identity)
  nonFiniteM[12] = Number.NaN
  const nonNumericV = ['1', 0, 0]
  const out = [4, 5, 6]
  assert.throws(() => worldPoint(out, nonFiniteM, [1, 2, 3]), RangeError)
  assert.deepEqual(out, [4, 5, 6])
  assert.throws(() => worldPoint(out, identity, [Number.NaN, 0, 0]), RangeError)
  assert.deepEqual(out, [4, 5, 6])
  assert.throws(() => worldPoint(out, identity, nonNumericV), RangeError)
  assert.deepEqual(out, [4, 5, 6])
  assert.throws(() => worldPoint(out, [1e308, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], [1e10, 0, 0]), RangeError)
  assert.deepEqual(out, [4, 5, 6])
  const point = new Float32Array([4, 5, 6])
  assert.throws(() => worldPoint(point, identity, [1, 2, 1e39]), RangeError)
  assert.deepEqual(Array.from(point), [4, 5, 6])
  assert.equal(worldPoint(new Float64Array(3), identity, [1, 2, 1e39])[2], 1e39)

  assert.throws(() => worldDirection(out, nonFiniteM, [0, 1, 0]), RangeError)
  assert.deepEqual(out, [4, 5, 6])
  assert.throws(() => worldDirection(out, identity, [Number.POSITIVE_INFINITY, 0, 0]), RangeError)
  assert.deepEqual(out, [4, 5, 6])
  assert.throws(() => worldDirection(out, identity, nonNumericV), RangeError)
  assert.deepEqual(out, [4, 5, 6])

  // Valid growable empty Array and typed-array outputs continue to work.
  assert.deepEqual(worldPoint([], identity, [1, 2, 3]), [1, 2, 3])
  const outF32 = new Float32Array(3)
  worldDirection(outF32, identity, [0, 3, 4])
  assert.ok(Math.abs(outF32[1] - 0.6) < 1e-6 && Math.abs(outF32[2] - 0.8) < 1e-6)
})

test('SceneTree.fromIR handles malformed replicate vector fields without raw iteration TypeError', () => {
  for (const badVec of [undefined, null, 42, 'abc', new BigInt64Array([1n, 2n, 3n])]) {
    const tree = SceneTree.fromIR(validReplicateIR({ translation: badVec }))
    assert.throws(
      () => tree.expandReplicatedInstances(),
      (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
    )
  }
})

test('createReplicationPlan rejects DataView/BigInt vectors and formats null-prototype/throwing diagnostics cleanly', () => {
  const nullProto = Object.create(null)
  const badToString = { toString() { throw new Error('boom') } }

  for (const badVec of [new DataView(new ArrayBuffer(16)), new BigInt64Array([1n, 2n, 3n]), new BigUint64Array([1n, 2n, 3n])]) {
    assert.throws(
      () => createReplicationPlan(validReplicateIR({ translation: badVec })),
      (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
    )
  }

  for (const badVal of [nullProto, badToString]) {
    assert.throws(() => createReplicationPlan(validReplicateIR({}, { parent: badVal })), RangeError)
    assert.throws(() => createReplicationPlan(validReplicateIR({ copies: badVal })), RangeError)
    assert.throws(() => createReplicationPlan(validReplicateIR({ mode: badVal })), RangeError)
    assert.throws(() => createReplicationPlan(validReplicateIR({ curve: badVal })), RangeError)
    assert.throws(
      () => createReplicationPlan(validReplicateIR({ scale: [0, 1, 1] }, { id: badVal })),
      (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
    )
  }
})

test('the hierarchy2 surface check rejects a second camera in nested groups', async () => {
  const { runSceneCompositionSurfaceCheck } = await import('../scripts/check-scene-composition-surface.mjs')
  const { report, errors } = runSceneCompositionSurfaceCheck({ feature: 'hierarchy2' })
  assert.deepEqual(errors, [])
  const invalid = report.features.hierarchy2.fixtures.find(entry => entry.fixture === 'hierarchy-invalid.dsl')
  assert.ok(invalid, 'hierarchy-invalid.dsl missing from hierarchy2')
  assert.equal(invalid.expectedError, true)
  assert.match(invalid.diagnostic, /second declaration|one camera/)
})

test('SceneTree replication uses the node slots read while constructing the tree', () => {
  const ir = validReplicateIR()
  const mesh = ir.nodes[1]
  let reads = 0
  Object.defineProperty(ir.nodes, 1, { get() { return ++reads === 1 ? mesh : undefined } })
  const tree = SceneTree.fromIR(ir)
  tree.expandReplicatedInstances()
  assert.equal(reads, 1)
  assert.equal(tree.getMeshNodes()[0].instances.length, 2)
})
