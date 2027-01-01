/**
 * WebGL2 backend: pass clear, culling, and depth-clear state handling.
 *
 * Colour clearing (`clear: true`) applies to both effect and scene passes on
 * WebGL2, matching WebGPU's render-pass colour loadOp. Triangle back-face
 * culling (`cullMode`) and opting out of depth clears (`clear: false`) remain
 * scoped to scene passes (`state.scenePasses`).
 */

import assert from 'assert'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'

/**
 * Stub WebGL2 context. It records every method call, answers success for
 * compile and link queries, and gives each constant a stable number.
 */
function createRecordingGL() {
    const calls = []
    const cache = new Map()
    let nextConst = 1

    const gl = new Proxy({}, {
        get(_target, prop) {
            if (cache.has(prop)) return cache.get(prop)

            let value
            if (prop === 'NO_ERROR') {
                value = 0
            } else if (prop === 'getShaderParameter') {
                value = () => true
            } else if (prop === 'getProgramParameter') {
                value = (_program, pname) => (pname === cache.get('LINK_STATUS') ? true : 0)
            } else if (prop === 'getAttribLocation' || prop === 'getUniformLocation') {
                value = () => -1
            } else if (prop === 'checkFramebufferStatus') {
                value = () => gl.FRAMEBUFFER_COMPLETE
            } else if (prop === 'getError') {
                value = () => 0
            } else if (prop === 'createProgram' || prop === 'createShader' ||
                prop === 'createBuffer' || prop === 'createVertexArray') {
                value = () => ({})
            } else if (prop === 'canvas') {
                value = null
            } else if (prop === 'drawingBufferWidth' || prop === 'drawingBufferHeight') {
                value = 8
            } else if (typeof prop === 'string' && /^[A-Z][A-Z0-9_]*$/.test(prop)) {
                value = nextConst++
            } else {
                value = (...args) => { calls.push([prop, ...args]) }
            }

            cache.set(prop, value)
            return value
        }
    })

    void gl.LINK_STATUS
    return { gl, calls }
}

/** The calls `executePass` makes for one pass, up to and including its draw. */
async function callsOf(pass, state) {
    const { gl, calls } = createRecordingGL()
    const backend = new WebGL2Backend(gl, null)
    await backend.compileProgram('prog0', { source: 'void main() {}' })
    calls.length = 0
    backend.executePass({ id: 'p0', program: 'prog0', outputs: { color: 'screen' }, ...pass }, state)
    const draw = calls.findIndex(([name]) => name === 'drawArrays')
    assert.ok(draw >= 0, 'precondition: the pass draws')
    return { gl, calls: calls.slice(0, draw + 1) }
}

const has = (calls, name, ...args) =>
    calls.some(call => call[0] === name && args.every((arg, i) => call[i + 1] === arg))

const EFFECT_STATE = { globalUniforms: {}, surfaces: {} }
const SCENE_STATE = { ...EFFECT_STATE, scenePasses: true }

const tests = []
const test = (name, fn) => tests.push({ name, fn })

test('preview magnification filters the paper input only for the upscaling draw', async () => {
    const { gl, calls } = createRecordingGL()
    const backend = new WebGL2Backend(gl, null)
    await backend.compileProgram('paper', { source: 'void main() {}' })
    backend.textures.set('image', { handle: {}, width: 4, height: 4 })
    const pass = {
        id: 'paper', program: 'paper', effectNamespace: 'filter', effectFunc: 'texture',
        inputs: { inputTex: 'image' }, outputs: { color: 'screen' }
    }
    calls.length = 0
    backend.executePass({ ...pass, samplerTypes: { u_sampler: 'default' } }, EFFECT_STATE)
    backend.executePass(pass, EFFECT_STATE)
    const sequence = calls.filter(([name]) => name === 'texParameteri' || name === 'drawArrays')
    assert.deepStrictEqual(sequence.map(call => call[0]), ['texParameteri', 'drawArrays', 'texParameteri', 'drawArrays'])
    assert.deepStrictEqual(sequence[0].slice(1), [gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR])
    assert.deepStrictEqual(sequence[2].slice(1), [gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST])
})

test('a pass of an effect definition that sets clear clears its colour target', async () => {
    const { gl, calls } = await callsOf({ clear: true }, EFFECT_STATE)
    assert.ok(has(calls, 'clearColor', 0, 0, 0, 0))
    assert.ok(has(calls, 'clear', gl.COLOR_BUFFER_BIT))
    const bindFbo = calls.findIndex(([name]) => name === 'bindFramebuffer')
    const clearColor = calls.findIndex(([name]) => name === 'clearColor')
    const clearCall = calls.findIndex(([name, mask]) => name === 'clear' && mask === gl.COLOR_BUFFER_BIT)
    const draw = calls.findIndex(([name]) => name === 'drawArrays')
    assert.ok(bindFbo >= 0 && bindFbo < clearColor && clearColor < clearCall && clearCall < draw)
})

test('a pass of an effect definition with clear false or omitted keeps its colour target', async () => {
    for (const pass of [{ clear: false }, {}]) {
        const { gl, calls } = await callsOf(pass, EFFECT_STATE)
        assert.ok(!has(calls, 'clear', gl.COLOR_BUFFER_BIT), `clear ${pass.clear}: must not clear colour`)
    }
})

test('an MRT effect pass with clear binds drawBuffers before clearing colour', async () => {
    const { gl, calls } = createRecordingGL()
    const backend = new WebGL2Backend(gl, null)
    await backend.compileProgram('prog0', { source: 'void main() {}' })
    backend.textures.set('texA', { handle: { id: 'a' }, width: 8, height: 8 })
    backend.textures.set('texB', { handle: { id: 'b' }, width: 8, height: 8 })
    calls.length = 0
    backend.executePass({
        id: 'p_mrt',
        program: 'prog0',
        clear: true,
        outputs: { outA: 'texA', outB: 'texB' }
    }, EFFECT_STATE)
    const draw = calls.findIndex(([name]) => name === 'drawArrays')
    const seq = calls.slice(0, draw + 1)
    const drawBuffersIdx = seq.findIndex(([name]) => name === 'drawBuffers')
    const clearIdx = seq.findIndex(([name, mask]) => name === 'clear' && mask === gl.COLOR_BUFFER_BIT)
    assert.ok(drawBuffersIdx >= 0 && clearIdx > drawBuffersIdx && clearIdx < draw)
})

test('a cube-face effect pass with clear selects its face before clearing colour', async () => {
    const { gl, calls } = createRecordingGL()
    const backend = new WebGL2Backend(gl, null)
    await backend.compileProgram('prog0', { source: 'void main() {}' })
    backend.textures.set('cubeTex', { handle: { id: 'c' }, width: 8, height: 8, cube: true })
    backend.fbos.set('cubeTex', { id: 'fbo_c' })
    calls.length = 0
    backend.executePass({
        id: 'p_cube',
        program: 'prog0',
        clear: true,
        cubeFace: 2,
        outputs: { color: 'cubeTex' }
    }, EFFECT_STATE)
    const draw = calls.findIndex(([name]) => name === 'drawArrays')
    const seq = calls.slice(0, draw + 1)
    const faceIdx = seq.findIndex(([name]) => name === 'framebufferTexture2D')
    const clearIdx = seq.findIndex(([name, mask]) => name === 'clear' && mask === gl.COLOR_BUFFER_BIT)
    assert.ok(faceIdx >= 0 && clearIdx > faceIdx && clearIdx < draw)
})

test('a scene pass that sets clear clears its colour target', async () => {
    const { gl, calls } = await callsOf({ clear: true }, SCENE_STATE)
    assert.ok(has(calls, 'clearColor', 0, 0, 0, 0))
    assert.ok(has(calls, 'clear', gl.COLOR_BUFFER_BIT))
})

test('a scene pass that does not set clear keeps its colour target', async () => {
    const { gl, calls } = await callsOf({}, SCENE_STATE)
    assert.ok(!has(calls, 'clear', gl.COLOR_BUFFER_BIT))
})

const TRIANGLES = { drawMode: 'triangles', count: 3 }

test('screen and auto triangle counts reach drawArrays as the same vertex count', async () => {
    for (const [surface, expected] of [[undefined, 3], [{ width: 3, height: 2 }, 6]]) {
        for (const count of ['auto', 'screen']) {
            const state = { globalUniforms: {}, surfaces: { mesh0: surface } }
            const { gl, calls } = await callsOf({
                drawMode: 'triangles', count, inputs: { meshPositions: 'global_mesh0' }
            }, state)
            assert.ok(has(calls, 'drawArrays', gl.TRIANGLES, 0, expected), `count ${count} draws ${expected} vertices`)
        }
    }
})

test('a triangle pass falls back to the mesh when its count uniform is zero', async () => {
    const { gl, calls } = await callsOf({
        drawMode: 'triangles', count: 'screen', countUniform: 'vertices',
        uniforms: { vertices: 0 }, inputs: { meshPositions: 'global_mesh0' }
    }, { globalUniforms: {}, surfaces: { mesh0: { width: 3, height: 2 } } })
    assert.ok(has(calls, 'drawArrays', gl.TRIANGLES, 0, 6))
})

test('a triangle pass of an effect definition culls back faces whatever its cullMode', async () => {
    for (const cullMode of ['none', 'front', 'back', undefined]) {
        const { gl, calls } = await callsOf({ ...TRIANGLES, cullMode }, EFFECT_STATE)
        assert.ok(has(calls, 'enable', gl.CULL_FACE), `cullMode ${cullMode}: culling stays on`)
        assert.ok(!has(calls, 'disable', gl.CULL_FACE), `cullMode ${cullMode}: culling is not turned off`)
        assert.ok(has(calls, 'cullFace', gl.BACK), `cullMode ${cullMode}: back faces are culled`)
        assert.ok(!has(calls, 'cullFace', gl.FRONT), `cullMode ${cullMode}: front faces are drawn`)
    }
})

test('a triangle pass of an effect definition clears depth whatever its clear', async () => {
    for (const clear of [false, true, undefined]) {
        const { gl, calls } = await callsOf({ ...TRIANGLES, clear }, EFFECT_STATE)
        assert.ok(has(calls, 'clear', gl.DEPTH_BUFFER_BIT), `clear ${clear}: depth is cleared`)
    }
})

test('a scene triangle pass has its cullMode applied', async () => {
    const none = await callsOf({ ...TRIANGLES, cullMode: 'none' }, SCENE_STATE)
    assert.ok(has(none.calls, 'disable', none.gl.CULL_FACE))
    assert.ok(!has(none.calls, 'enable', none.gl.CULL_FACE))

    const front = await callsOf({ ...TRIANGLES, cullMode: 'front' }, SCENE_STATE)
    assert.ok(has(front.calls, 'enable', front.gl.CULL_FACE))
    assert.ok(has(front.calls, 'cullFace', front.gl.FRONT))

    const back = await callsOf({ ...TRIANGLES, cullMode: 'back' }, SCENE_STATE)
    assert.ok(has(back.calls, 'enable', back.gl.CULL_FACE))
    assert.ok(has(back.calls, 'cullFace', back.gl.BACK))
})

test('a scene triangle pass keeps depth only when it sets clear to false', async () => {
    const kept = await callsOf({ ...TRIANGLES, cullMode: 'back', clear: false }, SCENE_STATE)
    assert.ok(!has(kept.calls, 'clear', kept.gl.DEPTH_BUFFER_BIT))

    for (const clear of [true, undefined]) {
        const { gl, calls } = await callsOf({ ...TRIANGLES, cullMode: 'back', clear }, SCENE_STATE)
        assert.ok(has(calls, 'clear', gl.DEPTH_BUFFER_BIT), `clear ${clear}: depth is cleared`)
    }
})

test('executePass rejects unsafe integer and non-string instanceCount and formats pass id safely', async () => {
    const { gl } = createRecordingGL()
    const backend = new WebGL2Backend(gl, null)
    await backend.compileProgram('prog0', { source: 'void main() {}' })
    const badValues = [Number.MAX_SAFE_INTEGER + 1, Symbol('i'), Object.create(null), { toString() { throw new Error('boom') } }]
    for (const instanceCount of badValues) {
        assert.throws(
            () => backend.executePass({ id: 'p0', program: 'prog0', drawMode: 'triangles', instanceCount, outputs: { color: 'screen' } }, EFFECT_STATE),
            (e) => e instanceof RangeError && /instanceCount must be a positive integer/.test(e.message)
        )
    }
    assert.throws(
        () => backend.executePass({ id: Object.create(null), program: 'prog0', drawMode: 'triangles', instanceCount: 0, outputs: { color: 'screen' } }, EFFECT_STATE),
        (e) => e instanceof RangeError && /instanceCount must be a positive integer/.test(e.message)
    )
})

let failed = 0
for (const { name, fn } of tests) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
    } catch (err) {
        failed++
        console.error(`FAIL: ${name}`)
        console.error(err)
    }
}
if (failed > 0) process.exit(1)
console.log(`All ${tests.length} WebGL2 pass state tests passed`)
