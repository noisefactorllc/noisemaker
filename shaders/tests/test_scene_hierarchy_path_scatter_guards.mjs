import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { expandEcho } from '../src/scene/echo.js'
import { countGlowing } from '../src/scene/gi.js'
import { mapFieldToInstances } from '../src/scene/instance-sample.js'
import { readTrailPoints, stepTrail } from '../src/scene/trail.js'
import { sceneAncestry, sceneCameras, worldDirection, worldPoint } from '../src/scene/hierarchy.js'
import { mat4 } from '../src/scene/math.js'
import {
  buildGeometryPathFrames,
  buildPathFrames,
  clipPathSegmentNear,
  samplePathAt,
  samplePathKnot,
} from '../src/scene/path-frame.js'
import { scatterStream } from '../src/scene/scatter-stream.js'
import { createWeightedScatter, scatterWeighted } from '../src/scene/scatter-weighted.js'

function detachTypedArray(Ctor, values, spoofLength) {
  const view = new Ctor(values)
  view.buffer.transfer()
  if (spoofLength !== undefined) {
    Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
  }
  return view
}

function makeShrunkRabTypedArray(Ctor, values, spoofLength) {
  const byteOffset = Ctor.BYTES_PER_ELEMENT
  const byteLength = values.length * Ctor.BYTES_PER_ELEMENT
  const rab = new ArrayBuffer(byteOffset + byteLength, { maxByteLength: byteOffset + byteLength })
  const view = new Ctor(rab, byteOffset, values.length)
  view.set(values)
  rab.resize(0)
  if (spoofLength !== undefined) {
    Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
  }
  return view
}

function withThrowingLength(view) {
  Object.defineProperty(view, 'length', {
    get() {
      throw new Error('length getter should not run on TypedArray')
    },
    configurable: true,
  })
  return view
}

function withSpoofedLength(view, length) {
  Object.defineProperty(view, 'length', { value: length, configurable: true })
  return view
}

function makeForeignDetached(typeName, values, spoofLength) {
  const view = runInNewContext(`(() => {
    const v = new ${typeName}(${JSON.stringify(values)});
    v.buffer.transfer();
    return v;
  })()`)
  if (spoofLength !== undefined) {
    Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
  }
  return view
}

function makeForeignShrunkRab(typeName, values, spoofLength) {
  const view = runInNewContext(`(() => {
    const bpe = ${typeName}.BYTES_PER_ELEMENT;
    const vals = ${JSON.stringify(values)};
    const rab = new ArrayBuffer(bpe + vals.length * bpe, { maxByteLength: bpe + vals.length * bpe });
    const v = new ${typeName}(rab, bpe, vals.length);
    v.set(vals);
    rab.resize(0);
    return v;
  })()`)
  if (spoofLength !== undefined) {
    Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
  }
  return view
}

test('hierarchy.js snapshots explicit parents once across ancestry walks', () => {
  let reads = 0
  const child = { get parent() { return ++reads === 1 ? 0 : null } }
  const ancestry = sceneAncestry([{}, child], 'test')
  assert.deepEqual([...ancestry(1)], [1, 0])
  assert.deepEqual([...ancestry(1)], [1, 0])
  assert.equal(reads, 1)
})

test('hierarchy.js skips buffer views posing as camera calls and rejects them as nodes', () => {
  for (const view of [new Float32Array(1), new DataView(new ArrayBuffer(4))]) {
    Object.assign(view, { type: 'Call', name: 'camera' })
    assert.deepEqual([...sceneCameras({ args: [view, { type: 'Chain', chain: [view] }] })], [])
    assert.throws(() => sceneAncestry([view], 'test'), TypeError)
  }
})

test('hierarchy.js snapshots loop lengths, skips non-Chain chain getters, and survives post-index mutation', () => {
  const children = [1]
  let childReads = 0
  Object.defineProperty(children, 0, {
    enumerable: true,
    configurable: true,
    get() {
      childReads++
      if (children.length < 4) children.push(2)
      return 1
    },
  })
  const nodes = [
    { type: 'group', children },
    { type: 'mesh' },
  ]
  let node0Reads = 0
  const node0 = nodes[0]
  Object.defineProperty(nodes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      node0Reads++
      if (nodes.length < 4) nodes.push({ type: 'mesh' })
      return node0
    },
  })

  const ancestry = sceneAncestry(nodes, 'test')
  assert.equal(node0Reads, 1)
  assert.equal(childReads, 1)

  // Mutating caller nodes after indexing must not break or change captured ancestry.
  nodes[1] = null
  nodes.length = 0
  assert.deepEqual([...ancestry(1)], [1, 0])

  const cam0 = { type: 'Call', name: 'camera', id: 'c0' }
  const camExtra = { type: 'Call', name: 'camera', id: 'c1' }
  const nonChainWithThrowingChain = {
    type: 'Call',
    name: 'mesh',
    get chain() {
      throw new Error('chain getter must not run for non-Chain node')
    },
  }
  const args = [nonChainWithThrowingChain, cam0]
  Object.defineProperty(args, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (args.length === 2) args.push(camExtra)
      return nonChainWithThrowingChain
    },
  })
  assert.deepEqual([...sceneCameras({ args })], [cam0])
})

test('hierarchy.js worldPoint and worldDirection enforce live intrinsic TypedArrays and single-read snapshots', () => {
  const identity = mat4.create()
  const badOutViews = [
    detachTypedArray(Float32Array, [1, 2, 3], 3),
    makeShrunkRabTypedArray(Float32Array, [1, 2, 3], 3),
    makeForeignDetached('Float32Array', [1, 2, 3], 3),
    makeForeignShrunkRab('Float32Array', [1, 2, 3], 3),
    withSpoofedLength(new Float32Array(2), 3),
  ]
  for (const badOut of badOutViews) {
    assert.throws(() => worldPoint(badOut, identity, [1, 2, 3]), TypeError)
    assert.throws(() => worldDirection(badOut, identity, [0, 1, 0]), TypeError)
  }

  const badMatrixViews = [
    detachTypedArray(Float32Array, Array.from(identity), 16),
    makeShrunkRabTypedArray(Float32Array, Array.from(identity), 16),
    makeForeignDetached('Float32Array', Array.from(identity), 16),
    makeForeignShrunkRab('Float32Array', Array.from(identity), 16),
    withSpoofedLength(new Float32Array(15), 16),
  ]
  for (const badM of badMatrixViews) {
    const out = [7, 8, 9]
    assert.throws(() => worldPoint(out, badM, [1, 2, 3]), TypeError)
    assert.deepEqual(out, [7, 8, 9])
    assert.throws(() => worldDirection(out, badM, [0, 1, 0]), TypeError)
    assert.deepEqual(out, [7, 8, 9])
  }

  const badVecViews = [
    detachTypedArray(Float32Array, [1, 2, 3], 3),
    makeShrunkRabTypedArray(Float32Array, [1, 2, 3], 3),
    makeForeignDetached('Float32Array', [1, 2, 3], 3),
    makeForeignShrunkRab('Float32Array', [1, 2, 3], 3),
    withSpoofedLength(new Float32Array(2), 3),
  ]
  for (const badV of badVecViews) {
    const out = [7, 8, 9]
    assert.throws(() => worldPoint(out, identity, badV), TypeError)
    assert.deepEqual(out, [7, 8, 9])
    assert.throws(() => worldDirection(out, identity, badV), TypeError)
    assert.deepEqual(out, [7, 8, 9])
  }

  // Single-read snapshot: flappy array getters returning finite on read #1 and NaN on read #2.
  let m0Reads = 0
  const flappyM = Array.from(identity)
  Object.defineProperty(flappyM, 0, {
    enumerable: true,
    configurable: true,
    get() {
      m0Reads++
      return m0Reads === 1 ? 1 : Number.NaN
    },
  })
  let v0Reads = 0
  const flappyV = [3, 4, 0]
  Object.defineProperty(flappyV, 0, {
    enumerable: true,
    configurable: true,
    get() {
      v0Reads++
      return v0Reads === 1 ? 3 : Number.NaN
    },
  })
  assert.deepEqual(worldPoint([], flappyM, flappyV), [3, 4, 0])
  assert.equal(m0Reads, 1)
  assert.equal(v0Reads, 1)

  m0Reads = 0
  v0Reads = 0
  const dirOut = worldDirection([], flappyM, flappyV)
  assert.equal(m0Reads, 1)
  assert.equal(v0Reads, 1)
  assert.ok(Math.abs(dirOut[0] - 0.6) < 1e-6 && Math.abs(dirOut[1] - 0.8) < 1e-6)

  // Reentrant detachment of out's buffer while reading m must throw TypeError.
  const detachOut = new Float32Array(3)
  const detachingM = Array.from(identity)
  Object.defineProperty(detachingM, 0, {
    enumerable: true,
    configurable: true,
    get() {
      detachOut.buffer.transfer()
      return 1
    },
  })
  assert.throws(() => worldPoint(detachOut, detachingM, [1, 2, 3]), TypeError)

  // Valid SharedArrayBuffer + throwing own length getter on TypedArrays continue to work.
  const sabOut = withThrowingLength(new Float32Array(new SharedArrayBuffer(12)))
  const sabM = withThrowingLength(new Float32Array(new SharedArrayBuffer(64)))
  sabM.set(identity)
  const sabV = withThrowingLength(new Float32Array(new SharedArrayBuffer(12)))
  sabV.set([2, 3, 4])
  assert.equal(worldPoint(sabOut, sabM, sabV), sabOut)
  assert.deepEqual([...sabOut], [2, 3, 4])
})

test('path-frame.js keeps the initial knot count through option getters', () => {
  const knots = [...buildPathFrames([[0, 0, 0], [2, 0, 0]]).knots]
  const path = { knots, get closed() { knots.push({ ...knots[1], distance: 10 }); return false } }
  assert.equal(samplePathAt(path, 0.5).arcLength, 1)
})

test('path-frame.js reads each sampled knot and its distance once', () => {
  const path = buildPathFrames([[0, 0, 0], [2, 0, 0], [4, 0, 0]])
  for (const sample of [p => samplePathKnot(p, 2), p => samplePathAt(p, 0.75)]) {
    const knots = []
    for (const [index, knot] of path.knots.entries()) {
      let reads = 0, distances = 0
      Object.defineProperty(knots, index, { get() {
        assert.equal(++reads, 1)
        return { ...knot, get distance() { assert.equal(++distances, 1); return knot.distance } }
      } })
    }
    assert.deepEqual(sample({ knots }), sample(path))
  }
})

test('path frames reject invalid array lengths before reading points or knots', () => {
  const points = [[0, 0, 0], [1, 0, 0]]
  const path = buildPathFrames(points)
  for (const length of [-1, 1.5, '2', 2 ** 32, Infinity]) {
    const wrap = items => new Proxy([...items], {
      get(target, key) {
        if (key === 'length') return length
        assert.fail('read an entry with an invalid count')
      }
    })
    assert.throws(() => buildPathFrames(wrap(points)), /nonempty path/)
    assert.throws(() => samplePathAt({ knots: wrap(path.knots) }, 0), /prepared path/)
  }
})

test('path frames reject buffer views as knot records', () => {
  const view = runInNewContext('new DataView(new ArrayBuffer(1))')
  Object.assign(view, buildPathFrames([[0, 0, 0]]).knots[0])
  assert.throws(() => samplePathAt({ knots: [view] }, 0), /path knot object/)
})

test('path-frame.js interpolates own vectors without caller iteration or map overrides', () => {
  const path = buildPathFrames([[0, 0, 0], [2, 0, 0]])
  const position = [...path.knots[0].position]
  position.map = () => { throw new Error('caller map') }
  const knots = [{ ...path.knots[0], position }, path.knots[1]]
  assert.deepEqual(samplePathAt({ knots }, 0.5), samplePathAt(path, 0.5))
  delete position[1]
  Object.setPrototypeOf(position, { 1: 0 })
  assert.throws(() => samplePathAt({ knots }, 0), TypeError)
})

test('scatter-stream.js owns skip and wrap state for each live sample', () => {
  const source = { xyz0: new Float32Array([2, 0, 0, 1]) }
  const options = { source, space: 'world', owner: 'stream', boundary: 'wrap' }
  const prior = Object.getOwnPropertyDescriptors(Object.prototype)
  const tile = [0, 0, 0]
  try {
    Object.defineProperty(Object.prototype, 'tile', { value: tile, configurable: true, writable: true })
    scatterStream(options)
    assert.deepEqual(tile, [0, 0, 0])
    Object.defineProperty(Object.prototype, 'skip', { value: 'dead', configurable: true, writable: true })
    assert.equal(scatterStream(options).instances.length, 1)
  } finally {
    for (const key of ['tile', 'skip']) {
      if (Object.hasOwn(prior, key)) Object.defineProperty(Object.prototype, key, prior[key])
      else delete Object.prototype[key]
    }
  }
})

test('path-frame.js rejects detached/OOB/spoofed-length TypedArray points and guards samplePathKnot/samplePathAt', () => {
  const origin = [0, 0, 0]
  const badPoints = [
    detachTypedArray(Float32Array, [1, 0, 0], 3),
    makeShrunkRabTypedArray(Float32Array, [1, 0, 0], 3),
    makeForeignDetached('Float32Array', [1, 0, 0], 3),
    makeForeignShrunkRab('Float32Array', [1, 0, 0], 3),
    withSpoofedLength(new Float32Array([1, 0, 0, 9]), 3),
    withSpoofedLength(new Float32Array([1, 0]), 3),
  ]
  for (const bad of badPoints) {
    assert.throws(() => buildPathFrames([origin, bad]), TypeError)
    assert.throws(() => buildGeometryPathFrames([origin, bad]), TypeError)
    assert.throws(() => clipPathSegmentNear(origin, bad, 1), TypeError)
  }

  // Valid cross-realm, SharedArrayBuffer, and throwing-length TypedArray points work.
  const foreignPt = runInNewContext('new Float32Array([1, 0, 0])')
  const sabPt = withThrowingLength(new Float32Array(new SharedArrayBuffer(12)))
  sabPt.set([2, 0, 0])
  const validPath = buildPathFrames([origin, foreignPt, sabPt])
  assert.equal(validPath.length, 2)
  assert.deepEqual([...samplePathKnot(validPath, 1).tangent], [1, 0, 0])

  // samplePathKnot / samplePathAt guard malformed/inherited paths and out-of-bounds indices.
  const inheritedPath = Object.create(validPath)
  for (const badPath of [null, undefined, [], {}, { knots: [] }, inheritedPath, { knots: validPath.knots, closed: 'yes' }]) {
    assert.throws(() => samplePathKnot(badPath, 0), TypeError)
    assert.throws(() => samplePathAt(badPath, 0.5), TypeError)
  }
  assert.throws(() => samplePathKnot({ knots: validPath.knots, twist: Number.NaN }, 0), RangeError)
  assert.throws(() => samplePathAt({ knots: validPath.knots, correction: Number.POSITIVE_INFINITY }, 0.5), RangeError)
  for (const badIdx of [-1, 3, 1.5, Number.NaN, '0', Symbol('i')]) {
    assert.throws(() => samplePathKnot(validPath, badIdx), RangeError)
  }

  const sparseKnots = new Array(2)
  const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0')
  const prev1 = Object.getOwnPropertyDescriptor(Array.prototype, '1')
  try {
    Object.defineProperty(Array.prototype, '0', { value: validPath.knots[0], writable: true, configurable: true })
    Object.defineProperty(Array.prototype, '1', { value: validPath.knots[1], writable: true, configurable: true })
    assert.throws(() => samplePathKnot({ knots: sparseKnots, closed: false, twist: 0, correction: 0 }, 0), RangeError)
    assert.throws(() => samplePathAt({ knots: sparseKnots, closed: false, twist: 0, correction: 0 }, 0.5), TypeError)
  } finally {
    if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
    else delete Array.prototype[0]
    if (prev1) Object.defineProperty(Array.prototype, '1', prev1)
    else delete Array.prototype[1]
  }
})

test('scatter-stream.js rejects detached/OOB/spoofed buffers and snapshots emitterMatrix once', () => {
  const base = { space: 'world', owner: 'stream', boundary: 'open' }
  const goodSource = {
    xyz0: new Float32Array([0, 0, 0, 2]),
    vel0: new Float32Array([1, 0, 0, 0]),
    birthOrdinal: new Uint32Array([1]),
    mask: new Uint8Array([1]),
  }

  // Detached and shrunk-RAB empty/spoofed position buffers must fail with TypeError (not succeed with 0 slots!).
  for (const badPos of [
    detachTypedArray(Float32Array, [0, 0, 0, 1]),
    detachTypedArray(Float32Array, [0, 0, 0, 1], 4),
    makeShrunkRabTypedArray(Float32Array, [0, 0, 0, 1]),
    makeShrunkRabTypedArray(Float32Array, [0, 0, 0, 1], 4),
    makeForeignDetached('Float32Array', [0, 0, 0, 1]),
    makeForeignShrunkRab('Float32Array', [0, 0, 0, 1]),
    withSpoofedLength(new Float32Array(3), 4),
  ]) {
    assert.throws(() => scatterStream({ ...base, source: { xyz0: badPos } }), TypeError)
  }

  // Detached / shrunk-RAB / spoofed companion stream buffers must fail with TypeError.
  for (const [field, badView] of [
    ['vel0', detachTypedArray(Float32Array, [1, 0, 0, 0], 4)],
    ['vel0', makeShrunkRabTypedArray(Float32Array, [1, 0, 0, 0], 4)],
    ['vel0', withSpoofedLength(new Float32Array(3), 4)],
    ['birthOrdinal', detachTypedArray(Uint32Array, [1], 1)],
    ['mask', makeShrunkRabTypedArray(Uint8Array, [1], 1)],
  ]) {
    assert.throws(() => scatterStream({ ...base, source: { ...goodSource, [field]: badView } }), TypeError)
  }
  // Empty stream with detached companion velocity must still fail (count=0, length=0 trap!).
  assert.throws(
    () => scatterStream({
      ...base,
      source: { xyz0: new Float32Array(0), vel0: detachTypedArray(Float32Array, [1, 2, 3, 4]) },
    }),
    TypeError
  )
  assert.throws(
    () => scatterStream({
      ...base,
      source: { xyz0: new Float32Array(0), vel0: makeShrunkRabTypedArray(Float32Array, [1, 2, 3, 4]) },
    }),
    TypeError
  )

  // Detached / shrunk-RAB / spoofed vector options and emitterMatrix must fail with TypeError.
  for (const badVec of [
    detachTypedArray(Float32Array, [1, 1, 1], 3),
    makeShrunkRabTypedArray(Float32Array, [1, 1, 1], 3),
    withSpoofedLength(new Float32Array([1, 1, 1, 9]), 3),
  ]) {
    assert.throws(() => scatterStream({ ...base, source: goodSource, scale: badVec }), TypeError)
    assert.throws(() => scatterStream({ ...base, source: goodSource, extent: badVec }), TypeError)
    assert.throws(() => scatterStream({ ...base, source: goodSource, pivot: badVec }), TypeError)
  }
  for (const badMat of [
    detachTypedArray(Float32Array, Array.from(mat4.create()), 16),
    makeShrunkRabTypedArray(Float32Array, Array.from(mat4.create()), 16),
    withSpoofedLength(new Float32Array(15), 16),
  ]) {
    assert.throws(() => scatterStream({ ...base, source: goodSource, emitterMatrix: badMat }), TypeError)
  }

  // emitterMatrix Array is read once (no double-read, no Symbol.iterator hijack).
  const reads = new Array(16).fill(0)
  const rawMat = Array.from(mat4.create())
  rawMat[12] = 5
  const flappyMat = new Array(16)
  for (let i = 0; i < 16; i++) {
    const val = rawMat[i]
    Object.defineProperty(flappyMat, i, {
      enumerable: true,
      configurable: true,
      get() {
        reads[i]++
        return reads[i] === 1 ? val : Number.NaN
      },
    })
  }
  Object.defineProperty(flappyMat, Symbol.iterator, {
    value() {
      throw new Error('emitterMatrix Symbol.iterator must not be invoked')
    },
    configurable: true,
  })
  const twoSlots = {
    xyz0: new Float32Array([0, 0, 0, 2, 1, 0, 0, 2]),
    vel0: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0]),
  }
  const streamed = scatterStream({
    space: 'object',
    owner: 'emitter',
    boundary: 'open',
    source: twoSlots,
    emitterMatrix: flappyMat,
  })
  assert.equal(streamed.instances.length, 2)
  assert.deepEqual(reads, new Array(16).fill(1))
  assert.deepEqual([...streamed.instances[0].position], [5, 0, 0])
  assert.deepEqual([...streamed.instances[1].position], [6, 0, 0])

  // Valid SharedArrayBuffer + throwing own length getter buffers work.
  const sabXyz = withThrowingLength(new Float32Array(new SharedArrayBuffer(16)))
  sabXyz.set([0, 0, 0, 2])
  const sabScale = withThrowingLength(new Float32Array(new SharedArrayBuffer(12)))
  sabScale.set([1, 1, 1])
  const sabRes = scatterStream({ ...base, source: { xyz0: sabXyz }, scale: sabScale })
  assert.equal(sabRes.instances.length, 1)
})

test('scatter-weighted.js rejects detached/OOB/spoofed field & vector buffers and detects detached cache buffers', () => {
  const validSource = { width: 2, height: 1, channels: 1, data: new Float32Array([0, 1]) }
  const badFieldViews = [
    detachTypedArray(Float32Array, [0, 1], 2),
    makeShrunkRabTypedArray(Float32Array, [0, 1], 2),
    makeForeignDetached('Float32Array', [0, 1], 2),
    makeForeignShrunkRab('Uint8Array', [0, 255], 2),
    withSpoofedLength(new Float32Array([1]), 2),
    withSpoofedLength(new Uint8Array([1, 2, 3]), 2),
  ]
  for (const data of badFieldViews) {
    assert.throws(() => scatterWeighted({ source: { width: 2, height: 1, channels: 1, data } }), TypeError)
    assert.throws(
      () => scatterWeighted({ source: validSource, albedo: { width: 2, height: 1, channels: 1, data } }),
      TypeError
    )
  }

  // Vector controls reject detached/OOB/spoofed TypedArrays and mutating sparse arrays.
  for (const badVec of [
    detachTypedArray(Float32Array, [1, 1, 1], 3),
    makeShrunkRabTypedArray(Float32Array, [1, 1, 1], 3),
    withSpoofedLength(new Float32Array([1, 1, 1, 9]), 3),
  ]) {
    for (const key of ['extent', 'offset', 'scale', 'rotation']) {
      assert.throws(() => scatterWeighted({ source: validSource, [key]: badVec }), TypeError)
    }
  }
  const mutatingVec = [1, 2, 3]
  Object.defineProperty(mutatingVec, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete mutatingVec[1]
      return 1
    },
  })
  assert.throws(() => scatterWeighted({ source: validSource, extent: mutatingVec }), TypeError)

  // Cached revision must reject if source.data buffer is detached before reuse.
  const scatter = createWeightedScatter({ maxRebuilds: 1 })
  const mutable = { width: 2, height: 1, channels: 1, data: new Float32Array([0, 1]) }
  assert.equal(scatter({ source: mutable, revision: 1 })[0].cell, 1)
  mutable.data.buffer.transfer()
  Object.defineProperty(mutable.data, 'length', { value: 2, configurable: true })
  assert.throws(() => scatter({ source: mutable, revision: 1 }), TypeError)

  // Valid SharedArrayBuffer + throwing own length getter views work.
  const sabData = withThrowingLength(new Float32Array(new SharedArrayBuffer(8)))
  sabData.set([0, 1])
  const sabExtent = withThrowingLength(new Float32Array(new SharedArrayBuffer(12)))
  sabExtent.set([2, 2, 1])
  const rows = scatterWeighted({
    source: { width: 2, height: 1, channels: 1, data: sabData },
    extent: sabExtent,
  })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].cell, 1)
})

function withInheritedArraySetter(fn, slot = 0) {
  const length = Array.prototype.length
  const original = Object.getOwnPropertyDescriptor(Array.prototype, slot)
  try {
    Object.defineProperty(Array.prototype, slot, {
      configurable: true,
      set() { throw new Error('inherited slot') },
    })
    return fn()
  } finally {
    if (original) Object.defineProperty(Array.prototype, slot, original)
    else delete Array.prototype[slot]
    Array.prototype.length = length
  }
}

test('trail samples and point snapshots occupy own slots', () => {
  const store = new Map()
  const points = withInheritedArraySetter(() => {
    stepTrail(store, 'line', [1, 2, 3])
    stepTrail(store, 'line', [4, 5, 6], { maxSamples: 4 })
    return readTrailPoints(store, 'line')
  })
  assert.deepEqual(points.map(point => point.position), [[1, 2, 3], [4, 5, 6]])
})

test('echo snapshots bindings and restores the original pose under inherited setters', () => {
  const target = { _position: [41, 0, 0] }
  const descriptor = { type: 'SceneSignal', op: 'time', args: [] }
  const bindings = [{ target, channel: 'position', kind: 'transform', index: 0, descriptor }]
  const records = withInheritedArraySetter(() =>
    expandEcho({ bindings, copies: 2, phase: 0.5, step: 0.25 }, () => target._position))
  assert.deepEqual(records.map(record => record.values[0]), [0.25, 0.5])
  assert.equal(target._position[0], 41)
})

test('lighting counts keep the original ancestry and scope sizes under inherited setters', () => {
  const nodes = [{ type: 'replicate', copies: 3 }, { type: 'mesh', parent: 0, material: 'a' }]
  const ir = { nodes, materials: { a: { emission: 1 } } }
  assert.equal(withInheritedArraySetter(() => countGlowing(ir, () => true)), 3)
})

test('camera traversal owns its stack entries under inherited setters', () => {
  const camera = { type: 'Call', name: 'camera' }
  const scene = { args: [{ type: 'Call', name: 'group', args: [camera] }] }
  const first = withInheritedArraySetter(() => sceneCameras(scene).next())
  assert.equal(first.value, camera)
})

test('field mapping owns each sampled instance under inherited setters', () => {
  const grid = { width: 1, height: 1, channels: 1, data: new Float32Array([0.5]) }
  const instances = [{ ordinal: 7, uv: [0.5, 0.5], position: [1, 2, 3] }]
  const rows = withInheritedArraySetter(() =>
    mapFieldToInstances(instances, grid, { baseColor: ['r', 'g', 'b'] }))
  assert.equal(rows[0].ordinal, 7)
  assert.deepEqual(rows[0].baseColor, new Float32Array([0.5, 0.5, 0.5]))
})

test('particle stream owns its live instance under inherited setters', () => {
  const source = { xyz0: new Float32Array(5 * 4).fill(1) }
  const result = withInheritedArraySetter(() =>
    scatterStream({ space: 'world', owner: 'stream', boundary: 'open', source }), 4)
  assert.deepEqual(result.instances[4].indexPath, [4])
  assert.equal(result.aliveMask[4], 1)
})
