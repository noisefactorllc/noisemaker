import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { ShadowRenderer, castsShadow } from '../src/rendering/shadow-renderer.js'
import { WorldLight } from '../src/rendering/world-light.js'
import { mat4 } from '../src/scene/math.js'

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

function makeMinimalWorldLight() {
  const guide = {
    forward: [0, 0, -1],
    right: [1, 0, 0],
    up: [0, 1, 0],
    origin: [0, 0, 0],
    source: 'guide_src',
    normal: 'guide_nrm',
    means: 'guide_means',
    gathered: 'guide_gath',
    cubeLight: 'guide_cube_l',
    cubeNormal: 'guide_cube_n',
    filterPasses: [
      { id: 'f0', inputs: {}, outputs: {}, uniforms: {} },
      { id: 'f1', inputs: {}, outputs: {}, uniforms: {} },
    ],
  }
  return new WorldLight({}, 'glsl', guide, false, 1, null)
}

test('world-light.js keeps() caches array length, skips sparse holes/strings/deleted keys, and reads TypedArrays intrinsically', () => {
  const wl = makeMinimalWorldLight()
  wl._alive = false
  wl._holds = true

  // 1. Growing uniform array stops at initial length.
  const growing = [1]
  Object.defineProperty(growing, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (growing.length < 3) growing.push(99)
      return 1
    },
  })
  wl.keeps({ uniforms: { u_arr: growing } })
  const firstLen = wl._length
  wl._holds = true
  // A plain [1] must match the exact kept length recorded for growing (99 was never visited).
  assert.equal(wl.keeps({ uniforms: { u_arr: [1] } }), true)
  assert.equal(wl._length, firstLen)

  // 2. Sparse array holes under Array.prototype pollution are not leaked into kept state.
  const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0')
  try {
    Object.defineProperty(Array.prototype, '0', { value: 42, writable: true, configurable: true })
    const sparse = new Array(1)
    wl._holds = true
    wl.keeps({ uniforms: { u_sparse: sparse } })
    const sparseLen = wl._length
    wl._holds = true
    assert.equal(wl.keeps({ uniforms: { u_sparse: [] } }), true)
    assert.equal(wl._length, sparseLen)
  } finally {
    if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
    else delete Array.prototype[0]
  }

  // 3. String uniform & cyclic nested array are ignored cleanly without stack overflow, and deleted key is skipped.
  let deletedReads = 0
  const dynUniforms = {}
  Object.defineProperty(dynUniforms, 'u_first', {
    enumerable: true,
    configurable: true,
    get() {
      delete dynUniforms.u_deleted
      return 7
    },
  })
  Object.defineProperty(dynUniforms, 'u_deleted', {
    enumerable: true,
    configurable: true,
    get() {
      deletedReads++
      return 9
    },
  })
  dynUniforms.u_str = 'ignored'
  const cycle = [4]
  cycle.push(cycle)
  dynUniforms.u_cycle = cycle
  assert.doesNotThrow(() => wl.keeps({ uniforms: dynUniforms }))
  assert.doesNotThrow(() => wl.keeps(null))
  assert.equal(deletedReads, 0)

  // 4. Detached / shrunk-RAB OOB / spoofed-length TypedArrays are ignored without throwing; SharedArrayBuffer with throwing length works.
  const sab = new Float32Array(new SharedArrayBuffer(8))
  sab.set([2, 3])
  Object.defineProperty(sab, 'length', {
    get() {
      throw new Error('length getter must not run on TypedArray')
    },
    configurable: true,
  })
  wl._holds = true
  wl.keeps({
    uniforms: {
      u_sab: sab,
      u_det: detachTypedArray(Float32Array, [5, 6], 2),
      u_rab: makeShrunkRabTypedArray(Float32Array, [5, 6], 2),
    },
  })
  wl._holds = true
  assert.equal(wl.keeps({ uniforms: { u_sab: [2, 3] } }), true)
})

test('shadow-renderer.js guards castsShadow own properties, plan() sparse/growing nodes, and prepare() malformed directions', () => {
  assert.equal(castsShadow(Object.create({ shadow: true, lightType: 'directional' })), false)
  assert.equal(castsShadow(Object.assign([], { shadow: true, lightType: 'directional' })), false)
  assert.equal(castsShadow({ shadow: true, lightType: 'directional' }), true)

  // 1. plan() must ignore sparse holes and not loop past initial nodes.length or invoke Symbol.iterator.
  const sr = new ShadowRenderer({}, 'glsl')
  const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0')
  try {
    Object.defineProperty(Array.prototype, '0', {
      value: { deform: { mode: 'wave', strength: 1 } },
      writable: true,
      configurable: true,
    })
    const sparseNodes = new Array(1)
    Object.defineProperty(sparseNodes, Symbol.iterator, {
      value() {
        throw new Error('plan() must not invoke Symbol.iterator on nodes array')
      },
      configurable: true,
    })
    const batch = { specs: new Map(), accept: [] }
    sr.plan({}, { lightCount: 0, meshes: false, copies: false, volumes: false, nodes: sparseNodes }, batch)
    assert.equal(batch.specs.size, 0)
  } finally {
    if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
    else delete Array.prototype[0]
  }

  // 2. prepare() safely skips malformed/detached/shrunk-RAB/sparse light directions without throwing.
  const volumes = [{ getWorldMatrix: () => mat4.create() }]
  const badDirs = [
    null,
    undefined,
    [0, -1],
    detachTypedArray(Float32Array, [0, -1, 0], 3),
    makeShrunkRabTypedArray(Float32Array, [0, -1, 0], 3),
    Object.defineProperty(new Float32Array([0, -1]), 'length', { value: 3, configurable: true }),
    new BigInt64Array([0n, -1n, 0n]),
    new DataView(new ArrayBuffer(12)),
  ]
  for (const direction of badDirs) {
    const sun = { lightType: 'directional', shadow: true, intensity: 1, direction }
    assert.doesNotThrow(() => sr.prepare([sun], [], volumes, {}))
    assert.equal(sr.count, 0)
  }

  // Sparse direction array under Array.prototype pollution must be skipped.
  const prev1 = Object.getOwnPropertyDescriptor(Array.prototype, '1')
  try {
    Object.defineProperty(Array.prototype, '1', { value: -1, writable: true, configurable: true })
    const sparseDir = [0, , 0]
    sr.prepare([{ lightType: 'directional', shadow: true, intensity: 1, direction: sparseDir }], [], volumes, {})
    assert.equal(sr.count, 0)
  } finally {
    if (prev1) Object.defineProperty(Array.prototype, '1', prev1)
    else delete Array.prototype[1]
  }

  // Own slot 0 getter deleting slot 1 must not fall through to an inherited slot 1 getter.
  let inheritedSlot1Reads = 0
  const protoWithSlot1 = Object.create(Array.prototype)
  Object.defineProperty(protoWithSlot1, 1, {
    enumerable: true,
    configurable: true,
    get() {
      inheritedSlot1Reads += 1
      return -1
    },
  })
  const deletingDir = [0, -1, 0]
  Object.setPrototypeOf(deletingDir, protoWithSlot1)
  Object.defineProperty(deletingDir, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete deletingDir[1]
      return 0
    },
  })
  sr.prepare([{ lightType: 'directional', shadow: true, intensity: 1, direction: deletingDir }], [], volumes, {})
  assert.equal(sr.count, 0)
  assert.equal(inheritedSlot1Reads, 0)

  // Valid SharedArrayBuffer + throwing length getter direction still casts shadow, and direction slots are read once.
  const sabDir = new Float32Array(new SharedArrayBuffer(12))
  sabDir.set([0, -1, 0])
  Object.defineProperty(sabDir, 'length', {
    get() {
      throw new Error('length getter must not run on TypedArray')
    },
    configurable: true,
  })
  sr.prepare([{ lightType: 'directional', shadow: true, intensity: 1, direction: sabDir }], [], volumes, {})
  assert.equal(sr.count, 1)

  const slotReads = [0, 0, 0]
  const countedDir = [0, -1, 0]
  for (let i = 0; i < 3; i++) {
    const val = countedDir[i]
    Object.defineProperty(countedDir, i, {
      enumerable: true,
      configurable: true,
      get() {
        slotReads[i] += 1
        return val
      },
    })
  }
  sr.prepare([{ lightType: 'directional', shadow: true, intensity: 1, direction: countedDir }], [], volumes, {})
  assert.equal(sr.count, 1)
  assert.deepEqual(slotReads, [1, 1, 1])

  // plan() reads node.deform and node.instances once per node and ignores inherited deform.
  let deformReads = 0
  let instanceReads = 0
  const deformNode = {
    get deform() {
      deformReads += 1
      return { mode: 'twist', strength: 1 }
    },
    get instances() {
      instanceReads += 1
      return []
    },
  }
  const fakeConfig = {
    getMeshFragmentShader: () => 'frag',
    getInstancedMeshFragmentShader: () => 'ifrag',
  }
  const planBatch = { specs: new Map(), accept: [] }
  sr.plan(fakeConfig, { lightCount: 0, meshes: false, copies: false, volumes: false, nodes: [deformNode, Object.create({ deform: { mode: 'twist' } })] }, planBatch)
  assert.equal(deformReads, 1)
  assert.equal(instanceReads, 1)

  // release() snapshots lighting programs against reentrancy and reads backend.programs / programs.get once.
  const progMap = new Map([['p1', { id: 'p1' }], ['p2', { id: 'p2' }]])
  let progPropReads = 0
  let progGetReads = 0
  const trackedPrograms = {
    get get() {
      progGetReads += 1
      return (id) => progMap.get(id)
    },
  }
  const srRel = new ShadowRenderer({
    get programs() {
      progPropReads += 1
      return trackedPrograms
    },
  }, 'glsl')
  srRel._lightingPrograms.set(1, { id: 'p1', program: progMap.get('p1') })
  srRel._lightingPrograms.set(2, { id: 'p2', program: progMap.get('p2') })
  const releasedIds = []
  srRel.release((id) => {
    releasedIds.push(id)
    if (releasedIds.length === 1) srRel.release((dup) => releasedIds.push(`reentrant:${dup}`))
  })
  assert.deepEqual(releasedIds, ['p1', 'p2'])
  assert.equal(progPropReads, 1)
  assert.equal(progGetReads, 1)
})

function withInheritedArraySetter(fn) {
  const length = Array.prototype.length
  const original = Object.getOwnPropertyDescriptor(Array.prototype, '0')
  try {
    Object.defineProperty(Array.prototype, '0', {
      configurable: true,
      set() { throw new Error('inherited slot') },
    })
    return fn()
  } finally {
    if (original) Object.defineProperty(Array.prototype, '0', original)
    else delete Array.prototype[0]
    Array.prototype.length = length
  }
}

test('world light assigns stable own surface columns under inherited array setters', () => {
  const world = makeMinimalWorldLight()
  const a = {}
  const b = {}
  const columns = withInheritedArraySetter(() => [world._columnOf(a), world._columnOf(b), world._columnOf(a)])
  assert.deepEqual(columns, [0, 1, 0])
  assert.equal(world._surfaces[0], a)
  assert.equal(world._surfaces[1], b)
})

test('world light defers layout and history changes until the batch is accepted', () => {
  const world = makeMinimalWorldLight()
  const batch = { specs: new Map(), accept: [] }
  world._holds = world._joined = true
  const config = { getDeferredLightingShader: () => 'lighting' }
  withInheritedArraySetter(() => world.plan(config, 1, true, false, 'mean', batch))
  assert.equal(world._cube, false)
  assert.equal(world._holds, true)
  assert.equal(world._joined, true)
  for (const install of batch.accept) install()
  assert.equal(world._cube, true)
  assert.equal(world._holds, false)
  assert.equal(world._joined, false)
})

test('shadow lighting accepts own callbacks on arrays and generic array receivers', () => {
  for (const accept of [[], Object.assign(Object.create(Array.prototype), { length: 0 })]) {
    const renderer = new ShadowRenderer({}, 'glsl')
    const batch = { specs: new Map(), accept }
    const config = { getDeferredLightingShader: () => 'lighting' }
    withInheritedArraySetter(() => renderer.plan(config, { lightCount: 1, nodes: [] }, batch))
    assert.equal(accept.length, 1)
    assert.equal(Object.hasOwn(accept, 0), true)
    accept[0]()
    assert.ok(batch.specs.has(renderer._lightingPrograms.get(1).id))
  }
})

test('scene-renderer: sequence entries and pending lighting installs use own array slots', () => {
  const renderer = new SceneRenderer({})
  renderer.gbufferConfig = { getDeferredLightingShader: () => 'lighting' }
  renderer._basePrograms = new Set()
  const tree = { getMeshNodes: () => [], getVolumeNodes: () => [], lights: [], settings: { ssao: 0, reflections: 0 } }
  const batch = withInheritedArraySetter(() => renderer._planSequence([{ tree, bindings: null }], false, false))
  assert.equal(renderer._lightingPrograms.size, 0)
  renderer._accept(batch.accept)
  assert.ok(batch.specs.has(renderer._lightingPrograms.get(1).id))
})

test('scene-renderer: staging direct lighting defers installation until acceptance', () => {
  const renderer = new SceneRenderer({})
  renderer.gbufferConfig = { getDeferredLightingShader: () => 'lighting' }
  const batch = { specs: new Map(), accept: [] }
  withInheritedArraySetter(() => renderer._planLighting(batch, 2))
  assert.equal(renderer._lightingPrograms.size, 0)
  renderer._accept(batch.accept)
  assert.ok(batch.specs.has(renderer._lightingPrograms.get(2).id))
})

test('shadow lighting still queues its callback on a custom install sink', () => {
  const renderer = new ShadowRenderer({}, 'glsl')
  const accept = { push(fn) { this.install = fn } }
  const batch = { specs: new Map(), accept }
  renderer.plan({ getDeferredLightingShader: () => 'lighting' }, { lightCount: 1, nodes: [] }, batch)
  assert.equal(renderer._lightingPrograms.size, 0)
  accept.install()
  assert.ok(batch.specs.has(renderer._lightingPrograms.get(1).id))
})
