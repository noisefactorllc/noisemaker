import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer } from '../src/renderer/canvas.js'

function renderer() {
    return Object.create(CanvasRenderer.prototype)
}

function withGuardedSlot(run) {
    const before = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited array setter') }
        })
        return run()
    } finally {
        if (before) Object.defineProperty(Array.prototype, '0', before)
        else delete Array.prototype[0]
    }
}

test('color fallback reads each default component once and ignores inherited values', () => {
    const canvas = renderer()
    let reads = 0
    const color = [0.25, 0.5, 0.75]
    Object.defineProperty(color, 1, {
        get() { return ++reads === 1 ? 0.5 : NaN }
    })
    let defaults = 0
    const spec = { type: 'color', get default() { defaults++; return color } }
    const result = withGuardedSlot(() => canvas.convertParameterForUniform('invalid', spec))
    assert.deepEqual(result, [0.25, 0.5, 0.75])
    assert.equal(defaults, 1)
    assert.equal(reads, 1)
    const inherited = Object.create({ default: '#fff' })
    inherited.type = 'color'
    assert.deepEqual(canvas.convertParameterForUniform('invalid', inherited), [0, 0, 0])
})

test('glTF reads each buffer list and size once, preserving the original extent', async () => {
    const canvas = renderer()
    let reads = 0, sizes = 0
    const buffers = [{
        get byteLength() {
            sizes++
            buffers.push({ byteLength: 2 })
            return 4
        }
    }]
    const result = await canvas._resolveGLTFBuffers({ get buffers() { reads++; return buffers } }, null)
    assert.equal(reads, 1)
    assert.equal(sizes, 1)
    assert.deepEqual(result.map(b => b.byteLength), [4])
})

test('glTF buffer resolution rejects inherited entries and keeps data URI bytes', async () => {
    const canvas = renderer()
    const buffers = new Array(1)
    const proto = Object.create(Array.prototype)
    Object.defineProperty(proto, 0, { get() { throw new Error('inherited buffer') } })
    Object.setPrototypeOf(buffers, proto)
    await assert.rejects(canvas._resolveGLTFBuffers({ buffers }, null), /buffer 0 must be an object/)
    const json = { buffers: [{ uri: 'data:application/octet-stream;base64,AQID' }] }
    const result = await withGuardedSlot(() => canvas._resolveGLTFBuffers(json, null))
    assert.deepEqual(new Uint8Array(result[0]), Uint8Array.of(1, 2, 3))
})

test('direct and bridged uniforms keep pass indices without consulting inherited slots', () => {
    const canvas = renderer()
    const definitions = [{ uniforms: { intensity: 'gain' } }]
    definitions[Symbol.iterator] = () => { throw new Error('definition iterator') }
    const effect = { instance: { func: 'tone', globals: { gain: { type: 'float' } }, passes: definitions } }
    const passes = [, { effectFunc: 'tone', uniforms: { gain: 1 } }, { effectFunc: 'tone', uniforms: { intensity: 2 } }]
    const proto = Object.create(Array.prototype)
    Object.defineProperty(proto, 0, { get() { throw new Error('inherited pass') } })
    Object.setPrototypeOf(passes, proto)
    passes.forEach = () => { throw new Error('shadow forEach') }
    canvas._pipeline = { graph: { passes } }
    withGuardedSlot(() => canvas.buildUniformBindings(effect))
    assert.deepEqual(canvas._uniformBindings.get('gain'), [
        { passIndex: 1, uniformName: 'gain' }, { passIndex: 2, uniformName: 'intensity' }
    ])
})

test('loop bookkeeping removes settled GPU work from its own queue', async () => {
    const canvas = renderer()
    const tracked = withGuardedSlot(() => canvas._trackLoopGpuWork(Promise.resolve()))
    assert.equal(canvas._loopGpuInFlight[0], tracked)
    await tracked
    assert.equal(canvas._loopGpuInFlight.length, 0)
})

test('media validation stops at a missing own entry before decoding', async () => {
    const canvas = renderer()
    canvas.getMediaSteps = () => []
    const media = new Array(1)
    const proto = Object.create(Array.prototype)
    Object.defineProperty(proto, 0, { get() { throw new Error('inherited media') } })
    Object.setPrototypeOf(media, proto)
    const workspace = { version: 2, composition: { media } }
    await assert.rejects(canvas.applyCompositionMedia(workspace), {
        code: 'invalid-media-asset', message: /index 0/
    })
})
