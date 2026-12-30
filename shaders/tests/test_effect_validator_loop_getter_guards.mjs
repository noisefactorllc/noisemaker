import assert from 'node:assert/strict'
import test from 'node:test'

import { validateEffectDefinition } from '../src/runtime/effect-validator.js'

test('effect-validator.js reads global, layout, and source properties once and avoids O(N^2) layout getter re-reads', () => {
  let globalEntryReads = 0
  let typeReads = 0
  let defaultReads = 0
  let minReads = 0
  let maxReads = 0
  let uniformReads = 0
  let choicesReads = 0
  let orderReads = 0
  let uiControlReads = 0
  let texturesReads = 0
  let textures3dReads = 0
  let extTexReads = 0
  let layoutNameReads = 0
  let layoutSlotReads = 0
  let layoutCompReads = 0
  let dflt0Reads = 0

  const dfltVec = [0.5, 0.5]
  Object.defineProperty(dfltVec, 0, {
    enumerable: true,
    configurable: true,
    get() {
      dflt0Reads += 1
      return 0.5
    }
  })

  const vecGlobal = {
    get type() { typeReads += 1; return 'vec2' },
    get default() { defaultReads += 1; return dfltVec },
    get min() { minReads += 1; return [0, 0] },
    get max() { maxReads += 1; return [1, 1] },
    get uniform() { uniformReads += 1; return 'u_vec' },
    ui: {
      get control() { uiControlReads += 1; return 'slider' }
    }
  }
  const choiceGlobal = {
    type: 'int',
    default: 0,
    get choices() { choicesReads += 1; return { a: 0, b: 1 } },
    get displayOrder() { orderReads += 1; return ['a', 'b'] }
  }
  const globals = {
    get v() { globalEntryReads += 1; return vecGlobal },
    mode: choiceGlobal
  }
  const makeLayoutEntry = (name, slot, components, track = false) => ({
    get name() { if (track) layoutNameReads += 1; return name },
    get slot() { if (track) layoutSlotReads += 1; return slot },
    get components() { if (track) layoutCompReads += 1; return components }
  })

  let persistentReads = 0
  let passInputsReads = 0
  let passOutputsReads = 0
  const def = {
    name: 'TestEffect',
    tiling: 'exact',
    globals,
    get textures() {
      texturesReads += 1
      return {
        t0: {
          format: 'rgba8unorm',
          get persistent() { persistentReads += 1; return false }
        }
      }
    },
    get textures3d() { textures3dReads += 1; return {} },
    get externalTexture() { extTexReads += 1; return 'ext0' },
    passes: [
      {
        program: 'p0',
        get inputs() { passInputsReads += 1; return { u_in: 'ext0' } },
        get outputs() { passOutputsReads += 1; return { color: 't0' } }
      },
      { program: 'p1', inputs: { u_in: 't0' }, outputs: { color: 'outputTex' } }
    ],
    uniformLayout: [
      makeLayoutEntry('a', 0, 'x', true),
      makeLayoutEntry('b', 0, 'y'),
      makeLayoutEntry('c', 0, 'z')
    ]
  }

  const errors = validateEffectDefinition(def)
  assert.deepEqual(errors, [])
  assert.equal(globalEntryReads, 1)
  assert.equal(typeReads, 1)
  assert.equal(defaultReads, 1)
  assert.equal(minReads, 1)
  assert.equal(maxReads, 1)
  assert.equal(uniformReads, 1)
  assert.equal(choicesReads, 1)
  assert.equal(orderReads, 1)
  assert.equal(uiControlReads, 1)
  assert.equal(dflt0Reads, 1)
  assert.equal(texturesReads, 1)
  assert.equal(textures3dReads, 1)
  assert.equal(extTexReads, 1)
  assert.equal(persistentReads, 1)
  assert.equal(passInputsReads, 1)
  assert.equal(passOutputsReads, 1)
  assert.equal(layoutNameReads, 1)
  assert.equal(layoutSlotReads, 1)
  assert.equal(layoutCompReads, 1)
})

test('effect-validator.js bounds array loops under growing getters and guards pass.blend TOCTOU slot deletion', () => {
  // 1. Growing tags / passes / workgroups / uniformLayout / displayOrder / enabledBy arrays stop at initial length.
  const tags = ['noise']
  Object.defineProperty(tags, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (tags.length < 2) tags.push('not_a_real_tag')
      return 'noise'
    }
  })

  const workgroups = [1]
  Object.defineProperty(workgroups, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (workgroups.length < 2) workgroups.push(-5)
      return 1
    }
  })

  const passes = [{ program: 'p0', workgroups }]
  Object.defineProperty(passes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (passes.length < 2) passes.push({ program: 123 })
      return { program: 'p0', workgroups }
    }
  })

  const uniformLayout = [{ name: 'a', slot: 0, components: 'x' }]
  Object.defineProperty(uniformLayout, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (uniformLayout.length < 2) uniformLayout.push({ name: 'bad', slot: -1, components: 'zzz' })
      return { name: 'a', slot: 0, components: 'x' }
    }
  })

  const displayOrder = ['a']
  Object.defineProperty(displayOrder, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (displayOrder.length < 2) displayOrder.push('missing_choice')
      return 'a'
    }
  })

  const enabledAnd = ['mode']
  Object.defineProperty(enabledAnd, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (enabledAnd.length < 2) enabledAnd.push('unknown_global')
      return 'mode'
    }
  })

  const errors = validateEffectDefinition({
    name: 'BoundedTest',
    tags,
    passes,
    uniformLayout,
    globals: {
      mode: {
        type: 'int',
        default: 0,
        choices: { a: 0 },
        displayOrder,
        ui: { enabledBy: { and: enabledAnd } }
      }
    }
  })
  assert.deepEqual(errors, [])

  // 2. pass.blend slot 0 getter deleting slot 1 must not read inherited slot 1 getter.
  let inheritedSlot1Reads = 0
  const blendProto = Object.create(Array.prototype)
  Object.defineProperty(blendProto, 1, {
    enumerable: true,
    configurable: true,
    get() {
      inheritedSlot1Reads += 1
      return 'ONE'
    }
  })
  const blend = ['SRC_ALPHA', 'ONE']
  Object.setPrototypeOf(blend, blendProto)
  Object.defineProperty(blend, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete blend[1]
      return 'SRC_ALPHA'
    }
  })
  const blendErrors = validateEffectDefinition({
    name: 'BlendTest',
    passes: [{ program: 'p0', blend }]
  })
  assert.equal(inheritedSlot1Reads, 0)
  assert.ok(blendErrors.some(msg => msg.includes('"blend" must be a boolean or [src, dst]')))
})
