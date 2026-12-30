import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { SceneRenderer } from '../src/rendering/scene-renderer.js'

function withPrototypePollution(proto, entries, fn) {
  const previous = new Map()
  for (const [key, desc] of Object.entries(entries)) {
    previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
    const descriptor = (desc && typeof desc === 'object' && ('get' in desc || 'set' in desc || 'value' in desc))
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

function stubBackend(overrides = {}) {
  const textures = new Map()
  const programs = new Map()
  const executed = []
  return {
    textures,
    programs,
    executed,
    createTexture(id, spec) { textures.set(id, { ...spec }) },
    destroyTexture(id) { textures.delete(id) },
    createCubeTexture(id, spec) { textures.set(id, { ...spec, cube: true }) },
    clearTexture() {},
    copyTexture() {},
    generateSceneSpecularMipmaps() {},
    uploadMeshData() {},
    deleteMeshData() {},
    async compileProgram(id) { programs.set(id, { id }) },
    releaseProgram() {},
    beginFrame() {},
    executePass(pass) { executed.push(pass) },
    executePasses(passes) {
      for (let i = 0; i < passes.length; i++) executed.push(passes[i])
    },
    endFrame() {},
    ...overrides
  }
}

test('scene-renderer: safeLightDirection guards Proxy-over-TypedArray, detached/shrunk views, throwing length getter, and mid-read hole deletion', () => {
  const sr = new SceneRenderer(stubBackend(), null)
  const dirFor = (direction) => {
    const state = { pass: { uniforms: {} }, lightCount: -1 }
    sr._buildLightingUniforms(state, [0, 0, 5], [{ intensity: 1, direction }], [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0)
    return Array.from(state.pass.uniforms['u_lights[0].direction'])
  }

  // Proxy over TypedArray must fall back instead of throwing uncaught TypeError
  const proxied = new Proxy(new Float32Array([1, 0, 0]), {})
  assert.deepEqual(dirFor(proxied), [0, -1, 0])

  // Valid Float32Array with throwing shadowed .length getter still uses intrinsic length
  const shadowedView = new Float32Array([0, 0, 1])
  Object.defineProperty(shadowedView, 'length', {
    get() { throw new Error('shadowed length getter') }
  })
  assert.deepEqual(dirFor(shadowedView), [0, 0, 1])

  // Detached Float32Array with spoofed length: 3 must fall back
  const ab = new ArrayBuffer(12)
  const detached = new Float32Array(ab)
  detached.set([1, 0, 0])
  ab.transfer()
  Object.defineProperty(detached, 'length', { value: 3, configurable: true })
  assert.deepEqual(dirFor(detached), [0, -1, 0])

  // Resizable ArrayBuffer shrunk below 3 elements with spoofed length: 3 must fall back
  const rab = new ArrayBuffer(12, { maxByteLength: 16 })
  const shrunk = new Float32Array(rab)
  shrunk.set([1, 0, 0])
  rab.resize(4)
  Object.defineProperty(shrunk, 'length', { value: 3, configurable: true })
  assert.deepEqual(dirFor(shrunk), [0, -1, 0])

  // Mid-read deletion of slot 1 must not fall through to Array.prototype[1]
  const mutating = [1, 0, 0]
  Object.defineProperty(mutating, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete mutating[1]
      return 1
    }
  })
  withPrototypePollution(Array.prototype, { 1: 0.5 }, () => {
    assert.deepEqual(dirFor(mutating), [0, -1, 0])
  })
})

test('scene-renderer: _buildLightingUniforms ignores same-realm/cross-realm Object.prototype light fields and survives Array.prototype[0] setter', () => {
  const sr = new SceneRenderer(stubBackend(), null)
  const foreignObj = runInNewContext('Object.prototype.intensity = 99; Object.prototype.lightType = "spot"; Object.prototype.falloff = 7; Object.prototype.direction = [1, 0, 0]; ({})')
  const state = { pass: { uniforms: {} }, lightCount: -1 }
  withPrototypePollution(Object.prototype, {
    intensity: 42,
    lightType: 'spot',
    falloff: 9,
    direction: [1, 0, 0],
    color: [0.2, 0.3, 0.4]
  }, () => {
    sr._buildLightingUniforms(state, [0, 0, 5], [{}, foreignObj], [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0)
  })
  assert.equal(state.pass.uniforms['u_lights[0].intensity'], 1)
  assert.equal(state.pass.uniforms['u_lights[0].lightType'], 0)
  assert.equal(state.pass.uniforms['u_lights[0].falloff'], 0)
  assert.deepEqual(Array.from(state.pass.uniforms['u_lights[0].direction']), [0, -1, 0])
  assert.deepEqual(Array.from(state.pass.uniforms['u_lights[0].color']), [1, 1, 1])

  assert.equal(state.pass.uniforms['u_lights[1].intensity'], 1)
  assert.equal(state.pass.uniforms['u_lights[1].lightType'], 0)
  assert.equal(state.pass.uniforms['u_lights[1].falloff'], 0)
  assert.deepEqual(Array.from(state.pass.uniforms['u_lights[1].direction']), [0, -1, 0])

  // Array.prototype[99] setter must not break lightUniformKeys caching
  const state2 = { pass: { uniforms: {} }, lightCount: -1 }
  const manyLights = Array.from({ length: 10 }, () => ({ intensity: 1 }))
  withPrototypePollution(Array.prototype, {
    9: { set() { throw new Error('array setter triggered') }, get() { return undefined } }
  }, () => {
    sr._buildLightingUniforms(state2, [0, 0, 5], manyLights, [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0)
  })
  assert.equal(state2.pass.uniforms['u_lights[9].intensity'], 1)
})

test('scene-renderer: _prepareReflectionProbe snapshots settings.reflectionProbe and size in a single read', () => {
  const sr = new SceneRenderer(stubBackend(), null)
  let probeReads = 0
  let sizeReads = 0
  let elemReads = 0
  const pos = [1, 2, 3]
  Object.defineProperty(pos, 0, {
    enumerable: true,
    configurable: true,
    get() {
      elemReads++
      return elemReads === 1 ? 4 : NaN
    }
  })
  const settings = {
    get reflectionProbe() {
      probeReads++
      return probeReads === 1 ? pos : null
    },
    get reflectionProbeSize() {
      sizeReads++
      return sizeReads === 1 ? 64 : NaN
    }
  }
  assert.equal(sr._prepareReflectionProbe(settings), true)
  assert.equal(probeReads, 1)
  assert.equal(sizeReads, 1)
  assert.equal(elemReads, 1)
  assert.deepEqual(Array.from(sr._probePosition), [4, 2, 3])
  assert.equal(sr._resolvedProbeSize, 64)
})

test('scene-renderer: _hasLightingProgram and _releaseProgram reject cross-realm Object.prototype.programs and cyclic Proxy prototypes', () => {
  const foreignBackend = runInNewContext('Object.prototype.programs = new Map([["p1", { id: "p1" }]]); ({})')
  const srForeign = new SceneRenderer(foreignBackend, null)
  srForeign._lightingPrograms.set(1, { id: 'p1', program: undefined })
  assert.equal(srForeign._hasLightingProgram(1), true)
  // _releaseProgram must not delete from foreign Object.prototype.programs
  srForeign._releaseProgram('p1')
  assert.equal(Object.getPrototypeOf(foreignBackend).programs.has('p1'), true)

  // Cyclic Proxy prototype on backend must not hang or throw
  const cyclic = new Proxy({}, {
    getPrototypeOf() { return cyclic }
  })
  const srCyclic = new SceneRenderer(cyclic, null)
  srCyclic._lightingPrograms.set(1, { id: 'p1', program: { id: 'p1' } })
  assert.equal(srCyclic._hasLightingProgram(1), true)
  assert.doesNotThrow(() => srCyclic._releaseProgram('p1'))
})

test('scene-renderer: _fill avoids Symbol.iterator and ignores Object.prototype.deform', () => {
  const backend = stubBackend()
  const sr = new SceneRenderer(backend, null)
  const pass = { id: 'mesh0', program: 'scene_mesh_gbuf' }
  const passes = [pass]
  Object.defineProperty(passes, Symbol.iterator, {
    value() { throw new Error('Symbol.iterator should not be invoked') }
  })
  withPrototypePollution(Object.prototype, { deform: 'twist' }, () => {
    sr._fill(passes, {}, null)
  })
  assert.equal(pass.program, 'scene_mesh_gbuf')
})

test('scene-renderer: prepareSequence and checkCubemapBudget reject cross-realm Object.prototype.getMeshNodes and cyclic Proxy trees', async () => {
  const sr = new SceneRenderer(stubBackend(), null)
  await sr.initialize(32, 32)

  const foreignFakeTree = runInNewContext('Object.prototype.getMeshNodes = () => []; Object.prototype.getVolumeNodes = () => []; ({})')
  await assert.rejects(
    () => sr.prepareSequence([{ tree: foreignFakeTree }], false),
    TypeError
  )
  assert.throws(
    () => sr.checkCubemapBudget(foreignFakeTree),
    TypeError
  )
  await assert.rejects(
    () => sr.render(foreignFakeTree, { elapsed: 0 }),
    TypeError
  )

  const cyclicTree = new Proxy({}, {
    getPrototypeOf() { return cyclicTree }
  })
  await assert.rejects(
    () => sr.prepareSequence([{ tree: cyclicTree }], false),
    TypeError
  )
  assert.throws(
    () => sr.checkCubemapBudget(cyclicTree),
    TypeError
  )
})

test('scene-renderer: _plan rejects Array materials, ignores Object.prototype.materialId/instances/planarReflection, and _collectWindingModes avoids Symbol.iterator', async () => {
  const backend = stubBackend({ prepareGeometryTargets: () => () => {} })
  const sr = new SceneRenderer(backend, null)
  await sr.initialize(32, 32)

  const node = {
    id: 'm0',
    meshType: 'sphere',
    getWorldMatrix() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }
  }
  const nodes = [node]
  Object.defineProperty(nodes, Symbol.iterator, {
    value() { throw new Error('Symbol.iterator should not be invoked') }
  })
  const arrayMaterials = Object.assign([], {
    glass: { blend: { mode: 'alpha', opacity: 0.5 } }
  })
  const tree = {
    getMeshNodes: () => nodes,
    getVolumeNodes: () => [],
    lights: [],
    settings: {},
    materials: arrayMaterials
  }

  withPrototypePollution(Object.prototype, {
    materialId: 'glass',
    planarReflection: true,
    instances: [{ position: [0, 0, 0] }]
  }, () => {
    const batch = sr._plan(tree, null, false, false, nodes, [])
    assert.ok(batch.specs instanceof Map)
    assert.equal(Array.from(batch.specs.keys()).some(k => k.startsWith('scene_forward_')), false)
  })
})

test('scene-renderer: bounds Infinity/NaN Proxy arrays, cyclic node.parent chains, and reentrant lighting program eviction', async () => {
  const backend = stubBackend({ prepareGeometryTargets: () => () => {} })
  const sr = new SceneRenderer(backend, null)
  await sr.initialize(32, 32)

  const makeHostileArray = (badLen) => new Proxy([], {
    get(target, key, receiver) {
      if (key === 'length') return badLen
      return Reflect.get(target, key, receiver)
    }
  })

  // _buildLightingUniforms bounds Infinity and NaN lengths
  const stateInf = { pass: { uniforms: {} }, lightCount: -1 }
  sr._buildLightingUniforms(stateInf, [0, 0, 5], makeHostileArray(Infinity), [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0)
  assert.equal(stateInf.pass.uniforms['u_lights[0].intensity'], 0)
  const stateNaN = { pass: { uniforms: {} }, lightCount: -1 }
  sr._buildLightingUniforms(stateNaN, [0, 0, 5], makeHostileArray(NaN), [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0)
  assert.equal(stateNaN.pass.uniforms['u_lights[0].intensity'], 0)

  // _fill bounds Infinity-length passes
  sr._fill(makeHostileArray(Infinity), {}, null)

  // prepareSequence rejects length > MAX_ARRAY_LENGTH cleanly without looping
  const oversized = makeHostileArray(0x100000000)
  await assert.rejects(() => sr.prepareSequence(oversized, false), TypeError)

  // _collectWindingModes breaks on cyclic parent chain and bounds Infinity-length instances
  const cyclicNode = {
    id: 'cyc',
    meshType: 'sphere',
    instances: makeHostileArray(Infinity),
    getWorldMatrix() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }
  }
  cyclicNode.parent = cyclicNode
  const meshModes = new Set()
  const copyModes = new Set()
  sr._collectWindingModes([cyclicNode], [{ target: {}, channel: 'scale' }], false, meshModes, copyModes)
  assert.equal(meshModes.has('back'), true)
  assert.equal(copyModes.size, 0)

  // Bounded eviction in _registerLightingProgram even if releaseProgram reentrantly mutates map
  let reentries = 0
  const reentrantBackend = stubBackend({
    releaseProgram() {
      if (reentries++ < 20) {
        srReentrant._lightingPrograms.set(100 + reentries, { id: `re_${reentries}`, program: { id: `re_${reentries}` } })
      }
    }
  })
  const srReentrant = new SceneRenderer(reentrantBackend, null)
  for (let i = 1; i <= 10; i++) {
    const id = `scene_lighting@${i}`
    reentrantBackend.programs.set(id, { id })
    srReentrant._registerLightingProgram(i, id)
  }
  assert.ok(reentries > 0)
})

test('scene-renderer: _buildLightingUniforms preserves LightNode subclass getters while ignoring Object.prototype pollution', () => {
  class FakeLightNode {
    constructor() {
      this._wp = [7, 8, 9]
      this._wd = [0, 1, 0]
      this.intensity = 2.5
      this.lightType = 'directional'
    }
    get worldPosition() { return this._wp }
    get worldDirection() { return this._wd }
  }
  const sr = new SceneRenderer(stubBackend(), null)
  const state = { pass: { uniforms: {} }, lightCount: -1 }
  withPrototypePollution(Object.prototype, {
    worldPosition: [99, 99, 99],
    worldDirection: [1, 0, 0],
    falloff: 12
  }, () => {
    sr._buildLightingUniforms(state, [0, 0, 5], [new FakeLightNode()], [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0)
  })
  assert.deepEqual(Array.from(state.pass.uniforms['u_lights[0].position']), [7, 8, 9])
  assert.deepEqual(Array.from(state.pass.uniforms['u_lights[0].direction']), [0, 1, 0])
  assert.equal(state.pass.uniforms['u_lights[0].intensity'], 2.5)
  assert.equal(state.pass.uniforms['u_lights[0].lightType'], 1)
  assert.equal(state.pass.uniforms['u_lights[0].falloff'], 0)
})

test('scene-renderer: _renderFrame collectPreviousSurfaces ignores Object.prototype.previousFrame/materialId/instances and Array materials', async () => {
  const backend = stubBackend()
  const sr = new SceneRenderer(backend, null)
  await sr.initialize(32, 32)
  const tree = {
    getMeshNodes: () => [{ id: 'm0', meshType: 'sphere', getWorldMatrix: () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }],
    getVolumeNodes: () => [],
    lights: [],
    settings: { ssao: 0, reflections: 0 },
    materials: Object.assign([], { m: { albedoSurface: 'o0', previousFrame: true } }),
    environment: { surface: 'o1' }
  }
  const polluted = {
    previousFrame: true,
    materialId: 'm',
    instances: [{ albedoSurface: 'o2', previousFrame: true }]
  }
  const previous = new Map()
  for (const [key, value] of Object.entries(polluted)) {
    previous.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key))
    Object.defineProperty(Object.prototype, key, {
      value,
      writable: true,
      configurable: true,
      enumerable: false
    })
  }
  try {
    await sr.render(tree, { elapsed: 0 }, 'screen', null, null, null)
  } finally {
    for (const [key, desc] of previous) {
      if (desc) Object.defineProperty(Object.prototype, key, desc)
      else delete Object.prototype[key]
    }
  }
})

test('scene probe state and attachment budget reporting ignore array methods', () => {
  const backend = stubBackend({ capabilities: { maxColorBytesPerSample: 1 } })
  const fail = () => { throw new Error('unexpected array method') }
  const renderer = withPrototypePollution(Array.prototype, { map: fail }, () => new SceneRenderer(backend, null))
  assert.equal(renderer._probeLightingPassStates.length, 6)
  assert.throws(() => withPrototypePollution(Array.prototype, { map: fail, join: fail },
    () => renderer._assertColorBudget()), /colour attachments .*rgba16f \+ rgba16f/)
})

test('indirect lighting uses only own instances and bounded lengths', () => {
  const renderer = new SceneRenderer(stubBackend(), null)
  const means = []
  const gi = { plan(...args) { means[means.length] = args.at(-1) } }
  const plan = nodes => renderer._planGi({}, gi, {}, nodes, true, () => false, 1, false, false)
  const instances = Object.setPrototypeOf(new Array(1), Object.create(Array.prototype, {
    0: { get() { throw new Error('inherited emission') } },
  }))
  plan([{ instances }])
  const invalid = new Proxy([], {
    get(target, key) { return key === 'length' ? Infinity : target[key] },
    has() { throw new Error('unexpected index access') },
  })
  plan([{ instances: invalid }])
  withPrototypePollution(Array.prototype, { some() { throw new Error('unexpected some') } },
    () => plan([{ instances: [{ emission: 1 }] }]))
  assert.deepEqual(means, [false, false, true])
})

test('winding target collection keeps the requested modes without array filtering', () => {
  const renderer = new SceneRenderer(stubBackend({ prepareGeometryTargets() {} }), null)
  const spec = {}
  const batch = { specs: new Map([['scene_mesh_gbuf', spec]]), accept: [], extend: [] }
  withPrototypePollution(Array.prototype, { filter() { throw new Error('unexpected filter') } }, () => {
    renderer._applyWinding(batch, new Set(['back']), new Set(), null)
    renderer._applyWinding(batch, new Set(['front']), new Set(), null)
  })
  assert.deepEqual(spec.targets.map(target => target.cullMode).sort(), ['back', 'front'])
})

test('scene disposal releases forward and deform variants without array iteration', () => {
  const renderer = new SceneRenderer(stubBackend(), null)
  renderer._basePrograms = new Set(['scene_forward_test', 'mesh_deform_test', 'foreign'])
  const released = new Set()
  renderer._releaseProgram = id => released.add(id)
  const original = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator)
  try {
    Object.defineProperty(Array.prototype, Symbol.iterator, {
      configurable: true,
      get() { throw new Error('unexpected iterator') },
    })
    renderer.dispose()
  } finally {
    Object.defineProperty(Array.prototype, Symbol.iterator, original)
  }
  assert.ok(released.has('scene_forward_test'))
  assert.ok(released.has('mesh_deform_test'))
  assert.ok(!released.has('foreign'))
})

for (const method of ['add', Symbol.iterator]) {
  test(`scene-renderer: previous-frame lookup survives late Set ${method === 'add' ? 'add' : 'iteration'} changes`, async () => {
    const backend = stubBackend()
    const sr = new SceneRenderer(backend)
    await sr.initialize(32, 32)
    const tree = {
      getMeshNodes: () => [],
      getVolumeNodes: () => [],
      lights: [],
      settings: { ssao: 0, reflections: 0 },
      environment: { surface: 'o1', previousFrame: true }
    }
    const lookups = []
    const previous = name => {
      lookups.push(name)
      return null
    }
    const original = Set.prototype[method]
    try {
      Set.prototype[method] = method === 'add'
        ? function (name) { return name === 'o1' ? this : original.call(this, name) }
        : function () { return [][Symbol.iterator]() }
      await assert.rejects(sr.render(tree, { elapsed: 0 }, 'screen', null, null, previous),
        /Previous-frame surface 'o1' is unavailable/)
    } finally {
      Set.prototype[method] = original
    }
    assert.deepEqual(lookups, ['o1'])
  })
}

test('scene-renderer: shared previous-frame inputs resolve once and a missing input prunes partial bindings', async () => {
  const backend = stubBackend()
  const sr = new SceneRenderer(backend)
  await sr.initialize(32, 32)
  backend.textures.set('prev1', {})
  const nodes = ['m', 'n'].map(materialId => ({
    id: materialId, meshType: 'sphere', materialId,
    getWorldMatrix: () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  }))
  const tree = {
    getMeshNodes: () => nodes,
    getVolumeNodes: () => [],
    lights: [],
    settings: { ssao: 0, reflections: 0 },
    environment: { surface: 'o1', previousFrame: true },
    materials: {
      m: { albedoSurface: 'o1', previousFrame: true },
      n: { albedoSurface: 'o2', previousFrame: true }
    }
  }
  const lookups = []
  const previous = name => {
    lookups.push(name)
    return name === 'o1' ? 'prev1' : null
  }
  await assert.rejects(sr.render(tree, { elapsed: 0 }, 'screen', null, null, previous),
    /Previous-frame surface 'o2' is unavailable/)
  assert.deepEqual(lookups, ['o1', 'o2'])
  assert.deepEqual(sr._surfaceNames, [])
  assert.deepEqual(Object.keys(sr._frameState.surfaces), [])
})

for (const method of ['has', 'add']) {
  test(`scene-renderer: animated scale keeps both winding modes after Set.${method} changes`, () => {
    const sr = new SceneRenderer(stubBackend())
    const parent = {}
    const mesh = new Set()
    const copies = new Set()
    const original = Set.prototype[method]
    try {
      Set.prototype[method] = () => { throw new Error(`late Set.${method}`) }
      sr._collectWindingModes([{ parent }], [{ channel: 'scale', target: parent }], false, mesh, copies)
    } finally {
      Set.prototype[method] = original
    }
    assert.deepEqual([...mesh], ['front', 'back'])
    assert.equal(copies.size, 0)
  })
}

test('scene-renderer: instance culling remains visible after animated scale supplies both windings', () => {
  const sr = new SceneRenderer(stubBackend())
  const worldMatrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  const node = { instances: [{ worldMatrix, cullMode: 'none' }] }
  const copies = new Set()
  const size = Object.getOwnPropertyDescriptor(Set.prototype, 'size')
  try {
    Object.defineProperty(Set.prototype, 'size', { ...size, get: () => 3 })
    sr._collectWindingModes([node], [{ channel: 'scale', target: node }], false, new Set(), copies)
  } finally {
    Object.defineProperty(Set.prototype, 'size', size)
  }
  assert.deepEqual([...copies], ['front', 'back', 'none'])
})

test('scene-renderer: winding targets survive a zero Set size on new and existing programs', async () => {
  const backend = stubBackend({ prepareGeometryTargets() {} })
  const sr = new SceneRenderer(backend)
  await sr.initialize(32, 32)
  const id = 'scene_mesh_gbuf'
  const program = backend.programs.get(id)
  const spec = {}
  const batch = () => ({ specs: new Map(), extend: [], accept: [] })
  const first = batch()
  first.specs.set(id, spec)
  const extension = batch()
  const ready = batch()
  const size = Object.getOwnPropertyDescriptor(Set.prototype, 'size')
  const apply = (target, modes) => {
    const mesh = new Set(modes)
    const copies = new Set()
    try {
      Object.defineProperty(Set.prototype, 'size', { ...size, get: () => 0 })
      sr._applyWinding(target, mesh, copies, null)
    } finally {
      Object.defineProperty(Set.prototype, 'size', size)
    }
  }
  apply(first, ['front', 'back'])
  assert.deepEqual(spec.targets?.map(target => target.cullMode), ['back', 'front'])
  assert.equal(first.accept.length, 1)
  first.accept[0]()
  apply(extension, ['back', 'none'])
  assert.equal(extension.extend.length, 1)
  const [name, existing, targets] = extension.extend[0]
  assert.equal(name, id)
  assert.equal(existing, program)
  assert.deepEqual(targets.map(target => target.cullMode), ['none'])
  assert.equal(extension.accept.length, 1)
  extension.accept[0]()
  apply(ready, ['front', 'back', 'none'])
  assert.deepEqual(ready.extend, [])
  assert.deepEqual(ready.accept, [])
})

for (const key of ['size', Symbol.iterator]) {
  test(`scene-renderer: staging awaits both shaders before acceptance despite late Map ${String(key)} changes`, async () => {
    const events = []
    const sr = new SceneRenderer(stubBackend({
      async compileProgram(id) {
        events.push(id)
        await Promise.resolve()
        events.push(`built ${id}`)
      }
    }))
    const specs = new Map([['scene_ssao', {}], ['scene_ssr', {}]])
    const original = Object.getOwnPropertyDescriptor(Map.prototype, key)
    try {
      const replacement = key === 'size' ? { get: () => 0 } : { value: () => [][Symbol.iterator]() }
      Object.defineProperty(Map.prototype, key, { ...original, ...replacement })
      const staged = await sr._stage({ specs, accept: [() => events.push('accept')], extend: [] })
      staged.install()
    } finally {
      Object.defineProperty(Map.prototype, key, original)
    }
    assert.deepEqual(events, ['scene_ssao', 'built scene_ssao', 'scene_ssr', 'built scene_ssr', 'accept'])
  })
}

test('scene-renderer: a zero Map size cannot skip deferred program compilation on the first frame', async () => {
  const backend = stubBackend()
  const sr = new SceneRenderer(backend)
  await sr.initialize(32, 32, true)
  const tree = {
    getMeshNodes: () => [],
    getVolumeNodes: () => [],
    lights: [],
    settings: { ssao: 1, reflections: 1 }
  }
  const original = Object.getOwnPropertyDescriptor(Map.prototype, 'size')
  try {
    Object.defineProperty(Map.prototype, 'size', { ...original, get: () => 0 })
    await sr.render(tree, { elapsed: 0 })
  } finally {
    Object.defineProperty(Map.prototype, 'size', original)
  }
  for (const id of ['scene_ssao', 'scene_ssr']) {
    assert.ok(backend.programs.has(id))
    assert.ok(sr._basePrograms.has(id))
  }
})
