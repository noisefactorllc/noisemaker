/**
 * Backend.executePasses(): passes that fill the same targets one after the other share one render pass.
 *
 * A GPU that works in tiles loads and stores all targets of a render pass, so one pass for each mesh
 * of a G-buffer costs more than drawing the mesh. Only the opening and closing may change: the draws,
 * their order, their targets, their clears and their viewports are those of executePass() for each one.
 */

import assert from 'node:assert'
import { Backend } from '../src/runtime/backend.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

let passed = 0
let failed = 0

async function test(name, fn) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (err) {
        console.error(`FAIL: ${name}`)
        console.error(err)
        failed++
    }
}

globalThis.GPUTextureUsage ??= { RENDER_ATTACHMENT: 16 }

const STATE = { globalUniforms: {}, surfaces: {}, scenePasses: true }
const SIZES = { a0: [8, 8], a1: [8, 8], b0: [8, 8], b1: [8, 8], small0: [4, 4], small1: [4, 4], map: [8, 8] }
const A = { color: 'a0', color1: 'a1' }
const B = { color: 'b0', color1: 'b1' }
const SMALL = { color: 'small0', color1: 'small1' }
const mesh = (count, clear, outputs = A, rest = {}) => ({ id: 'fill', program: 'mesh', drawMode: 'triangles', count, clear, outputs, drawBuffers: Object.keys(outputs).length, ...rest })

/**
 * A WebGPU backend that writes down what reaches the encoder.
 * Each entry of `opened` is one render pass: its color views, how it loads them, its depth, and its draws.
 */
function webgpu() {
    const opened = []
    const order = []
    const view = name => ({ name })
    const backend = Object.create(WebGPUBackend.prototype)
    backend.programs = new Map([['mesh', {}], ['compute', { isCompute: true }]])
    backend.textures = new Map(Object.entries(SIZES).map(([id, [width, height]]) => [id, { view: view(id), width, height, gpuFormat: 'rgba16float' }]))
    backend.textures.set('cube', { cube: true, faceViews: Array.from({ length: 6 }, (_, face) => view(`face ${face}`)), width: 8, height: 8, gpuFormat: 'rgba16float' })
    backend.depthTextures = new Map()
    backend.device = { createTexture: ({ size }) => ({ createView: () => ({ depth: `${size.width}x${size.height}` }) }) }
    backend.resolve3DRenderPipeline = backend.resolveRenderPipeline = backend.resolveMRTRenderPipeline = () => ({})
    backend.createBindGroup = () => ({})
    backend.executeComputePass = () => order.push('compute')
    backend.commandEncoder = { beginRenderPass({ colorAttachments, depthStencilAttachment }) {
        const pass = { targets: colorAttachments.map(a => a.view.name), loads: colorAttachments.map(a => a.loadOp), depth: depthStencilAttachment?.view.depth, depthLoad: depthStencilAttachment?.depthLoadOp, draws: [], ended: 0 }
        let viewport = null
        opened.push(pass)
        order.push('begin')
        return {
            setPipeline() {},
            setBindGroup() {},
            setViewport: (x, y, w, h) => { viewport = [x, y, w, h] },
            draw(count) {
                assert.strictEqual(pass.ended, 0, 'draws only into an open pass')
                pass.draws.push([count, viewport])
                order.push(`draw ${count}`)
            },
            end() { pass.ended++; order.push('end') }
        }
    } }
    return { backend, opened, order }
}

/** A WebGL 2 backend whose context keeps the bound framebuffer and writes down each draw with it. */
async function webgl2() {
    const calls = []
    const draws = []
    let bound = null
    let viewport = null
    let next = 1
    const constants = new Map()
    const answers = {
        getShaderParameter: () => true,
        getProgramParameter: (_program, name) => name === constants.get('LINK_STATUS') || 0,
        getAttribLocation: () => -1,
        getUniformLocation: () => -1,
        getError: () => 0,
        getParameter: name => name === constants.get('FRAMEBUFFER_BINDING') ? bound : 16,
        createFramebuffer: () => ({ framebuffer: next++ }),
        bindFramebuffer: (_target, framebuffer) => { bound = framebuffer },
        viewport: (...at) => { viewport = at },
        drawArrays: (_mode, _first, count) => draws.push({ count, framebuffer: bound, viewport }),
        canvas: null,
        drawingBufferWidth: 8,
        drawingBufferHeight: 8
    }
    const gl = new Proxy({}, { get(_target, name) {
        if (name === 'checkFramebufferStatus') return () => gl.FRAMEBUFFER_COMPLETE
        if (typeof name === 'string' && /^[A-Z][A-Z0-9_]*$/.test(name)) {
            if (!constants.has(name)) constants.set(name, name === 'NO_ERROR' ? 0 : next++)
            return constants.get(name)
        }
        const answer = answers[name]
        if (answer !== undefined && typeof answer !== 'function') return answer
        return (...args) => { calls.push([name, ...args]); return answer ? answer(...args) : /^create/.test(name) ? {} : undefined }
    } })
    void gl.LINK_STATUS
    void gl.FRAMEBUFFER_BINDING
    const backend = new WebGL2Backend(gl, null)
    await backend.compileProgram('mesh', { source: 'void main() {}' })
    for (const [id, [width, height]] of Object.entries(SIZES)) backend.textures.set(id, { handle: { id }, width, height })
    backend.fbos.set('map', { framebuffer: 'map' })
    // The first frame makes the framebuffers and their depth.
    for (const outputs of [A, B, SMALL, { color: 'map' }]) backend.executePass(mesh(3, true, outputs), STATE)
    calls.length = 0
    draws.length = 0
    const names = () => calls.map(([name]) => name)
    /** How often a draw stands in another framebuffer than the draw before, or finds it bound anew. */
    const openings = () => {
        let count = 0
        let now = 'nothing yet'
        for (const [name, _target, framebuffer] of calls) if (name === 'bindFramebuffer') {
            if (framebuffer !== now && framebuffer !== null) count++
            now = framebuffer
        }
        return count
    }
    return { gl, backend, calls, draws, names, openings, bound: () => bound }
}

await test('WebGPU: the meshes of a G-buffer share one render pass, the first one clears', () => {
    const { backend, opened } = webgpu()
    backend.executePasses([mesh(3, true), mesh(6, false), mesh(9, false)], STATE)
    assert.deepStrictEqual(opened, [{ targets: ['a0', 'a1'], loads: ['clear', 'clear'], depth: '8x8', depthLoad: 'clear', draws: [[3, [0, 0, 8, 8]], [6, [0, 0, 8, 8]], [9, [0, 0, 8, 8]]], ended: 1 }])
})

await test('WebGL 2: the meshes of a G-buffer keep their targets bound, the first one clears', async () => {
    const { gl, backend, calls, draws, names, openings, bound } = await webgl2()
    backend.executePasses([mesh(3, true), mesh(6, false), mesh(9, false)], STATE)
    assert.deepStrictEqual(draws.map(d => [d.count, d.viewport]), [[3, [0, 0, 8, 8]], [6, [0, 0, 8, 8]], [9, [0, 0, 8, 8]]])
    assert.strictEqual(new Set(draws.map(d => d.framebuffer)).size, 1)
    assert.strictEqual(openings(), 1)
    assert.strictEqual(names().filter(name => name === 'drawBuffers').length, 1)
    assert.deepStrictEqual(calls.filter(([name]) => name === 'clear').map(([, mask]) => mask), [gl.COLOR_BUFFER_BIT, gl.DEPTH_BUFFER_BIT])
    assert.strictEqual(bound(), null, 'nothing stays bound after the list')
})

await test('one map of one target is shared in the same way', async () => {
    const map = { color: 'map' }
    const gpu = webgpu()
    gpu.backend.executePasses([mesh(3, true, map), mesh(6, false, map)], STATE)
    assert.deepStrictEqual(gpu.opened.map(p => [p.targets, p.loads, p.depthLoad, p.draws.length, p.ended]), [[['map'], ['clear'], 'clear', 2, 1]])
    const gl = await webgl2()
    gl.backend.executePasses([mesh(3, true, map), mesh(6, false, map)], STATE)
    assert.deepStrictEqual([gl.openings(), gl.draws.length, gl.bound()], [1, 2, null])
})

await test('passes that come one by one open their targets one by one, as before', async () => {
    const gpu = webgpu()
    for (const pass of [mesh(3, true), mesh(6, false)]) gpu.backend.executePass(pass, STATE)
    assert.deepStrictEqual(gpu.opened.map(p => [p.loads[0], p.depthLoad, p.ended]), [['clear', 'clear', 1], ['load', 'load', 1]])
    const gl = await webgl2()
    for (const pass of [mesh(3, true), mesh(6, false)]) {
        gl.backend.executePass(pass, STATE)
        assert.strictEqual(gl.bound(), null)
    }
    assert.deepStrictEqual([gl.openings(), gl.names().filter(name => name === 'drawBuffers').length], [2, 2])
})

await test('no mesh and one mesh', async () => {
    for (const passes of [[], [mesh(3, true)]]) {
        const gpu = webgpu()
        gpu.backend.executePasses(passes, STATE)
        assert.deepStrictEqual(gpu.opened.map(p => [p.draws.length, p.ended]), passes.map(() => [1, 1]))
        const gl = await webgl2()
        gl.backend.executePasses(passes, STATE)
        assert.deepStrictEqual([gl.draws.length, gl.openings(), gl.bound()], [passes.length, passes.length, null])
    }
})

await test('a clear, other targets or another size begin a new render pass', async () => {
    const passes = [mesh(3, true), mesh(6, false), mesh(9, true), mesh(12, false, B), mesh(15, false, SMALL), mesh(18, false, A)]
    const gpu = webgpu()
    gpu.backend.executePasses(passes, STATE)
    assert.deepStrictEqual(gpu.opened.map(p => [p.targets[0], p.loads[0], p.depth, p.draws.map(([count]) => count), p.ended]), [
        ['a0', 'clear', '8x8', [3, 6], 1],
        ['a0', 'clear', '8x8', [9], 1],
        ['b0', 'load', '8x8', [12], 1],
        ['small0', 'load', '4x4', [15], 1],
        ['a0', 'load', '8x8', [18], 1]
    ])
    const gl = await webgl2()
    gl.backend.executePasses(passes, STATE)
    const [a, , , b, small, last] = gl.draws.map(d => d.framebuffer)
    assert.deepStrictEqual(gl.draws.map(d => [d.count, d.framebuffer, d.viewport[2]]), [[3, a, 8], [6, a, 8], [9, a, 8], [12, b, 8], [15, small, 4], [18, a, 8]])
    assert.ok(last === a && new Set([a, b, small]).size === 3)
    assert.strictEqual(gl.calls.filter(([name, mask]) => name === 'clear' && mask === gl.gl.COLOR_BUFFER_BIT).length, 2)
    assert.deepStrictEqual([gl.openings(), gl.names().filter(name => name === 'drawBuffers').length, gl.bound()], [4, 4, null])
})

await test('the depth of a pass that leaves clear out begins anew, so it is not shared', () => {
    const { backend, opened } = webgpu()
    backend.executePasses([mesh(3, true), mesh(6, undefined)], STATE)
    assert.deepStrictEqual(opened.map(p => [p.loads[0], p.depthLoad, p.ended]), [['clear', 'clear', 1], ['load', 'clear', 1]])
})

await test('WebGPU: each face of a cube is a target of its own', () => {
    const { backend, opened } = webgpu()
    const face = (count, cubeFace) => mesh(count, false, { color: 'cube' }, { cubeFace })
    backend.executePasses([face(3, 0), face(6, 0), face(9, 1)], STATE)
    assert.deepStrictEqual(opened.map(p => [p.targets[0], p.draws.length, p.ended]), [['face 0', 2, 1], ['face 1', 1, 1]])
})

await test('a viewport of one pass does not reach the next', async () => {
    const passes = [mesh(3, true, A, { viewport: { x: 1, y: 2, w: 3, h: 4 } }), mesh(6, false)]
    const gpu = webgpu()
    gpu.backend.executePasses(passes, STATE)
    assert.deepStrictEqual(gpu.opened.map(p => p.draws), [[[3, [1, 2, 3, 4]], [6, [0, 0, 8, 8]]]])
    const gl = await webgl2()
    gl.backend.executePasses(passes, STATE)
    assert.deepStrictEqual(gl.draws.map(d => d.viewport), [[1, 2, 3, 4], [0, 0, 8, 8]])
})

await test('WebGPU: a shared render pass ends before a compute pass', () => {
    const { backend, order } = webgpu()
    backend.executePasses([mesh(3, true), { id: 'c', program: 'compute' }, mesh(6, false)], STATE)
    assert.deepStrictEqual(order, ['begin', 'draw 3', 'end', 'compute', 'begin', 'draw 6', 'end'])
})

await test('a pass that throws leaves nothing open and nothing bound', async () => {
    const passes = [mesh(3, true), mesh(6, false, A, { instanceCount: 0 }), mesh(9, false)]
    const gpu = webgpu()
    assert.throws(() => gpu.backend.executePasses(passes, STATE), RangeError)
    assert.deepStrictEqual(gpu.order, ['begin', 'draw 3', 'end'])
    gpu.backend.executePass(mesh(12, false), STATE)
    assert.deepStrictEqual(gpu.opened.map(p => p.ended), [1, 1])
    const gl = await webgl2()
    assert.throws(() => gl.backend.executePasses(passes, STATE), RangeError)
    assert.strictEqual(gl.bound(), null)
    gl.backend.executePass(mesh(12, false), STATE)
    assert.deepStrictEqual([gl.draws.map(d => d.count), gl.bound()], [[3, 12], null])
})

await test('a backend of its own runs the passes one by one', () => {
    const seen = []
    class Host extends Backend { executePass(pass, state) { seen.push([pass, state]) } }
    new Host().executePasses(['a', 'b'], STATE)
    assert.deepStrictEqual(seen, [['a', STATE], ['b', STATE]])
})

console.log(`${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
