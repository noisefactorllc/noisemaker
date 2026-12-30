import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'

import { gatherStageSnapshots, writeProgramUniforms } from '../js/noisemaker/composer.js'
import { Tensor } from '../js/noisemaker/tensor.js'
import { convolution, resample, valueMap, values } from '../js/noisemaker/value.js'

test('composer guards detached/cross-realm typed views, own uniform fields, short-circuiting, and single-read snapshots', () => {
  const detachedBuf = new ArrayBuffer(16)
  const detachedFloats = new Float32Array(detachedBuf)
  structuredClone(detachedBuf, { transfer: [detachedBuf] })

  const detachedViewBuf = new ArrayBuffer(8)
  const detachedView = new DataView(detachedViewBuf)
  structuredClone(detachedViewBuf, { transfer: [detachedViewBuf] })

  const crossDataView = vm.runInNewContext('new DataView(new ArrayBuffer(8))')
  const crossBigInt64 = vm.runInNewContext('new BigInt64Array([9n])')
  const crossBigUint64 = vm.runInNewContext('new BigUint64Array([8n])')
  const crossFloat32 = vm.runInNewContext('new Float32Array([0.75])')

  const snap = gatherStageSnapshots({
    generator: {
      detached: detachedFloats,
      big: crossBigInt64,
      dv: crossDataView,
      ok: crossFloat32,
    },
  })
  assert.equal(Object.hasOwn(snap[0].params, 'detached'), false)
  assert.deepEqual(snap[0].params.ok, [0.75])

  let nameReads = 0
  let sizeReads = 0
  let offsetReads = 0
  let boolReads = 0
  let scalarReads = 0
  const dynamicField = {}
  Object.defineProperty(dynamicField, 'name', {
    enumerable: true,
    configurable: true,
    get() {
      nameReads += 1
      return nameReads === 1 ? 'v' : 'wrong'
    },
  })
  Object.defineProperty(dynamicField, 'size', {
    enumerable: true,
    configurable: true,
    get() {
      sizeReads += 1
      return sizeReads === 1 ? 8 : 0
    },
  })
  Object.defineProperty(dynamicField, 'offset', {
    enumerable: true,
    configurable: true,
    get() {
      offsetReads += 1
      return offsetReads === 1 ? 0 : 999
    },
  })
  Object.defineProperty(dynamicField, 'components', { value: 2, enumerable: true })
  Object.defineProperty(dynamicField, 'defaultValue', { value: [3, 4], enumerable: true })
  Object.defineProperty(dynamicField, 'bool', {
    enumerable: true,
    configurable: true,
    get() {
      boolReads += 1
      return false
    },
  })
  Object.defineProperty(dynamicField, 'scalarType', {
    enumerable: true,
    configurable: true,
    get() {
      scalarReads += 1
      return scalarReads === 1 ? 'u32' : 'f32'
    },
  })

  const badField = {
    name: null,
    get size() {
      throw new Error('unused size')
    },
  }

  const outBuf = new ArrayBuffer(16)
  const outView = new DataView(outBuf)
  const makeProgram = (fields, view = outView) => ({
    stageCount: 1,
    getStageDescriptor: () => ({
      signature: 's0',
      gpuSupported: true,
      uniformLayout: { fields },
    }),
    getUniformBufferView: () => ({ view }),
  })

  assert.doesNotThrow(() => writeProgramUniforms(makeProgram([dynamicField], detachedView), [], 0))

  writeProgramUniforms(
    makeProgram([badField, dynamicField]),
    [{ signature: 's0', params: { v: detachedFloats } }],
    0,
  )
  assert.equal(outView.getUint32(0, true), 3)
  assert.equal(outView.getUint32(4, true), 4)
  assert.equal(nameReads, 1)
  assert.equal(sizeReads, 1)
  assert.equal(offsetReads, 1)
  assert.equal(boolReads, 1)
  assert.equal(scalarReads, 1)

  const checkFallback = (badVal) => {
    const buf = new ArrayBuffer(8)
    const view = new DataView(buf)
    writeProgramUniforms(
      makeProgram([{ name: 'v', offset: 0, size: 4, components: 1, scalarType: 'u32', defaultValue: 5 }], view),
      [{ signature: 's0', params: { v: badVal } }],
      0,
    )
    assert.equal(view.getUint32(0, true), 5)
  }
  checkFallback(crossDataView)
  checkFallback(crossBigInt64)
  checkFallback(crossBigUint64)
  checkFallback(detachedFloats)

  const floatBuf = new ArrayBuffer(8)
  const floatView = new DataView(floatBuf)
  writeProgramUniforms(
    makeProgram([{ name: 'v', offset: 0, size: 4, components: 1, scalarType: 'f32', defaultValue: 0 }], floatView),
    [{ signature: 's0', params: { v: crossFloat32 } }],
    0,
  )
  assert.equal(floatView.getFloat32(0, true), 0.75)

  Object.prototype.__effectName = 'leaked'
  Object.prototype.name = 'leakedObj'
  Object.prototype.params = { stolen: 1 }
  try {
    const fn = () => {}
    const snapshots = gatherStageSnapshots({ post_effects: [fn, {}] })
    assert.equal(snapshots[1].signature, 'post:anonymous')
    assert.equal(snapshots[2].signature, 'post:nested')
    assert.deepEqual(snapshots[2].params, {})
  } finally {
    delete Object.prototype.__effectName
    delete Object.prototype.name
    delete Object.prototype.params
  }

  // Resizable ArrayBuffer shrunk during a getter must stop before out-of-bounds slot write
  const resizableBuf = new ArrayBuffer(8, { maxByteLength: 8 })
  const resizableView = new DataView(resizableBuf)
  const shrinkingField = {
    name: 'v',
    size: 8,
    offset: 0,
    components: 2,
    scalarType: 'u32',
    get defaultValue() {
      resizableBuf.resize(4)
      return [3, 4]
    },
  }
  assert.doesNotThrow(() => writeProgramUniforms(makeProgram([shrinkingField], resizableView), [], 0))
  assert.equal(resizableView.getUint32(0, true), 3)

  // Detaching view buffer during a getter must stop cleanly without throwing
  const detachingBuf = new ArrayBuffer(8)
  const detachingView = new DataView(detachingBuf)
  const detachingField = {
    name: 'v',
    size: 4,
    offset: 0,
    components: 1,
    scalarType: 'u32',
    get defaultValue() {
      structuredClone(detachingBuf, { transfer: [detachingBuf] })
      return [9]
    },
  }
  assert.doesNotThrow(() => writeProgramUniforms(makeProgram([detachingField], detachingView), [], 0))

  // gatherStageSnapshots reads each effect bucket property once
  let postBucketReads = 0
  const oneReadPreset = {
    get post_effects() {
      postBucketReads += 1
      return postBucketReads === 1 ? [{ name: 'blur' }] : null
    },
  }
  const bucketSnapshots = gatherStageSnapshots(oneReadPreset)
  assert.equal(postBucketReads, 1)
  assert.equal(bucketSnapshots[1].signature, 'post:blur')
})

test('value.js guards sparse palettes/kernels/shapes, prototype options, and single-read snapshots', () => {
  const mono = Tensor.fromArray(null, new Float32Array([0, 0.5, 1, 0.25]), [2, 2, 1])

  Array.prototype[0] = [0.1, 0.2, 0.3]
  Array.prototype[1] = 0.5
  try {
    const sparsePalette = new Array(2)
    sparsePalette[1] = [1, 1, 1]
    assert.throws(() => valueMap(mono, sparsePalette), TypeError)

    const sparseColor = new Array(3)
    sparseColor[0] = 1
    sparseColor[2] = 0
    assert.throws(() => valueMap(mono, [sparseColor]), RangeError)

    const sparseKernel = new Array(2)
    sparseKernel[0] = [1]
    assert.throws(() => convolution(mono, sparseKernel), TypeError)

    const sparseRow = new Array(2)
    sparseRow[0] = 1
    assert.throws(() => convolution(mono, [sparseRow]), TypeError)

    const sparseTargetShape = new Array(3)
    sparseTargetShape[0] = 2
    sparseTargetShape[1] = 2
    const resampled = resample(mono, sparseTargetShape)
    assert.deepEqual(resampled.shape, [2, 2, 1])
  } finally {
    delete Array.prototype[0]
    delete Array.prototype[1]
  }

  let paletteEntryReads = 0
  const palette = [[0.2, 0.4, 0.6]]
  Object.defineProperty(palette, 0, {
    enumerable: true,
    configurable: true,
    get() {
      paletteEntryReads += 1
      return paletteEntryReads === 1 ? [0.2, 0.4, 0.6] : null
    },
  })
  const mapped = valueMap(mono, palette)
  assert.equal(paletteEntryReads, 1)
  assert.deepEqual(mapped.shape, [2, 2, 3])

  let kernelReads = 0
  const kernelRow = [1]
  Object.defineProperty(kernelRow, 0, {
    enumerable: true,
    configurable: true,
    get() {
      kernelReads += 1
      return kernelReads === 1 ? 1 : Number.NaN
    },
  })
  Object.prototype.alpha = Number.NaN
  Object.prototype.seed = Number.NaN
  try {
    const conv = convolution(mono, [kernelRow])
    assert.equal(kernelReads, 1)
    assert.deepEqual(conv.shape, [2, 2, 1])

    const generated = values(2, [2, 2, 1])
    assert.deepEqual(generated.shape, [2, 2, 1])
  } finally {
    delete Object.prototype.alpha
    delete Object.prototype.seed
  }
})
