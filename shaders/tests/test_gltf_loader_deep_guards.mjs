import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { parseGLB, parseGLTF } from '../src/geometry/gltf-loader.js'

function withPrototypePollution(proto, entries, fn) {
  const previous = new Map()
  for (const [key, desc] of Object.entries(entries)) {
    previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
    const descriptor = (desc && typeof desc === 'object' && !ArrayBuffer.isView(desc) &&
      (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set') || Object.hasOwn(desc, 'value')))
      ? { configurable: true, ...desc }
      : { value: desc, writable: true, configurable: true, enumerable: false }
    Object.defineProperty(proto, key, descriptor)
  }
  try {
    return fn()
  } finally {
    for (const [key, desc] of previous) {
      if (desc) Object.defineProperty(proto, key, desc)
      else delete proto[key]
    }
  }
}

test('gltf-loader: normalizeBuffer rejects Proxy over TypedArray/DataView and detached views/buffers with descriptive TypeError', () => {
  const proxiedU8 = new Proxy(new Uint8Array(12), {})
  assert.throws(
    () => parseGLB(proxiedU8),
    (err) => err instanceof TypeError && /GLB data must be an ArrayBuffer or ArrayBufferView/.test(err.message)
  )

  const proxiedDv = new Proxy(new DataView(new ArrayBuffer(12)), {})
  assert.throws(
    () => parseGLB(proxiedDv),
    (err) => err instanceof TypeError && /GLB data must be an ArrayBuffer or ArrayBufferView/.test(err.message)
  )

  const ab1 = new ArrayBuffer(36)
  const dv = new DataView(ab1)
  ab1.transfer()
  assert.throws(
    () => parseGLTF({ meshes: [] }, dv),
    (err) => err instanceof TypeError && /glTF buffer 0 must be an ArrayBuffer or ArrayBufferView/.test(err.message)
  )

  const ab2 = new ArrayBuffer(36)
  const u8 = new Uint8Array(ab2)
  ab2.transfer()
  assert.throws(
    () => parseGLTF({ meshes: [] }, u8),
    (err) => err instanceof TypeError && /glTF buffer 0 must be an ArrayBuffer or ArrayBufferView/.test(err.message)
  )
  assert.throws(
    () => parseGLTF({ meshes: [] }, ab2),
    (err) => err instanceof TypeError && /glTF buffer 0 must be an ArrayBuffer or ArrayBufferView/.test(err.message)
  )
})

test('gltf-loader: parseGLTF rejects Object.create(Object.create(null)) and throwing/cyclic Proxy JSON while accepting cross-realm plain objects', () => {
  const customNullProto = Object.create(Object.create(null))
  assert.throws(
    () => parseGLTF(customNullProto),
    (err) => err instanceof TypeError && /glTF JSON must be a non-null plain object/.test(err.message)
  )

  const throwingProtoProxy = new Proxy({}, {
    getPrototypeOf() { throw new Error('boom') }
  })
  assert.throws(
    () => parseGLTF(throwingProtoProxy),
    (err) => err instanceof TypeError && /glTF JSON must be a non-null plain object/.test(err.message)
  )

  const cyclicProtoProxy = new Proxy({}, {
    getPrototypeOf() { return cyclicProtoProxy }
  })
  assert.throws(
    () => parseGLTF(cyclicProtoProxy),
    (err) => err instanceof TypeError && /glTF JSON must be a non-null plain object/.test(err.message)
  )

  const foreignPlain = runInNewContext('({ meshes: [] })')
  assert.deepEqual(parseGLTF(foreignPlain).meshes, [])
})

test('gltf-loader: parseGLTF snapshots json.buffers once and snapshots accessor.normalized before bufferView getters', () => {
  const buf = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1]).buffer
  let buffersReads = 0
  let normalizedReads = 0
  const accessor0 = {
    bufferView: 0,
    componentType: 5126,
    count: 3,
    type: 'VEC3',
    get normalized() {
      normalizedReads++
      return false
    }
  }
  const json = {
    get buffers() {
      buffersReads++
      return [{ byteLength: buf.byteLength }]
    },
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 36 }
    ],
    accessors: [
      accessor0,
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' }
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 } }] }]
  }
  const res = parseGLTF(json, [buf])
  assert.equal(res.meshes.length, 1)
  assert.equal(buffersReads, 1)
  assert.equal(normalizedReads, 1)
})

test('gltf-loader: parseGLTF and toGeometries survive Array.prototype.push/map, numeric setter, sparse holes, and Object.prototype pollution', () => {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const json = {
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
  }
  const res = withPrototypePollution(Array.prototype, {
    0: { set() { throw new Error('array setter 0') }, get() { return undefined } },
    push: { value() { throw new Error('array push polluted') } },
    map: { value() { throw new Error('array map polluted') } }
  }, () => {
    const parsed = parseGLTF(json, [pos.buffer])
    const geos = parsed.toGeometries()
    return { parsed, geos }
  })
  assert.equal(res.parsed.meshes.length, 1)
  assert.equal(res.geos.length, 1)
  assert.equal(res.geos[0].vertexCount, 3)

  // Polluted Object.prototype.normals/uvs/indices must not hijack a caller-replaced entry
  const parsed2 = parseGLTF(json, [pos.buffer])
  parsed2.meshes[0] = { positions: pos }
  withPrototypePollution(Object.prototype, {
    normals: new Float32Array([9, 9, 9]),
    uvs: new Float32Array([9, 9]),
    indices: new Uint32Array([9, 9, 9])
  }, () => {
    const [geo] = parsed2.toGeometries()
    assert.deepEqual(Array.from(geo.indices), [0, 1, 2])
    assert.deepEqual(Array.from(geo.normals), [0, 0, 1, 0, 0, 1, 0, 0, 1])
  })

  // Sparse hole in parsed.meshes skips cleanly under Array.prototype[0] pollution
  const parsed3 = parseGLTF(json, [pos.buffer])
  delete parsed3.meshes[0]
  withPrototypePollution(Array.prototype, {
    0: { positions: pos }
  }, () => {
    assert.deepEqual(parsed3.toGeometries(), [])
  })
})

test('gltf-loader: detects ArrayBuffer shrink or detach occurring during parse getters', () => {
  const rab = new ArrayBuffer(36, { maxByteLength: 64 })
  new Float32Array(rab).set([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const jsonShrink = {
    buffers: [{ byteLength: 36 }],
    bufferViews: [{
      buffer: 0,
      get byteOffset() {
        rab.resize(4)
        return 0
      },
      byteLength: 36
    }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
  }
  assert.throws(
    () => parseGLTF(jsonShrink, [rab]),
    (err) => err instanceof Error && !(err instanceof RangeError) && /exceeds buffer bounds/.test(err.message)
  )

  const ab = new ArrayBuffer(36)
  new Float32Array(ab).set([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const jsonDetach = {
    buffers: [{ byteLength: 36 }],
    bufferViews: [{
      buffer: 0,
      get byteOffset() {
        ab.transfer()
        return 0
      },
      byteLength: 36
    }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
  }
  assert.throws(
    () => parseGLTF(jsonDetach, [ab]),
    (err) => err instanceof Error && !(err instanceof TypeError) && /exceeds buffer bounds/.test(err.message)
  )
})

test('gltf-loader: bounds Infinity/NaN Proxy array lengths on buffers, meshes, primitives, and accessors', () => {
  const makeHostileArray = (badLen) => new Proxy([], {
    get(target, key, receiver) {
      if (key === 'length') return badLen
      return Reflect.get(target, key, receiver)
    }
  })

  assert.deepEqual(parseGLTF({ meshes: makeHostileArray(Infinity) }, makeHostileArray(Infinity)).meshes, [])
  assert.deepEqual(parseGLTF({ meshes: makeHostileArray(NaN) }, makeHostileArray(NaN)).meshes, [])
  assert.deepEqual(parseGLTF({ meshes: [{ primitives: makeHostileArray(Infinity) }] }, []).meshes, [])
  assert.throws(
    () => parseGLTF({
      accessors: makeHostileArray(Infinity),
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
    }, []),
    /glTF accessor 0 not found/
  )
})
