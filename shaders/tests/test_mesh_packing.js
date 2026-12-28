// Mesh vertex-data packing: one implementation, one in-memory shape.
//
// Geometry (indexed) is the canonical mesh representation. Every path that
// uploads mesh textures — the OBJ loader on canvas and the scene MeshRenderer —
// goes through Geometry.deindex()/toPackedTextures(). These tests pin the packed
// layout and catch the two paths drifting apart again.
import assert from 'assert'
import { Geometry, meshTextureSize } from '../src/geometry/geometry.js'
import { createBox, createSphere } from '../src/geometry/primitives.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { parseOBJ } from '../src/runtime/obj-parser.js'
import { CanvasRenderer } from '../src/index.js'

function assertSameFloats(actual, expected, label) {
  assert.ok(actual instanceof Float32Array, `${label}: actual is Float32Array`)
  assert.ok(expected instanceof Float32Array, `${label}: expected is Float32Array`)
  assert.strictEqual(actual.length, expected.length, `${label}: same length`)
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Object.is(actual[i], expected[i]),
      `${label}: element ${i} (${actual[i]} !== ${expected[i]})`)
  }
}

// meshTextureSize lays vertices out in a square-ish texel grid
{
  assert.deepStrictEqual(meshTextureSize(36), { texWidth: 6, texHeight: 6 })
  assert.deepStrictEqual(meshTextureSize(84), { texWidth: 10, texHeight: 9 })
  assert.deepStrictEqual(meshTextureSize(1), { texWidth: 1, texHeight: 1 })
  const { texWidth, texHeight } = meshTextureSize(1000)
  assert.ok(texWidth * texHeight >= 1000, 'grid holds every vertex')
}

// Geometry.deindex expands indices into triangle-soup arrays
{
  const geo = new Geometry({
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: [0, 0, 1, 0, 0, 1],
    indices: [2, 1, 0]
  })
  const expanded = geo.deindex()
  assert.strictEqual(expanded.vertexCount, 3, 'deindex vertexCount')
  assertSameFloats(expanded.positions,
    new Float32Array([0, 1, 0, 1, 0, 0, 0, 0, 0]), 'deindex positions')
  assertSameFloats(expanded.uvs, new Float32Array([0, 1, 1, 0, 0, 0]), 'deindex uvs')
}

// Packed layout: RGBA texel per vertex, w=1 valid flag, zero-padded tail
{
  const geo = new Geometry({
    positions: [1, 2, 3],
    normals: [0, 1, 0],
    uvs: [0.25, 0.75],
    indices: [0]
  })
  const packed = geo.toPackedTextures(2, 2)
  assert.strictEqual(packed.vertexCount, 1, 'packed vertexCount')
  assertSameFloats(packed.positionData,
    new Float32Array([1, 2, 3, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'packed positions')
  assertSameFloats(packed.normalData,
    new Float32Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'packed normals')
  assertSameFloats(packed.uvData,
    new Float32Array([0.25, 0.75, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'packed uvs')
}

// A geometry built without uvs gets zeroed ones, not NaN.
// deindex() reads uvs[idx * 2]; against an empty array that is undefined, which
// lands in the Float32Array as NaN and uploads garbage to the uv texture.
{
  const geo = new Geometry({
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2]
  })
  assert.strictEqual(geo.uvs.length, geo.vertexCount * 2, 'missing uvs default to two per vertex')
  assertSameFloats(geo.uvs, new Float32Array(6), 'defaulted uvs are zero')

  const expanded = geo.deindex()
  assertSameFloats(expanded.uvs, new Float32Array(6), 'deindexed uvs stay zero, not NaN')

  const packed = geo.toPackedTextures(2, 2)
  assertSameFloats(packed.uvData, new Float32Array(16), 'packed uvs stay zero, not NaN')
}

// Empty geometry packs into a harmless 1x1 zero texel instead of a NaN grid.
// meshTextureSize(0) used to return { texWidth: 0, texHeight: NaN }.
{
  assert.deepStrictEqual(meshTextureSize(0), { texWidth: 1, texHeight: 1 },
    'empty meshes get a 1x1 grid')

  const geo = new Geometry({ positions: [], normals: [], uvs: [], indices: [] })
  const { texWidth, texHeight } = meshTextureSize(geo.deindex().vertexCount)
  const packed = geo.toPackedTextures(texWidth, texHeight)
  assert.strictEqual(packed.vertexCount, 0, 'empty packed vertexCount')
  // One texel, position w=0: the backend reads it as an invalid vertex.
  assertSameFloats(packed.positionData, new Float32Array(4), 'empty positions are one zero texel')
  assertSameFloats(packed.normalData, new Float32Array(4), 'empty normals are one zero texel')
  assertSameFloats(packed.uvData, new Float32Array(4), 'empty uvs are one zero texel')
}

// Meshes larger than the texture grid are truncated, not overflowed
{
  const vertexCount = 5
  const geo = new Geometry({
    positions: new Float32Array(vertexCount * 3).fill(2),
    normals: new Float32Array(vertexCount * 3).fill(0),
    uvs: new Float32Array(vertexCount * 2).fill(0),
    indices: Uint32Array.from({ length: vertexCount }, (_, i) => i)
  })
  const packed = geo.toPackedTextures(2, 2)
  assert.strictEqual(packed.vertexCount, 4, 'truncated to grid capacity')
  assert.strictEqual(packed.positionData.length, 16, 'no overflow past the grid')
}

// The scene MeshRenderer uploads exactly what the shared packing path produces
{
  for (const [meshType, params, factory] of [
    ['box', { size: [2, 3, 4] }, createBox],
    ['sphere', { segments: 7 }, createSphere]
  ]) {
    const uploads = []
    const backend = {
      uploadMeshData(meshId, positionData, normalData, uvData, texWidth, texHeight, vertexCount) {
        uploads.push({ meshId, positionData, normalData, uvData, texWidth, texHeight, vertexCount })
        return { success: true, vertexCount }
      },
      destroyTexture() {}
    }
    const renderer = new MeshRenderer(backend)
    const handle = renderer.getGeometry(meshType, params)
    assert.strictEqual(uploads.length, 1, `${meshType}: uploaded once`)
    const upload = uploads[0]

    const geo = factory(params)
    const { texWidth, texHeight } = meshTextureSize(geo.deindex().vertexCount)
    const expected = geo.toPackedTextures(texWidth, texHeight)

    assert.strictEqual(upload.texWidth, texWidth, `${meshType}: texWidth`)
    assert.strictEqual(upload.texHeight, texHeight, `${meshType}: texHeight`)
    assert.strictEqual(upload.vertexCount, expected.vertexCount, `${meshType}: vertexCount`)
    assert.strictEqual(handle.vertexCount, expected.vertexCount, `${meshType}: handle vertexCount`)
    assert.strictEqual(handle.texWidth, texWidth, `${meshType}: handle texWidth`)
    assertSameFloats(upload.positionData, expected.positionData, `${meshType}: positions`)
    assertSameFloats(upload.normalData, expected.normalData, `${meshType}: normals`)
    assertSameFloats(upload.uvData, expected.uvData, `${meshType}: uvs`)
  }
}

// parseOBJ produces a Geometry, so the OBJ path packs through the same code
{
  const objText = [
    'v 0 0 0',
    'v 1 0 0',
    'v 0 1 0',
    'vt 0 0',
    'vt 1 0',
    'vt 0 1',
    'vn 0 0 1',
    'f 1/1/1 2/2/1 3/3/1'
  ].join('\n')

  const geo = parseOBJ(objText)
  assert.ok(geo instanceof Geometry, 'parseOBJ returns a Geometry')
  assert.strictEqual(geo.vertexCount, 3, 'OBJ vertexCount')
  assert.strictEqual(geo.indices.length, 3, 'OBJ geometry carries indices')

  // Faces are wound OBJ CW -> GL CCW, so the emitted order is v0, v2, v1.
  const packed = geo.toPackedTextures(2, 2)
  assert.strictEqual(packed.vertexCount, 3, 'OBJ packed vertexCount')
  assertSameFloats(packed.positionData, new Float32Array([
    0, 0, 0, 1,
    0, 1, 0, 1,
    1, 0, 0, 1,
    0, 0, 0, 0   // unused texel: w=0 marks it invalid
  ]), 'OBJ packed positions')
  assertSameFloats(packed.normalData, new Float32Array([
    0, 0, 1, 0,
    0, 0, 1, 0,
    0, 0, 1, 0,
    0, 0, 0, 0
  ]), 'OBJ packed normals')
  assertSameFloats(packed.uvData, new Float32Array([
    0, 0, 0, 0,
    0, 1, 0, 0,
    1, 0, 0, 0,
    0, 0, 0, 0
  ]), 'OBJ packed uvs')
}

// Physical line endings and continued records describe the same mesh.
{
  const records = [
    'v 0 0 0', 'v 1 0 0', 'v 0 1 0',
    'vt 0 0', 'vt 1 0', 'vt 0 1', 'vn 0 0 1',
    'f 1/1/1 2/2/1 3/3/1'
  ]
  const reference = parseOBJ(records.join('\n'))
  const checkMesh = (text, label) => {
    const mesh = parseOBJ(text)
    assert.strictEqual(mesh.vertexCount, 3, label)
    assertSameFloats(mesh.positions, reference.positions, label + ' positions')
    assertSameFloats(mesh.normals, reference.normals, label + ' normals')
    assertSameFloats(mesh.uvs, reference.uvs, label + ' UVs')
  }

  for (const end of ['\r', '\r\n', '\n']) {
    checkMesh(records.join(end), 'OBJ line endings')
    const continued = [
      'v 0 0 0', 'v 1 \\', ' 0 0', 'v 0 1 0 # comment \\',
      'vt 0 0', 'vt 1 0', 'vt 0 1', 'vn 0 0 1',
      'f 1/1/1 \\ \t', ' 2/2/1 \\', '3/3/1 # end'
    ]
    checkMesh(continued.join(end), 'continued OBJ attributes and face')
  }
  checkMesh('g literal\\\\\n' + records.join('\n'), 'escaped backslash ends the group record')
  checkMesh('# comment \\\n' + records.join('\n'), 'comment does not consume a vertex')
  checkMesh('g literal\\ # end\n' + records.join('\n'), 'inline comment ends the group record')
}

// parseOBJ resolves negative (relative) indices against the current element counts
{
  const absoluteObj = [
    'v 0 0 0',
    'v 1 0 0',
    'v 0 1 0',
    'vt 0 0',
    'vt 1 0',
    'vt 0 1',
    'vn 0 0 1',
    'f 1/1/1 2/2/1 3/3/1'
  ].join('\n')
  const relativeObj = [
    'v 0 0 0',
    'v 1 0 0',
    'v 0 1 0',
    'vt 0 0',
    'vt 1 0',
    'vt 0 1',
    'vn 0 0 1',
    'f -3/-3/-1 -2/-2/-1 -1/-1/-1'
  ].join('\n')

  const absGeo = parseOBJ(absoluteObj)
  const relGeo = parseOBJ(relativeObj)
  assert.strictEqual(relGeo.vertexCount, absGeo.vertexCount, 'relative OBJ vertexCount')
  assertSameFloats(relGeo.positions, absGeo.positions, 'relative OBJ positions')
  assertSameFloats(relGeo.normals, absGeo.normals, 'relative OBJ normals')
  assertSameFloats(relGeo.uvs, absGeo.uvs, 'relative OBJ uvs')

  // Negative indices resolve against the count defined so far when multiple groups appear.
  const stagedRelativeObj = [
    'v 0 0 0',
    'v 1 0 0',
    'v 0 1 0',
    'vt 0 0',
    'vt 1 0',
    'vt 0 1',
    'vn 0 0 1',
    'f -3/-3/-1 -2/-2/-1 -1/-1/-1',
    'v 2 0 0',
    'v 3 0 0',
    'v 2 1 0',
    'vt 0.25 0.25',
    'vt 0.75 0.25',
    'vt 0.25 0.75',
    'vn 0 1 0',
    'f -3/-3/-1 -2/-2/-1 -1/-1/-1'
  ].join('\n')
  const staged = parseOBJ(stagedRelativeObj)
  assert.strictEqual(staged.vertexCount, 6, 'staged relative OBJ vertexCount')
  assertSameFloats(staged.positions.subarray(9), new Float32Array([
    2, 0, 0,
    2, 1, 0,
    3, 0, 0
  ]), 'staged second-group relative positions')
  assertSameFloats(staged.normals.subarray(9), new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0
  ]), 'staged second-group relative normals')
  assertSameFloats(staged.uvs.subarray(6), new Float32Array([
    0.25, 0.25,
    0.25, 0.75,
    0.75, 0.25
  ]), 'staged second-group relative uvs')
}

// parseOBJ ignores inline # comments on faces and attributes
{
  const inlineCommentObj = [
    'v 0 0 0 # origin',
    'v 1 0 0 # +x',
    'v 0 1 0 # +y',
    'f 1 2 3 # front triangle'
  ].join('\n')
  const geo = parseOBJ(inlineCommentObj)
  assert.strictEqual(geo.vertexCount, 3, 'inline comment face yields 1 triangle (3 vertices)')
  assertSameFloats(geo.positions, new Float32Array([
    0, 0, 0,
    0, 1, 0,
    1, 0, 0
  ]), 'inline comment face positions')

  const tightCommentObj = [
    'v 0 0 0',
    'v 1 0 0',
    'v 0 1 0',
    'f 1 2 3#comment without leading space'
  ].join('\n')
  const tight = parseOBJ(tightCommentObj)
  assert.strictEqual(tight.vertexCount, 3, 'tight inline comment face yields 3 vertices')
  assertSameFloats(tight.positions, geo.positions, 'tight inline comment positions')
}

// canvas.loadOBJFromString uploads and caches what the shared path packs
{
  const objText = [
    'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v 1 1 0',
    'vn 0 0 1',
    'f 1//1 2//1 4//1 3//1'
  ].join('\n')

  const uploads = []
  const renderer = Object.create(CanvasRenderer.prototype)
  renderer._meshCache = new Map()
  renderer._pipeline = {
    backend: {
      uploadMeshData(meshId, positionData, normalData, uvData, texWidth, texHeight, vertexCount) {
        uploads.push({ meshId, positionData, normalData, uvData, texWidth, texHeight, vertexCount })
        return { success: true, vertexCount }
      }
    }
  }

  const result = await renderer.loadOBJFromString(objText, 'mesh0')
  const expected = parseOBJ(objText).toPackedTextures(256, 256)

  assert.strictEqual(result.success, true, 'loadOBJFromString succeeded')
  assert.strictEqual(result.vertexCount, expected.vertexCount, 'loaded vertexCount')
  assert.strictEqual(uploads.length, 1, 'uploaded once')
  const upload = uploads[0]
  assert.strictEqual(upload.meshId, 'mesh0', 'upload target surface')
  assert.strictEqual(upload.texWidth, 256, 'OBJ meshes use the 256x256 grid')
  assert.strictEqual(upload.texHeight, 256, 'OBJ meshes use the 256x256 grid')
  assertSameFloats(upload.positionData, expected.positionData, 'canvas OBJ positions')
  assertSameFloats(upload.normalData, expected.normalData, 'canvas OBJ normals')
  assertSameFloats(upload.uvData, expected.uvData, 'canvas OBJ uvs')

  const cached = renderer._meshCache.get('mesh0')
  assert.ok(cached, 'mesh cached for context restore')
  assert.strictEqual(cached.width, 256, 'cached width')
  assert.strictEqual(cached.height, 256, 'cached height')
  assert.strictEqual(cached.vertexCount, expected.vertexCount, 'cached vertexCount')
  assertSameFloats(cached.positionData, expected.positionData, 'cached positions')
}

// canvas.loadGLTFFromString packs through the same path as the OBJ loader
//
// The glTF loader parses one Geometry per primitive, so the canvas call site
// merges them before packing — a mesh surface is one vertex buffer. Two
// single-triangle primitives here pin both the merge (indices rebased onto the
// second primitive's vertices) and the shared 256x256 upload grid.
{
  const gltf = {
    asset: { version: '2.0' },
    meshes: [{
      primitives: [
        { attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 },
        { attributes: { POSITION: 3, NORMAL: 1 }, indices: 2 }
      ]
    }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: 3, type: 'SCALAR' },
      { bufferView: 3, componentType: 5126, count: 3, type: 'VEC3' }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 36 },
      { buffer: 0, byteOffset: 72, byteLength: 12 },
      { buffer: 0, byteOffset: 84, byteLength: 36 }
    ],
    buffers: [{ byteLength: 120 }]
  }

  const bin = new ArrayBuffer(120)
  new Float32Array(bin, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0])
  new Float32Array(bin, 36, 9).set([0, 0, 1, 0, 0, 1, 0, 0, 1])
  new Uint32Array(bin, 72, 3).set([0, 1, 2])
  new Float32Array(bin, 84, 9).set([2, 0, 0, 3, 0, 0, 2, 1, 0])

  const uploads = []
  const renderer = Object.create(CanvasRenderer.prototype)
  renderer._meshCache = new Map()
  renderer._pipeline = {
    backend: {
      uploadMeshData(meshId, positionData, normalData, uvData, texWidth, texHeight, vertexCount) {
        uploads.push({ meshId, positionData, normalData, uvData, texWidth, texHeight, vertexCount })
        return { success: true, vertexCount }
      }
    }
  }

  const json = { ...gltf, buffers: [{ byteLength: 120, uri: dataURI(bin) }] }
  const result = await renderer.loadGLTFFromString(JSON.stringify(json), 'mesh1')

  assert.strictEqual(result.success, true, `loadGLTFFromString succeeded (${result.error || ''})`)
  assert.strictEqual(result.vertexCount, 6, 'both primitives reached the surface')
  assert.strictEqual(uploads.length, 1, 'uploaded once')

  const upload = uploads[0]
  assert.strictEqual(upload.meshId, 'mesh1', 'upload target surface')
  assert.strictEqual(upload.texWidth, 256, 'glTF meshes use the same 256x256 grid as OBJ')
  assert.strictEqual(upload.texHeight, 256, 'glTF meshes use the same 256x256 grid as OBJ')

  // The second primitive's vertices land after the first's, so its rebased
  // indices read the x=2..3 triangle rather than re-reading the first.
  const merged = new Geometry({
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: new Float32Array(12),
    indices: [0, 1, 2, 3, 4, 5]
  })
  const expected = merged.toPackedTextures(256, 256)
  assert.strictEqual(upload.vertexCount, expected.vertexCount, 'glTF vertexCount')
  assertSameFloats(upload.positionData, expected.positionData, 'canvas glTF positions')
  assertSameFloats(upload.normalData, expected.normalData, 'canvas glTF normals')

  const cached = renderer._meshCache.get('mesh1')
  assert.ok(cached, 'glTF mesh cached for context restore')
  assert.strictEqual(cached.vertexCount, expected.vertexCount, 'cached glTF vertexCount')
}

// parseOBJ computes face normals for mixed-vn faces without overwriting explicit vn normals
{
  const mixedObj = [
    'v 0 0 0', 'v 0 0 1', 'v 1 0 0',
    'v 0 2 0', 'v 0 2 1', 'v 1 2 0',
    'vn 0 1 0',
    'f 1//1 2//1 3//1',
    'f 4 5 6'
  ].join('\n')
  const geo = parseOBJ(mixedObj)
  assert.strictEqual(geo.vertexCount, 6, 'mixed-vn OBJ has 6 vertices')
  // Face 1 keeps explicit vn (0, 1, 0)
  assertSameFloats(geo.normals.subarray(0, 9), new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0
  ]), 'mixed-vn face 1 keeps explicit normal')
  // Face 2 (v4=(0,2,0), v6=(1,2,0), v5=(0,2,1) after CCW reversal) has outward normal (0, -1, 0)
  assertSameFloats(geo.normals.subarray(9, 18), new Float32Array([
    0, -1, 0,
    0, -1, 0,
    0, -1, 0
  ]), 'mixed-vn face 2 receives computed face normal')
}

// parseOBJ preserves true normals on small non-degenerate triangles (0.005 edge length)
{
  const smallObj = [
    'v 0 0 0',
    'v 0 0 0.005',
    'v 0.005 0 0',
    'f 1 2 3'
  ].join('\n')
  const geo = parseOBJ(smallObj)
  assertSameFloats(geo.normals, new Float32Array([
    0, -1, 0,
    0, -1, 0,
    0, -1, 0
  ]), 'small 0.005 XZ triangle keeps computed (0, -1, 0) normal')
}

// parseOBJ normalizes non-unit vn vectors and falls back to computed face normals on zero/non-finite vn
{
  const nonUnitObj = [
    'v 0 0 0', 'v 1 0 0', 'v 0 1 0',
    'v 0 2 0', 'v 0 2 1', 'v 1 2 0',
    'vn 3 0 4',
    'vn 0 0 0',
    'vn NaN 1 0',
    'f 1//1 2//1 3//1',
    'f 4//2 5//2 6//2',
    'f 4//3 5//3 6//3'
  ].join('\n')
  const geo = parseOBJ(nonUnitObj)
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(geo.normals[i * 3] - 0.6) < 1e-6, 'non-unit vn x normalized to 0.6')
    assert.ok(Math.abs(geo.normals[i * 3 + 1] - 0) < 1e-6, 'non-unit vn y normalized to 0')
    assert.ok(Math.abs(geo.normals[i * 3 + 2] - 0.8) < 1e-6, 'non-unit vn z normalized to 0.8')
  }
  assertSameFloats(geo.normals.subarray(9, 18), new Float32Array([
    0, -1, 0,
    0, -1, 0,
    0, -1, 0
  ]), 'zero-length vn falls back to computed face normal')
  assertSameFloats(geo.normals.subarray(18, 27), new Float32Array([
    0, -1, 0,
    0, -1, 0,
    0, -1, 0
  ]), 'non-finite vn falls back to computed face normal')
}

// Malformed counts, short attributes, out-of-range indices, and invalid grid dimensions
// never emit NaN or Infinity into packed geometry buffers.
{
  for (const badCount of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, -1, 0, '10', undefined]) {
    assert.deepStrictEqual(meshTextureSize(badCount), { texWidth: 1, texHeight: 1 },
      `meshTextureSize(${String(badCount)}) returns 1x1`)
  }

  const shortUvGeo = new Geometry({
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1],
    uvs: [0.5, 0.5],
    indices: [0, 1, 2]
  })
  assert.strictEqual(shortUvGeo.normals.length, 9, 'short normals are zero-padded to vertexCount * 3')
  assert.strictEqual(shortUvGeo.uvs.length, 6, 'short uvs are zero-padded to vertexCount * 2')
  const expandedShort = shortUvGeo.deindex()
  assertSameFloats(expandedShort.normals, new Float32Array([0, 0, 1, 0, 0, 0, 0, 0, 0]), 'short normals deindex zero-padded')
  assertSameFloats(expandedShort.uvs, new Float32Array([0.5, 0.5, 0, 0, 0, 0]), 'short uvs deindex zero-padded')
  const packedShort = shortUvGeo.toPackedTextures(2, 2)
  assert.ok(packedShort.normalData.every(Number.isFinite), 'packed short normals are finite')
  assert.ok(packedShort.uvData.every(Number.isFinite), 'packed short uvs are finite')

  const oobGeo = new Geometry({
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: [0, 0, 1, 0, 0, 1],
    indices: [0, 1, 99]
  })
  const expandedOob = oobGeo.deindex()
  assertSameFloats(expandedOob.positions.subarray(6), new Float32Array([0, 0, 0]), 'oob index position zeroes instead of NaN')
  assertSameFloats(expandedOob.normals.subarray(6), new Float32Array([0, 0, 0]), 'oob index normal zeroes instead of NaN')
  assertSameFloats(expandedOob.uvs.subarray(4), new Float32Array([0, 0]), 'oob index uv zeroes instead of NaN')
  const packedOob = oobGeo.toPackedTextures(2, 2)
  assert.ok(packedOob.positionData.every(Number.isFinite), 'packed oob positions are finite')
  assert.ok(packedOob.normalData.every(Number.isFinite), 'packed oob normals are finite')
  assert.ok(packedOob.uvData.every(Number.isFinite), 'packed oob uvs are finite')

  const validGeo = new Geometry({
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: [0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2]
  })
  for (const [w, h] of [
    [Number.NaN, 4],
    [4, Number.NaN],
    [Number.POSITIVE_INFINITY, 4],
    [4, Number.NEGATIVE_INFINITY],
    [0, 4],
    [4, 0],
    [-2, 4],
    [4, -2],
    [1.5, 4],
    [4, 2.5],
    ['4', 4]
  ]) {
    assert.throws(() => validGeo.toPackedTextures(w, h), RangeError,
      `toPackedTextures(${String(w)}, ${String(h)}) rejects invalid grid dimensions`)
  }

  for (const emptyGeo of [new Geometry(), new Geometry(null)]) {
    assert.equal(emptyGeo.vertexCount, 0)
    assert.equal(emptyGeo.triangleCount, 0)
    assert.equal(emptyGeo.positions.length, 0)
    assert.equal(emptyGeo.indices.length, 0)
  }

  const partialGeo = new Geometry({ positions: [1, 2, 3, 4, 5], indices: [0, 1, 2, 3] })
  assert.equal(partialGeo.vertexCount, 1, 'vertexCount floors incomplete trailing coordinates')
  assert.equal(partialGeo.triangleCount, 1, 'triangleCount floors incomplete trailing indices')
}

// GAP-351: Geometry validates attribute buffers as numeric Array or TypedArray instead of silently allocating from numbers/strings or crashing on Symbol/BigInt/DataView
{
  const badBuffers = [
    100,
    '123',
    Symbol('buf'),
    new DataView(new ArrayBuffer(12)),
    new BigInt64Array(3),
    new BigUint64Array(3),
    {},
    Object.create(null)
  ]
  for (const bad of badBuffers) {
    assert.throws(
      () => new Geometry({ positions: bad }),
      { name: 'TypeError', message: /positions/ },
      'Geometry must reject invalid positions buffer with TypeError'
    )
    assert.throws(
      () => new Geometry({ positions: [0, 0, 0], normals: bad }),
      { name: 'TypeError', message: /normals/ },
      'Geometry must reject invalid normals buffer with TypeError'
    )
    assert.throws(
      () => new Geometry({ positions: [0, 0, 0], uvs: bad }),
      { name: 'TypeError', message: /uvs/ },
      'Geometry must reject invalid uvs buffer with TypeError'
    )
    assert.throws(
      () => new Geometry({ positions: [0, 0, 0], indices: bad }),
      { name: 'TypeError', message: /indices/ },
      'Geometry must reject invalid indices buffer with TypeError'
    )
  }

  // Valid numeric TypedArrays (Float64Array, Int16Array, Uint16Array) still construct cleanly
  const typedGeo = new Geometry({
    positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float64Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float64Array([0, 0, 1, 0, 0, 1]),
    indices: new Uint16Array([0, 1, 2])
  })
  assert.strictEqual(typedGeo.vertexCount, 3)
  assert.strictEqual(typedGeo.triangleCount, 1)
}

// parseOBJ rejects malformed and unsafe-integer face index tokens (GAP-697)
{
  for (const face of [
    'f 1abc 2xyz 3foo',
    'f 1.5 2.9 3.1',
    'f 1e5 2e5 3e5',
    'f +1 +2 +3',
    'f 0x1 0x2 0x3',
    'f 9007199254740993 -9007199254740993 0'
  ]) {
    const geo = parseOBJ(`v 1 2 3\nv 4 5 6\nv 7 8 9\n${face}\n`)
    assert.deepStrictEqual(
      Array.from(geo.positions),
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      `parseOBJ must reject malformed face token line "${face}"`
    )
  }

  const valid = parseOBJ('v 1 2 3\nv 4 5 6\nv 7 8 9\nf 1 -1 2\n')
  assert.deepStrictEqual(Array.from(valid.positions), [1, 2, 3, 4, 5, 6, 7, 8, 9])
}

// A missing vertex or UV falls back independently. A zero normal still owns its index.
{
  const geo = parseOBJ([
    'v 1 0 0', 'v 0 1 0', 'v 0 0 1', 'vt 0.5 0.25',
    'vn 0 0 0', 'vn 1 0 0', 'f 1/1/2 2/7/2 9/1/2'
  ].join('\n'))
  assert.deepStrictEqual(Array.from(geo.positions), [1, 0, 0, 0, 0, 0, 0, 1, 0])
  assert.deepStrictEqual(Array.from(geo.uvs), [0.5, 0.25, 0.5, 0.25, 0, 0])
  assert.deepStrictEqual(Array.from(geo.normals), [1, 0, 0, 1, 0, 0, 1, 0, 0])
}

// A zero normal uses the face normal, including every component on a tilted face.
{
  const geo = parseOBJ('v 1 0 0\nv 0 2 0\nv 0 0 3\nvn 0 0 0\nf 1//1 2//1 3//1\n')
  const normal = [-6 / 7, -3 / 7, -2 / 7]
  assertSameFloats(geo.normals, new Float32Array([...normal, ...normal, ...normal]), 'tilted face')
}

// Resolve normals before applying the invalid-coordinate fallback to Float32 overflows.
{
  const geo = parseOBJ([
    'v 0 0 0', 'v 0 0 1e200', 'v -1e200 0 0',
    'vt 0.25 -1e39', 'vt 1e39 0.5', 'vt 0 1',
    'f -3/-3 -2/-2 -1/-1'
  ].join('\r'))
  assert.deepStrictEqual(Array.from(geo.positions), Array(9).fill(0))
  assert.deepStrictEqual(Array.from(geo.uvs), [0.25, 0, 0, 1, 0, 0.5])
  assert.deepStrictEqual(Array.from(geo.normals), [0, 1, 0, 0, 1, 0, 0, 1, 0])
}

// parseOBJ rejects trailing garbage in v, vt, and vn float tokens (GAP-717)
{
  const malformed = parseOBJ('v 1.5foo 2bar 3baz\nvn 0bad 1junk 0\nvt 0.5x 0.25y\nf 1/1/1 1/1/1 1/1/1\n')
  assert.deepStrictEqual(Array.from(malformed.positions), [0, 0, 0, 0, 0, 0, 0, 0, 0])
  assert.deepStrictEqual(Array.from(malformed.normals), [0, 0, 1, 0, 0, 1, 0, 0, 1])
  assert.deepStrictEqual(Array.from(malformed.uvs), [0, 0, 0, 0, 0, 0])

  const validSci = parseOBJ('v +1.5e1 -.5 2.\nvn 0 3.0e0 4\nvt .25 0.75\nf 1/1/1 1/1/1 1/1/1\n')
  assert.deepStrictEqual(Array.from(validSci.positions), [15, -0.5, 2, 15, -0.5, 2, 15, -0.5, 2])
  assert.ok(Math.abs(validSci.normals[1] - 0.6) < 1e-6 && Math.abs(validSci.normals[2] - 0.8) < 1e-6)
  assert.deepStrictEqual(Array.from(validSci.uvs), [0.25, 0.75, 0.25, 0.75, 0.25, 0.75])
}

/** Encode an ArrayBuffer as the base64 data: URI a JSON glTF embeds. */
function dataURI(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return `data:application/octet-stream;base64,${btoa(binary)}`
}

console.log('test_mesh_packing: all tests passed')
