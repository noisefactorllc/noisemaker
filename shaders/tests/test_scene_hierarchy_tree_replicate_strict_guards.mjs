import assert from 'node:assert/strict'
import test from 'node:test'
import { mat4 } from '../src/scene/math.js'
import { worldDirection, worldPoint } from '../src/scene/hierarchy.js'
import { SceneTree } from '../src/scene/tree.js'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { SceneInstancingError } from '../src/rendering/mesh-instancing.js'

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
