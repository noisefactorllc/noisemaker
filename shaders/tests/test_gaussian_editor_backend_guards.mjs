import assert from 'node:assert/strict'
import test from 'node:test'

import { Backend } from '../src/runtime/backend.js'
import { createGaussianEditor, gaussianEdit } from '../src/renderer/gaussian-editor.js'
import { GpuMemoryBudget } from '../src/runtime/gpu-memory-budget.js'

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

test('gaussian-editor.js guards moveCenter TOCTOU slot deletion and bounds apply irNodes loop', async () => {
  const dsl = 'search synth\nscene(group(id: "g1", pos: [0, 0, 0])).write(o0)\nrender(o0)\n'
  const node = { id: 'g1', position: [0, 0, 0] }
  const sceneTree = { root: { id: 'root' }, getById: id => (id === 'g1' ? node : null) }
  const pipeline = { backend: {}, graph: {} }
  const moved = []
  const resource = {
    id: 'res1',
    kind: 'gaussians',
    disposed: false,
    attributes: { scale: {}, rotation: {} },
    _views: new Set(),
    budget: new GpuMemoryBudget(),
    moveCenterByIdentity: async (_id, pos) => { moved.push(pos) }
  }
  let capturedApply = null
  const renderer = {
    currentDsl: dsl,
    pipeline,
    sceneTree,
    getPointResource: id => (id === resource.id ? resource : null),
    compile: async (nextDsl, opts) => {
      capturedApply = opts?.[gaussianEdit]
      return nextDsl
    }
  }

  const editor = createGaussianEditor(renderer, resource, { objectId: 1, birthId: 1 }, 'g1')

  // 1. moveCenter TOCTOU: slot 0 getter deleting slot 1 must not read inherited prototype slot 1.
  let protoReads = 0
  const proto = Object.create(Array.prototype)
  Object.defineProperty(proto, 1, {
    get() {
      protoReads += 1
      return 2
    }
  })
  const pos = [1, 2, 3]
  Object.setPrototypeOf(pos, proto)
  Object.defineProperty(pos, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete pos[1]
      return 1
    }
  })
  assert.throws(() => editor.moveCenter(pos), TypeError)
  assert.equal(protoReads, 0)

  // 2. apply() bounds irNodes loop to initial length under growing getter.
  await editor.moveCenter([1, 2, 3])
  assert.equal(typeof capturedApply, 'function')
  const growingNodes = [{ type: 'mesh', id: 'other' }]
  Object.defineProperty(growingNodes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (growingNodes.length < 2) {
        growingNodes.push({ type: 'group', id: 'g1', transform: { position: [9, 9, 9] } })
      }
      return { type: 'mesh', id: 'other' }
    }
  })
  await assert.rejects(
    capturedApply({
      id: 'g',
      source: 'search synth\nscene(group(id: "g1", pos: [1, 2, 3])).write(o0)\nrender(o0)\n',
      compiledAt: 1,
      sceneIR: { nodes: growingNodes }
    }),
    /compiled target group transform/
  )
})

test('backend.js bounds byte-layout and executePasses loops and validates TypedArrays intrinsically', () => {
  const backend = new Backend(null)
  backend._resolveUniformAlias = (name, uniforms) => (Object.hasOwn(uniforms, name) ? uniforms[name] : undefined)

  // 1. Growing byte-layout entries array stops at initial length in _byteLayoutSize and _writeByteUniforms.
  const entries = [{ name: 'u_a', offset: 0, size: 4, type: 'f32' }]
  Object.defineProperty(entries, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (entries.length < 2) entries.push({ name: 'u_b', offset: 16, size: 16, type: 'vec4<f32>' })
      return { name: 'u_a', offset: 0, size: 4, type: 'f32' }
    }
  })
  assert.equal(backend._byteLayoutSize(entries), 16)

  const writeEntries = [{ name: 'u_a', offset: 0, size: 4, type: 'f32' }]
  Object.defineProperty(writeEntries, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (writeEntries.length < 2) writeEntries.push({ name: 'u_b', offset: 4, size: 4, type: 'f32' })
      return { name: 'u_a', offset: 0, size: 4, type: 'f32' }
    }
  })
  const dv = new DataView(new ArrayBuffer(16))
  backend._writeByteUniforms(dv, { u_a: 3, u_b: 9 }, writeEntries)
  assert.equal(dv.getFloat32(0, true), 3)
  assert.equal(dv.getFloat32(4, true), 0)

  // 2. Detached / shrunk-RAB / BigInt / spoofed-buffer TypedArrays rejected safely.
  const spoofDetached = detachTypedArray(Float32Array, [5, 6], 2)
  Object.defineProperty(spoofDetached, 'buffer', { value: { detached: false }, configurable: true })
  assert.equal(backend._isUniformArray(spoofDetached), false)
  assert.equal(backend._isUniformArray(makeShrunkRabTypedArray(Float32Array, [5, 6], 2)), false)
  assert.equal(backend._isUniformArray(new BigInt64Array([1n, 2n])), false)

  // Valid SharedArrayBuffer TypedArray with throwing .length getter writes correctly.
  const sab = new Float32Array(new SharedArrayBuffer(8))
  sab.set([7, 8])
  Object.defineProperty(sab, 'length', {
    get() { throw new Error('length getter must not run on TypedArray') },
    configurable: true
  })
  const dv2 = new DataView(new ArrayBuffer(16))
  backend._writeByteUniforms(dv2, { u_v: sab }, [{ name: 'u_v', offset: 0, size: 8, type: 'vec2<f32>' }])
  assert.equal(dv2.getFloat32(0, true), 7)
  assert.equal(dv2.getFloat32(4, true), 8)

  // 3. Growing executePasses array stops at initial length.
  const seenPasses = []
  backend.executePass = (p) => seenPasses.push(p)
  const passes = ['p0']
  Object.defineProperty(passes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (passes.length < 2) passes.push('p1')
      return 'p0'
    }
  })
  backend.executePasses(passes, {})
  assert.deepEqual(seenPasses, ['p0'])

  // 4. Non-array iterable (generator yielding a reused mutable pass) stays lazy.
  const executedIds = []
  backend.executePass = (p) => executedIds.push(p.id)
  function* mutablePasses() {
    const pass = { id: 'a' }
    yield pass
    pass.id = 'b'
    yield pass
  }
  backend.executePasses(mutablePasses(), {})
  assert.deepEqual(executedIds, ['a', 'b'])

  // 5. Host view class with prototype byteLength getter works and caches setFloat32 once per vec2.
  const hostWrites = []
  let setterReads = 0
  class HostView {
    get byteLength() { return 8 }
    get setFloat32() {
      setterReads += 1
      return (offset, value) => hostWrites.push([offset, value])
    }
  }
  backend._writeByteUniforms(
    new HostView(),
    { u_v: [2, 3] },
    [{ name: 'u_v', offset: 0, size: 8, type: 'vec2<f32>' }]
  )
  assert.deepEqual(hostWrites, [[0, 2], [4, 3]])
  assert.equal(setterReads, 1)

  // 6. Real DataView with own setFloat32 getter reads the setter once across vec2 components.
  let dvSetterReads = 0
  const realDv = new DataView(new ArrayBuffer(8))
  Object.defineProperty(realDv, 'setFloat32', {
    configurable: true,
    get() {
      dvSetterReads += 1
      if (dvSetterReads > 1) throw new Error('setFloat32 read more than once')
      return DataView.prototype.setFloat32
    }
  })
  backend._writeByteUniforms(
    realDv,
    { u_v: [4, 5] },
    [{ name: 'u_v', offset: 0, size: 8, type: 'vec2<f32>' }]
  )
  assert.equal(dvSetterReads, 1)
  assert.equal(realDv.getFloat32(0, true), 4)
  assert.equal(realDv.getFloat32(4, true), 5)
})
