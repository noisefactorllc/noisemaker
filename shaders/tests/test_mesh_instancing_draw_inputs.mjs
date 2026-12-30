import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import {
  MAX_INSTANCES_PER_DRAW,
  MAX_INSTANCES_PER_SCENE,
  instancedDraws,
  planInstancedBatches,
  validateSceneInstancingBudget
} from '../src/rendering/mesh-instancing.js'
import { mat4 } from '../src/scene/linalg.js'

function entry(instances) {
  return {
    node: { getWorldMatrix: () => mat4.create() },
    material: {},
    handle: { meshId: 'box', vertexCount: 3 },
    instances
  }
}

test('the first instance count controls both the vertex budget and packing', () => {
  const instances = [{}]
  const input = entry(instances)
  input.node.getWorldMatrix = () => {
    instances.push({})
    return mat4.create()
  }
  const plan = planInstancedBatches([input], { maxSubmittedVertices: 3 })
  assert.equal(plan.totalInstances, 1)
  assert.equal(plan.submittedVertices, 3)
  assert.equal(plan.draws[0].instanceCount, 1)
})

test('budget depth and copy multiplication use the same multiplier extent', () => {
  let reads = 0
  const multipliers = new Proxy([2, 3], {
    get(target, key) {
      if (key === 'length') return ++reads === 1 ? 1 : 2
      return target[key]
    }
  })
  const budget = validateSceneInstancingBudget({ leaves: [{ multipliers }], maxNestingDepth: 1 })
  assert.equal(budget.totalInstances, 2)
  assert.equal(reads, 1)
})

test('draw splits and both windings share the same group values and key', () => {
  const values = {
    start: 4, positive: MAX_INSTANCES_PER_DRAW + 1, negative: 2,
    handle: { meshId: 'box' }, materialShader: 'mesh', reflectorMode: 'mesh',
    albedoSurface: 'albedo', previousFrame: true, deformationKey: '', deform: {}, forward: {}
  }
  const group = {}
  for (const [key, value] of Object.entries(values)) {
    let read = false
    Object.defineProperty(group, key, {
      get() {
        assert.equal(read, false, key)
        read = true
        return value
      }
    })
  }
  const draws = instancedDraws([group], 'back', false)
  assert.deepEqual(draws.map(d => [d.instanceOffset, d.instanceCount, d.cullMode]), [
    [4, MAX_INSTANCES_PER_DRAW, 'back'], [4 + MAX_INSTANCES_PER_DRAW, 1, 'back'],
    [5 + MAX_INSTANCES_PER_DRAW, 2, 'front']
  ])
  for (const draw of draws) {
    assert.equal(draw.program, 'mesh')
    assert.equal(draw.handle, values.handle)
    assert.equal(draw.deform, values.deform)
    assert.equal(draw.forward, values.forward)
    assert.equal(draw.albedoSurface, 'albedo')
    assert.equal(draw.previousFrame, true)
    assert.ok(draw.batchKey.includes('scene_prev_albedo'))
  }
})

test('draws ignore inherited options, non-record views and invalid extents', () => {
  const proto = { get recordCullOverride() { throw new Error('inherited cull') } }
  const group = Object.assign(Object.create(proto), {
    start: 0, positive: 1, negative: 0, materialShader: 'mesh', handle: { meshId: 'box' }
  })
  const view = runInNewContext('new DataView(new ArrayBuffer(8))')
  Object.assign(view, group)
  const draws = instancedDraws([view, { ...group, negative: -1 }, {
    ...group, positive: MAX_INSTANCES_PER_SCENE + 1
  }, group], 'back', false)
  assert.equal(draws.length, 1)
  assert.equal(draws[0].cullMode, 'back')
})

test('packing writes the supplied float subview without invoking subclass methods', () => {
  class Stream extends Float32Array {
    set() { throw new Error('shadow set') }
    get length() { throw new Error('shadow length') }
  }
  const input = entry([{}])
  const { packedData } = planInstancedBatches([input])
  const storage = new Float32Array(packedData.length + 2).fill(-2)
  const reusableBuffer = new Stream(storage.buffer, 4, packedData.length)
  const plan = planInstancedBatches([input], { reusableBuffer })
  assert.equal(plan.packedData.buffer, storage.buffer)
  assert.equal(plan.packedData.length, packedData.length)
  assert.equal(storage[0], -2)
  assert.equal(storage[1], 1)
  assert.equal(storage.at(-1), -2)
})

test('view objects cannot stand in for instance records', () => {
  for (const view of [new Uint8Array(1), runInNewContext('new DataView(new ArrayBuffer(4))')]) {
    assert.throws(() => planInstancedBatches([entry([view])]), { code: 'ERR_SCENE_INSTANCE_RECORD' })
  }
})

test('sparse paths use own indices and keep the original validation error', () => {
  const indexPath = new Array(2)
  indexPath[0] = 7
  const proto = Object.create(Array.prototype)
  Object.defineProperty(proto, 1, { get() { throw new Error('inherited path') } })
  Object.setPrototypeOf(indexPath, proto)
  indexPath.join = () => { throw new Error('shadow join') }
  let reads = 0
  const baseColor = new Proxy([1], {
    get(target, key) {
      if (key === 'length') return ++reads === 1 ? 1 : 3
      return target[key]
    }
  })
  assert.throws(() => planInstancedBatches([entry([{ indexPath, baseColor }])]), {
    code: 'ERR_SCENE_INSTANCE_RECORD', message: /\[7,\].*expects 3 components, got 1/
  })
  assert.equal(reads, 1)
})

test('packing ignores an own set method on an ordinary stream', () => {
  const input = entry([{}])
  const { packedData } = planInstancedBatches([input])
  packedData.set = () => { throw new Error('own set') }
  packedData[0] = 0
  const next = planInstancedBatches([input], { reusableBuffer: packedData, previousCount: 1 })
  assert.equal(next.packedData, packedData)
  assert.equal(next.packedData[0], 1)
  assert.equal(next.dirty, true)
})
