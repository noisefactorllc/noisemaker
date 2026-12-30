import assert from 'node:assert/strict'
import test from 'node:test'

import { marcherBodyGLSL, marcherBodyWGSL } from '../src/rendering/marcher-fragments.js'
import { buildDeformVertexShader, deformProgram, deformVertex, deformVertexStage } from '../src/rendering/deform-shaders.js'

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

test('marcher-fragments: rejects Infinity/NaN/negative/oversized Proxy lengths and survives Array.prototype push/join/setter pollution', () => {
  const makeHostileArray = (badLen) => new Proxy([], {
    get(target, key, receiver) {
      if (key === 'length') return badLen
      return Reflect.get(target, key, receiver)
    }
  })

  for (const body of [marcherBodyGLSL, marcherBodyWGSL]) {
    assert.throws(() => body(makeHostileArray(Infinity)), TypeError)
    assert.throws(() => body(makeHostileArray(NaN)), TypeError)
    assert.throws(() => body(makeHostileArray(-1)), TypeError)
    assert.throws(() => body(makeHostileArray(0x100000000)), TypeError)
    assert.throws(() => body([Symbol('bad')]), /Unknown marcher fragment: Symbol\(bad\)/)
  }

  const expected = marcherBodyGLSL(['atlasIndex', 'sampleVoxel'])
  const actual = withPrototypePollution(Array.prototype, {
    0: { set() { throw new Error('setter 0') }, get() { return undefined } },
    push: { value() { throw new Error('push polluted') } },
    join: { value() { throw new Error('join polluted') } }
  }, () => marcherBodyGLSL(['atlasIndex', 'sampleVoxel']))
  assert.equal(actual, expected)
})

test('deform-shaders: deformVertex guards Proxy-over-TypedArray, detached/shrunk views, throwing length getter, and mid-read slot deletion', () => {
  // Proxy over Float32Array throws RangeError (not uncaught TypeError) for position, and falls back to Y for normal
  const proxied = new Proxy(new Float32Array([1, 0, 0]), {})
  assert.throws(() => deformVertex('twist', proxied, [0, 1, 0]), RangeError)
  assert.deepEqual(Array.from(deformVertex('twist', [0, 0, 0], proxied, { strength: 0 }).normal), [0, 1, 0])

  // Valid Float32Array with throwing shadowed .length getter still succeeds
  const shadowedPos = new Float32Array([0, 1, 0])
  Object.defineProperty(shadowedPos, 'length', { get() { throw new Error('shadowed length') } })
  assert.deepEqual(Array.from(deformVertex('twist', shadowedPos, [0, 1, 0], { strength: 0 }).position), [0, 1, 0])

  // Detached Float32Array with spoofed length: 3 rejected
  const ab = new ArrayBuffer(12)
  const detached = new Float32Array(ab)
  detached.set([1, 2, 3])
  ab.transfer()
  Object.defineProperty(detached, 'length', { value: 3, configurable: true })
  assert.throws(() => deformVertex('twist', detached, [0, 1, 0]), RangeError)

  // Resizable ArrayBuffer shrunk below 3 elements with spoofed length: 3 rejected
  const rab = new ArrayBuffer(12, { maxByteLength: 16 })
  const shrunk = new Float32Array(rab)
  shrunk.set([1, 2, 3])
  rab.resize(4)
  Object.defineProperty(shrunk, 'length', { value: 3, configurable: true })
  assert.throws(() => deformVertex('twist', shrunk, [0, 1, 0]), RangeError)

  // Mid-read deletion of slot 1 in position must reject instead of reading Array.prototype[1]
  const mutPos = [1, 2, 3]
  Object.defineProperty(mutPos, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete mutPos[1]
      return 1
    }
  })
  withPrototypePollution(Array.prototype, { 1: 9 }, () => {
    assert.throws(() => deformVertex('twist', mutPos, [0, 1, 0]), RangeError)
  })
})

test('deform-shaders: deformProgram and deformVertexStage reject Object.prototype mode/seed, Array deform, and avoid unnecessary seed reads', () => {
  withPrototypePollution(Object.prototype, { mode: 'noise', seed: 99 }, () => {
    assert.equal(deformProgram('mesh', {}), 'mesh')
    assert.equal(deformProgram('mesh', []), 'mesh')
    assert.throws(() => deformVertexStage('glsl', {}, false), RangeError)
    assert.throws(() => deformVertexStage('glsl', [], false), RangeError)
    assert.throws(() => deformVertexStage('glsl', null, false), RangeError)
  })

  // deformVertexStage must not read seed for non-noise modes
  const waveDeform = {
    mode: 'wave',
    get seed() { throw new Error('unexpected seed read for wave') }
  }
  const stage = deformVertexStage('glsl', waveDeform, false)
  assert.equal(typeof stage.vertex, 'string')
})

test('deform-shaders: deformVertex and buildDeformVertexShader survive Array.prototype map/every/push/includes/join pollution', () => {
  const heightMap = (u, v) => u + 2 * v
  const expectedVertex = deformVertex('heightMap', [0.25, 0.5, -0.25], [0, 1, 0], { strength: 0.4, frequency: 2, heightMap })
  const expectedTwist = deformVertex('twist', [0.25, 0.5, -0.25], [0, 1, 0], { strength: 0.4 })
  const expectedGlsl = buildDeformVertexShader('glsl', 'heightMap')
  const expectedWgsl = buildDeformVertexShader('wgsl', 'wave', { instanced: true })

  const actual = withPrototypePollution(Array.prototype, {
    0: { set() { throw new Error('setter 0') }, get() { return undefined } },
    map: { value() { throw new Error('map polluted') } },
    every: { value() { throw new Error('every polluted') } },
    push: { value() { throw new Error('push polluted') } },
    includes: { value() { throw new Error('includes polluted') } },
    join: { value() { throw new Error('join polluted') } }
  }, () => ({
    vertex: deformVertex('heightMap', [0.25, 0.5, -0.25], [0, 1, 0], { strength: 0.4, frequency: 2, heightMap }),
    twist: deformVertex('twist', [0.25, 0.5, -0.25], [0, 1, 0], { strength: 0.4 }),
    glsl: buildDeformVertexShader('glsl', 'heightMap'),
    wgsl: buildDeformVertexShader('wgsl', 'wave', { instanced: true })
  }))

  assert.deepEqual(actual.vertex.position, expectedVertex.position)
  assert.deepEqual(actual.vertex.normal, expectedVertex.normal)
  assert.deepEqual(actual.twist.position, expectedTwist.position)
  assert.deepEqual(actual.twist.normal, expectedTwist.normal)
  assert.equal(actual.glsl, expectedGlsl)
  assert.equal(actual.wgsl, expectedWgsl)
})
