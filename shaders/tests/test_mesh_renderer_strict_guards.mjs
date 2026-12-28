import assert from 'node:assert/strict'
import test from 'node:test'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { mat4 } from '../src/scene/math.js'

function mockCamera(extra = {}) {
  return {
    getViewMatrix: () => mat4.create(),
    getProjectionMatrix: () => mat4.create(),
    ...extra
  }
}

function mockBoxNode(extra = {}) {
  return {
    id: 'box_0',
    meshType: 'box',
    meshParams: {},
    getWorldMatrix: () => mat4.create(),
    ...extra
  }
}

test('an excluded instance cannot shorten a later view of the same frame', () => {
  const uploadedX = []
  const renderer = new MeshRenderer({
    uploadMeshData() {},
    uploadDataTexture(id, data) { uploadedX.push(data[12]) }
  })
  const nodes = [1, 2].map(x => {
    const worldMatrix = mat4.create()
    worldMatrix[12] = x
    return mockBoxNode({ id: 'box_' + x, instances: [{ worldMatrix }] })
  })
  const camera = mockCamera()
  const materials = []
  const count = excludeNode => renderer.buildMeshPasses(nodes, materials, camera, 320, 240, { frame: 1, excludeNode })
    .reduce((sum, pass) => sum + pass.instanceCount, 0)
  assert.equal(count(null), 2)
  assert.equal(count(nodes[0]), 1)
  assert.equal(count(null), 2)
  assert.equal(count(null), 2)
  assert.deepEqual(uploadedX, [1, 2, 1])
})

for (const failure of ['geometry', 'instance']) {
  for (const retry of ['same frame', 'next frame', 'dispose']) {
    test(`instance texture after a failed ${failure} upload on ${retry}`, () => {
      const uploadedX = []
      const destroyed = []
      let instanceId
      let refuse = false
      const renderer = new MeshRenderer({
        uploadMeshData() {
          if (refuse && failure === 'geometry') throw new Error('mesh upload failed')
        },
        uploadDataTexture(id, data) {
          if (refuse && failure === 'instance') throw new Error('instance upload failed')
          instanceId = id
          uploadedX.push(data[12])
        },
        destroyTexture(id) { destroyed.push(id) }
      })
      const worldMatrix = mat4.create()
      const nodes = [mockBoxNode({ instances: [{ worldMatrix }] })]
      const materials = []
      const camera = mockCamera()
      const draw = frame => renderer.buildMeshPasses(nodes, materials, camera, 320, 240, { frame })
      draw(1)
      worldMatrix[12] = 9
      if (failure === 'geometry') nodes.push(mockBoxNode({ id: 'floor', meshType: 'plane' }))
      refuse = true
      assert.throws(() => draw(2), /upload failed/)
      assert.deepEqual(uploadedX, [0])
      if (retry !== 'dispose') {
        refuse = false
        const frame = retry === 'same frame' ? 2 : 3
        draw(frame)
        assert.deepEqual(uploadedX, [0, 9], 'retry must send the changed transform')
        draw(frame)
        draw(frame + 1)
        assert.deepEqual(uploadedX, [0, 9], 'unchanged views reuse the successful upload')
      }
      renderer.dispose()
      assert.equal(destroyed.filter(id => id === instanceId).length, 1)
    })
  }
}

test('MeshRenderer.getGeometry rejects incomplete or Symbol loaded-mesh generations', () => {
  const renderer = new MeshRenderer(null)
  const stubPack = () => ({
    positionData: new Float32Array(16),
    normalData: new Float32Array(16),
    uvData: new Float32Array(16),
    vertexCount: 3
  })

  for (const badParams of [
    { toPackedTextures: stubPack, generation: 1, vertexCount: 3 },
    { toPackedTextures: stubPack, meshId: '', generation: 1, vertexCount: 3 },
    { toPackedTextures: stubPack, meshId: Symbol('mesh0'), generation: 1, vertexCount: 3 },
    { toPackedTextures: stubPack, meshId: 'mesh0', vertexCount: 3 },
    { toPackedTextures: stubPack, meshId: 'mesh0', generation: 0, vertexCount: 3 },
    { toPackedTextures: stubPack, meshId: 'mesh0', generation: 1.5, vertexCount: 3 },
    { toPackedTextures: stubPack, meshId: 'mesh0', generation: NaN, vertexCount: 3 },
    { toPackedTextures: stubPack, meshId: 'mesh0', generation: Symbol('gen'), vertexCount: 3 },
    { toPackedTextures: stubPack, meshId: 'mesh0', generation: 1 },
    { toPackedTextures: stubPack, meshId: 'mesh0', generation: 1, vertexCount: 0 },
    { toPackedTextures: stubPack, meshId: 'mesh0', generation: 1, vertexCount: -3 },
    { toPackedTextures: stubPack, meshId: 'mesh0', generation: 1, vertexCount: NaN },
    { toPackedTextures: stubPack, meshId: 'mesh0', generation: 1, vertexCount: 3.5 }
  ]) {
    assert.throws(
      () => renderer.getGeometry('loaded', badParams),
      /Loaded mesh requires a resolved generation/
    )
  }

  const valid = renderer.getGeometry('loaded', {
    meshId: 'mesh0',
    generation: 1,
    vertexCount: 3,
    toPackedTextures: stubPack
  })
  assert.ok(valid && valid.vertexCount === 3)
})

test('MeshRenderer.buildMeshPasses validates dimensions, clipPlane, cullMode, node matrix getter, NaN materialId, and ortho tile bounds', () => {
  const renderer = new MeshRenderer(null)
  const cam = mockCamera()
  const node = mockBoxNode()

  // Invalid viewport dimensions must throw RangeError
  for (const [w, h] of [
    [0, 240],
    [320, 0],
    [-320, 240],
    [320, -240],
    [NaN, 240],
    [320, Infinity],
    ['320', 240],
    [Symbol('w'), 240]
  ]) {
    assert.throws(
      () => renderer.buildMeshPasses([node], {}, cam, w, h),
      RangeError
    )
  }

  // Invalid opts.clipPlane must throw TypeError
  for (const badClip of [
    true,
    'invalid',
    [0, 1, 0],
    [0, 1, NaN, 0],
    new Float32Array([0, 1, Infinity, 0]),
    new BigInt64Array(4),
    new DataView(new ArrayBuffer(16))
  ]) {
    assert.throws(
      () => renderer.buildMeshPasses([node], {}, cam, 320, 240, { clipPlane: badClip }),
      TypeError
    )
  }

  // Invalid opts.cullMode must throw on non-instanced path (matching instanced path)
  for (const badCull of ['bogus', '', 123, Symbol('cull')]) {
    assert.throws(
      () => renderer.buildMeshPasses([node], {}, cam, 320, 240, { cullMode: badCull }),
      /Invalid cullMode/
    )
  }

  // Non-instanced mesh node missing getWorldMatrix must throw TypeError
  assert.throws(
    () => renderer.buildMeshPasses([{ id: 'bad', meshType: 'box', meshParams: {} }], {}, cam, 320, 240),
    /getWorldMatrix/
  )

  // NaN materialId must not match a literal 'NaN' key in materials
  const nanNode = mockBoxNode({ materialId: NaN })
  const nanPasses = renderer.buildMeshPasses([nanNode], { NaN: { baseColor: [0.2, 0.4, 0.6] } }, cam, 320, 240)
  assert.deepStrictEqual(nanPasses[0].uniforms.u_baseColor, [1, 1, 1, 1])

  // Orthographic plane coverage must ignore non-finite tile or orthoHeight without emitting NaN uniforms
  const planeNode = {
    id: 'ortho_plane',
    meshType: 'plane',
    meshParams: { width: 2, height: 2 },
    getWorldMatrix: () => mat4.create()
  }
  const badTileCam = mockCamera({
    projection: 'orthographic',
    orthoHeight: 2,
    tile: { fullWidth: 320, fullHeight: 240, x: NaN, y: 0 }
  })
  const orthoPasses = renderer.buildMeshPasses([planeNode], {}, badTileCam, 320, 240)
  assert.strictEqual(orthoPasses.length, 1)
  assert.deepStrictEqual(orthoPasses[0].uniforms.u_planeBounds, [0, 0, 0, 0])
  assert.deepStrictEqual(orthoPasses[0].uniforms.u_planeEdges, [0, 0, 0, 0])

  // Valid Float32Array clipPlane preserves reference identity
  const validClip = new Float32Array([0, 1, 0, -0.5])
  const okPasses = renderer.buildMeshPasses([node], {}, cam, 320, 240, {
    clipPlane: validClip,
    cullMode: 'none'
  })
  assert.strictEqual(okPasses[0].uniforms.u_clipPlane, validClip)
  assert.strictEqual(okPasses[0].uniforms.u_clipEnabled, 1)
  assert.strictEqual(okPasses[0].cullMode, 'none')
})
