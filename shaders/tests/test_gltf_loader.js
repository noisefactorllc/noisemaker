import assert from 'assert'
import { parseGLB, parseGLTF } from '../src/geometry/gltf-loader.js'
import { Geometry } from '../src/geometry/geometry.js'
import { CanvasRenderer } from '../src/index.js'

// Test with a minimal programmatically-generated GLB
// A GLB is: 12-byte header + JSON chunk + BIN chunk

function buildMinimalGLB() {
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{
      primitives: [{
        attributes: { POSITION: 0 },
        indices: 1
      }]
    }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3",
        max: [1, 1, 0], min: [-1, -1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 }
    ],
    buffers: [{ byteLength: 44 }]
  }

  const jsonStr = JSON.stringify(gltf)
  const jsonPadded = jsonStr + ' '.repeat((4 - (jsonStr.length % 4)) % 4)
  const jsonBytes = new TextEncoder().encode(jsonPadded)

  const binData = new ArrayBuffer(44)
  const floats = new Float32Array(binData, 0, 9)
  floats[0] = 0; floats[1] = 1; floats[2] = 0
  floats[3] = -1; floats[4] = -1; floats[5] = 0
  floats[6] = 1; floats[7] = -1; floats[8] = 0
  const indices = new Uint16Array(binData, 36, 3)
  indices[0] = 0; indices[1] = 1; indices[2] = 2

  const totalLength = 12 + 8 + jsonBytes.length + 8 + 44
  const glb = new ArrayBuffer(totalLength)
  const view = new DataView(glb)

  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, totalLength, true)

  let offset = 12
  view.setUint32(offset, jsonBytes.length, true); offset += 4
  view.setUint32(offset, 0x4E4F534A, true); offset += 4
  new Uint8Array(glb, offset, jsonBytes.length).set(jsonBytes); offset += jsonBytes.length

  view.setUint32(offset, 44, true); offset += 4
  view.setUint32(offset, 0x004E4942, true); offset += 4
  new Uint8Array(glb, offset, 44).set(new Uint8Array(binData))

  return new Uint8Array(glb)
}

// A valid count of components can still give the wrong stride for the attribute.
for (const [attribute, expected, wrong] of [['NORMAL', 'VEC3', 'VEC2'], ['TEXCOORD_0', 'VEC2', 'VEC3']]) {
  const json = {
    accessors: [{ componentType: 5126, type: wrong, count: 3 }],
    meshes: [{ primitives: [{ attributes: { [attribute]: 0 } }] }]
  }
  const message = new RegExp(attribute + '.*' + expected)
  assert.throws(() => parseGLTF(json), message)
  assert.throws(() => parseGLB(packGLB(json, new ArrayBuffer(0))), message)
}

// Parse GLB
{
  const glbData = buildMinimalGLB()
  const result = parseGLB(glbData)
  assert.ok(result.meshes.length >= 1, 'has at least one mesh')
  const mesh = result.meshes[0]
  assert.ok(mesh.positions, 'has positions')
  assert.strictEqual(mesh.positions.length, 9, '3 vertices * 3 components')
  assert.ok(mesh.indices, 'has indices')
  assert.strictEqual(mesh.indices.length, 3, '3 indices')
}

// Ignore bytes outside the declared GLB, even if they look like a partial chunk.
{
  const glb = buildMinimalGLB()
  const padded = new Uint8Array(glb.length + 12)
  padded.set(glb, 4)
  for (const extra of [1, 4, 8]) {
    const bytes = padded.subarray(4, 4 + glb.length + extra)
    assert.strictEqual(parseGLB(bytes).toGeometries()[0].triangleCount, 1)
  }
  const header = new DataView(glb.buffer)
  header.setUint32(8, glb.length + 4, true)
  assert.strictEqual(parseGLB(glb).toGeometries()[0].triangleCount, 1, 'complete chunks fit the view')
  header.setUint32(8, glb.length - 4, true)
  assert.throws(() => parseGLB(glb), /exceeds buffer bounds/, 'BIN crosses the declared end')
  header.setUint32(8, 16, true)
  assert.throws(() => parseGLB(glb), /chunk header truncated/, 'chunk header crosses the declared end')
}

// Convert to Geometry
{
  const glbData = buildMinimalGLB()
  const result = parseGLB(glbData)
  const geometries = result.toGeometries()
  assert.ok(geometries.length >= 1)
  assert.ok(geometries[0] instanceof Geometry)
  // Should have generated normals since none were in the GLB
  assert.ok(geometries[0].normals.length > 0, 'has generated normals')
  // Should have generated UVs since none were in the GLB
  assert.ok(geometries[0].uvs.length > 0, 'has generated uvs')
}

// Normalized TEXCOORD_0. Exporters routinely write UVs as normalized
// unsigned shorts: the raw 65535 means 1.0, not 65535.0. Without the
// accessor.normalized rescale the packed uv texture carries five-digit
// garbage and every texture lookup wraps to noise.
function buildNormalizedUvGLB() {
  // 3 vertices: 36 bytes of positions, 12 bytes of unsigned-short UVs
  // (padded to 16), 6 bytes of unsigned-short indices (padded to 8).
  const gltf = {
    asset: { version: '2.0' },
    meshes: [{
      primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2 }]
    }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 3, type: 'VEC2', normalized: true },
      { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 12 },
      { buffer: 0, byteOffset: 52, byteLength: 6 }
    ],
    buffers: [{ byteLength: 60 }]
  }

  const binData = new ArrayBuffer(60)
  const floats = new Float32Array(binData, 0, 9)
  floats.set([0, 1, 0, -1, -1, 0, 1, -1, 0])
  const uvs = new Uint16Array(binData, 36, 6)
  uvs.set([0, 0, 65535, 0, 0, 65535])
  const indices = new Uint16Array(binData, 52, 3)
  indices.set([0, 1, 2])

  return packGLB(gltf, binData)
}

// A bufferView-less accessor. The spec says such an accessor reads as zeros
// (a sparse accessor then substitutes into it; we do not support sparse, but
// the zero base must not be an exception).
function buildMissingBufferViewGLB() {
  const gltf = {
    asset: { version: '2.0' },
    meshes: [{
      primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }]
    }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 }
    ],
    buffers: [{ byteLength: 44 }]
  }

  const binData = new ArrayBuffer(44)
  new Float32Array(binData, 0, 9).set([0, 1, 0, -1, -1, 0, 1, -1, 0])
  new Uint16Array(binData, 36, 3).set([0, 1, 2])

  return packGLB(gltf, binData)
}

/** Wrap a glTF JSON object and a BIN payload into GLB container bytes. */
function packGLB(gltf, binData) {
  const jsonStr = JSON.stringify(gltf)
  const jsonPadded = jsonStr + ' '.repeat((4 - (jsonStr.length % 4)) % 4)
  const jsonBytes = new TextEncoder().encode(jsonPadded)
  const binLength = binData.byteLength

  const totalLength = 12 + 8 + jsonBytes.length + 8 + binLength
  const glb = new ArrayBuffer(totalLength)
  const view = new DataView(glb)

  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, totalLength, true)

  let offset = 12
  view.setUint32(offset, jsonBytes.length, true); offset += 4
  view.setUint32(offset, 0x4E4F534A, true); offset += 4
  new Uint8Array(glb, offset, jsonBytes.length).set(jsonBytes); offset += jsonBytes.length

  view.setUint32(offset, binLength, true); offset += 4
  view.setUint32(offset, 0x004E4942, true); offset += 4
  new Uint8Array(glb, offset, binLength).set(new Uint8Array(binData))

  return new Uint8Array(glb)
}

// A later chunk must not replace a previously decoded JSON document or BIN payload.
{
  const badUtf8 = packGLB({ name: 'x' }, new ArrayBuffer(0))
  badUtf8[badUtf8.indexOf('x'.charCodeAt(0))] = 0xff
  assert.throws(() => parseGLB(badUtf8), /utf-8/i)

  const duplicateJson = packGLB({}, new TextEncoder().encode('{}  '))
  new DataView(duplicateJson.buffer).setUint32(duplicateJson.length - 8, 0x4E4F534A, true)
  assert.throws(() => parseGLB(duplicateJson), /JSON chunk.*first/)

  const duplicateBin = packGLB({}, new ArrayBuffer(8))
  const binOffset = duplicateBin.length - 16
  const reversed = duplicateBin.slice()
  reversed.set(duplicateBin.subarray(binOffset), 12)
  reversed.set(duplicateBin.subarray(12, binOffset), 12 + 16)
  assert.throws(() => parseGLB(reversed), /JSON chunk.*first/)

  const view = new DataView(duplicateBin.buffer)
  view.setUint32(binOffset, 0, true)
  view.setUint32(binOffset + 12, 0x004E4942, true)
  assert.throws(() => parseGLB(duplicateBin), /duplicate BIN chunk/)
}

// Normalized UVs are rescaled to [0, 1], not widened verbatim
{
  const result = parseGLB(buildNormalizedUvGLB())
  const uvs = result.meshes[0].uvs
  assert.ok(uvs, 'has uvs')
  assert.strictEqual(uvs.length, 6, '3 vertices * 2 components')
  const expected = [0, 0, 1, 0, 0, 1]
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(uvs[i] - expected[i]) < 1e-6,
      `normalized uv ${i}: ${uvs[i]} !== ${expected[i]}`)
  }
}

// The same upright quad must sample a surface the same way with authored
// glTF coordinates (origin at the upper left) and generated planar UVs.
for (const normalized of [false, true]) {
  const UV = normalized ? Uint16Array : Float32Array
  const raw = [0, 1, 1, 1, 1, 0, 0, 0]
  const bytes = new ArrayBuffer(48 + raw.length * UV.BYTES_PER_ELEMENT + 12)
  new Float32Array(bytes, 0, 12).set([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0])
  const uv = new UV(bytes, 48, raw.length)
  uv.set(raw.map(value => normalized ? value * 65535 : value))
  new Uint16Array(bytes, 48 + uv.byteLength).set([0, 1, 2, 0, 2, 3])
  const json = {
    asset: { version: '2.0' },
    meshes: [{ primitives: [
      { attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2 },
      { attributes: { POSITION: 0 }, indices: 2 }
    ] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: normalized ? 5123 : 5126, count: 4, type: 'VEC2', normalized },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' }
    ],
    bufferViews: [
      { buffer: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: uv.byteLength },
      { buffer: 0, byteOffset: 48 + uv.byteLength, byteLength: 12 }
    ],
    buffers: [{ byteLength: bytes.byteLength }]
  }
  const original = bytes.slice(0)
  for (const scene of [parseGLTF(json, [bytes]), parseGLB(packGLB(json, bytes))]) {
    const [authored, projected] = scene.toGeometries()
    assert.deepStrictEqual(Array.from(projected.uvs), [0, 0, 1, 0, 1, 1, 0, 1])
    assert.deepStrictEqual(authored.uvs, projected.uvs, 'authored top edge must face up')
    assert.deepStrictEqual(Array.from(scene.meshes[0].uvs), raw, 'preserve glTF coordinates')
    assert.deepStrictEqual(scene.toGeometries()[0].uvs, authored.uvs, 'repeatable conversion')
  }
  assert.deepStrictEqual(bytes, original, 'preserve the source buffer')
  if (!normalized) {
    uv.set([-0.25, 1.5, 1.25, 1.5, 1.25, -0.5, -0.25, -0.5])
    const [tiled] = parseGLTF(json, [bytes]).toGeometries()
    assert.deepStrictEqual(Array.from(tiled.uvs), [-0.25, -0.5, 1.25, -0.5, 1.25, 1.5, -0.25, 1.5],
      'preserve tiling until the material samples the surface')
  }
}

// An accessor without a bufferView reads as zeros rather than throwing
{
  const result = parseGLB(buildMissingBufferViewGLB())
  const normals = result.meshes[0].normals
  assert.ok(normals, 'has normals')
  assert.strictEqual(normals.length, 9, '3 vertices * 3 components')
  for (let i = 0; i < normals.length; i++) {
    assert.strictEqual(normals[i], 0, `bufferView-less normal ${i} is zero`)
  }
  // Geometry conversion must survive the zero normals too.
  assert.ok(result.toGeometries()[0] instanceof Geometry, 'converts to Geometry')
}

// canvas.loadGLTFFromString accepts raw GLB bytes, not only glTF JSON
//
// The JSON branch is pinned in test_mesh_packing alongside the OBJ call site;
// this covers the other half of the sniff, where the leading 'glTF' magic
// routes the same argument to parseGLB.
{
  const uploads = []
  const renderer = Object.create(CanvasRenderer.prototype)
  renderer._meshCache = new Map()
  renderer._pipeline = {
    backend: {
      uploadMeshData(meshId, positionData, normalData, uvData, texWidth, texHeight, vertexCount) {
        uploads.push({ meshId, vertexCount })
        return { success: true, vertexCount }
      }
    }
  }

  const result = await renderer.loadGLTFFromString(buildMinimalGLB(), 'mesh2')
  assert.strictEqual(result.success, true, `GLB bytes loaded (${result.error || ''})`)
  assert.strictEqual(result.vertexCount, 3, 'the GLB triangle reached the surface')
  assert.strictEqual(uploads.length, 1, 'uploaded once')
  assert.strictEqual(uploads[0].meshId, 'mesh2', 'upload target surface')

  // A JSON glTF naming an external buffer cannot resolve without a base URL,
  // and says so rather than parsing into empty geometry.
  const external = await renderer.loadGLTFFromString(
    JSON.stringify({ asset: { version: '2.0' }, buffers: [{ byteLength: 4, uri: 'scene.bin' }], meshes: [] }),
    'mesh2')
  assert.strictEqual(external.success, false, 'external buffer without a base URL fails')
  assert.match(external.error, /external/, 'error names the unresolvable reference')
}

// GAP-192: missing GLB BIN chunks, out-of-bounds bufferViews/accessors, and
// ArrayBufferView (Uint8Array / sub-view) buffers in parseGLTF.
{
  const triangleJson = () => ({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
  })

  // 1. GLB referencing buffer 0 with no BIN chunk must throw instead of returning 0 vertices.
  const jsonStr = JSON.stringify(triangleJson())
  const pad = (4 - (jsonStr.length % 4)) % 4
  const jsonBytes = new TextEncoder().encode(jsonStr + ' '.repeat(pad))
  const glbNoBin = new Uint8Array(12 + 8 + jsonBytes.length)
  const dv = new DataView(glbNoBin.buffer)
  dv.setUint32(0, 0x46546C67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, glbNoBin.length, true)
  dv.setUint32(12, jsonBytes.length, true)
  dv.setUint32(16, 0x4E4F534A, true)
  glbNoBin.set(jsonBytes, 20)
  assert.throws(() => parseGLB(glbNoBin), /buffer 0|missing/i,
    'GLB missing BIN chunk must throw when an accessor references buffer 0')

  // 2. parseGLTF with missing/null/invalid buffers must throw.
  assert.throws(() => parseGLTF(triangleJson(), null), /buffer 0|missing/i,
    'parseGLTF with null buffer must throw when referenced')
  assert.throws(() => parseGLTF(triangleJson(), []), /buffer 0|missing/i,
    'parseGLTF with empty buffer array must throw when referenced')
  assert.throws(() => parseGLTF(triangleJson(), { byteLength: 36 }), /ArrayBuffer/i,
    'parseGLTF with plain non-buffer object must throw')

  // 3. Out-of-bounds bufferView and accessor ranges must throw.
  const expectedCoords = [0, 1, 0, -1, -1, 0, 1, -1, 0]
  const f32 = new Float32Array(expectedCoords)

  const shortBuf = new ArrayBuffer(20)
  assert.throws(() => parseGLTF(triangleJson(), shortBuf), /exceeds|bounds/i,
    'bufferView exceeding buffer byteLength must throw')

  const badViewOffset = triangleJson()
  badViewOffset.bufferViews[0].byteOffset = 12
  assert.throws(() => parseGLTF(badViewOffset, f32.buffer), /exceeds|bounds/i,
    'bufferView byteOffset + byteLength exceeding buffer must throw')

  const badAccessorOffset = triangleJson()
  badAccessorOffset.accessors[0].byteOffset = 12
  assert.throws(() => parseGLTF(badAccessorOffset, f32.buffer), /exceeds|bounds/i,
    'accessor byteOffset + length exceeding bufferView must throw')

  const badStrided = triangleJson()
  badStrided.bufferViews[0].byteStride = 20
  assert.throws(() => parseGLTF(badStrided, f32.buffer), /exceeds|bounds/i,
    'strided accessor exceeding bufferView bounds must throw')

  // 4. Uint8Array (full view, aligned sub-view, unaligned sub-view, and strided sub-view)
  // must yield the exact same coordinates as passing an ArrayBuffer.
  const ref = parseGLTF(triangleJson(), f32.buffer).meshes[0].positions
  assert.deepStrictEqual(Array.from(ref), expectedCoords)

  const fullU8 = new Uint8Array(f32.buffer)
  const fromU8 = parseGLTF(triangleJson(), fullU8).meshes[0].positions
  assert.deepStrictEqual(Array.from(fromU8), expectedCoords,
    'Uint8Array buffer must match ArrayBuffer coordinates')

  // Sub-view at aligned non-zero byteOffset (8) with trailing sentinel bytes.
  const paddedAligned = new Uint8Array(8 + 36 + 8)
  paddedAligned.fill(0x7f)
  paddedAligned.set(fullU8, 8)
  const subAligned = new Uint8Array(paddedAligned.buffer, 8, 36)
  assert.deepStrictEqual(
    Array.from(parseGLTF(triangleJson(), subAligned).meshes[0].positions),
    expectedCoords,
    'aligned Uint8Array sub-view must respect byteOffset and byteLength'
  )

  // Sub-view at unaligned non-zero byteOffset (3) must also decode accurately.
  const paddedUnaligned = new Uint8Array(3 + 36 + 5)
  paddedUnaligned.fill(0x7f)
  paddedUnaligned.set(fullU8, 3)
  const subUnaligned = new Uint8Array(paddedUnaligned.buffer, 3, 36)
  assert.deepStrictEqual(
    Array.from(parseGLTF(triangleJson(), subUnaligned).meshes[0].positions),
    expectedCoords,
    'unaligned Uint8Array sub-view must respect byteOffset and byteLength'
  )

  // Sub-view byteLength is enforced even when the backing ArrayBuffer is larger.
  const shortSub = new Uint8Array(paddedAligned.buffer, 8, 24)
  assert.throws(() => parseGLTF(triangleJson(), shortSub), /exceeds|bounds/i,
    'Uint8Array sub-view byteLength bound must be enforced over backing ArrayBuffer size')

  // Strided bufferView inside a non-zero-offset Uint8Array sub-view.
  const stridedBacking = new Uint8Array(5 + 48 + 4)
  const stridedRaw = new ArrayBuffer(48)
  const stridedDv = new DataView(stridedRaw)
  for (let v = 0; v < 3; v++) {
    stridedDv.setFloat32(v * 16 + 0, expectedCoords[v * 3 + 0], true)
    stridedDv.setFloat32(v * 16 + 4, expectedCoords[v * 3 + 1], true)
    stridedDv.setFloat32(v * 16 + 8, expectedCoords[v * 3 + 2], true)
    stridedDv.setFloat32(v * 16 + 12, 999, true)
  }
  stridedBacking.set(new Uint8Array(stridedRaw), 5)
  const stridedSub = new Uint8Array(stridedBacking.buffer, 5, 48)
  const stridedJson = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 48 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48, byteStride: 16 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
  }
  assert.deepStrictEqual(
    Array.from(parseGLTF(stridedJson, [stridedSub]).meshes[0].positions),
    expectedCoords,
    'strided Uint8Array sub-view must unpack accurately'
  )
}

// GAP-217: truncated GLB headers/chunks, oversized chunk lengths, prototype
// accessor types, trailing/out-of-range indices in generateNormals, and
// missing POSITION primitives in toGeometries.
{
  // 1. GLB shorter than 12-byte header throws descriptive Error (not DataView RangeError).
  assert.throws(
    () => parseGLB(new Uint8Array([0x67, 0x6C, 0x54])),
    (err) => err instanceof Error && !(err instanceof RangeError) && /truncated|header|12/i.test(err.message),
    '3-byte GLB must throw descriptive header truncation Error'
  )

  // 2. GLB with truncated 8-byte chunk header throws descriptive Error.
  const truncChunkHdr = new Uint8Array(16)
  const truncDv = new DataView(truncChunkHdr.buffer)
  truncDv.setUint32(0, 0x46546C67, true)
  truncDv.setUint32(4, 2, true)
  truncDv.setUint32(8, 16, true)
  assert.throws(
    () => parseGLB(truncChunkHdr),
    (err) => err instanceof Error && !(err instanceof RangeError) && /chunk header|truncated/i.test(err.message),
    'GLB with 4-byte trailing chunk header must throw descriptive Error'
  )

  // 3. GLB with oversized JSON or BIN chunk length throws bounds Error instead of silently truncating.
  const emptyJsonStr = JSON.stringify({ asset: { version: '2.0' }, meshes: [] })
  const emptyJsonPad = emptyJsonStr + ' '.repeat((4 - (emptyJsonStr.length % 4)) % 4)
  const emptyJsonBytes = new TextEncoder().encode(emptyJsonPad)

  const oversizedJson = new Uint8Array(12 + 8 + emptyJsonBytes.length)
  const ojDv = new DataView(oversizedJson.buffer)
  ojDv.setUint32(0, 0x46546C67, true)
  ojDv.setUint32(4, 2, true)
  ojDv.setUint32(8, oversizedJson.length, true)
  ojDv.setUint32(12, 999999, true)
  ojDv.setUint32(16, 0x4E4F534A, true)
  oversizedJson.set(emptyJsonBytes, 20)
  assert.throws(
    () => parseGLB(oversizedJson),
    (err) => err instanceof Error && !(err instanceof RangeError) && /exceeds|bounds/i.test(err.message),
    'GLB with oversized JSON chunk length must throw bounds Error'
  )

  const oversizedBin = new Uint8Array(12 + 8 + emptyJsonBytes.length + 8 + 4)
  const obDv = new DataView(oversizedBin.buffer)
  obDv.setUint32(0, 0x46546C67, true)
  obDv.setUint32(4, 2, true)
  obDv.setUint32(8, oversizedBin.length, true)
  obDv.setUint32(12, emptyJsonBytes.length, true)
  obDv.setUint32(16, 0x4E4F534A, true)
  oversizedBin.set(emptyJsonBytes, 20)
  const binHdr = 20 + emptyJsonBytes.length
  obDv.setUint32(binHdr, 999999, true)
  obDv.setUint32(binHdr + 4, 0x004E4942, true)
  assert.throws(
    () => parseGLB(oversizedBin),
    (err) => err instanceof Error && !(err instanceof RangeError) && /exceeds|bounds/i.test(err.message),
    'GLB with oversized BIN chunk length must throw bounds Error'
  )

  // 4. Prototype property names for componentType and accessor type are rejected cleanly.
  const protoCompType = {
    asset: { version: '2.0' },
    accessors: [{ componentType: 'toString', count: 1, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
  }
  assert.throws(
    () => parseGLTF(protoCompType, []),
    (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown component type: toString/.test(err.message),
    'prototype componentType must throw Unknown component type Error'
  )

  const protoAccType = {
    asset: { version: '2.0' },
    accessors: [{ componentType: 5126, count: 1, type: 'constructor' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
  }
  assert.throws(
    () => parseGLTF(protoAccType, []),
    (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown accessor type: constructor/.test(err.message),
    'prototype accessor type must throw Unknown accessor type Error'
  )

  // 5. generateNormals ignores trailing incomplete triangles and out-of-range indices.
  // Winding (0,0,0) -> (1,0,0) -> (0,0,1) yields face normal (0, -1, 0), distinct
  // from the (0, 1, 0) degenerate fallback.
  const triPos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1])
  const buildNormalTest = (idxArr) => {
    const idxU16 = new Uint16Array(idxArr)
    const buf = new ArrayBuffer(36 + idxU16.byteLength)
    new Uint8Array(buf, 0, 36).set(new Uint8Array(triPos.buffer))
    new Uint8Array(buf, 36).set(new Uint8Array(idxU16.buffer))
    const json = {
      asset: { version: '2.0' },
      buffers: [{ byteLength: buf.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: idxU16.byteLength }
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5123, count: idxArr.length, type: 'SCALAR' }
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }]
    }
    return parseGLTF(json, buf).toGeometries()[0]
  }

  // Trailing 4th index [0, 1, 2, 0] must not corrupt vertex 0's [0, -1, 0] normal.
  const trailingGeo = buildNormalTest([0, 1, 2, 0])
  assert.deepStrictEqual(
    Array.from(trailingGeo.normals.subarray(0, 9)),
    [0, -1, 0, 0, -1, 0, 0, -1, 0],
    'trailing incomplete triangle index must not corrupt vertex 0 normal'
  )

  // Out-of-range second triangle [0, 1, 2, 0, 1, 99] must not corrupt valid vertices.
  const oobGeo = buildNormalTest([0, 1, 2, 0, 1, 99])
  assert.deepStrictEqual(
    Array.from(oobGeo.normals.subarray(0, 9)),
    [0, -1, 0, 0, -1, 0, 0, -1, 0],
    'out-of-range triangle index must not corrupt valid vertex normals'
  )
  const packed = oobGeo.toPackedTextures(3, 2)
  assert.deepStrictEqual(
    Array.from(packed.positionData.subarray(12)),
    [0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0],
    'packed positions distinguish the valid origin from the missing glTF vertex'
  )

  // 6. Primitive omitting POSITION throws a descriptive Error in toGeometries (not TypeError on null.length).
  const missingPosJson = {
    asset: { version: '2.0' },
    meshes: [{ primitives: [{ attributes: {} }] }]
  }
  const missingPosParsed = parseGLTF(missingPosJson, [])
  assert.throws(
    () => missingPosParsed.toGeometries(),
    (err) => err instanceof Error && !(err instanceof TypeError) && /POSITION/i.test(err.message),
    'toGeometries must reject primitives missing POSITION with a descriptive Error'
  )
}

// GAP-286: null/invalid root JSON, missing accessors, null mesh/primitive entries,
// and overflow-safe normal generation on large Float32 triangles.
{
  // 1. parseGLTF rejects null, undefined, primitives, and arrays with descriptive TypeError.
  for (const badJson of [null, undefined, 42, 'gltf', []]) {
    assert.throws(
      () => parseGLTF(badJson),
      (err) => err instanceof TypeError && /glTF JSON/i.test(err.message),
      `parseGLTF must reject ${String(badJson)} with descriptive TypeError`
    )
  }

  // 2. Missing accessors array reports glTF accessor 0 not found instead of TypeError on undefined[0].
  assert.throws(
    () => parseGLTF({ meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] }),
    (err) => err instanceof Error && !(err instanceof TypeError) && /glTF accessor 0 not found/.test(err.message),
    'missing accessors must report glTF accessor 0 not found'
  )

  // 3. Null or non-object meshes and primitive entries are safely ignored without crashing.
  assert.deepStrictEqual(parseGLTF({ meshes: [null, 42, {}] }).meshes, [])
  assert.deepStrictEqual(parseGLTF({ meshes: [{ primitives: [null, 'bad'] }] }).meshes, [])
  assert.deepStrictEqual(parseGLTF({ meshes: 'not-an-array' }).meshes, [])

  // 4. generateNormals produces accurate unit normals on large (1e20) and tiny (1e-20) finite Float32 triangles.
  for (const scale of [1e20, 1e-20]) {
    const pos = new Float32Array([0, 0, 0, scale, 0, 0, 0, scale, 0])
    const geo = parseGLTF({
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
    }, pos.buffer).toGeometries()[0]
    assert.deepStrictEqual(
      Array.from(geo.normals.subarray(0, 9)),
      [0, 0, 1, 0, 0, 1, 0, 0, 1],
      `scale=${scale} triangle must generate [0, 0, 1] normals instead of overflowing`
    )
  }
}

// GAP-326: readAccessor index/prototype isolation, safe error formatting, and generateUVs floored vertex count
{
  // 1. Prototype string bufferView.buffer must throw glTF buffer error, not TypeError on binChunk.buffer.slice.
  assert.throws(
    () => parseGLTF({
      accessors: [{ componentType: 5126, type: 'VEC3', count: 1, bufferView: 0 }],
      bufferViews: [{ buffer: 'toString', byteLength: 12 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
    }, [new ArrayBuffer(12)]),
    (err) => err instanceof Error && !(err instanceof TypeError) && /glTF buffer toString is missing/.test(err.message),
    'bufferView.buffer="toString" must reject missing buffer without TypeError'
  )

  // 2. Non-integer / Array.prototype accessor and bufferView indices must throw not-found errors.
  for (const badIdx of ['push', 'toString', '0', -1, 1.5, Symbol('idx'), Object.create(null)]) {
    assert.throws(
      () => parseGLTF({
        accessors: [{ componentType: 5126, type: 'VEC3', count: 1 }],
        meshes: [{ primitives: [{ attributes: { POSITION: badIdx } }] }]
      }),
      (err) => err instanceof Error && !(err instanceof TypeError) && /glTF accessor .* not found/.test(err.message),
      `accessor index ${typeof badIdx} must throw glTF accessor not found`
    )
  }
  for (const badView of ['push', 'toString', '0', -1, 0.5, Symbol('bv'), Object.create(null)]) {
    assert.throws(
      () => parseGLTF({
        accessors: [{ componentType: 5126, type: 'VEC3', count: 1, bufferView: badView }],
        bufferViews: [{ buffer: 0, byteLength: 12 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
      }, [new ArrayBuffer(12)]),
      (err) => err instanceof Error && !(err instanceof TypeError) && /glTF bufferView .* not found/.test(err.message),
      `bufferView index ${typeof badView} must throw glTF bufferView not found`
    )
  }

  // 3. generateUVs floors vertexCount consistently with generateNormals for non-multiple-of-3 positions.
  assert.throws(() => parseGLTF({
    accessors: [{ componentType: 5126, type: 'VEC2', count: 1 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
  }), /POSITION.*VEC3/)
  const parsed = parseGLTF({
    accessors: [{ componentType: 5126, type: 'VEC3', count: 1 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
  })
  parsed.meshes[0].positions = parsed.meshes[0].positions.subarray(0, 2)
  const vec2Geo = parsed.toGeometries()[0]
  assert.strictEqual(vec2Geo.positions.length, 2)
  assert.strictEqual(vec2Geo.uvs.length, 0)
  assert.strictEqual(vec2Geo.normals.length, 0)

  // 4. Null-prototype objects and Symbols in accessor/bufferView fields throw descriptive glTF Error, not TypeError.
  for (const badVal of [Object.create(null), Symbol('bad')]) {
    assert.throws(
      () => parseGLTF({
        accessors: [{ componentType: badVal, type: 'VEC3', count: 1 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
      }),
      (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown component type/.test(err.message)
    )
    assert.throws(
      () => parseGLTF({
        accessors: [{ componentType: 5126, type: badVal, count: 1 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
      }),
      (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown accessor type/.test(err.message)
    )
    assert.throws(
      () => parseGLTF({
        accessors: [{ componentType: 5126, type: 'VEC3', count: badVal }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
      }),
      (err) => err instanceof Error && !(err instanceof TypeError) && /invalid count/.test(err.message)
    )
    assert.throws(
      () => parseGLTF({
        accessors: [{ componentType: 5126, type: 'VEC3', count: 1, bufferView: 0, byteOffset: badVal }],
        bufferViews: [{ buffer: 0, byteLength: 12 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
      }, [new ArrayBuffer(12)]),
      (err) => err instanceof Error && !(err instanceof TypeError) && /invalid byteOffset/.test(err.message)
    )
  }
}

// parseGLTF rejects Symbol, null-prototype, and unformattable accessor componentType and type with descriptive Errors
{
  const np = Object.create(null)
  const toxic = {
    toString() { throw new Error('toxic toString') },
    get [Symbol.toStringTag]() { throw new Error('toxic tag') },
  }
  for (const bad of [np, Symbol('c'), toxic]) {
    assert.throws(
      () => parseGLTF({
        accessors: [{ componentType: bad, type: 'VEC3', count: 1 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
      }),
      (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown component type:/.test(err.message)
    )
    assert.throws(
      () => parseGLTF({
        accessors: [{ componentType: 5126, type: bad, count: 1 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
      }),
      (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown accessor type:/.test(err.message)
    )
  }
}

// GAP-363: over-length attributes in _mergeGeometries, malformed buffers in
// _resolveGLTFBuffers, and non-Error throws in the OBJ and glTF loaders.
{
  const renderer = Object.create(CanvasRenderer.prototype)

  // 1. Attributes longer than vertexCount * stride merge without a RangeError
  // and without writing into the next primitive's range.
  const triangle = (z, uvLength) => new Geometry({
    positions: [0, 0, z, 1, 0, z, 0, 1, z],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 9, 9, 9],
    uvs: Array.from({ length: uvLength }, (_, i) => i + 1),
    indices: [0, 1, 2]
  })
  const merged = renderer._mergeGeometries([triangle(0, 10), triangle(1, 10)], Geometry)
  assert.strictEqual(merged.vertexCount, 6, 'merged vertex count')
  assert.strictEqual(merged.uvs.length, 12, 'merged uv length')
  assert.strictEqual(merged.normals.length, 18, 'merged normal length')
  assert.deepStrictEqual(Array.from(merged.uvs), [1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6], 'each primitive keeps its own uvs')
  assert.deepStrictEqual(Array.from(merged.normals.subarray(9, 12)), [0, 0, 1], 'the extra normal does not reach the second primitive')
  assert.deepStrictEqual(Array.from(merged.positions.subarray(9, 12)), [0, 0, 1], 'second primitive positions start at its own base')
  assert.deepStrictEqual(Array.from(merged.indices), [0, 1, 2, 3, 4, 5], 'indices rebased')

  // 2. Malformed glTF JSON and buffers give validation errors, not raw
  // property-read TypeErrors or an ArrayBuffer RangeError.
  const rejects = async (json, pattern, label) => {
    let thrown = null
    try {
      await renderer._resolveGLTFBuffers(json, null)
    } catch (err) {
      thrown = err
    }
    assert.ok(thrown instanceof Error, `${label}: throws an Error`)
    assert.match(thrown.message, pattern, `${label}: ${thrown.message}`)
  }
  await rejects(null, /glTF JSON must be an object/, 'null json')
  await rejects([], /glTF JSON must be an object/, 'array json')
  await rejects({ buffers: 42 }, /glTF buffers must be an array/, 'non-array buffers')
  await rejects({ buffers: [null] }, /glTF buffer 0 must be an object/, 'null buffer entry')
  await rejects({ buffers: [{ uri: 123 }] }, /glTF buffer 0 uri must be a string/, 'non-string uri')
  await rejects({ buffers: [{ byteLength: -1 }] }, /glTF buffer 0 byteLength must be a non-negative safe integer/, 'negative byteLength')
  await rejects({ buffers: [{ byteLength: 1.5 }] }, /glTF buffer 0 byteLength must be a non-negative safe integer/, 'fractional byteLength')
  await rejects({ buffers: [{ byteLength: '4' }] }, /glTF buffer 0 byteLength must be a non-negative safe integer/, 'string byteLength')
  const ok = await renderer._resolveGLTFBuffers({ buffers: [{ byteLength: 8 }, {}] }, null)
  assert.deepStrictEqual(ok.map((b) => b.byteLength), [8, 0], 'uri-less buffers still zero-fill')
  assert.deepStrictEqual(await renderer._resolveGLTFBuffers({}, null), [], 'absent buffers still resolve to none')

  // 3. A backend that throws a non-Error value still gives a string error.
  const objText = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'
  const throwing = (value) => {
    const r = Object.create(CanvasRenderer.prototype)
    r._meshCache = new Map()
    r._pipeline = { backend: { uploadMeshData() { throw value } } }
    return r
  }
  const nullProto = Object.create(null)
  const originalConsoleError = console.error
  console.error = () => {}
  try {
    for (const [value, expected] of [
      [null, 'null'], [undefined, 'undefined'], ['gpu boom', 'gpu boom'], [42, '42'],
      [Symbol('s'), 'Symbol(s)'], [nullProto, null], [new Error('real'), 'real'], [new Error(''), '']
    ]) {
      for (const load of ['loadOBJFromString', 'loadGLTFFromString']) {
        const source = load === 'loadOBJFromString' ? objText : buildMinimalGLB()
        const result = await throwing(value)[load](source, 'mesh0')
        assert.strictEqual(result.success, false, `${load} ${String(expected)}: fails`)
        assert.strictEqual(result.vertexCount, 0, `${load} ${String(expected)}: no vertices`)
        assert.strictEqual(typeof result.error, 'string', `${load} ${String(expected)}: string error`)
        if (expected !== null) assert.strictEqual(result.error, expected, `${load}: error text`)
      }
      // The URL loaders format a rejected fetch the same way.
      const originalFetch = globalThis.fetch
      globalThis.fetch = async () => { throw value }
      try {
        for (const load of ['loadOBJFromURL', 'loadGLTFFromURL']) {
          const result = await throwing(value)[load]('https://example.invalid/mesh', 'mesh0')
          assert.strictEqual(result.success, false, `${load} ${String(expected)}: fails`)
          assert.strictEqual(typeof result.error, 'string', `${load} ${String(expected)}: string error`)
          if (expected !== null) assert.strictEqual(result.error, expected, `${load}: error text`)
        }
      } finally {
        globalThis.fetch = originalFetch
      }
    }
  } finally {
    console.error = originalConsoleError
  }
}

// Unsafe integer rejection for accessor count, offsets, lengths, and byteStride
{
  const big = Number.MAX_SAFE_INTEGER + 1
  const buf = new Uint8Array(16)
  assert.throws(
    () => parseGLTF({
      accessors: [{ componentType: 5126, type: 'VEC3', count: big }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }, []),
    /glTF accessor 0 has invalid count/
  )
  assert.throws(
    () => parseGLTF({
      accessors: [{ componentType: 5126, type: 'VEC3', count: 1, bufferView: 0 }],
      bufferViews: [{ buffer: 0, byteOffset: big, byteLength: 12 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }, [buf]),
    /glTF bufferView 0 has invalid byteOffset/
  )
  assert.throws(
    () => parseGLTF({
      accessors: [{ componentType: 5126, type: 'VEC3', count: 1, bufferView: 0 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: big }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }, [buf]),
    /glTF bufferView 0 has invalid byteLength/
  )
  assert.throws(
    () => parseGLTF({
      accessors: [{ componentType: 5126, type: 'VEC3', count: 1, bufferView: 0, byteOffset: big }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 12 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }, [buf]),
    /glTF accessor 0 has invalid byteOffset/
  )
  assert.throws(
    () => parseGLTF({
      accessors: [{ componentType: 5126, type: 'VEC3', count: 1, bufferView: 0 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 12, byteStride: big }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }, [buf]),
    /glTF bufferView 0 has invalid byteStride/
  )
}

{
  for (const json of [null, undefined, 42, 'gltf', [], new Date(0)]) {
    assert.throws(() => parseGLTF(json), { name: 'TypeError', message: /glTF JSON/ })
  }
  assert.deepStrictEqual(parseGLTF(Object.create(null)).meshes, [])
  assert.deepStrictEqual(parseGLTF({ meshes: 'invalid' }).meshes, [])
  const primitive = { attributes: { POSITION: 0 } }
  const meshes = [null, 42, {}, { primitives: {} }, { primitives: [null, 'bad', [], primitive] }]
  for (const accessors of [undefined, [], [null]]) {
    assert.throws(() => parseGLTF({ meshes, accessors }),
      { name: 'Error', message: 'glTF accessor 0 not found' })
  }

  const missing = parseGLTF({ meshes: [{ primitives: [{ attributes: null }] }] })
  assert.throws(() => missing.toGeometries(), /missing required POSITION/)

  for (const scale of [1e20, 1e-30, 1, 0]) {
    const positions = new Float32Array([0, 0, 0, scale, 0, 0, 0, scale, 0])
    const scene = parseGLTF({
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }],
      meshes
    }, positions.buffer)
    assert.strictEqual(scene.meshes.length, 1)
    const { normals } = scene.toGeometries()[0]
    const normal = scale === 0 ? [0, 1, 0] : [0, 0, 1]
    assert.ok(normals instanceof Float32Array)
    assert.deepStrictEqual(Array.from(normals), [...normal, ...normal, ...normal], `scale=${scale}`)
  }
}

console.log('glTF loader tests passed')
