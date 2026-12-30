import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { ShadowRenderer } from '../src/rendering/shadow-renderer.js'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import { mat4 } from '../src/scene/math.js'

function withProtoProps(proto, entries, fn) {
  const previous = new Map()
  for (const [key, desc] of Object.entries(entries)) {
    previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
    Object.defineProperty(proto, key, {
      configurable: true,
      ...desc,
    })
  }
  try {
    return fn()
  } finally {
    for (const [key, prev] of previous) {
      if (prev) Object.defineProperty(proto, key, prev)
      else delete proto[key]
    }
  }
}

function makeCyclicProtoObject() {
  const holder = {}
  const cyclicProto = new Proxy(holder, {
    getPrototypeOf() {
      return cyclicProto
    },
  })
  return Object.create(cyclicProto)
}

function makeInfinityLengthArray(items = []) {
  return new Proxy(items, {
    get(target, prop, receiver) {
      if (prop === 'length') return Number.POSITIVE_INFINITY
      return Reflect.get(target, prop, receiver)
    },
  })
}

function makeIdentity() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ])
}

test('shadow-renderer: readObjectProperty blocks cross-realm Object.prototype pollution and cyclic Proxy prototypes while keeping class prototypes', () => {
  const crossRealmBackend = vm.runInNewContext(`
    Object.prototype.programs = new Map([['p1', { leaked: true }]]);
    ({});
  `)
  const srCross = new ShadowRenderer(crossRealmBackend, 'glsl')
  srCross._lightingPrograms.set(1, { id: 'p1', program: { own: true } })
  assert.equal(srCross._hasLightingProgram(1), true)

  const crossRealmLight = vm.runInNewContext(`
    Object.prototype.worldDirection = [0, -1, 0];
    ({ lightType: 'directional', shadow: true, intensity: 1 });
  `)
  const volumes = [{ getWorldMatrix: () => mat4.create() }]
  const srLight = new ShadowRenderer({}, 'glsl')
  srLight.prepare([crossRealmLight], [], volumes, {})
  assert.equal(srLight.count, 0)

  const cyclicBackend = makeCyclicProtoObject()
  const srCyclic = new ShadowRenderer(cyclicBackend, 'glsl')
  srCyclic._lightingPrograms.set(1, { id: 'p1', program: {} })
  assert.equal(srCyclic._hasLightingProgram(1), true)

  const cyclicLight = makeCyclicProtoObject()
  cyclicLight.lightType = 'directional'
  cyclicLight.shadow = true
  cyclicLight.intensity = 1
  assert.doesNotThrow(() => srCyclic.prepare([cyclicLight], [], volumes, {}))
  assert.equal(srCyclic.count, 0)

  // Genuine ES6 class-prototype getters continue to work
  class CustomLight {
    constructor() {
      this.lightType = 'directional'
      this.shadow = true
      this.intensity = 1
    }
    get worldDirection() {
      return [0, -1, 0]
    }
  }
  srLight.prepare([new CustomLight()], [], volumes, {})
  assert.equal(srLight.count, 1)
})

test('shadow-renderer: plan() ignores Object.prototype needs/nodes, non-positive lightCount, Infinity-length nodes, and shadowed batch.accept.push', () => {
  const sr = new ShadowRenderer({}, 'glsl')
  const config = {
    getMeshVertexShader: () => 'mv',
    getMeshFragmentShader: () => 'mf',
    getInstancedMeshVertexShader: () => 'iv',
    getInstancedMeshFragmentShader: () => 'if',
    getDeferredLightingShader: () => 'dl',
  }
  withProtoProps(Object.prototype, {
    meshes: { value: true, writable: true },
    copies: { value: true, writable: true },
    volumes: { value: true, writable: true },
    nodes: { value: [{ deform: { mode: 'wave', strength: 1 } }], writable: true },
    lightCount: { value: 2, writable: true },
  }, () => {
    const batch = { specs: new Map(), accept: [] }
    sr.plan(config, {}, batch)
    assert.equal(batch.specs.size, 0)
    assert.equal(batch.accept.length, 0)
  })

  // Infinity-length Proxy nodes must not hang
  const infBatch = { specs: new Map(), accept: [] }
  sr.plan(config, { lightCount: 0, nodes: makeInfinityLengthArray() }, infBatch)
  assert.equal(infBatch.specs.size, 0)

  let shadowedPushCalls = 0
  let protoSetterCalls = 0
  const accept = []
  Object.defineProperty(accept, 'push', {
    value() { shadowedPushCalls += 1 },
    configurable: true,
  })
  withProtoProps(Array.prototype, {
    0: {
      set() { protoSetterCalls += 1 },
      get() { return undefined },
    },
  }, () => {
    const batch = { specs: new Map(), accept }
    sr.plan(config, { lightCount: 1 }, batch)
    assert.equal(accept.length, 1)
    assert.equal(typeof accept[0], 'function')
  })
  assert.equal(shadowedPushCalls, 0)
  assert.equal(protoSetterCalls, 0)

  for (const badCount of [Number.NaN, -1, Number.POSITIVE_INFINITY, 1.5, '1']) {
    const batch = { specs: new Map(), accept: [] }
    sr.plan(config, { lightCount: badCount }, batch)
    assert.equal(batch.specs.size, 0)
  }
})

test('shadow-renderer: draw(), _drawPasses(), receive(), and light() ignore Object.prototype deform/instanceCount/setters and sparse or Infinity passes', () => {
  const executed = []
  const backend = {
    createTexture() {},
    executePasses(passes) {
      executed.push(passes)
    },
  }
  const sr = new ShadowRenderer(backend, 'glsl')
  const sun = { lightType: 'directional', shadow: true, intensity: 1, direction: [0, -1, 0] }
  const volumes = [{ getWorldMatrix: () => mat4.create() }]
  sr.prepare([sun], [], volumes, {})
  assert.equal(sr.count, 1)

  const meshPass = { program: 'scene_mesh_gbuf', uniforms: {}, inputs: {} }
  const meshPasses = [meshPass]
  Object.defineProperty(meshPasses, Symbol.iterator, {
    value() {
      throw new Error('draw() must not invoke Symbol.iterator on meshPasses')
    },
    configurable: true,
  })
  const sparseVolPasses = new Array(1)
  Object.defineProperty(sparseVolPasses, Symbol.iterator, {
    value() {
      throw new Error('draw() must not invoke Symbol.iterator on volumePasses')
    },
    configurable: true,
  })

  withProtoProps(Object.prototype, {
    deform: { value: { mode: 'wave', strength: 1 }, writable: true },
    instanceCount: { value: 4, writable: true },
  }, () => {
    withProtoProps(Array.prototype, {
      0: { value: { program: 'leaked', uniforms: {}, inputs: {} }, writable: true },
    }, () => {
      sr.draw(
        { frameIndex: 1 },
        {
          meshRenderer: { buildMeshPasses: () => meshPasses },
          volumeRenderer: { buildVolumePasses: () => sparseVolPasses },
        },
        [],
        volumes,
        {},
        [],
        1
      )
    })
  })
  assert.equal(meshPass.program, sr._casters.mesh)
  assert.equal(meshPass.drawBuffers, 1)

  // Infinity-length passes must not hang
  assert.doesNotThrow(() => sr.draw(
    { frameIndex: 1 },
    {
      meshRenderer: { buildMeshPasses: () => makeInfinityLengthArray() },
      volumeRenderer: { buildVolumePasses: () => makeInfinityLengthArray() },
    },
    [],
    volumes,
    {},
    [],
    1
  ))

  let setterFired = 0
  const recvPass = { program: 'scene_mesh_gbuf', inputs: {}, uniforms: {} }
  withProtoProps(Object.prototype, {
    deform: { value: { mode: 'twist', strength: 1 }, writable: true },
    u_shadowSide0: { set() { setterFired += 1 }, get() { return undefined } },
    u_shadowTexture0: { set() { setterFired += 1 }, get() { return undefined } },
    u_shadowLights: { set() { setterFired += 1 }, get() { return undefined } },
  }, () => {
    sr.receive(recvPass)
    sr.light(recvPass)
  })
  assert.equal(recvPass.program, sr.receiverFor('scene_mesh_gbuf'))
  assert.equal(setterFired, 0)
  assert.equal(Object.hasOwn(recvPass.uniforms, 'u_shadowSide0'), true)
  assert.equal(Object.hasOwn(recvPass.inputs, 'u_shadowTexture0'), true)
  assert.equal(Object.hasOwn(recvPass.uniforms, 'u_shadowLights'), true)
})

test('shadow-renderer: _useLightingProgram survives reentrant release() during backend.programs.get()', () => {
  const prog = { tag: 'p' }
  const sr = new ShadowRenderer({
    programs: {
      get() {
        sr.release(() => {})
        return prog
      },
    },
  }, 'glsl')
  sr._lightingPrograms.set(1, { id: 'p1', program: prog })
  assert.doesNotThrow(() => sr._useLightingProgram(1))
})

test('shadow-renderer: Proxy array with NaN/Infinity length rejected in prepare() and Object.prototype.meshType ignored', () => {
  const sr = new ShadowRenderer({}, 'glsl')
  const volumes = [{ getWorldMatrix: () => mat4.create() }]
  assert.doesNotThrow(() => sr.prepare(makeInfinityLengthArray(), [], volumes, {}))
  assert.equal(sr.count, 0)

  const nanLenDir = new Proxy([0, -1, 0], {
    get(target, prop, receiver) {
      if (prop === 'length') return Number.NaN
      return Reflect.get(target, prop, receiver)
    },
  })
  sr.prepare([{ lightType: 'directional', shadow: true, intensity: 1, direction: nanLenDir }], [], volumes, {})
  assert.equal(sr.count, 0)

  let seenMeshType = 'unset'
  const bareMeshNode = { getWorldMatrix: () => mat4.create() }
  withProtoProps(Object.prototype, {
    meshType: { value: 'leaked_box', writable: true },
    meshParams: { value: { size: [9, 9, 9] }, writable: true },
  }, () => {
    sr.prepare(
      [{ lightType: 'directional', shadow: true, intensity: 1, direction: [0, -1, 0] }],
      [bareMeshNode],
      [],
      {
        getBounds(t) {
          seenMeshType = t
          return null
        },
      }
    )
  })
  assert.equal(seenMeshType, undefined)
})

test('volume-renderer: ignores Object.prototype threshold, _position, getWorldMatrix, cross-realm/cyclic/Array cameras, and Infinity volumeNodes', () => {
  const identity = makeIdentity()
  const meshRenderer = {
    getGeometry: () => ({ meshId: 'box_0', vertexCount: 36, texWidth: 6 }),
  }
  const camera = {
    getViewMatrix: () => identity,
    getProjectionMatrix: () => identity,
  }
  const bareNode = {
    surface: 'vol0',
    getWorldMatrix: () => identity,
  }
  const vr = new VolumeRenderer(meshRenderer)
  assert.deepEqual(vr.buildVolumePasses(makeInfinityLengthArray(), {}, camera, 64, 64), [])

  withProtoProps(Object.prototype, {
    threshold: { value: 0.9, writable: true },
    _position: { value: [99, 99, 99], writable: true },
    getWorldMatrix: { value: () => identity, writable: true },
  }, () => {
    const passes = vr.buildVolumePasses([bareNode, { surface: 'vol1' }], {}, camera, 64, 64)
    assert.equal(passes.length, 1)
    assert.equal(passes[0].uniforms.u_threshold, 0.5)
    assert.deepEqual([...passes[0].uniforms.u_cameraPos], [0, 0, 5])
  })

  const crossCamera = vm.runInNewContext(`
    Object.prototype.getViewMatrix = () => new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
    Object.prototype.getProjectionMatrix = () => new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
    ({});
  `)
  assert.throws(() => vr.buildVolumePasses([bareNode], {}, crossCamera, 64, 64), TypeError)

  const cyclicCamera = makeCyclicProtoObject()
  assert.throws(() => vr.buildVolumePasses([bareNode], {}, cyclicCamera, 64, 64), TypeError)

  const arrayCamera = Object.assign([], {
    getViewMatrix: () => identity,
    getProjectionMatrix: () => identity,
  })
  assert.throws(() => vr.buildVolumePasses([bareNode], {}, arrayCamera, 64, 64), TypeError)

  const crossMeshRenderer = vm.runInNewContext(`
    Object.prototype.getGeometry = () => ({ meshId: 'box_0', vertexCount: 36, texWidth: 6 });
    ({});
  `)
  assert.throws(() => new VolumeRenderer(crossMeshRenderer).buildVolumePasses([bareNode], {}, camera, 64, 64), TypeError)
})

test('volume-renderer: single-read camera/meshRenderer methods and single-read matrix snapshots (no double-read TOCTOU or mid-read hole fallback)', () => {
  const identity = makeIdentity()
  let getGeomReads = 0
  let getViewReads = 0
  let getProjReads = 0
  const meshRenderer = {
    get getGeometry() {
      getGeomReads += 1
      return getGeomReads === 1 ? () => ({ meshId: 'box_0', vertexCount: 36, texWidth: 6 }) : null
    },
  }
  const viewArr = Array.from(identity)
  let viewSlot0Reads = 0
  Object.defineProperty(viewArr, 0, {
    enumerable: true,
    configurable: true,
    get() {
      viewSlot0Reads += 1
      return viewSlot0Reads === 1 ? 1 : Number.NaN
    },
  })
  const modelArr = Array.from(identity)
  let modelSlot0Reads = 0
  Object.defineProperty(modelArr, 0, {
    enumerable: true,
    configurable: true,
    get() {
      modelSlot0Reads += 1
      return modelSlot0Reads === 1 ? 1 : Number.NaN
    },
  })
  const camera = {
    _position: [0, 0, 5],
    get getViewMatrix() {
      getViewReads += 1
      return getViewReads === 1 ? () => viewArr : null
    },
    get getProjectionMatrix() {
      getProjReads += 1
      return getProjReads === 1 ? () => identity : null
    },
  }
  const node = {
    surface: 'vol0',
    getWorldMatrix: () => modelArr,
  }
  const vr = new VolumeRenderer(meshRenderer)
  const passes = vr.buildVolumePasses([node], {}, camera, 64, 64)
  assert.equal(passes.length, 1)
  assert.deepEqual([getGeomReads, getViewReads, getProjReads], [1, 1, 1])
  assert.equal(viewSlot0Reads, 1)
  assert.equal(modelSlot0Reads, 1)
  assert.equal(passes[0].uniforms.u_viewMatrix[0], 1)
  assert.equal(passes[0].uniforms.u_modelMatrix[0], 1)
  assert.equal(passes[0].uniforms.u_invModelMatrix[0], 1)

  // Mid-read slot deletion must not fall through to Array.prototype[1]
  let protoSlot1Reads = 0
  const deletingView = Array.from(identity)
  Object.defineProperty(deletingView, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete deletingView[1]
      return 1
    },
  })
  withProtoProps(Array.prototype, {
    1: {
      get() {
        protoSlot1Reads += 1
        return 0
      },
    },
  }, () => {
    const vr2 = new VolumeRenderer({
      getGeometry: () => ({ meshId: 'box_0', vertexCount: 36, texWidth: 6 }),
    })
    assert.throws(
      () => vr2.buildVolumePasses([node], {}, {
        getViewMatrix: () => deletingView,
        getProjectionMatrix: () => identity,
      }, 64, 64),
      TypeError
    )
  })
  assert.equal(protoSlot1Reads, 0)
})

test('volume-renderer: rejects NaN-length matrix Proxy, detached/BigInt TypedArrays, and guards shadowed Array.prototype.push / numeric setter', () => {
  const identity = makeIdentity()
  const vr = new VolumeRenderer({
    getGeometry: () => ({ meshId: 'box_0', vertexCount: 36, texWidth: 6 }),
  })
  const node = { surface: 'vol0', getWorldMatrix: () => identity }
  const nanLenMat = new Proxy(Array.from(identity), {
    get(target, prop, receiver) {
      if (prop === 'length') return Number.NaN
      return Reflect.get(target, prop, receiver)
    },
  })
  const detached = new Float32Array(identity)
  detached.buffer.transfer()
  const bigMat = new BigInt64Array(16)
  for (const badMat of [nanLenMat, detached, bigMat, new DataView(new ArrayBuffer(64))]) {
    assert.throws(
      () => vr.buildVolumePasses([node], {}, {
        getViewMatrix: () => badMat,
        getProjectionMatrix: () => identity,
      }, 64, 64),
      TypeError
    )
  }

  let pushCalls = 0
  let setterCalls = 0
  withProtoProps(Array.prototype, {
    push: {
      value(...args) {
        pushCalls += 1
        return args.length
      },
      writable: true,
    },
    0: {
      set() { setterCalls += 1 },
      get() { return undefined },
    },
  }, () => {
    const passes = vr.buildVolumePasses([node], {}, {
      getViewMatrix: () => identity,
      getProjectionMatrix: () => identity,
    }, 64, 64)
    assert.equal(passes.length, 1)
    assert.equal(passes[0].uniforms.u_viewMatrix[0], 1)
    assert.equal(passes[0].uniforms.u_modelMatrix[0], 1)
    assert.equal(passes[0].uniforms.u_invModelMatrix[0], 1)
  })
  assert.equal(pushCalls, 0)
  assert.equal(setterCalls, 0)
})
