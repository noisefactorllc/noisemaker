import assert from 'node:assert/strict'
import test from 'node:test'
import { GiLightingPrograms, OwnPrograms } from '../src/rendering/own-programs.js'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import { WorldBodies } from '../src/rendering/world-bodies.js'
import { LoopBoxes, WorldGrid } from '../src/rendering/world-grid.js'

function withArrayPrototypePollution(keys, fn) {
  const saved = []
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    saved[i] = [key, Object.getOwnPropertyDescriptor(Array.prototype, key)]
  }
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    const isIndex = typeof key === 'string' && /^\d+$/.test(key)
    Object.defineProperty(Array.prototype, key, isIndex
      ? {
        __proto__: null,
        configurable: true,
        get() { throw new Error(`poisoned Array.prototype[${key}] get`) },
        set() { throw new Error(`poisoned Array.prototype[${key}] set`) },
      }
      : {
        __proto__: null,
        configurable: true,
        writable: true,
        value() { throw new Error(`poisoned Array.prototype.${String(key)}`) },
      })
  }
  try {
    return fn()
  } finally {
    for (let i = saved.length - 1; i >= 0; i--) {
      const key = saved[i][0]
      const desc = saved[i][1]
      if (desc) Object.defineProperty(Array.prototype, key, Object.assign(Object.create(null), desc))
      else delete Array.prototype[key]
    }
  }
}

function pushOwn(list, item) {
  Object.defineProperty(list, list.length, {
    __proto__: null,
    value: item,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

test('OwnPrograms and GiLightingPrograms survive Array.prototype iterator and index pollution', () => {
  const programs = new Map()
  const releasedBackend = []
  const backend = {
    programs,
    releaseProgram(program) { pushOwn(releasedBackend, program) },
  }

  const own = new OwnPrograms(backend)
  const gi = new GiLightingPrograms(backend, 'gi_guide', GiLightingPrograms.nextGeneration())
  const releasedOwn = []
  const releasedGi = []

  withArrayPrototypePollution([Symbol.iterator, 'push', 'pop', '0', '1', '2'], () => {
    const batch1 = { specs: new Map(), accept: [] }
    own.plan(batch1, 'prog_a', { fragment: 'a' }, 1)
    programs.set('prog_a', { tag: 'a' })
    batch1.accept[0]()
    assert.equal(own.has('prog_a', 1), true)
    own.release((id) => pushOwn(releasedOwn, id))

    // Fill > MAX_GI_LIGHTING_PROGRAMS (8) across batches to trigger eviction + install + release.
    for (let count = 1; count <= 9; count++) {
      const batch = { specs: new Map(), accept: [] }
      gi.plan(batch, count, false, () => `frag_${count}`, 1)
      for (const id of batch.specs.keys()) programs.set(id, { tag: id })
      for (let i = 0; i < batch.accept.length; i++) batch.accept[i]()
    }
    gi.release((id) => pushOwn(releasedGi, id))
  })

  assert.deepEqual(releasedOwn, ['prog_a'])
  assert.equal(releasedBackend.length, 1)
  assert.equal(releasedGi.length, 8)
})

test('VolumeRenderer.buildVolumePasses survives Array.prototype and Object.prototype descriptor pollution', () => {
  const meshRenderer = {
    getGeometry() {
      return { meshId: 'box_1', vertexCount: 36, texWidth: 64 }
    },
  }
  const identity = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ])
  const camera = {
    fov: 60,
    getViewMatrix() { return identity },
    getProjectionMatrix() { return identity },
  }
  const renderer = new VolumeRenderer(meshRenderer)
  const volumeNodes = [
    {
      surface: 'vol0',
      threshold: 0.4,
      mode: 'voxel',
      getWorldMatrix() { return identity },
    },
  ]
  const materials = {}
  // Pre-warm variant mat4s outside Symbol.iterator poison since mat4.create() lives in linalg.js.
  renderer.buildVolumePasses([], materials, camera, 128, 128)

  let passCount = 0
  let mode = -1
  const prevGet = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
  try {
    Object.defineProperty(Object.prototype, 'get', {
      __proto__: null,
      configurable: true,
      writable: true,
      value() { return undefined },
    })
    withArrayPrototypePollution([Symbol.iterator, 'push', 'pop', 'map', 'filter', '0', '1'], () => {
      const passes = renderer.buildVolumePasses(volumeNodes, materials, camera, 128, 128)
      passCount = passes.length
      mode = passes[0].uniforms.u_mode
    })
  } finally {
    if (prevGet) Object.defineProperty(Object.prototype, 'get', prevGet)
    else delete Object.prototype.get
  }

  assert.equal(passCount, 1)
  assert.equal(mode, 1)
})

test('WorldBodies.collect handles flat, squashed, and normal meshes without Array.prototype map/indexOf/iterator', () => {
  const bodies = new WorldBodies()
  const identity = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ])
  const squashed = new Float32Array([
    1, 0, 0, 0,
    0, 1e-6, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ])
  const meshNodes = [
    {
      id: 'plane1',
      meshType: 'plane',
      meshParams: { width: 2, height: 2 },
      getWorldMatrix() { return identity },
    },
    {
      id: 'box1',
      meshType: 'box',
      meshParams: { size: [2, 2, 2] },
      getWorldMatrix() { return squashed },
    },
  ]
  const materialOf = () => ({ baseColor: [0.5, 0.5, 0.5], metallic: 0, emission: 0 })

  let count = 0
  let nodeCount = 0
  let changed = false
  withArrayPrototypePollution([Symbol.iterator, 'indexOf', 'map', 'filter', 'push', 'pop', '0', '1', '2'], () => {
    bodies.collect(meshNodes, materialOf)
    count = bodies.count
    nodeCount = bodies.nodeCount
    changed = bodies.changed
  })

  assert.equal(count, 2)
  assert.ok(nodeCount > 0)
  assert.equal(changed, true)
})

test('WorldBodies.collect bounds malicious Proxy length without hanging', () => {
  const bodies = new WorldBodies()
  const hostile = new Proxy([], {
    get(target, prop, receiver) {
      if (prop === 'length') return Infinity
      return Reflect.get(target, prop, receiver)
    },
  })
  bodies.collect(hostile)
  assert.equal(bodies.count, 0)
})

test('LoopBoxes and WorldGrid survive Array.prototype fill/some/splice/lastIndexOf/iterator pollution', () => {
  const loop = new LoopBoxes()
  const grid = new WorldGrid()

  // 4 flat bodies (1 huge floor + 3 smaller plates) plus 1 small cube so _setAside exercises splice, lastIndexOf, and floor clamping.
  const bodies = {
    count: 5,
    boxes: new Float64Array([
      -100, -0.01, -100, 100, 0.01, 100,
      -2, -0.01, -2, 2, 0.01, 2,
      -3, -0.01, -3, 3, 0.01, 3,
      -4, -0.01, -4, 4, 0.01, 4,
      -1, 0, -1, 1, 2, 1,
    ]),
    flats: new Float64Array([200, 4, 6, 8, 0]),
  }

  let changed1 = false
  let changed2 = true
  let holds = false
  let probeCount = 0
  withArrayPrototypePollution([Symbol.iterator, 'fill', 'some', 'splice', 'lastIndexOf', 'push', 'pop', '0', '1', '2'], () => {
    loop.widen(bodies)
    holds = loop.holds(bodies)
    changed1 = grid.fit(loop)
    changed2 = grid.fit(loop)
    probeCount = grid.count
  })

  assert.equal(holds, true)
  assert.equal(changed1, true)
  assert.equal(changed2, false)
  assert.ok(probeCount >= 8)
})
