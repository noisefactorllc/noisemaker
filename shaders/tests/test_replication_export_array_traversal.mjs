import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { readFileSync } from 'node:fs'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { generateProceduralGaussians, encodeGaussianPly, GAUSSIAN_PLY_PROPERTIES } from '../src/runtime/gaussian-ply.js'
import { WebGPUFrameExportAdapter } from '../src/runtime/backends/webgpu-frame-export.js'

function without(key, run) {
    const length = Array.prototype.length
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    const fail = () => { throw new Error('unexpected array access ' + String(key)) }
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            ...(old ? { value: fail } : { get: fail, set: fail })
        })
        return run()
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
        Array.prototype.length = length
    }
}

test('reused instance paths restore missing own slots without a prototype setter', () => {
    const iter = { type: 'iterate', binder: 'i', count: 1 }
    const desc = { type: 'mesh', parent: 0, meshType: 'box', meshParams: {}, transform: {} }
    const mesh = {}
    const plan = createReplicationPlan({ nodes: [iter, desc] }, [{ iteration: iter }, mesh])
    plan.expand()
    const path = mesh.instances[0].indexPath
    delete path[0]
    plan.expand()
    without('0', () => plan.expand())
    assert.equal(mesh.instances[0].indexPath, path)
    assert.deepEqual(path, [0])
})

test('replication rejects non-integer node lengths before copying', () => {
    const nodes = new Proxy([], { get(target, key) { return key === 'length' ? 0.5 : target[key] } })
    assert.throws(() => createReplicationPlan({ nodes }), /length/)
})

test('color override sets initialize without inherited array iteration', () => {
    const source = readFileSync(new URL('../src/runtime/color-output.js', import.meta.url), 'utf8')
    const value = runInNewContext(`
        Array.prototype[Symbol.iterator] = () => { throw new Error('array iterator') }
        ${source.replace(/^export /gm, '')}
        JSON.stringify([COLOR_OUTPUT_OVERRIDDEN_KEYS.has('colorSpace'),
            COLOR_OUTPUT_P3_OVERRIDDEN_KEYS.has('toneMapping'), WIDE_OVERRIDDEN_KEYS.has('format')])
    `)
    assert.equal(value, '[true,true,true]')
})

test('Gaussian options ignore foreign array prototypes but accept genuine custom iterables', () => {
    const fake = runInNewContext('Object.create(Array.prototype)')
    Object.assign(fake, { length: 3, 0: 1, 1: 2, 2: 3 })
    assert.throws(() => generateProceduralGaussians({ center: fake }), /center/)
    const generated = generateProceduralGaussians({ count: 1, center: new Set([1, 2, 3]) })
    Object.assign(fake, GAUSSIAN_PLY_PROPERTIES, { length: GAUSSIAN_PLY_PROPERTIES.length })
    assert.throws(() => encodeGaussianPly(generated.rawVertices, { propertyOrder: fake }), /propertyOrder/)
    assert.deepEqual(encodeGaussianPly(generated.rawVertices, { propertyOrder: new Set(GAUSSIAN_PLY_PROPERTIES) }),
        encodeGaussianPly(generated.rawVertices))
})

test('frame export validates modes and selects matching byte and float shader variants', () => {
    const device = { createShaderModule: () => ({}), createRenderPipeline: spec => spec.fragment }
    const adapter = new WebGPUFrameExportAdapter({ device, queue: {}, textures: new Map() })
    const invalid = { width: 1, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'invalid', fps: 30 }
    assert.throws(() => without('includes', () => adapter.createSlot(0, invalid)), /alphaMode/)
    adapter._shared = { floatPipelines: {} }
    without(Symbol.iterator, () => adapter._ensureBytePipelines())
    const modes = ['straight', 'opaque', 'premultiplied']
    for (let i = 0; i < modes.length; i++) {
        const alphaMode = modes[i]
        const pair = without('indexOf', () => adapter._floatPipelines({ colorSpace: 'srgb', alphaMode }))
        assert.equal(pair.clamped.constants.NM_ALPHA_MODE, i)
        assert.equal(adapter._shared.pipelines[alphaMode].entryPoint, alphaMode + '_main')
    }
})
