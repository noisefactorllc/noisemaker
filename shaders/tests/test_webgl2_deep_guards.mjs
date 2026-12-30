import assert from 'node:assert/strict'
import test from 'node:test'

import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'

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

function createStubGL() {
  const calls = []
  const cache = new Map()
  let nextConst = 1
  const gl = new Proxy({}, {
    get(_target, prop) {
      if (cache.has(prop)) return cache.get(prop)
      let value
      if (prop === 'NO_ERROR') value = 0
      else if (prop === 'getShaderParameter') value = () => true
      else if (prop === 'getProgramParameter') value = (_p, pname) => (pname === cache.get('LINK_STATUS') ? true : 0)
      else if (prop === 'getAttribLocation' || prop === 'getUniformLocation') value = () => 1
      else if (prop === 'checkFramebufferStatus') value = () => gl.FRAMEBUFFER_COMPLETE
      else if (prop === 'getError') value = () => 0
      else if (prop === 'createProgram' || prop === 'createShader' || prop === 'createBuffer' ||
        prop === 'createVertexArray' || prop === 'createTexture' || prop === 'createFramebuffer' ||
        prop === 'createRenderbuffer') value = () => ({})
      else if (prop === 'canvas') value = null
      else if (prop === 'drawingBufferWidth' || prop === 'drawingBufferHeight') value = 8
      else if (typeof prop === 'string' && /^[A-Z][A-Z0-9_]*$/.test(prop)) value = nextConst++
      else value = (...args) => { calls.push([prop, ...args]) }
      cache.set(prop, value)
      return value
    }
  })
  void gl.LINK_STATUS
  return { gl, calls }
}

test('webgl2: _setUniform guards Proxy-over-TypedArray, detached Float32Array, and sparse Array vectors under Array.prototype pollution', () => {
  const { gl } = createStubGL()
  const backend = new WebGL2Backend(gl, null)
  let captured = null
  const mockGl = {
    FLOAT_VEC3: 1,
    INT_VEC2: 2,
    uniform3fv: (_loc, vals) => { captured = Array.from(vals) },
    uniform2iv: (_loc, vals) => { captured = Array.from(vals) }
  }

  // Proxy over Float32Array must not throw uncaught TypeError
  const proxied = new Proxy(new Float32Array([1, 2, 3]), {})
  assert.doesNotThrow(() => backend._setUniform(mockGl, { type: mockGl.FLOAT_VEC3, location: 1 }, proxied, true))
  assert.ok(captured.every(Number.isNaN))

  // Detached Float32Array falls back safely instead of reading OOB
  const ab = new ArrayBuffer(12)
  const detached = new Float32Array(ab)
  detached.set([1, 2, 3])
  ab.transfer()
  assert.doesNotThrow(() => backend._setUniform(mockGl, { type: mockGl.FLOAT_VEC3, location: 1 }, detached, true))
  assert.ok(captured.every(Number.isNaN))

  // Sparse array must not read Array.prototype[1]
  const sparse = new Array(3)
  sparse[0] = 4
  sparse[2] = 6
  withPrototypePollution(Array.prototype, { 1: 99 }, () => {
    backend._setUniform(mockGl, { type: mockGl.FLOAT_VEC3, location: 1 }, sparse, true)
  })
  assert.deepEqual(captured, [4, 0, 6])

  const sparseInt = new Array(2)
  sparseInt[0] = 7
  withPrototypePollution(Array.prototype, { 1: 88 }, () => {
    backend._setUniform(mockGl, { type: mockGl.INT_VEC2, location: 1 }, sparseInt, true)
  })
  assert.deepEqual(captured, [7, 0])
})

test('webgl2: createTexture/createTexture3D/createCubeTexture reject Array specs and snapshot getter properties once', () => {
  const { gl } = createStubGL()
  const backend = new WebGL2Backend(gl, null)

  assert.throws(() => backend.createTexture('t_arr', []), TypeError)
  assert.throws(() => backend.createTexture3D('t3_arr', []), TypeError)
  assert.throws(() => backend.createCubeTexture('tc_arr', []), TypeError)
  assert.throws(() => backend.createCubeTexture('tc_null', null), TypeError)

  let widthReads = 0
  let heightReads = 0
  let formatReads = 0
  let usageReads = 0
  const spec = {
    get width() { widthReads++; return widthReads === 1 ? 16 : 999 },
    get height() { heightReads++; return heightReads === 1 ? 16 : 999 },
    get format() { formatReads++; return formatReads === 1 ? 'rgba16f' : 'rgba8' },
    get usage() { usageReads++; return usageReads === 1 ? ['render'] : [] }
  }
  backend.createTexture('t_single', spec)
  assert.equal(widthReads, 1)
  assert.equal(heightReads, 1)
  assert.equal(formatReads, 1)
  assert.equal(usageReads, 1)
  assert.equal(backend.textures.get('t_single').width, 16)
  assert.equal(backend.textures.get('t_single').format, 'rgba16f')
})

test('webgl2: buildProgram rejects Array spec, ignores Object.prototype source/defines/vertex, and reads defines/vertex once', async () => {
  const { gl } = createStubGL()
  const backend = new WebGL2Backend(gl, null)

  const prevSource = Object.getOwnPropertyDescriptor(Object.prototype, 'source')
  const prevDefines = Object.getOwnPropertyDescriptor(Object.prototype, 'defines')
  Object.defineProperty(Object.prototype, 'source', { value: 'void main() {}', configurable: true, writable: true })
  Object.defineProperty(Object.prototype, 'defines', { value: { LEAKED: 1 }, configurable: true, writable: true })
  try {
    await assert.rejects(() => backend.buildProgram('p_arr', []), (e) => e?.code === 'ERR_SHADER_MISSING')
    await assert.rejects(() => backend.buildProgram('p_empty', {}), (e) => e?.code === 'ERR_SHADER_MISSING')
  } finally {
    if (prevSource) Object.defineProperty(Object.prototype, 'source', prevSource)
    else delete Object.prototype.source
    if (prevDefines) Object.defineProperty(Object.prototype, 'defines', prevDefines)
    else delete Object.prototype.defines
  }

  let definesReads = 0
  let vertexReads = 0
  const spec = {
    source: 'void main() {}',
    get defines() {
      definesReads++
      return definesReads === 1 ? { A: 1 } : { B: 2 }
    },
    get vertex() {
      vertexReads++
      return vertexReads === 1 ? 'void main() {}' : null
    }
  }
  await backend.buildProgram('p_once', spec)
  assert.equal(definesReads, 1)
  assert.equal(vertexReads, 1)
})

test('webgl2: executePass reads instanceCount once and guards sparse blend arrays under Array.prototype pollution', async () => {
  const { gl, calls } = createStubGL()
  const backend = new WebGL2Backend(gl, null)
  await backend.compileProgram('prog0', { source: 'void main() {}' })

  let countReads = 0
  const pass = {
    id: 'p_inst',
    program: 'prog0',
    drawMode: 'triangles',
    count: 3,
    outputs: { color: 'screen' },
    get instanceCount() {
      countReads++
      return countReads === 1 ? 4 : 0
    }
  }
  backend.executePass(pass, { globalUniforms: {}, surfaces: {} })
  assert.equal(countReads, 1)
  const instCall = calls.find(([name]) => name === 'drawArraysInstanced')
  assert.ok(instCall)
  assert.equal(instCall[4], 4)

  // Sparse blend array must not pick up Array.prototype[1]
  calls.length = 0
  const sparseBlend = new Array(2)
  sparseBlend[0] = 'SRC_ALPHA'
  withPrototypePollution(Array.prototype, { 1: 'ZERO' }, () => {
    backend.executePass({
      id: 'p_blend',
      program: 'prog0',
      outputs: { color: 'screen' },
      blend: sparseBlend
    }, { globalUniforms: {}, surfaces: {} })
  })
  const blendCall = calls.find(([name]) => name === 'blendFunc')
  assert.ok(blendCall)
  assert.equal(blendCall[2], gl.ONE)
})

test('webgl2: _programCacheKey, packUniformsWithLayout, and normalizePackedUniformLayout survive Array.prototype pollution and Object.prototype leaks', () => {
  const { gl } = createStubGL()
  const backend = new WebGL2Backend(gl, null)

  // _programCacheKey must ignore Object.prototype.type/layout and survive Array.prototype.map/filter/join
  const key = withPrototypePollution(Object.prototype, {
    type: 'byte',
    layout: [{ name: 'leaked', offset: 0, size: 4 }]
  }, () => withPrototypePollution(Array.prototype, {
    0: { set() { throw new Error('setter 0') }, get() { return undefined } },
    push: { value() { throw new Error('push polluted') } },
    map: { value() { throw new Error('map polluted') } },
    filter: { value() { throw new Error('filter polluted') } }
  }, () => backend._programCacheKey('vs', 'fs', true, [{ name: 'u', slot: 0, components: 'x' }])))
  assert.equal(typeof key, 'string')
  assert.ok(key.includes('u:0:x'))

  // packUniformsWithLayout must survive shadowed TypedArray.length getter and Array.prototype.push
  const vec = new Float32Array([1.5, 2.5, 3.5])
  Object.defineProperty(vec, 'length', { get() { throw new Error('shadowed length') } })
  const bytes = withPrototypePollution(Array.prototype, {
    0: { set() { throw new Error('setter 0') }, get() { return undefined } },
    push: { value() { throw new Error('push polluted') } }
  }, () => backend.packUniformsWithLayout({ v: vec }, [{ name: 'v', slot: 0, components: 'xyz' }]))
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  assert.equal(dv.getFloat32(0, true), 1.5)
  assert.equal(dv.getFloat32(4, true), 2.5)
  assert.equal(dv.getFloat32(8, true), 3.5)
})

test('webgl2: generateMipmaps, createMRTFBO, normalizePackedUniformLayout, and packUniformsWithLayout bound Infinity/NaN Proxy arrays and avoid Symbol.iterator', () => {
  const { gl } = createStubGL()
  const backend = new WebGL2Backend(gl, null)

  const ids = new Array(1)
  Object.defineProperty(ids, Symbol.iterator, {
    value() { throw new Error('Symbol.iterator should not be invoked') }
  })
  assert.doesNotThrow(() => backend.generateMipmaps(ids))

  const makeHostileArray = (badLen) => new Proxy([], {
    get(target, key, receiver) {
      if (key === 'length') return badLen
      return Reflect.get(target, key, receiver)
    }
  })

  assert.doesNotThrow(() => backend.generateMipmaps(makeHostileArray(Infinity)))
  assert.doesNotThrow(() => backend.createMRTFBO('mrt_inf', makeHostileArray(Infinity)))
  assert.deepEqual(backend.normalizePackedUniformLayout(makeHostileArray(Infinity)), [])
  assert.deepEqual(backend.normalizePackedUniformLayout(makeHostileArray(NaN)), [])
  assert.equal(backend.packUniformsWithLayout({}, makeHostileArray(Infinity)).byteLength, 16)
})

test('WebGL2 link polling collects each shader without inherited array methods', async () => {
  const backend = Object.create(WebGL2Backend.prototype)
  const program = {}
  let linked
  backend.gl = {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    linkProgram(handle) { linked = handle },
  }
  backend._parallelCompile = { COMPLETION_STATUS_KHR: 1 }
  backend._linkBatches = new Set()
  backend.assertDeviceAlive = () => {}
  backend._checkShader = () => {}
  const batch = backend.beginBuild()
  const fail = () => { throw new Error('inherited link operation') }
  batch.jobs.flatMap = batch.jobs[Symbol.iterator] = fail
  await backend._linkPrograms(batch, { program, vertShader: {}, fragShader: {} })
  assert.equal(linked, program)
  assert.equal(backend._linkBatches.size, 0)
})

test('WebGL2 define injection reads entries without an inherited array iterator', () => {
  const backend = Object.create(WebGL2Backend.prototype)
  const original = Array.prototype[Symbol.iterator]
  let output
  try {
    Array.prototype[Symbol.iterator] = () => { throw new Error('inherited define iterator') }
    output = backend.injectDefines('void main() {}', { COUNT: 2 })
  } finally {
    Array.prototype[Symbol.iterator] = original
  }
  assert.match(output, /#define COUNT 2/)
})
