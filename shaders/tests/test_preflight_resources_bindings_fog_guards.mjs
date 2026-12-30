import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { mrtAttachmentBytes, preflightEffect } from '../src/runtime/preflight.js'
import { allocateResources, analyzeLiveness } from '../src/runtime/resources.js'
import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'
import { FogNode, applyFogLinear, computeFogDistance } from '../src/scene/fog.js'
import { mat4 } from '../src/scene/linalg.js'

test('shader selection recognizes GLSL after a line comment with each line ending', () => {
    const definition = { passes: [{ name: 'main', program: 'p' }] }
    const gpu = Object.create(WebGPUBackend.prototype)
    for (const eol of ['\r', '\r\n', '\n']) {
        const glsl = ['// header', '#version 300 es', 'void main() {}'].join(eol)
        const wgsl = ['// void main() {}', '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }'].join(eol)
        for (const key of ['source', 'fragment']) {
            const program = { [key]: glsl }
            const { webgl2, webgpu } = preflightEffect(definition, {}, { p: program }).backends
            assert.equal(webgl2.authorable, true)
            assert.equal(webgpu.authorable, false)
            assert.equal(gpu.resolveWGSLSource(program), null)
        }
        const mixed = { source: glsl, fragment: wgsl }
        assert.equal(preflightEffect(definition, {}, { p: mixed }).backends.webgpu.authorable, true)
        assert.equal(gpu.resolveWGSLSource(mixed), wgsl)
    }
})

test('preflight includes foreign texture maps in demotions and size clamps', () => {
    const textures = runInNewContext("new Map([['a', { format: 'rgba32f', width: 400 }], ['b', { format: 'rgba32f' }]])")
    const passes = [{ program: 'demo', outputs: { a: 'a', b: 'b' } }]
    const limits = { maxColorBytesPerSample: 16, maxTextureSize: 128 }
    const result = preflightEffect({ textures, passes }, limits)
    assert.deepEqual(result, preflightEffect({ textures: new Map(textures), passes }, limits))
    assert.equal(result.formatChanges.length, 2)
    assert.equal(result.clamps.length, 1)
})

test('attachment budgeting retains the original slot count across getter reads', () => {
    const formats = ['r8', 'rgba32f']
    Object.defineProperty(formats, 0, { get() { formats.length = 1; return 'r8' } })
    assert.equal(mrtAttachmentBytes(formats, 'WebGPU'), mrtAttachmentBytes(['r8', undefined], 'WebGPU'))
})

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('WebGPU accounts for sample cost and component alignment without changing WebGL2', () => {
    for (const [formats, gpuChanges, glChanges] of [
        [['rgba32f', 'rgba32f', 'rgba8', 'rg16f'], ['t1', 't0'], ['t1']],
        [['rgba32float', 'rgba32float', 'rgba8unorm', 'rg16float'], ['t1', 't0'], ['t1']],
        [['rgba32f', 'rgba32f', 'rg8', 'r32f', 'rg8'], ['t1', 't0'], ['t1']],
        [['rgba32f', 'rg8', 'rgba32f', 'rg8', 'rg16f'], ['t2'], ['t2']],
    ]) {
        for (const [backend, expected] of [['WebGPU', gpuChanges], ['WebGL2', glChanges]]) {
            const outputs = Object.fromEntries(formats.map((_, i) => ['out' + i, 't' + i]))
            const textures = new Map(formats.map((format, i) => ['t' + i, { format }]))
            const pipeline = Object.create(Pipeline.prototype)
            pipeline.graph = { passes: [{ program: 'p', outputs }], textures }
            pipeline.backend = { getName: () => backend, capabilities: { maxColorBytesPerSample: 32 } }
            pipeline.resolveProgramSpec = () => null
            const report = pipeline.preflight(pipeline.backend.capabilities)
            assert.deepEqual(report.formatChanges.map(change => change.texture), expected)
            assert.deepEqual([...textures.values()].map(spec => spec.format), formats)
            pipeline.applyMrtFormatBudget()
            for (const [i, format] of formats.entries()) {
                const name = 't' + i
                assert.equal(textures.get(name).format, expected.includes(name) ? 'rgba16f' : format)
            }
        }
    }
})

test('two-channel render targets keep a full-precision attachment at the exact budget', () => {
    for (const formats of [
        ['rgba32f', 'rgba16f', 'rg16f', 'rg16float'],
        ['rgba32f', 'rgba16f', 'rg8', 'rg8unorm', 'rg16f'],
    ]) {
        const outputs = Object.fromEntries(formats.map((_, i) => ['out' + i, 't' + i]))
        const textures = new Map(formats.map((format, i) => ['t' + i, { format }]))
        const graph = { passes: [{ program: 'p', outputs }], textures }
        const capabilities = { maxColorBytesPerSample: 32 }
        assert.deepEqual(preflightEffect(graph, capabilities).formatChanges, [])
        const pipeline = Object.create(Pipeline.prototype)
        pipeline.backend = { capabilities }
        pipeline.applyMrtFormatBudget(graph)
        assert.equal(textures.get('t0').format, 'rgba32f')

        textures.set('t1', { format: 'rgba32f' })
        const changes = preflightEffect(graph, capabilities).formatChanges
        assert.deepEqual(changes.map(change => change.texture), ['t1'])
        assert.equal(textures.get('t1').format, 'rgba32f')
    }
})

test('preflight.js requires own definition, capabilities, pass, and texture spec fields', () => {
    const def = {
        passes: [{ program: 'p', outputs: { a: 't0', b: 't1' } }],
        textures: {
            t0: { width: 512, height: 512, format: 'rgba32f' },
            t1: { width: 512, height: 512, format: 'rgba32f' },
        },
    }
    const inheritedCaps = Object.create({
        maxDrawBuffers: 1,
        maxTextureSize: 64,
        maxColorBytesPerSample: 8,
    })
    const fromInheritedCaps = preflightEffect(def, inheritedCaps)
    assert.equal(fromInheritedCaps.backends.webgl2.authorable, true)
    assert.equal(fromInheritedCaps.backends.webgpu.authorable, true)
    assert.deepEqual(fromInheritedCaps.formatChanges, [])
    assert.deepEqual(fromInheritedCaps.clamps, [])

    const fromInheritedDef = preflightEffect(Object.create(def), { maxDrawBuffers: 1, maxTextureSize: 64 })
    assert.equal(fromInheritedDef.backends.webgl2.authorable, true)
    assert.deepEqual(fromInheritedDef.clamps, [])

    const fromInheritedPass = preflightEffect(
        { passes: [Object.create({ program: 'p', outputs: { a: 't0', b: 't1' } })] },
        { maxDrawBuffers: 1 }
    )
    assert.equal(fromInheritedPass.backends.webgl2.authorable, true)

    const fromInheritedTexSpec = preflightEffect(
        { passes: [], textures: { t0: Object.create({ width: 512, height: 512 }) } },
        { maxTextureSize: 64 }
    )
    assert.deepEqual(fromInheritedTexSpec.clamps, [])
})

test('resource analysis and allocation ignore passes appended by a slot getter', () => {
    function growing() {
        const passes = [{}]
        Object.defineProperty(passes, 0, {
            get() {
                passes.push({ outputs: { fragColor: 'late' } })
                return { outputs: { fragColor: 'original' } }
            },
        })
        return passes
    }
    assert.deepEqual([...analyzeLiveness(growing()).keys()], ['original'])
    assert.deepEqual([...allocateResources(growing()).keys()], ['original'])
})

test('resource allocation uses the same texture names for liveness and reuse', () => {
    let reads = 0
    const passes = [
        { outputs: { fragColor: 'first' } },
        { outputs: { fragColor: 'second' } },
        { inputs: { get color() { return ++reads === 1 ? 'first' : 'second' } }, nodeId: 'node_2' },
    ]
    const allocations = allocateResources(passes)
    assert.notEqual(allocations.get('first'), allocations.get('second'))
    assert.equal(reads, 1)
})

test('resource allocation retains the original render and storage output names', () => {
    let renderReads = 0, storageReads = 0
    const passes = [{
        outputs: { get fragColor() { return ++renderReads === 1 ? 'out' : 'other' } },
        storageTextures: { get volume() { return ++storageReads === 1 ? 'volume' : 'otherVolume' } },
    }]
    assert.deepEqual([...allocateResources(passes).keys()], ['out', 'volume'])
    assert.equal(renderReads, 1)
    assert.equal(storageReads, 1)
})

test('resource aliases reuse the upstream pass id across sparse reads', () => {
    let reads = 0
    const passes = [{
        get id() { return ++reads === 1 ? 'paint' : 'final_blit_late' },
        outputs: { color: 'node_0_out' },
    }]
    passes[2] = { nodeId: 'node_2', inputs: { a: 'node_2_inputTex', b: 'node_2_inputColor' } }
    const lifetime = analyzeLiveness(passes)
    assert.deepEqual([...lifetime], [['node_0_out', { start: 0, end: 2 }]])
    assert.equal(reads, 1)
})

test('resources.js skips sparse pass array holes under Array.prototype pollution', () => {
    withArrayPrototypePollution('0', { outputs: { a: 'leaked_out' } }, () => {
        const sparsePasses = []
        sparsePasses.length = 1
        assert.equal(analyzeLiveness(sparsePasses).size, 0)
        assert.equal(allocateResources(sparsePasses).size, 0)
    })
})

test('scene/binding-specs.js rejects sparse vectors, sparse parent world matrices, and inherited binding records', () => {
    withArrayPrototypePollution('1', 0, () => {
        const sparseDir = [1, , 0]
        assert.throws(
            () => validateEvaluatedSceneBindings(null, [{
                target: { direction: sparseDir },
                kind: 'light-vector',
                channel: 'direction',
                index: 0,
                scope: 'light_0',
                field: 'dir',
            }]),
            RangeError
        )
    })

    withArrayPrototypePollution('0', 1, () => {
        const sparsePos = [, 0, 0]
        assert.throws(
            () => validateEvaluatedSceneBindings(null, [{
                target: { _position: sparsePos },
                kind: 'transform',
                channel: 'position',
                index: 0,
                scope: 'node_0',
                field: 'position',
            }]),
            RangeError
        )

        const sparseWorld = Array.from(mat4.create())
        delete sparseWorld[0]
        assert.throws(
            () => validateEvaluatedSceneBindings(null, [{
                target: {
                    _scale: [1, 1, 1],
                    children: [{}],
                    getWorldMatrix: () => sparseWorld,
                },
                kind: 'transform',
                channel: 'scale',
                index: 0,
                scope: 'node_0',
                field: 'scale',
            }]),
            RangeError
        )
    })

    const inheritedBinding = Object.create({
        target: { _position: [Number.NaN, 0, 0] },
        kind: 'transform',
        channel: 'position',
        index: 0,
        scope: 'node_0',
    })
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(null, [inheritedBinding]))
})

test('scene/fog.js rejects array animation descriptors and non-vector plain array-likes', () => {
    const arrayDescriptor = Object.assign([], { type: 'Oscillator' })
    const fog = new FogNode({ near: arrayDescriptor, color: [arrayDescriptor, 0.2, 0.3] })
    assert.equal(fog.near, 0)
    assert.deepEqual(fog.color, [0, 0.2, 0.3])

    assert.equal(computeFogDistance({ 0: 3, 1: 4, 2: 0, length: 3 }), 0)
    assert.deepEqual(applyFogLinear({ 0: 1, 1: 0, 2: 0, length: 3 }, [0, 0, 1], 0.5), [0, 0, 0.5])
    assert.equal(computeFogDistance(new Float32Array([3, 4, 0])), 5)
    assert.deepEqual(applyFogLinear(new Float32Array([1, 0, 0]), [0, 0, 1], 0.5), [0.5, 0, 0.5])
})
