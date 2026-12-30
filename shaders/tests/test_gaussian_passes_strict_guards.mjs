import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { gaussianPasses } from '../src/rendering/gaussian-shaders.js'
import { createGaussianGL, createGaussianGPU } from '../src/rendering/gaussian-passes.js'

function makeMockGLBackend() {
    let stateReads = 0
    const gl = {
        VERTEX_SHADER: 1,
        FRAGMENT_SHADER: 2,
        LINK_STATUS: 3,
        BLEND: 4,
        CULL_FACE: 5,
        DEPTH_TEST: 6,
        SCISSOR_TEST: 7,
        STENCIL_TEST: 8,
        RASTERIZER_DISCARD: 9,
        DRAW_FRAMEBUFFER_BINDING: 10,
        READ_FRAMEBUFFER_BINDING: 11,
        CURRENT_PROGRAM: 12,
        VERTEX_ARRAY_BINDING: 13,
        VIEWPORT: 14,
        COLOR_WRITEMASK: 15,
        ACTIVE_TEXTURE: 16,
        TEXTURE0: 100,
        TEXTURE_BINDING_2D: 17,
        SAMPLER_BINDING: 18,
        DRAW_FRAMEBUFFER: 19,
        READ_FRAMEBUFFER: 20,
        TEXTURE_2D: 21,
        COLOR_ATTACHMENT0: 22,
        COLOR_ATTACHMENT1: 23,
        FRAMEBUFFER_COMPLETE: 24,
        createVertexArray: () => ({}),
        createFramebuffer: () => ({}),
        createProgram: () => ({}),
        attachShader: () => {},
        linkProgram: () => {},
        getProgramParameter: () => true,
        getUniformLocation: () => ({}),
        deleteShader: () => {},
        deleteProgram: () => {},
        deleteVertexArray: () => {},
        deleteFramebuffer: () => {},
        getParameter: (param) => {
            stateReads++
            if (param === 14) return [0, 0, 1, 1]
            if (param === 15) return [true, true, true, true]
            return null
        },
        isEnabled: () => false,
        disable: () => {},
        enable: () => {},
        activeTexture: () => {},
        bindTexture: () => {},
        bindSampler: () => {},
        colorMask: () => {},
        viewport: () => {},
        bindFramebuffer: () => {},
        useProgram: () => {},
        bindVertexArray: () => {},
    }
    return {
        gl,
        compileShader: () => ({}),
        getStateReads: () => stateReads,
    }
}

test('Gaussian culling uses the skewed side planes of a tiled projection', () => {
    for (const [language, matrix] of [['glsl', 'projection'], ['wgsl', 'p']]) {
        const source = gaussianPasses.project[language]
        assert.ok(source.includes(`skew = ${matrix}[2].xy`))
        for (const axis of ['x', 'y']) {
            for (const sign of ['+', '-']) {
                const line = source.split('\n').find(s => s.includes(`outside(clip.w ${sign} clip.${axis}`))
                assert.ok(line.includes(`k ${sign} skew.${axis}`))
            }
        }
    }
})

test('Gaussian GL clears both outputs once at the first row and preserves overlays', () => {
    const backend = makeMockGLBackend()
    const calls = []
    const attachments = []
    const gl = backend.gl
    Object.assign(gl, {
        COLOR: 25, NO_ERROR: 0, getError: () => 0,
        framebufferTexture2D(target, slot, type, handle) { attachments.push(handle) },
        drawBuffers() {}, checkFramebufferStatus: () => gl.FRAMEBUFFER_COMPLETE,
        uniform1i() {}, uniformMatrix4fv() {}, uniform4fv() {},
        blendEquation() {}, blendFunc() {}, blendEquationSeparate() {}, blendFuncSeparate() {},
        clearBufferfv(kind, index, rgba) {
            assert.equal(kind, gl.COLOR)
            assert.deepEqual([...rgba], [0, 0, 0, 0])
            calls.push(index)
        },
        drawArrays() { calls.push('draw') }
    })
    const runner = createGaussianGL(backend)
    const texture = () => ({ width: 2, height: 2, handle: {} })
    const inputs = gaussianPasses.project.inputs.map(texture)
    const outputs = [texture(), texture()]
    runner.run(draw => {
        let reads = 0
        const firstRow = Object.defineProperty(new Array(1), 0, { get() { return reads++ } })
        draw('project', singleReadTextures(inputs), singleReadTextures(outputs), { firstRow, capacity: [4] })
        assert.equal(reads, 1)
        draw('project', inputs, outputs, { firstRow: new Uint32Array([1]), capacity: [4] })
        const overlay = [texture()]
        Object.setPrototypeOf(overlay, Object.assign(Object.create(Array.prototype), { 1: texture() }))
        draw('over', [texture()], overlay)
        assert.equal(attachments.at(-2), overlay[0].handle)
        assert.equal(attachments.at(-1), null)
    })
    assert.deepEqual(calls, [0, 1, 'draw', 'draw', 'draw'])
    runner.dispose()
})

function makeMockGPUBackend() {
    let encoderCalls = 0
    if (typeof globalThis.GPUShaderStage === 'undefined') {
        globalThis.GPUShaderStage = { FRAGMENT: 2 }
    }
    return {
        device: {
            createShaderModule: () => ({}),
            createBindGroupLayout: () => ({}),
            createPipelineLayout: () => ({}),
            createRenderPipeline: () => ({}),
            createBindGroup: () => ({}),
            createCommandEncoder: () => {
                encoderCalls++
                return {
                    beginRenderPass: () => ({
                        setViewport: () => {},
                        setPipeline: () => {},
                        setBindGroup: () => {},
                        draw: () => {},
                        end: () => {},
                    }),
                    finish: () => ({}),
                }
            },
        },
        queue: {
            writeBuffer: () => {},
            submit: () => {},
        },
        getEncoderCalls: () => encoderCalls,
    }
}

test('Gaussian backends reject buffer views before reading device properties', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(16))')
    for (const key of ['gl', 'device', 'createShaderModule', 'createVertexArray']) {
        Object.defineProperty(view, key, { get() { assert.fail('read view ' + key) } })
    }
    assert.throws(() => createGaussianGL(view), /requires a backend object/)
    assert.throws(() => createGaussianGPU(view), /requires a backend object/)
    assert.throws(() => createGaussianGL({ gl: view }), /requires backend\.gl/)
    assert.throws(() => createGaussianGPU({ device: view, queue: {} }), /requires backend\.device/)
    assert.throws(() => createGaussianGPU({ device: {}, queue: view }), /requires backend\.queue/)
})

test('Gaussian passes reject views as cameras and texture records', () => {
    const view = runInNewContext('new Uint8Array(2)')
    for (const key of ['firstRow', 'renderView', 'handle']) {
        Object.defineProperty(view, key, { get() { assert.fail('read view ' + key) } })
    }
    const tex = { renderView: {}, handle: {}, width: 1, height: 1 }
    for (const runner of [createGaussianGL(makeMockGLBackend()), createGaussianGPU(makeMockGPUBackend())]) {
        try {
            assert.throws(() => runner.run(draw => draw('project', [tex], [tex], view)), /camera\.firstRow/)
            assert.throws(() => runner.run(draw => draw('project', [view], [tex])), /input\[0\] must be a texture/)
            assert.throws(() => runner.run(draw => draw('project', [tex], [view])), /output\[0\] must be a texture/)
        } finally {
            runner.dispose()
        }
    }
})

test('Gaussian texture snapshots and camera bindings own their array slots', () => {
    const backend = makeMockGPUBackend()
    const tex = { renderView: {}, width: 1, height: 1 }
    const camera = { firstRow: [0], offset: 0, bytes: new Uint8Array(16) }
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, '1')
    let runner
    try {
        Object.defineProperty(Array.prototype, '1', { configurable: true, set() { throw new Error('inherited slot') } })
        runner = createGaussianGPU(backend)
        runner.run(draw => draw('project', [tex], [tex, tex], camera, {}))
    } finally {
        if (previous) Object.defineProperty(Array.prototype, '1', previous)
        else delete Array.prototype[1]
        runner?.dispose()
    }
    assert.equal(backend.getEncoderCalls(), 1)
})

test('Gaussian runners keep the validated backend resources and shader compiler receiver', () => {
    for (const [backend, create, keys] of [
        [makeMockGLBackend(), createGaussianGL, ['gl', 'compileShader']],
        [makeMockGPUBackend(), createGaussianGPU, ['device', 'queue']],
    ]) {
        for (const key of keys) {
            const value = key === 'compileShader' ? function () {
                assert.equal(this, backend)
                return {}
            } : backend[key]
            let reads = 0
            Object.defineProperty(backend, key, { get: () => ++reads === 1 ? value : null })
        }
        create(backend).dispose()
    }
})

test('Gaussian GPU submits only encoders it created even when the open frame changes', () => {
    for (const borrowed of [true, false]) {
        const backend = makeMockGPUBackend()
        const frame = { finish: () => assert.fail('finished the borrowed encoder') }
        let submits = 0
        backend.queue.submit = () => { submits++ }
        backend.commandEncoder = borrowed ? frame : null
        const runner = createGaussianGPU(backend)
        runner.run(() => { backend.commandEncoder = borrowed ? null : frame })
        assert.equal(backend.getEncoderCalls(), borrowed ? 0 : 1)
        assert.equal(submits, borrowed ? 0 : 1)
        runner.dispose()
    }
})

test('createGaussianGL rejects malformed backend, non-function render, prototype/unknown pass names, and invalid IO arrays', () => {
    assert.throws(() => createGaussianGL(null), /createGaussianGL requires a backend/i)
    assert.throws(() => createGaussianGL({}), /backend\.gl/i)
    assert.throws(() => createGaussianGL({ gl: {} }), /compileShader/i)

    const backend = makeMockGLBackend()
    const runner = createGaussianGL(backend)
    assert.throws(() => runner.run(null), /render callback|function/i)
    assert.equal(backend.getStateReads(), 0, 'non-function render must fail before touching GL state')

    assert.throws(
        () => runner.run((draw) => draw('toString', [], [{ width: 4, height: 4, handle: {} }])),
        /Unknown Gaussian pass/i
    )
    assert.throws(
        () => runner.run((draw) => draw('bogusPass', [], [{ width: 4, height: 4, handle: {} }])),
        /Unknown Gaussian pass/i
    )
    assert.throws(
        () => runner.run((draw) => draw('project', null, [{ width: 4, height: 4, handle: {} }])),
        /inputs.*array/i
    )
    assert.throws(
        () => runner.run((draw) => draw('project', [], [])),
        /outputs/i
    )
    runner.dispose()
})

test('createGaussianGPU rejects malformed backend, non-function render, prototype/unknown pass names, and invalid IO arrays', () => {
    assert.throws(() => createGaussianGPU(null), /createGaussianGPU requires a backend/i)
    assert.throws(() => createGaussianGPU({}), /device|queue/i)
    assert.throws(() => createGaussianGPU({ device: {} }), /queue/i)

    const backend = makeMockGPUBackend()
    const runner = createGaussianGPU(backend)
    assert.throws(() => runner.run('bad'), /render callback|function/i)
    assert.equal(backend.getEncoderCalls(), 0, 'non-function render must fail before creating a command encoder')

    assert.throws(
        () => runner.run((draw) => draw('toString', [], [{ renderView: {} }])),
        /Unknown Gaussian pass/i
    )
    assert.throws(
        () => runner.run((draw) => draw('bogusPass', [], [{ renderView: {} }])),
        /Unknown Gaussian pass/i
    )
    assert.throws(
        () => runner.run((draw) => draw('project', null, [{ renderView: {} }])),
        /inputs.*array/i
    )
    assert.throws(
        () => runner.run((draw) => draw('project', [], [])),
        /outputs/i
    )
    runner.dispose()
})

function singleReadTextures(textures) {
    const list = []
    textures.forEach((texture, index) => {
        let read = false
        Object.defineProperty(list, index, {
            get() {
                assert.equal(read, false, 'texture slot read again after validation')
                read = true
                return texture
            },
        })
    })
    return list
}

test('Gaussian GPU draws with the same textures that passed validation', () => {
    const runner = createGaussianGPU(makeMockGPUBackend())
    const texture = () => ({ width: 2, height: 2, renderView: {} })
    const inputs = singleReadTextures(gaussianPasses.project.inputs.map(texture))
    const outputs = singleReadTextures([texture(), texture()])
    const camera = { firstRow: [0], capacity: [4], offset: 0, bytes: new Uint8Array(16) }
    try {
        runner.run(draw => draw('project', inputs, outputs, camera, {}))
    } finally {
        runner.dispose()
    }
})

test('Gaussian camera rows cannot come from sparse array prototypes', () => {
    const firstRow = Object.setPrototypeOf(new Array(1), [1])
    const texture = { width: 2, height: 2, handle: {}, renderView: {} }
    const camera = { firstRow, capacity: [4], offset: 0, bytes: new Uint8Array(16) }
    for (const runner of [createGaussianGL(makeMockGLBackend()), createGaussianGPU(makeMockGPUBackend())]) {
        try {
            assert.throws(() => runner.run(draw => draw('project', [texture], [texture], camera, {})), /camera\.firstRow/)
        } finally {
            runner.dispose()
        }
    }
})

test('Gaussian camera passes require a source texture for the viewport height', () => {
    const camera = { firstRow: [0] }
    const outputs = [{ width: 4, height: 4, handle: {}, renderView: {} }]
    for (const runner of [createGaussianGL(makeMockGLBackend()), createGaussianGPU(makeMockGPUBackend())]) {
        try {
            assert.throws(() => runner.run(draw => draw('project', [], outputs, camera)), /non-empty inputs array/)
        } finally {
            runner.dispose()
        }
    }
})

test('createGaussianGL and createGaussianGPU safely format null-prototype/throwing pass names and reject null IO entries', () => {
    const nullProto = Object.create(null)
    const badName = { toString() { throw new Error('boom') } }

    const glBackend = makeMockGLBackend()
    const glRunner = createGaussianGL(glBackend)
    for (const name of [nullProto, badName]) {
        assert.throws(
            () => glRunner.run((draw) => draw(name, [], [{ width: 4, height: 4, handle: {} }])),
            RangeError
        )
    }
    assert.throws(
        () => glRunner.run((draw) => draw('project', [null], [{ width: 4, height: 4, handle: {} }])),
        /input/i
    )
    assert.throws(
        () => glRunner.run((draw) => draw('project', [], [null])),
        /output/i
    )
    glRunner.dispose()

    const gpuBackend = makeMockGPUBackend()
    const gpuRunner = createGaussianGPU(gpuBackend)
    for (const name of [nullProto, badName]) {
        assert.throws(
            () => gpuRunner.run((draw) => draw(name, [], [{ renderView: {} }])),
            RangeError
        )
    }
    assert.throws(
        () => gpuRunner.run((draw) => draw('project', [null], [{ renderView: {} }])),
        /input/i
    )
    assert.throws(
        () => gpuRunner.run((draw) => draw('project', [], [null])),
        /output/i
    )
    gpuRunner.dispose()
})
