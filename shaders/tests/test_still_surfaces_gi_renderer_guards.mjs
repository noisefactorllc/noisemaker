import assert from 'node:assert/strict'
import test from 'node:test'

import { GiRenderer } from '../src/rendering/gi-renderer.js'
import { KeptMeans, programReads, StillSurfaces } from '../src/rendering/still-surfaces.js'

function detachTypedArray(Ctor, values, spoofLength) {
  const view = new Ctor(values)
  view.buffer.transfer()
  if (spoofLength !== undefined) {
    Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
  }
  return view
}

function makeShrunkRabTypedArray(Ctor, values, spoofLength) {
  const bpe = Ctor.BYTES_PER_ELEMENT
  const rab = new ArrayBuffer(bpe + values.length * bpe, { maxByteLength: bpe + values.length * bpe })
  const view = new Ctor(rab, bpe, values.length)
  view.set(values)
  rab.resize(0)
  if (spoofLength !== undefined) {
    Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
  }
  return view
}

test('still-surfaces.js bounds WGSL layout loops, guards cyclic/detached putPlain vectors, and reads _makers fields once', () => {
  const wgsl = 'struct U { a: f32, }\n@group(0) @binding(0) var<uniform> u: U;'
  const growingEntries = [null]
  Object.defineProperty(growingEntries, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (growingEntries.length < 2) growingEntries.push({ name: 'extra' })
      return { name: 'a' }
    }
  })
  const names = programReads({ wgsl, uniformLayout: growingEntries })
  assert.deepEqual([...names], ['a'])

  let typeReads = 0
  let layoutReads = 0
  const byteLayout = {
    get type() {
      typeReads += 1
      return 'byte'
    },
    get layout() {
      layoutReads += 1
      return [{ name: 'a' }]
    }
  }
  assert.deepEqual([...programReads({ wgsl, uniformLayout: byteLayout })], ['a'])
  assert.equal(typeReads, 1)
  assert.equal(layoutReads, 1)

  const makePipeline = (uniformValue, extra = {}) => {
    const pass = {
      id: 'p0',
      program: 'prog0',
      inputs: extra.inputs ?? {},
      outputs: { color: 'global_o1' },
      uniforms: { u_val: uniformValue }
    }
    return {
      width: 64,
      height: 64,
      frameIndex: 1,
      globalUniforms: { resolution: [64, 64], fullResolution: [64, 64], tileOffset: [0, 0], renderScale: 1 },
      graph: {
        programs: { prog0: { glsl: 'uniform float u_val;' } },
        passes: [pass],
        textures: extra.textures
      },
      sceneStartIndex: () => 1
    }
  }

  // Cyclic uniform array must not stack-overflow.
  const cycle = [1]
  cycle.push(cycle)
  assert.equal(new StillSurfaces(makePipeline(cycle)).version('o1'), 0)

  // Detached / shrunk-RAB / BigInt TypedArrays are rejected without throwing.
  assert.equal(new StillSurfaces(makePipeline(detachTypedArray(Float32Array, [1, 2], 2))).version('o1'), 0)
  assert.equal(new StillSurfaces(makePipeline(makeShrunkRabTypedArray(Float32Array, [1, 2], 2))).version('o1'), 0)
  assert.equal(new StillSurfaces(makePipeline(new BigInt64Array([1n, 2n]))).version('o1'), 0)

  // Valid SharedArrayBuffer TypedArray with throwing .length getter succeeds.
  const sab = new Float32Array(new SharedArrayBuffer(8))
  sab.set([3, 4])
  Object.defineProperty(sab, 'length', {
    get() {
      throw new Error('length getter must not run on TypedArray')
    },
    configurable: true
  })
  assert.ok(new StillSurfaces(makePipeline(sab)).version('o1') > 0)

  // Shared non-cyclic sub-array DAG must remain valid (not misclassified as cyclic).
  const shared = [1, 2]
  assert.ok(new StillSurfaces(makePipeline([shared, shared])).version('o1') > 0)

  // Proxy WGSL uniformLayout array whose length flips 1 -> 0 must still read length once and see entry 0.
  let proxyLenReads = 0
  const rawLayout = [{ name: 'u_once' }]
  const proxyLayout = new Proxy(rawLayout, {
    get(target, prop, receiver) {
      if (prop === 'length') {
        proxyLenReads += 1
        return proxyLenReads === 1 ? 1 : 0
      }
      return Reflect.get(target, prop, receiver)
    }
  })
  assert.deepEqual([...programReads({ wgsl, uniformLayout: proxyLayout })], ['u_once'])
  assert.equal(proxyLenReads, 1)

  // Non-function graph.textures.get must not throw TypeError, extra pass field getter is read once,
  // and pass.program / pass.inputs are not re-read between _makers and version().
  let extraFieldReads = 0
  let programPropReads = 0
  let inputsPropReads = 0
  const inputsObj = { u_in: 'tex0' }
  const passWithGetter = {
    id: 'p0',
    get program() {
      programPropReads += 1
      return 'prog0'
    },
    get inputs() {
      inputsPropReads += 1
      return inputsObj
    },
    outputs: { color: 'global_o1' },
    uniforms: {},
    get customFlag() {
      extraFieldReads += 1
      return false
    }
  }
  const srcPass = {
    id: 'src',
    program: 'progSrc',
    inputs: {},
    outputs: { color: 'tex0' },
    uniforms: {}
  }
  const texPipeline = {
    width: 64,
    height: 64,
    frameIndex: 1,
    globalUniforms: { resolution: [64, 64], fullResolution: [64, 64], tileOffset: [0, 0], renderScale: 1 },
    graph: {
      programs: {
        prog0: { glsl: 'uniform sampler2D u_in;' },
        progSrc: { glsl: 'void main() {}' }
      },
      passes: [srcPass, passWithGetter],
      textures: { get: 42 }
    },
    sceneStartIndex: () => 2
  }
  assert.ok(new StillSurfaces(texPipeline).version('o1') > 0)
  assert.equal(extraFieldReads, 1)
  assert.equal(programPropReads, 1)
  assert.equal(inputsPropReads, 1)
})

test('KeptMeans.due validates TypedArray uvScale/uvOffset intrinsically without throwing', () => {
  const still = { version: () => 1, frame: 0 }
  const means = new KeptMeans(still)

  for (const bad of [
    detachTypedArray(Float32Array, [1, 1], 2),
    makeShrunkRabTypedArray(Float32Array, [1, 1], 2),
    new BigInt64Array([1n, 1n]),
    new DataView(new ArrayBuffer(8))
  ]) {
    for (let f = 1; f <= 4; f++) {
      still.frame = f
      assert.equal(means.due(0, 'o1', bad, [0, 0], {}), true)
    }
  }

  const sabScale = new Float32Array(new SharedArrayBuffer(8))
  sabScale.set([1, 1])
  Object.defineProperty(sabScale, 'length', {
    get() {
      throw new Error('length getter must not run on TypedArray')
    },
    configurable: true
  })
  still.frame = 10
  assert.equal(means.due(1, 'o1', sabScale, [0, 0], {}), true)
  still.frame = 11
  assert.equal(means.due(1, 'o1', sabScale, [0, 0], {}), true)
  still.frame = 12
  assert.equal(means.due(1, 'o1', sabScale, [0, 0], {}), true)
  still.frame = 13
  assert.equal(means.due(1, 'o1', sabScale, [0, 0], {}), false)
})

test('gi-renderer.js guards backend.textures.get and single-read getters in _createTarget', () => {
  let texturesReads = 0
  let getReads = 0
  const texMap = new Map()
  const trackedTextures = {
    get get() {
      getReads += 1
      return (id) => texMap.get(id)
    }
  }
  const backend = {
    get textures() {
      texturesReads += 1
      return trackedTextures
    },
    createTexture(id, spec) {
      texMap.set(id, spec)
    },
    destroyTexture(id) {
      texMap.delete(id)
    },
    uploadDataTexture() {}
  }
  const gi = new GiRenderer(backend, 'glsl', 'screen')
  gi._createTarget('t0', { width: 8, height: 8 })
  assert.equal(texturesReads, 1)
  assert.equal(getReads, 1)

  // Non-function textures.get must not throw TypeError on creation or rollback.
  const badTexBackend = {
    textures: { get: 99 },
    createTexture() {
      throw new Error('boom')
    },
    destroyTexture() {}
  }
  const giBad = new GiRenderer(badTexBackend, 'glsl', 'screen')
  assert.throws(() => giBad._createTarget('t1', {}), /boom/)

  // Reentrant release() during destroyTexture must not double-destroy guide, cube, or table textures.
  const destroyed = []
  let reentered = false
  let giReentrant
  const reentrantBackend = {
    textures: new Map(),
    createTexture(id, spec) { this.textures.set(id, spec) },
    destroyTexture(id) {
      destroyed.push(id)
      if (!reentered) {
        reentered = true
        giReentrant.release(() => {})
      }
    },
    uploadDataTexture() {}
  }
  giReentrant = new GiRenderer(reentrantBackend, 'glsl', 'screen')
  giReentrant.width = 8
  giReentrant.height = 8
  giReentrant._cubeWidth = 48
  giReentrant._hasTables = true
  giReentrant.release(() => {})
  assert.equal(destroyed.length, new Set(destroyed).size)

  // GiRenderer.prepare must preserve explicit meshNodes, materials, and emitters over stale scene fields
  // while reading scene.lightCount once.
  const worldBackend = {
    textures: new Map(),
    createTexture() {},
    destroyTexture() {},
    uploadDataTexture() {}
  }
  const giWorld = new GiRenderer(worldBackend, 'glsl', 'world')
  let preparedScene = null
  let preparedRadius = null
  giWorld.world = {
    prepare(sceneArg, radius) {
      preparedScene = sceneArg
      preparedRadius = radius
      return radius
    },
    release() {}
  }
  let lightCountReads = 0
  const explicitMeshes = []
  const explicitMaterials = new Map()
  const staleScene = {
    meshNodes: [{ stale: true }],
    materials: new Map([['stale', {}]]),
    emitters: { stale: true },
    extra: 'kept',
    get lightCount() {
      lightCountReads += 1
      return 2
    }
  }
  Object.defineProperty(staleScene, '__proto__', {
    value: { polluted: true },
    enumerable: true,
    configurable: true
  })
  const camera = {
    tile: null,
    near: 0.1,
    far: 100,
    _position: [0, 0, 5],
    target: [0, 0, 0],
    up: [0, 1, 0],
    projection: 'perspective',
    fov: 45,
    getViewMatrix: () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -5, 1])
  }
  giWorld.prepare({ intensity: 1, radius: 4 }, explicitMeshes, explicitMaterials, camera, 64, 64, false, staleScene)
  assert.equal(lightCountReads, 1)
  assert.equal(preparedRadius, 4)
  assert.equal(preparedScene.extra, 'kept')
  assert.equal(preparedScene.lightCount, 2)
  assert.equal(preparedScene.meshNodes, explicitMeshes)
  assert.equal(preparedScene.materials, explicitMaterials)
  assert.equal(preparedScene.emitters, giWorld.emitters)
  assert.equal(Object.getPrototypeOf(preparedScene), Object.prototype)
  assert.equal(preparedScene.polluted, undefined)
})

for (const key of ['has', 'add', 'delete']) {
  test(`still-surfaces.js keeps shared uniform arrays stable, invalidates on change, and refuses cycles after replacing WeakSet.${key}`, () => {
    const makePipeline = (uniformValue) => ({
      width: 64,
      height: 64,
      frameIndex: 1,
      globalUniforms: { resolution: [64, 64], fullResolution: [64, 64], tileOffset: [0, 0], renderScale: 1 },
      graph: {
        programs: { prog0: { glsl: 'uniform float u_val;' } },
        passes: [{
          id: 'p0',
          program: 'prog0',
          inputs: {},
          outputs: { color: 'global_o1' },
          uniforms: { u_val: uniformValue }
        }]
      },
      sceneStartIndex: () => 1
    })

    const original = Object.getOwnPropertyDescriptor(WeakSet.prototype, key)
    const withWeakSetKey = (replacement, run) => {
      try {
        Object.defineProperty(WeakSet.prototype, key, { ...original, value: replacement })
        return run()
      } finally {
        Object.defineProperty(WeakSet.prototype, key, original)
      }
    }

    const fail = () => { throw new Error(`WeakSet.${key}`) }
    const silent = key === 'add' ? function () { return this } : () => false

    for (const replacement of [fail, silent]) {
      const shared = [1, 2]
      const stillShared = new StillSurfaces(makePipeline([shared, shared]))
      const firstVersion = withWeakSetKey(replacement, () => stillShared.version('o1'))
      assert.ok(firstVersion > 0)
      assert.equal(withWeakSetKey(replacement, () => stillShared.version('o1')), firstVersion)

      shared[1] = 3
      const updatedVersion = withWeakSetKey(replacement, () => stillShared.version('o1'))
      assert.ok(updatedVersion > firstVersion)
      assert.equal(withWeakSetKey(replacement, () => stillShared.version('o1')), updatedVersion)

      const cycle = [1]
      cycle.push(cycle)
      const stillCycle = new StillSurfaces(makePipeline(cycle))
      assert.equal(withWeakSetKey(replacement, () => stillCycle.version('o1')), 0)
    }
  })
}
