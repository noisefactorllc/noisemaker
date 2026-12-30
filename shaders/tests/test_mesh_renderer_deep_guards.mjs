import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import {
  MeshRenderer,
  finiteVector,
  invertOrIdentity,
  isFiniteClipPlane,
} from '../src/rendering/mesh-renderer.js'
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

function mockBoxNode(extra = {}) {
  return {
    id: 'box_0',
    meshType: 'box',
    meshParams: {},
    getWorldMatrix: () => mat4.create(),
    ...extra,
  }
}

test('mesh-renderer: finiteVector avoids Array.prototype[0] setter corruption and isFiniteClipPlane checks sparse upfront', () => {
  let setterCalls = 0
  withProtoProps(Array.prototype, {
    0: {
      set() { setterCalls += 1 },
      get() { return undefined },
    },
  }, () => {
    const vec = finiteVector([1, 2, 3], 3, [0, 0, 0])
    assert.deepEqual(vec, [1, 2, 3])
  })
  assert.equal(setterCalls, 0)

  let slot0Reads = 0
  const sparseClip = new Array(4)
  Object.defineProperty(sparseClip, 0, {
    enumerable: true,
    configurable: true,
    get() {
      slot0Reads += 1
      return 1
    },
  })
  assert.equal(isFiniteClipPlane(sparseClip), false)
  assert.equal(slot0Reads, 0)

  // SharedArrayBuffer clipPlane with throwing length getter passes via intrinsic TypedArray access
  const sabClip = new Float32Array(new SharedArrayBuffer(16))
  sabClip.set([0, 1, 0, -2])
  Object.defineProperty(sabClip, 'length', {
    get() { throw new Error('length getter must not run on TypedArray') },
    configurable: true,
  })
  assert.equal(isFiniteClipPlane(sabClip), true)
})

test('mesh-renderer: resolveMaterial rejects Array materials and ignores inherited node.materialId', () => {
  const renderer = new MeshRenderer(null)
  const arrMaterials = Object.assign([], { hero: { baseColor: [0.2, 0.4, 0.6] } })
  const resArr = renderer.resolveMaterial({ materialId: 'hero' }, arrMaterials)
  assert.deepEqual(resArr.baseColor, [1, 1, 1])

  withProtoProps(Object.prototype, {
    materialId: { value: 'hero', writable: true },
  }, () => {
    const resProto = renderer.resolveMaterial({}, { hero: { baseColor: [0.2, 0.4, 0.6] } })
    assert.deepEqual(resProto.baseColor, [1, 1, 1])
  })
})

test('mesh-renderer: buildMeshPasses rejects cross-realm/cyclic/Array cameras and ignores Object.prototype node fields', () => {
  const renderer = new MeshRenderer(null)
  const node = mockBoxNode()

  const crossCamera = vm.runInNewContext(`
    Object.prototype.getViewMatrix = () => new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
    Object.prototype.getProjectionMatrix = () => new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
    ({});
  `)
  assert.throws(() => renderer.buildMeshPasses([node], {}, crossCamera, 64, 64), TypeError)

  const cyclicCamera = makeCyclicProtoObject()
  assert.throws(() => renderer.buildMeshPasses([node], {}, cyclicCamera, 64, 64), TypeError)

  const arrayCamera = Object.assign([], {
    getViewMatrix: () => mat4.create(),
    getProjectionMatrix: () => mat4.create(),
  })
  assert.throws(() => renderer.buildMeshPasses([node], {}, arrayCamera, 64, 64), TypeError)

  const cam = {
    getViewMatrix: () => mat4.create(),
    getProjectionMatrix: () => mat4.create(),
  }
  withProtoProps(Object.prototype, {
    deform: { value: { mode: 'wave', strength: 1, heightMap: 'o1' }, writable: true },
    instances: { value: [{ worldMatrix: mat4.create() }], writable: true },
    meshType: { value: 'sphere', writable: true },
  }, () => {
    const passes = renderer.buildMeshPasses([node, { id: 'bare' }], {}, cam, 64, 64)
    assert.equal(passes.length, 1)
    assert.equal(passes[0].program, 'scene_mesh_gbuf')
    assert.equal(Object.hasOwn(passes[0], 'deform'), false)
  })
})

test('mesh-renderer: single-read node.meshType/deform and Array.prototype[0] setter / push protection in buildMeshPasses', () => {
  const renderer = new MeshRenderer(null)
  let meshTypeReads = 0
  let deformReads = 0
  let freqReads = 0
  const node = {
    id: 'single_read',
    get meshType() {
      meshTypeReads += 1
      return meshTypeReads === 1 ? 'box' : 'sphere'
    },
    meshParams: {},
    get deform() {
      deformReads += 1
      return {
        mode: 'wave',
        strength: 1,
        get frequency() {
          freqReads += 1
          return freqReads === 1 ? 2 : 99
        },
      }
    },
    getWorldMatrix: () => mat4.create(),
  }
  const cam = {
    getViewMatrix: () => mat4.create(),
    getProjectionMatrix: () => mat4.create(),
  }
  const passes = renderer.buildMeshPasses([node], {}, cam, 64, 64)
  assert.equal(passes.length, 1)
  assert.equal(meshTypeReads, 1)
  assert.equal(deformReads, 1)
  assert.equal(freqReads, 1)
  assert.equal(passes[0].uniforms.u_deformFrequency, 2)

  // Array.prototype[0] setter and push must not corrupt view/proj matrices or passes list
  let setterCalls = 0
  let pushCalls = 0
  const plainNode = mockBoxNode({ id: 'clean_box' })
  const renderer2 = new MeshRenderer(null)
  renderer2.getGeometry('box', {})
  withProtoProps(Array.prototype, {
    0: {
      set() { setterCalls += 1 },
      get() { return undefined },
    },
    push: {
      value(...args) {
        pushCalls += 1
        return args.length
      },
      writable: true,
    },
  }, () => {
    const out = renderer2.buildMeshPasses([plainNode], {}, cam, 64, 64)
    assert.equal(out.length, 1)
    assert.equal(out[0].uniforms.u_viewMatrix[0], 1)
    assert.equal(out[0].uniforms.u_projectionMatrix[0], 1)
  })
  assert.equal(setterCalls, 0)
  assert.equal(pushCalls, 0)
})

test('mesh-renderer: invertOrIdentity ignores Object.prototype _scale/id and _geometryKey rejects inherited loaded fields', () => {
  const renderer = new MeshRenderer(null)
  const inheritedLoaded = Object.create({
    meshId: 'leaked',
    generation: 1,
    vertexCount: 3,
    toPackedTextures: () => ({}),
  })
  assert.throws(() => renderer._geometryKey('loaded', inheritedLoaded), /Loaded mesh requires a resolved generation/)

  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    withProtoProps(Object.prototype, {
      _scale: { value: [9, 9, 9], writable: true },
      id: { value: 'leaked_id', writable: true },
    }, () => {
      invertOrIdentity(mat4.create(), new Float32Array(16), {}, 'mesh')
    })
  } finally {
    console.warn = origWarn
  }
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /'unknown'/)
  assert.match(warnings[0], /scale \[unknown\]/)
})

test('mesh-renderer: countInstancedVertices, buildMeshPasses, and serializeMeshParams bound Infinity-length Proxy arrays', () => {
  const renderer = new MeshRenderer(null)
  const cam = {
    getViewMatrix: () => mat4.create(),
    getProjectionMatrix: () => mat4.create(),
  }
  assert.equal(renderer.countInstancedVertices(makeInfinityLengthArray()), 0)
  assert.deepEqual(renderer.buildMeshPasses(makeInfinityLengthArray(), {}, cam, 64, 64), [])
  assert.doesNotThrow(() => renderer._geometryKey('box', { tag: 1n, items: makeInfinityLengthArray() }))
})
