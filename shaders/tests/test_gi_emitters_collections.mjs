import test from 'node:test'
import assert from 'node:assert/strict'
import { EmitterSet, MAX_EMITTERS } from '../src/rendering/gi-emitters.js'
import { mat4 } from '../src/scene/linalg.js'

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_LENGTH_DESC = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')

function withPoisonedProtos(options, fn) {
  const {
    map = false,
    set = false,
    setClearOnly = false,
    setLookupOnly = false,
    weakMap = false,
    typedArrayLength = false,
  } = options
  const originals = []
  const patch = (target, key, desc) => {
    originals.push([target, key, Object.getOwnPropertyDescriptor(target, key)])
    Object.defineProperty(target, key, desc)
  }
  const failMethod = label => ({
    configurable: true,
    writable: true,
    value() {
      throw new Error(`unexpected prototype call: ${label}`)
    },
  })

  if (map) {
    patch(Map.prototype, 'get', failMethod('Map.get'))
    patch(Map.prototype, 'has', failMethod('Map.has'))
    patch(Map.prototype, 'set', failMethod('Map.set'))
  }
  if (set) {
    patch(Set.prototype, 'add', failMethod('Set.add'))
    patch(Set.prototype, 'clear', failMethod('Set.clear'))
    patch(Set.prototype, 'has', failMethod('Set.has'))
  } else {
    if (setClearOnly) patch(Set.prototype, 'clear', failMethod('Set.clear'))
    if (setLookupOnly) {
      patch(Set.prototype, 'add', failMethod('Set.add'))
      patch(Set.prototype, 'has', failMethod('Set.has'))
    }
  }
  if (weakMap) {
    patch(WeakMap.prototype, 'get', failMethod('WeakMap.get'))
    patch(WeakMap.prototype, 'set', failMethod('WeakMap.set'))
  }
  if (typedArrayLength) {
    patch(TYPED_ARRAY_PROTO, 'length', {
      configurable: true,
      get() {
        throw new Error('unexpected prototype getter: TypedArray.length')
      },
    })
  }

  try {
    return fn()
  } finally {
    for (let i = originals.length - 1; i >= 0; i--) {
      const [target, key, desc] = originals[i]
      if (desc) Object.defineProperty(target, key, desc)
      else delete target[key]
    }
  }
}

function makeChainNode(depth, props) {
  let proto = props
  for (let i = 0; i < depth; i++) {
    proto = Object.create(proto)
  }
  return Object.create(proto)
}

function makeInstancedNode(count) {
  const instances = []
  for (let i = 0; i < count; i++) {
    instances.push({ worldMatrix: mat4.create() })
  }
  return {
    id: 'instanced-emitter',
    materialId: 'm',
    meshType: 'box',
    meshParams: { size: [1, 1, 1] },
    getWorldMatrix() {
      return mat4.create()
    },
    instances,
  }
}

test('inherited emitter property lookup preserves depth bounds, receiver binding, and cycle protection under Set prototype replacement', () => {
  let receiver = null
  const baseProto = {
    materialId: 'm',
    meshType: 'box',
    meshParams: { size: [2, 2, 2] },
    getWorldMatrix() {
      receiver = this
      return mat4.create()
    },
  }
  const withinBound = makeChainNode(62, baseProto)
  const beyondBound = makeChainNode(63, baseProto)

  const cycleTarget = {}
  let cycleProxy = null
  const cyclePeer = new Proxy({}, {
    getPrototypeOf() {
      return cycleProxy
    },
  })
  cycleProxy = new Proxy(cycleTarget, {
    getPrototypeOf() {
      return cyclePeer
    },
  })

  const set = new EmitterSet()
  const materials = { m: { emission: 2 } }

  withPoisonedProtos({ setLookupOnly: true }, () => {
    set.collect([withinBound, beyondBound, cycleProxy], materials, [0, 0, 0])
    assert.equal(set.count, 1)
    assert.equal(set.has(withinBound), true)
    assert.equal(set.has(beyondBound), false)
    assert.equal(set.has(cycleProxy), false)
  })

  assert.equal(receiver, withinBound)
  assert.equal(set.owners[0].node, withinBound)
  assert.equal(set.owners[0].index, -1)
})

test('EmitterSet.clear resets only retained per-frame state under Set.prototype.clear replacement', () => {
  const single = {
    id: 'single-emitter',
    materialId: 'm',
    meshType: 'box',
    getWorldMatrix() {
      return mat4.create()
    },
  }
  const instanced = makeInstancedNode(2)
  const set = new EmitterSet()
  const initialData = set.data
  const initialCentres = set.centres
  const initialOwners = set.owners
  const initialTextures = set.textures

  set.collect([single, instanced], { m: { emission: 1, albedoSurface: 'o1', uvScale: [2, 3], uvOffset: [0.5, 0.25] } }, [0, 0, 0])
  assert.equal(set.count, 3)
  assert.equal(set.textureCount, 1)
  assert.equal(set.owners[0].node, single)
  assert.equal(set.owners[1].node, instanced)
  assert.equal(set.owners[2].node, instanced)
  assert.equal(set.textures[0].surface, 'o1')

  withPoisonedProtos({ setClearOnly: true }, () => {
    set.clear()
  })

  assert.equal(set.count, 0)
  assert.equal(set.overflow, false)
  assert.equal(set.textureCount, 0)
  assert.equal(set.has(single), false)
  assert.equal(set.has(instanced), false)
  assert.equal(set.copies(instanced), undefined)
  assert.equal(set.owners[0].node, null)
  assert.equal(set.owners[1].node, null)
  assert.equal(set.owners[2].node, null)
  assert.equal(set.textures[0].surface, null)
  assert.deepEqual([...set.textures[0].uvScale], [1, 1])
  assert.deepEqual([...set.textures[0].uvOffset], [0, 0])
  assert.equal(set.data, initialData)
  assert.equal(set.centres, initialCentres)
  assert.equal(set.owners, initialOwners)
  assert.equal(set.textures, initialTextures)
})

test('repeated frame collection preserves instanced copy buffer identity, zeroes stale flags, and isolates material cache under collection prototype replacement', () => {
  const single = {
    id: 'single',
    materialId: 'm',
    meshType: 'sphere',
    getWorldMatrix() {
      return mat4.create()
    },
  }
  const instanced = makeInstancedNode(2)
  const set = new EmitterSet()

  let materialLookups = 0
  const materialsFrame1 = {}
  Object.defineProperty(materialsFrame1, 'm', {
    enumerable: true,
    get() {
      materialLookups += 1
      return { emission: 1 }
    },
  })

  let frame1Copies
  withPoisonedProtos({ map: true, set: true, weakMap: true, typedArrayLength: true }, () => {
    set.collect([single, instanced], materialsFrame1, [0, 0, 0])
    assert.equal(set.count, 3)
    assert.equal(set.has(single), true)
    assert.equal(set.has(instanced), true)
    frame1Copies = set.copies(instanced)
  })
  assert.equal(materialLookups, 1)
  assert.equal(TYPED_ARRAY_LENGTH_DESC.get.call(frame1Copies), 2)
  assert.deepEqual([...frame1Copies], [1, 1])

  instanced.instances[0].emission = 0
  instanced.instances[1].emission = 2
  let frame2Copies
  withPoisonedProtos({ map: true, set: true, weakMap: true, typedArrayLength: true }, () => {
    set.collect([single, instanced], { m: { emission: 0 } }, [0, 0, 0])
    assert.equal(set.count, 1)
    assert.equal(set.has(single), false)
    assert.equal(set.has(instanced), true)
    frame2Copies = set.copies(instanced)
  })
  assert.equal(frame2Copies, frame1Copies)
  assert.deepEqual([...frame2Copies], [0, 1])
  assert.equal(set.owners[0].node, instanced)
  assert.equal(set.owners[0].index, 1)
  assert.equal(set.owners[1].node, null)
  assert.equal(set.owners[2].node, null)

  instanced.instances.push({ worldMatrix: mat4.create(), emission: 3 })
  instanced.instances[0].emission = 1
  instanced.instances[1].emission = 0
  let frame3Copies
  withPoisonedProtos({ map: true, set: true, weakMap: true, typedArrayLength: true }, () => {
    set.collect([instanced], { m: { emission: 0 } }, [0, 0, 0])
    assert.equal(set.count, 2)
    frame3Copies = set.copies(instanced)
  })
  assert.notEqual(frame3Copies, frame1Copies)
  assert.deepEqual([...frame3Copies], [1, 0, 1])

  withPoisonedProtos({ map: true, set: true, weakMap: true, typedArrayLength: true }, () => {
    set.collect([], {}, [0, 0, 0])
    assert.equal(set.count, 0)
    assert.equal(set.has(instanced), false)
    assert.equal(set.copies(instanced), undefined)
  })
  assert.equal(set.owners[0].node, null)
  assert.equal(set.owners[1].node, null)

  instanced.instances[0].emission = 0
  instanced.instances[1].emission = 1
  instanced.instances[2].emission = 0
  let frame5Copies
  withPoisonedProtos({ map: true, set: true, weakMap: true, typedArrayLength: true }, () => {
    set.collect([instanced], { m: { emission: 0 } }, [0, 0, 0])
    assert.equal(set.count, 1)
    frame5Copies = set.copies(instanced)
  })
  assert.equal(frame5Copies, frame3Copies)
  assert.deepEqual([...frame5Copies], [0, 1, 0])
})

test('exact emitter count and overflow cleanup hold across MAX_EMITTERS boundary under collection prototype replacement', () => {
  const crowded = makeInstancedNode(MAX_EMITTERS + 2)
  const set = new EmitterSet()

  withPoisonedProtos({ map: true, set: true, weakMap: true, typedArrayLength: true }, () => {
    set.collect([crowded], { m: { emission: 1 } }, [0, 0, 0])
    assert.equal(set.count, MAX_EMITTERS)
    assert.equal(set.overflow, true)
    assert.equal(set.has(crowded), true)
    const copies = set.copies(crowded)
    assert.equal(copies[0], 1)
    assert.equal(copies[MAX_EMITTERS - 1], 1)
    assert.equal(copies[MAX_EMITTERS], 0)
    assert.equal(copies[MAX_EMITTERS + 1], 0)
  })

  const single = {
    id: 'after-overflow',
    materialId: 'm',
    meshType: 'box',
    getWorldMatrix() {
      return mat4.create()
    },
  }
  withPoisonedProtos({ map: true, set: true, weakMap: true, typedArrayLength: true }, () => {
    set.collect([single], { m: { emission: 1 } }, [0, 0, 0])
    assert.equal(set.count, 1)
    assert.equal(set.overflow, false)
    assert.equal(set.has(crowded), false)
    assert.equal(set.has(single), true)
  })
  assert.equal(set.owners[0].node, single)
  assert.equal(set.owners[MAX_EMITTERS - 1].node, null)
})
