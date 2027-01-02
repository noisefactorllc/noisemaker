/**
 * WebGL2Backend Resource Lifecycle Tests
 *
 * Verifies balanced WebGL2 resource creation and deletion across:
 * - init() + destroy() (fullscreen VBO, defaultTexture, VAOs, programs, UBOs)
 * - releaseProgram() deleting both program handles and uniform block buffers
 * - compileProgram() overwriting an existing program ID
 * - compileProgram() failure cleanup (fragment compile, link, extractUniformBlocks)
 * - _linkPresentProgram() failure cleanup (fragment compile, link)
 * - Pipeline.compilePrograms() rollback vs commit program/UBO retention
 * - CanvasRenderer.compile() while a scene compiles programs of its own
 * - link queries, cancellation and disposal while a program is pending
 */

import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { swapGraph } from '../src/runtime/compiler.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'

const tests = []

function test(name, fn) {
    tests.push({ name, fn })
}

function assert(condition, message) {
    if (!condition) {
        throw new Error(message || 'Assertion failed')
    }
}

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        throw new Error(`${message || 'Assertion failed'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
}

function createTrackingGL(options = {}) {
    const {
        failFragmentCompile = false,
        failLink = false,
        failReadPixels = false,
        failBlitFramebuffer = false,
        onTexImage2D = null,
        onTexImage3D = null,
        onBindTexture = null,
        onBindFramebuffer = null,
        onBindRenderbuffer = null,
        onFramebufferTexture2D = null,
        onCheckFramebufferStatus = null,
        onDrawBuffers = null,
        onRenderbufferStorage = null,
        onFramebufferRenderbuffer = null,
        onClear = null,
        onDrawArrays = null,
        onCreateTexture = null,
        onCreateFramebuffer = null,
        onCreateRenderbuffer = null,
        onCreateProgram = null,
        getFramebufferBinding = null,
        activeUniformBlocks = 0,
        uniformBlockSizes = [],
        maxUniformBlockSize = 16384
    } = options

    const live = {
        shaders: new Set(),
        programs: new Set(),
        buffers: new Set(),
        textures: new Set(),
        vertexArrays: new Set(),
        framebuffers: new Set(),
        renderbuffers: new Set()
    }

    const counts = {
        createShader: 0, deleteShader: 0,
        createProgram: 0, deleteProgram: 0,
        createBuffer: 0, deleteBuffer: 0,
        createTexture: 0, deleteTexture: 0,
        createVertexArray: 0, deleteVertexArray: 0,
        createFramebuffer: 0, deleteFramebuffer: 0,
        createRenderbuffer: 0, deleteRenderbuffer: 0
    }

    const doubleDeletes = []
    let nextId = 1
    let nextConst = 1
    const cache = new Map()

    const trackCreate = (kind, countKey, meta = {}) => {
        counts[countKey]++
        const handle = { id: nextId++, kind, ...meta }
        live[kind].add(handle)
        return handle
    }

    const trackDelete = (kind, countKey, handle) => {
        counts[countKey]++
        if (!live[kind].has(handle)) {
            doubleDeletes.push({ kind, handle })
        } else {
            live[kind].delete(handle)
        }
    }

    const gl = new Proxy({}, {
        get(_target, prop) {
            if (cache.has(prop)) return cache.get(prop)

            let value
            if (prop === 'NO_ERROR') {
                value = 0
            } else if (prop === 'FRAMEBUFFER_COMPLETE') {
                value = 0x8cd6
            } else if (prop === 'checkFramebufferStatus') {
                value = onCheckFramebufferStatus ?? (() => gl.FRAMEBUFFER_COMPLETE)
            } else if (prop === 'getError') {
                value = () => 0
            } else if (prop === 'getExtension') {
                value = () => null
            } else if (prop === 'getParameter') {
                value = (pname) => {
                    if (pname === gl.MAX_TEXTURE_IMAGE_UNITS) return 16
                    if (pname === gl.MAX_DRAW_BUFFERS) return 4
                    if (pname === gl.MAX_TEXTURE_SIZE) return 4096
                    if (pname === gl.MAX_UNIFORM_BLOCK_SIZE) return maxUniformBlockSize
                    if (pname === gl.FRAMEBUFFER_BINDING && getFramebufferBinding) return getFramebufferBinding()
                    return 0
                }
            } else if (prop === 'createShader') {
                value = (type) => trackCreate('shaders', 'createShader', { type })
            } else if (prop === 'deleteShader') {
                value = (shader) => trackDelete('shaders', 'deleteShader', shader)
            } else if (prop === 'createProgram') {
                value = () => {
                    if (onCreateProgram && onCreateProgram() === null) return null
                    return trackCreate('programs', 'createProgram', { attached: new Set() })
                }
            } else if (prop === 'attachShader') {
                value = (program, shader) => program.attached.add(shader)
            } else if (prop === 'detachShader') {
                value = (program, shader) => assert(program.attached.delete(shader), 'shader must be attached')
            } else if (prop === 'getAttachedShaders') {
                value = (program) => Array.from(program.attached)
            } else if (prop === 'deleteProgram') {
                value = (program) => trackDelete('programs', 'deleteProgram', program)
            } else if (prop === 'createBuffer') {
                value = () => trackCreate('buffers', 'createBuffer')
            } else if (prop === 'deleteBuffer') {
                value = (buffer) => trackDelete('buffers', 'deleteBuffer', buffer)
            } else if (prop === 'createTexture') {
                value = () => {
                    if (onCreateTexture && onCreateTexture() === null) return null
                    return trackCreate('textures', 'createTexture')
                }
            } else if (prop === 'deleteTexture') {
                value = (texture) => trackDelete('textures', 'deleteTexture', texture)
            } else if (prop === 'createVertexArray') {
                value = () => trackCreate('vertexArrays', 'createVertexArray')
            } else if (prop === 'deleteVertexArray') {
                value = (vao) => trackDelete('vertexArrays', 'deleteVertexArray', vao)
            } else if (prop === 'createFramebuffer') {
                value = () => {
                    if (onCreateFramebuffer && onCreateFramebuffer() === null) return null
                    return trackCreate('framebuffers', 'createFramebuffer')
                }
            } else if (prop === 'deleteFramebuffer') {
                value = (fbo) => trackDelete('framebuffers', 'deleteFramebuffer', fbo)
            } else if (prop === 'createRenderbuffer') {
                value = () => {
                    if (onCreateRenderbuffer && onCreateRenderbuffer() === null) return null
                    return trackCreate('renderbuffers', 'createRenderbuffer')
                }
            } else if (prop === 'deleteRenderbuffer') {
                value = (rb) => trackDelete('renderbuffers', 'deleteRenderbuffer', rb)
            } else if (prop === 'readPixels') {
                value = () => {
                    if (failReadPixels) throw new Error('mock readPixels failure')
                }
            } else if (prop === 'blitFramebuffer') {
                value = () => {
                    if (failBlitFramebuffer) throw new Error('mock blitFramebuffer failure')
                }
            } else if (prop === 'texImage2D') {
                value = (...args) => {
                    if (onTexImage2D) onTexImage2D(...args)
                }
            } else if (prop === 'texImage3D') {
                value = (...args) => {
                    if (onTexImage3D) onTexImage3D(...args)
                }
            } else if (prop === 'bindTexture') {
                value = (...args) => {
                    if (onBindTexture) onBindTexture(...args)
                }
            } else if (prop === 'bindFramebuffer') {
                value = (...args) => {
                    if (onBindFramebuffer) onBindFramebuffer(...args)
                }
            } else if (prop === 'bindRenderbuffer') {
                value = (...args) => {
                    if (onBindRenderbuffer) onBindRenderbuffer(...args)
                }
            } else if (prop === 'framebufferTexture2D') {
                value = (...args) => {
                    if (onFramebufferTexture2D) onFramebufferTexture2D(...args)
                }
            } else if (prop === 'drawBuffers') {
                value = (...args) => {
                    if (onDrawBuffers) onDrawBuffers(...args)
                }
            } else if (prop === 'renderbufferStorage') {
                value = (...args) => {
                    if (onRenderbufferStorage) onRenderbufferStorage(...args)
                }
            } else if (prop === 'framebufferRenderbuffer') {
                value = (...args) => {
                    if (onFramebufferRenderbuffer) onFramebufferRenderbuffer(...args)
                }
            } else if (prop === 'clear') {
                value = (...args) => {
                    if (onClear) onClear(...args)
                }
            } else if (prop === 'drawArrays') {
                value = (...args) => {
                    if (onDrawArrays) onDrawArrays(...args)
                }
            } else if (prop === 'getShaderParameter') {
                value = (shader, pname) => {
                    if (pname === gl.COMPILE_STATUS) {
                        if (typeof failFragmentCompile === 'function') {
                            return !(shader.type === gl.FRAGMENT_SHADER && failFragmentCompile(shader))
                        }
                        return !(failFragmentCompile && shader.type === gl.FRAGMENT_SHADER)
                    }
                    return true
                }
            } else if (prop === 'getShaderInfoLog') {
                value = () => 'ERROR: 0:1: mock compile failure'
            } else if (prop === 'getProgramParameter') {
                value = (program, pname) => {
                    if (pname === gl.LINK_STATUS) {
                        if (typeof failLink === 'function') return !failLink(program)
                        return !failLink
                    }
                    if (pname === gl.ACTIVE_UNIFORMS) return 0
                    if (pname === gl.ACTIVE_UNIFORM_BLOCKS) {
                        if (typeof activeUniformBlocks === 'function') return activeUniformBlocks(program)
                        return activeUniformBlocks
                    }
                    return 0
                }
            } else if (prop === 'getProgramInfoLog') {
                value = () => 'mock link failure'
            } else if (prop === 'getActiveUniformBlockName') {
                value = (_program, index) => `Block${index}`
            } else if (prop === 'getActiveUniformBlockParameter') {
                value = (_program, index, pname) => {
                    if (pname === gl.UNIFORM_BLOCK_DATA_SIZE) {
                        return uniformBlockSizes[index] ?? 64
                    }
                    return 0
                }
            } else if (prop === 'getAttribLocation' || prop === 'getUniformLocation') {
                value = () => 0
            } else if (prop === 'canvas') {
                value = null
            } else if (typeof prop === 'string' && /^[A-Z][A-Z0-9_]*$/.test(prop)) {
                value = nextConst++
            } else {
                value = () => undefined
            }

            cache.set(prop, value)
            return value
        }
    })

    // Pre-seed constants checked in callbacks
    void gl.VERTEX_SHADER
    void gl.FRAGMENT_SHADER
    void gl.COMPILE_STATUS
    void gl.LINK_STATUS
    void gl.ACTIVE_UNIFORMS
    void gl.ACTIVE_UNIFORM_BLOCKS
    void gl.UNIFORM_BLOCK_DATA_SIZE
    void gl.MAX_UNIFORM_BLOCK_SIZE
    void gl.MAX_TEXTURE_IMAGE_UNITS
    void gl.MAX_DRAW_BUFFERS
    void gl.MAX_TEXTURE_SIZE

    return { gl, live, counts, doubleDeletes }
}

const VALID_SPEC = {
    fragment: 'out vec4 fragColor; void main() { fragColor = vec4(1.0); }',
    uniformLayout: [{ name: 'u_gain', slot: 0, components: 1 }]
}

const VALID_SPEC_B = {
    fragment: 'out vec4 fragColor; void main() { fragColor = vec4(0.5); }',
    uniformLayout: [{ name: 'u_gain', slot: 0, components: 1 }]
}

function assertAllReleased(live, doubleDeletes, context) {
    assertEqual(doubleDeletes.length, 0, `${context}: unexpected double-deletes`)
    for (const [kind, set] of Object.entries(live)) {
        assertEqual(set.size, 0, `${context}: leaked ${kind}`)
    }
}

test('init, compileProgram overwrite with UBOs, and destroy(skipTextures) leak zero GL handles', async () => {
    const { gl, live, counts, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)

    await backend.init()
    const first = await backend.compileProgram('prog_a', VALID_SPEC)
    const firstHandle = first.handle
    const firstUbo = first.uniformBlocks[0].buffer
    assert(live.programs.has(firstHandle), 'first program should be live')
    assert(live.buffers.has(firstUbo), 'first UBO should be live')

    // Overwrite same program id directly with distinct source
    const second = await backend.compileProgram('prog_a', VALID_SPEC_B)
    assert(!live.programs.has(firstHandle), 'overwritten program handle must be deleted')
    assert(!live.buffers.has(firstUbo), 'overwritten program UBO buffer must be deleted')
    assert(live.programs.has(second.handle), 'replacement program should be live')
    assert(live.buffers.has(second.uniformBlocks[0].buffer), 'replacement UBO should be live')

    // destroy({ skipTextures: true }) must still delete defaultTexture, fullscreenVBO, and UBOs
    backend.destroy({ skipTextures: true })
    assertAllReleased(live, doubleDeletes, 'overwrite + destroy(skipTextures)')
    assertEqual(counts.createBuffer, 3, 'fullscreenVBO + 2 UBO buffers created')
    assertEqual(counts.deleteBuffer, 3, 'fullscreenVBO + 2 UBO buffers deleted')
    assertEqual(counts.createTexture, 1, 'defaultTexture created')
    assertEqual(counts.deleteTexture, 1, 'defaultTexture deleted')
})

test('releaseProgram deletes both handle and uniform block buffers idempotently', async () => {
    const { gl, live, counts, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 2 })
    const backend = new WebGL2Backend(gl, null)

    const compiled = await backend.compileProgram('prog_ubo', VALID_SPEC)
    assertEqual(compiled.uniformBlocks.length, 2, 'two UBOs expected')
    assertEqual(live.programs.size, 1, 'one live program')
    assertEqual(live.buffers.size, 2, 'two live UBO buffers')

    backend.releaseProgram(compiled)
    assertAllReleased(live, doubleDeletes, 'after releaseProgram')
    assertEqual(counts.deleteProgram, 1, 'program deleted once')
    assertEqual(counts.deleteBuffer, 2, 'both UBO buffers deleted once')

    // Second call must be a safe no-op
    backend.releaseProgram(compiled)
    assertEqual(counts.deleteProgram, 1, 'repeat releaseProgram must not double-delete program')
    assertEqual(counts.deleteBuffer, 2, 'repeat releaseProgram must not double-delete buffers')
    assertEqual(doubleDeletes.length, 0, 'no double deletes on repeat releaseProgram')
})

test('compileProgram cleans up vertex shader on fragment compile failure and keeps existing program', async () => {
    let failFrag = false
    const { gl, live, doubleDeletes } = createTrackingGL({
        activeUniformBlocks: 1,
        failFragmentCompile: () => failFrag,
        failLink: () => failFrag
    })
    const backend = new WebGL2Backend(gl, null)

    const existing = await backend.compileProgram('prog_x', VALID_SPEC)
    const existingHandle = existing.handle
    const existingUbo = existing.uniformBlocks[0].buffer

    failFrag = true
    let threw = false
    try {
        await backend.compileProgram('prog_x', VALID_SPEC_B)
    } catch (err) {
        threw = err.code === 'ERR_SHADER_COMPILE'
    }
    assert(threw, 'expected ERR_SHADER_COMPILE')
    assertEqual(live.shaders.size, 0, 'vertex and fragment shaders must be cleaned up on compile error')
    assert(live.programs.has(existingHandle), 'existing program must remain live after failed recompile')
    assert(live.buffers.has(existingUbo), 'existing UBO must remain live after failed recompile')
    assertEqual(backend.programs.get('prog_x'), existing, 'programs map must still hold existing program')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'compile failure + destroy')
})

test('compileProgram cleans up program and shaders on link failure', async () => {
    const { gl, live, counts, doubleDeletes } = createTrackingGL({ failLink: true })
    const backend = new WebGL2Backend(gl, null)

    let threw = false
    try {
        await backend.compileProgram('prog_link_fail', VALID_SPEC)
    } catch (err) {
        threw = err.code === 'ERR_SHADER_LINK'
    }
    assert(threw, 'expected ERR_SHADER_LINK')
    assertEqual(counts.createShader, 2, 'two shaders created')
    assertEqual(counts.deleteShader, 2, 'both shaders deleted on link failure')
    assertEqual(counts.createProgram, 1, 'one program created')
    assertEqual(counts.deleteProgram, 1, 'linked program deleted on link failure')
    assertAllReleased(live, doubleDeletes, 'link failure')
})

test('compileProgram cleans up linked program and partial UBO buffers when extractUniformBlocks throws', async () => {
    const { gl, live, counts, doubleDeletes } = createTrackingGL({
        activeUniformBlocks: 2,
        uniformBlockSizes: [64, 32768],
        maxUniformBlockSize: 16384
    })
    const backend = new WebGL2Backend(gl, null)

    let threw = false
    try {
        await backend.compileProgram('prog_ubo_fail', VALID_SPEC)
    } catch (err) {
        threw = err.stage === 'uniform-block'
    }
    assert(threw, 'expected uniform-block ShaderDiagnostic')
    assertEqual(counts.createBuffer, 1, 'first UBO buffer allocated before second block overflowed')
    assertEqual(counts.deleteBuffer, 1, 'first UBO buffer must be deleted on throw')
    assertEqual(counts.createProgram, 1, 'program created')
    assertEqual(counts.deleteProgram, 1, 'program deleted when extractUniformBlocks throws')
    assertAllReleased(live, doubleDeletes, 'extractUniformBlocks failure')
})

test('_linkPresentProgram cleans up shaders and program on failure', () => {
    const { gl: glLinkFail, live: liveLink, counts: countsLink, doubleDeletes: ddLink } = createTrackingGL({ failLink: true })
    const backendLink = new WebGL2Backend(glLinkFail, null)
    const linked = backendLink.createPresentProgram()
    assertEqual(linked, null, 'failed present program link returns null')
    assertEqual(countsLink.deleteShader, 2, 'both present shaders deleted on link failure')
    assertEqual(countsLink.deleteProgram, 1, 'present program deleted on link failure')
    assertAllReleased(liveLink, ddLink, 'present link failure')

    const { gl: glFragFail, live: liveFrag, counts: countsFrag, doubleDeletes: ddFrag } = createTrackingGL({ failFragmentCompile: true })
    const backendFrag = new WebGL2Backend(glFragFail, null)
    let threw = false
    try {
        backendFrag.createPresentProgram()
    } catch (err) {
        threw = err.code === 'ERR_SHADER_COMPILE'
    }
    assert(threw, 'present fragment compile failure throws ERR_SHADER_COMPILE')
    assertEqual(countsFrag.deleteShader, 2, 'vertex shader cleaned up when present fragment fails')
    assertAllReleased(liveFrag, ddFrag, 'present fragment compile failure')
})

test('Pipeline.compilePrograms preserves accepted programs on rollback and releases them on commit', async () => {
    let failOnProgram = 0
    let compileCount = 0
    const { gl, live, doubleDeletes } = createTrackingGL({
        activeUniformBlocks: 1,
        failLink: () => {
            compileCount++
            return failOnProgram > 0 && compileCount === failOnProgram
        }
    })
    const backend = new WebGL2Backend(gl, null)

    const graphA = {
        passes: [{ id: 'p0', program: 'shared_id' }, { id: 'p1', program: 'second_id' }],
        programs: new Map([
            ['shared_id', VALID_SPEC],
            ['second_id', VALID_SPEC]
        ])
    }
    const graphB = {
        passes: [{ id: 'p0', program: 'shared_id' }, { id: 'p1', program: 'second_id' }],
        programs: new Map([
            ['shared_id', VALID_SPEC_B],
            ['second_id', VALID_SPEC_B]
        ])
    }

    const pipeline = new Pipeline(graphA, backend)
    await pipeline.compilePrograms(graphA)
    const acceptedShared = backend.programs.get('shared_id')
    const acceptedSharedHandle = acceptedShared.handle
    const acceptedSharedUbo = acceptedShared.uniformBlocks[0].buffer

    // Candidate overwrites shared_id, then fails on second_id -> rollback must keep acceptedShared LIVE
    failOnProgram = 4 // 1 & 2 were graphA, 3 is candidate shared_id, 4 is candidate second_id
    let rolledBack = false
    try {
        await pipeline.compilePrograms(graphB)
    } catch (err) {
        rolledBack = err.code === 'ERR_SHADER_LINK'
    }
    assert(rolledBack, 'expected candidate compile failure')
    assertEqual(backend.programs.get('shared_id'), acceptedShared, 'rollback must restore accepted program')
    assert(live.programs.has(acceptedSharedHandle), 'accepted program handle must stay alive after rollback')
    assert(live.buffers.has(acceptedSharedUbo), 'accepted program UBO must stay alive after rollback')
    assertEqual(live.programs.size, 2, 'only the two accepted programs should remain live')
    assertEqual(live.buffers.size, 2, 'only the two accepted UBOs should remain live')

    // Now a succeeding recompile replaces accepted programs and recycles them into the bounded idle cache
    failOnProgram = 0
    await pipeline.compilePrograms(graphB)
    assert(backend.programs.get('shared_id') !== acceptedShared, 'replaced accepted program must leave active programs map on commit')
    assert(backend._programCache.has(acceptedShared), 'replaced accepted program should be recycled into idle cache')
    assertEqual(backend.programs.size, 2, 'only the two new programs should be active')
    assertEqual(backend._programCache.size, 2, 'replaced accepted programs should sit in the idle cache')
    for (const program of live.programs) {
        assertEqual(gl.getAttachedShaders(program).length, 0, 'active and cached programs must release attached shaders')
    }

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'pipeline rollback + commit + destroy')
})

test('CanvasRenderer.compile leaves a running scene the programs that it compiles meanwhile', async () => {
    const logError = console.error
    for (const end of ['a broken shader', 'a refused swap', 'accepted']) {
        let broken = false
        const { gl, live, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1, failLink: () => broken })
        const backend = new WebGL2Backend(gl, null)
        const pipeline = new Pipeline({ passes: [{ id: 'p0', program: 'node_0_main', inputs: {}, outputs: {} }], programs: { node_0_main: VALID_SPEC }, textures: new Map() }, backend)
        await pipeline.init(8, 8)
        const held = () => new Set([...backend.programs.values(), ...backend._programCache.keys()].map(({ handle }) => handle))
        const unheld = () => [...live.programs].filter(handle => !held().has(handle)).length
        const fixed = unheld()
        await backend.compileProgram('scene_lighting', VALID_SPEC)

        // The scene gets another number of lights and its first copies while the graph waits for its first program.
        const compileProgram = backend.compileProgram.bind(backend)
        let own = null
        const buildProgram = backend.buildProgram.bind(backend)
        backend.buildProgram = async (id, spec) => {
            if (!own && !id.startsWith('scene_')) {
                own = new Map([
                    ['scene_lighting', await compileProgram('scene_lighting', VALID_SPEC_B)],
                    ['scene_mesh_instanced_gbuf', await compileProgram('scene_mesh_instanced_gbuf', VALID_SPEC)]
                ])
                broken = end === 'a broken shader'
            }
            return buildProgram(id, spec)
        }
        if (end === 'a refused swap') pipeline.runPendingLifecycleInits = () => { throw new Error(end) }
        const renderer = new CanvasRenderer({ width: 8, height: 8 })
        renderer._pipeline = pipeline
        let refusal = null
        console.error = () => {}
        try {
            await renderer.compile('search synth\nread(o0).write(o1)\nrender(o1)')
        } catch (error) {
            refusal = error
        } finally {
            console.error = logError
        }

        assertEqual(refusal?.code ?? refusal?.message ?? 'accepted', end === 'a broken shader' ? 'ERR_SHADER_LINK' : end, 'the graph')
        for (const [id, program] of own) assert(backend.programs.get(id) === program, `${end}: ${id} is not the program that the scene compiled`)
        assertEqual(backend.programs.has('node_0_main'), end !== 'accepted', `${end}: the accepted graph's program`)
        assertEqual(unheld(), fixed, `${end}: programs left behind`)
        backend.destroy()
        assertAllReleased(live, doubleDeletes, end)
    }
})

for (const parallel of [false, true]) {
    test(`submit all links before checking results (parallel=${parallel})`, async () => {
        const { gl, live, doubleDeletes } = createTrackingGL()
        const completion = 0x91b1
        const calls = []
        const seen = new Set()
        const tracking = new Proxy(gl, {
            get(target, prop) {
                if (prop === 'linkProgram') return () => calls.push('link')
                if (prop === 'compileShader') return () => calls.push('compile')
                if (prop === 'getShaderParameter') return (shader, name) => {
                    if (name === completion) {
                        calls.push('source poll')
                        const ready = seen.has(shader)
                        seen.add(shader)
                        return ready
                    }
                    calls.push('shader status')
                    return target.getShaderParameter(shader, name)
                }
                if (prop === 'getProgramParameter') return (program, name) => {
                    if (name === completion) {
                        calls.push('poll')
                        const ready = seen.has(program)
                        seen.add(program)
                        return ready
                    }
                    if (name === target.LINK_STATUS) calls.push('status')
                    return target.getProgramParameter(program, name)
                }
                return target[prop]
            }
        })
        const backend = new WebGL2Backend(tracking, null)
        if (parallel) backend._parallelCompile = { COMPLETION_STATUS_KHR: completion }
        const graph = {
            passes: [{ program: 'a' }, { program: 'b' }],
            programs: new Map([['a', VALID_SPEC], ['b', VALID_SPEC_B]])
        }
        const pipeline = new Pipeline(graph, backend)
        const work = pipeline.compilePrograms(graph)
        assertEqual(backend.programs.size, 0, 'no early registration')
        await work
        const polls = parallel ? 'poll,poll,poll,poll,' : ''
        const sources = 'compile,'.repeat(4) + (parallel ? 'source poll,'.repeat(8) : '') + 'shader status,'.repeat(4)
        assertEqual(calls.join(','), sources + 'link,link,' + polls + 'status,status', 'order of GL queries')
        assertEqual(backend.programs.size, 2, 'both programs installed')
        backend.destroy()
        assertAllReleased(live, doubleDeletes, 'linked programs')
    })
}

for (const failure of ['compile', 'missing', 'source loss', 'link loss']) {
    test(`refuse the batch on ${failure} and allow the next build`, async () => {
        let compiled = 0
        let links = 0
        let polls = 0
        const completion = 0x91b1
        const { gl, live, doubleDeletes } = createTrackingGL({
            failFragmentCompile: () => failure === 'compile' && ++compiled === 2
        })
        const tracking = new Proxy(gl, {
            get(target, prop) {
                if (prop === 'linkProgram') return () => { links++ }
                const source = prop === 'getShaderParameter'
                if (source || prop === 'getProgramParameter') return (handle, name) => {
                    if (name !== completion) return target[prop](handle, name)
                    if (failure !== (source ? 'source loss' : 'link loss')) return true
                    // The device itself is live again. Only a handle from the
                    // previous context tells us that the pending build died.
                    polls++
                    return polls === 1 ? false : polls === 2 ? null : true
                }
                return target[prop]
            }
        })
        const backend = new WebGL2Backend(tracking, null)
        backend._parallelCompile = { COMPLETION_STATUS_KHR: completion }
        const graph = {
            passes: [{ program: 'a' }, { program: 'b' }],
            programs: new Map([['a', VALID_SPEC], ['b', failure === 'missing' ? {} : VALID_SPEC_B]])
        }
        const pipeline = new Pipeline(graph, backend)
        const error = await pipeline.compilePrograms(graph).then(() => null, err => err)
        if (failure.endsWith('loss')) assert(/context lost/.test(error?.message), 'loss reported')
        else assertEqual(error?.program, 'b', 'rejected source identified')
        assertEqual(links, failure === 'link loss' ? 2 : 0, 'no links on rejected source')
        assertEqual(backend.programs.size, 0, 'no partial installation')
        graph.programs.set('b', VALID_SPEC_B)
        await pipeline.compilePrograms(graph)
        assertEqual(backend.programs.size, 2, 'new handles usable')
        backend.destroy()
        if (failure === 'link loss') await new Promise(resolve => setTimeout(resolve, 120))
        assertAllReleased(live, doubleDeletes, failure)
    })
}

async function checkLinkRetirement(reuse) {
    const { gl, live, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    let polled = 0
    let complete = false
    let linking
    let losses = 0
    const completion = 0x91b1
    const context = new Proxy(gl, {
        get(target, prop) {
            if (prop === 'getExtension') return name => name === 'WEBGL_lose_context'
                ? { loseContext: () => { losses++ } }
                : target.getExtension(name)
            if (prop === 'getProgramParameter') return (program, name) => {
                if (name === completion) { polled++; linking = program; return complete }
                return target.getProgramParameter(program, name)
            }
            return target[prop]
        }
    })
    const backend = new WebGL2Backend(context, null)
    const accepted = await backend.compileProgram('a', VALID_SPEC)
    const cached = await backend.buildProgram('b', VALID_SPEC_B)
    backend.recycleProgram(cached)
    backend._parallelCompile = { COMPLETION_STATUS_KHR: completion }
    const graph = {
        passes: [{ program: 'a' }, { program: 'b' }],
        programs: new Map([['a', VALID_SPEC_B], ['b', VALID_SPEC_B]])
    }
    const pipeline = new Pipeline(graph, backend)
    const pending = pipeline.compilePrograms(graph).then(() => null, err => err)
    await Promise.resolve()
    assertEqual(backend.programs.get('a'), accepted, 'accepted program still active')
    backend.destroy({ loseContext: reuse !== 'release' })
    const next = reuse ? new WebGL2Backend(context, null) : null
    if (reuse === 'release') next.destroy({ loseContext: true })
    assert(/disposed/.test((await pending)?.message), 'pending link rejected on disposal')
    assertEqual(losses, 0, 'do not lose a context during a driver link')
    assertEqual(polled, 1, 'one immediate poll and no blocking status read')
    assert(live.programs.has(linking), 'no deletion during driver link')
    assertEqual(live.shaders.size, 2, 'both attached shaders retained')
    assertEqual(gl.getAttachedShaders(linking).length, 2, 'pending links keep their shaders attached')
    await new Promise(resolve => setTimeout(resolve, 120))
    assert(live.programs.has(linking), 'still open at first retirement check')
    assertEqual(losses, 0, 'an open link prevents context loss at retirement')
    complete = true
    await new Promise(resolve => setTimeout(resolve, 120))
    assertAllReleased(live, doubleDeletes, 'destroy while linking')
    assertEqual(losses, reuse === 'keep' ? 0 : 1, 'only the current owner can request context loss')
    if (reuse === 'keep') next.destroy()
}

test('destroy cancels an unfinished link and releases a cached sibling exactly once', () => checkLinkRetirement())
test('a later owner defers context loss until earlier links finish', () => checkLinkRetirement('release'))
test('a later owner keeps the context when earlier links finish', () => checkLinkRetirement('keep'))

test('copyTexture deletes temporary readFbo on repeated calls and on blitFramebuffer error', () => {
    const { gl, live, counts, doubleDeletes } = createTrackingGL()
    const backend = new WebGL2Backend(gl, null)

    backend.createTexture('src_tex', { width: 4, height: 4, format: 'rgba8', usage: ['sample'] })
    backend.createTexture('dst_tex', { width: 4, height: 4, format: 'rgba8', usage: ['sample'] })
    assertEqual(live.framebuffers.size, 0, 'neither sample-only texture has an FBO yet')

    backend.copyTexture('src_tex', 'dst_tex')
    assertEqual(live.framebuffers.size, 1, 'only cached dst_tex drawFbo remains live')
    backend.copyTexture('src_tex', 'dst_tex')
    assertEqual(live.framebuffers.size, 1, 'repeated copyTexture must not leak readFbo')
    assertEqual(counts.createFramebuffer, 3, '2 temporary readFbos + 1 cached drawFbo')
    assertEqual(counts.deleteFramebuffer, 2, 'both temporary readFbos deleted')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'copyTexture repeated + destroy')

    const { gl: glErr, live: liveErr, doubleDeletes: ddErr } = createTrackingGL({ failBlitFramebuffer: true })
    const backendErr = new WebGL2Backend(glErr, null)
    backendErr.createTexture('src_tex', { width: 4, height: 4, format: 'rgba8', usage: ['sample'] })
    backendErr.createTexture('dst_tex', { width: 4, height: 4, format: 'rgba8', usage: ['sample'] })
    let threw = false
    try {
        backendErr.copyTexture('src_tex', 'dst_tex')
    } catch (err) {
        threw = err.message === 'mock blitFramebuffer failure'
    }
    assert(threw, 'expected blitFramebuffer error')
    assertEqual(liveErr.framebuffers.size, 1, 'temporary readFbo deleted even when blitFramebuffer throws')
    backendErr.destroy()
    assertAllReleased(liveErr, ddErr, 'copyTexture error + destroy')
})

test('destroy frees mipmap FBOs and remaining fbos regardless of skipTextures', () => {
    const { gl, live, doubleDeletes } = createTrackingGL()
    const backend = new WebGL2Backend(gl, null)

    backend.createTexture('mip_tex', { width: 8, height: 8, format: 'rgba8', usage: ['render', 'sample'], mipmaps: true })
    backend.generateMipmaps(['mip_tex'])
    assert(backend._mipReadFbo && backend._mipDrawFbo, 'mipmap FBOs allocated')
    // Attach a depth buffer and an orphan MRT FBO to verify skipTextures teardown frees them too
    const orphanMrt = backend.createMRTFBO('mrt_orphan', [backend.textures.get('mip_tex').handle])
    backend.ensureDepthBuffer(orphanMrt, 8, 8)
    assertEqual(live.framebuffers.size, 4, 'render FBO + 2 mip FBOs + MRT FBO live')
    assertEqual(live.renderbuffers.size, 1, 'depth renderbuffer live')

    // Mimic Pipeline.dispose(): destroyTexture for registered textures, then destroy({ skipTextures: true })
    backend.destroyTexture('mip_tex')
    backend.destroy({ skipTextures: true })
    assertEqual(backend._mipReadFbo, null, '_mipReadFbo cleared')
    assertEqual(backend._mipDrawFbo, null, '_mipDrawFbo cleared')
    assertAllReleased(live, doubleDeletes, 'mipmap + orphan FBOs + destroy(skipTextures)')
})

test('readPixels releases temporary resources when the output length is invalid', () => {
    const { gl, live, doubleDeletes } = createTrackingGL()
    const backend = new WebGL2Backend(gl, null)
    backend.textures.set('oversized', { handle: {}, width: Number.MAX_SAFE_INTEGER, height: 1 })
    let error
    try {
        backend.readPixels('oversized')
    } catch (err) {
        error = err
    }
    assert(error instanceof RangeError, 'expected invalid array length')
    backend.textures.delete('oversized')
    assertAllReleased(live, doubleDeletes, 'failed readback allocation')
})

test('readPixels deletes its temporary FBO even when gl.readPixels throws', () => {
    const { gl, live, counts, doubleDeletes } = createTrackingGL({ failReadPixels: true })
    const backend = new WebGL2Backend(gl, null)

    backend.createTexture('read_tex', { width: 4, height: 4, format: 'rgba8', usage: ['sample'] })
    let threw = false
    try {
        backend.readPixels('read_tex')
    } catch (err) {
        threw = err.message === 'mock readPixels failure'
    }
    assert(threw, 'expected mock readPixels failure')
    assertEqual(counts.createFramebuffer, 1, 'temporary FBO created')
    assertEqual(counts.deleteFramebuffer, 1, 'temporary FBO deleted on readPixels throw')
    assertEqual(live.framebuffers.size, 0, 'no leaked FBO after readPixels throw')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'readPixels error + destroy')
})

test('overwriting existing IDs in createTexture, createTexture3D, createCubeTexture, and createFBO leaks zero handles', () => {
    const { gl, live, doubleDeletes } = createTrackingGL()
    const backend = new WebGL2Backend(gl, null)

    const t2dFirst = backend.createTexture('tex_2d', { width: 4, height: 4, format: 'rgba8', usage: ['render', 'sample'] })
    const fboFirst = backend.fbos.get('tex_2d')
    backend.ensureDepthBuffer(fboFirst, 4, 4)
    const t2dSecond = backend.createTexture('tex_2d', { width: 8, height: 8, format: 'rgba8', usage: ['render', 'sample'] })
    assert(!live.textures.has(t2dFirst), 'overwritten 2D texture deleted')
    assert(!live.framebuffers.has(fboFirst), 'overwritten 2D texture FBO deleted')
    assertEqual(live.renderbuffers.size, 0, 'overwritten FBO depth renderbuffer deleted')
    assert(live.textures.has(t2dSecond), 'replacement 2D texture live')

    const fboBeforeDirectOverwrite = backend.fbos.get('tex_2d')
    backend.createFBO('tex_2d', t2dSecond)
    assert(!live.framebuffers.has(fboBeforeDirectOverwrite), 'overwritten FBO deleted by createFBO')

    const t3dFirst = backend.createTexture3D('tex_3d', { width: 4, height: 4, depth: 4, format: 'rgba8' })
    const t3dSecond = backend.createTexture3D('tex_3d', { width: 4, height: 4, depth: 4, format: 'rgba8' })
    assert(!live.textures.has(t3dFirst), 'overwritten 3D texture deleted')
    assert(live.textures.has(t3dSecond), 'replacement 3D texture live')

    const cubeFirst = backend.createCubeTexture('tex_cube', { size: 4, format: 'rgba8', usage: ['render'] }).handle
    const cubeFboFirst = backend.fbos.get('tex_cube')
    const cubeSecond = backend.createCubeTexture('tex_cube', { size: 8, format: 'rgba8', usage: ['render'] }).handle
    assert(!live.textures.has(cubeFirst), 'overwritten cube texture deleted')
    assert(!live.framebuffers.has(cubeFboFirst), 'overwritten cube FBO deleted')
    assert(live.textures.has(cubeSecond), 'replacement cube texture live')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'texture/FBO overwrites + destroy')
})

test('uploadMeshData and uploadDataTexture clean up newly created textures and preserve existing entries on error', async () => {
    let texImageCalls = 0
    let failAt = 0
    let lastBoundTexture = 'unset'
    const { gl, live, doubleDeletes } = createTrackingGL({
        onTexImage2D: () => {
            texImageCalls++
            if (failAt > 0 && texImageCalls === failAt) {
                throw new Error(`mock texImage2D failure #${texImageCalls}`)
            }
        },
        onBindTexture: (_target, handle) => {
            lastBoundTexture = handle
        }
    })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const data2x2 = new Float32Array(16)
    const data4x4 = new Float32Array(64)

    // Initial uploadMeshData failing on the 2nd texture (normals) must roll back positions too.
    texImageCalls = 0
    failAt = 2
    let threw = false
    try {
        backend.uploadMeshData('m0', data2x2, data2x2, data2x2, 2, 2, 3)
    } catch (err) {
        threw = /mock texImage2D failure #2/.test(err.message)
    }
    assert(threw, 'uploadMeshData must propagate texImage2D failure')
    assert(!backend.textures.has('global_m0_positions'), 'positions entry must not remain after partial uploadMeshData failure')
    assert(!backend.textures.has('global_m0_normals'), 'normals entry must not exist after failure')
    assert(!backend.textures.has('global_m0_uvs'), 'uvs entry must not exist after failure')
    assertEqual(lastBoundTexture, null, 'TEXTURE_2D must be unbound after uploadMeshData failure')

    // Succeed initial uploadMeshData at 2x2, then fail resize to 4x4 on the 3rd texture (uvs).
    failAt = 0
    backend.uploadMeshData('m0', data2x2, data2x2, data2x2, 2, 2, 3)
    const origPos = backend.textures.get('global_m0_positions').handle
    const origNorm = backend.textures.get('global_m0_normals').handle
    const origUv = backend.textures.get('global_m0_uvs').handle
    const liveBeforeResize = live.textures.size

    texImageCalls = 0
    failAt = 3
    threw = false
    try {
        backend.uploadMeshData('m0', data4x4, data4x4, data4x4, 4, 4, 6)
    } catch (err) {
        threw = /mock texImage2D failure #3/.test(err.message)
    }
    assert(threw, 'resize uploadMeshData must propagate texImage2D failure')
    assertEqual(live.textures.size, liveBeforeResize, 'failed resize uploadMeshData must not leak staged textures')
    assertEqual(backend.textures.get('global_m0_positions').handle, origPos, 'existing positions texture must stay intact')
    assertEqual(backend.textures.get('global_m0_normals').handle, origNorm, 'existing normals texture must stay intact')
    assertEqual(backend.textures.get('global_m0_uvs').handle, origUv, 'existing uvs texture must stay intact')
    assert(live.textures.has(origPos) && live.textures.has(origNorm) && live.textures.has(origUv), 'existing handles must remain live')
    assertEqual(lastBoundTexture, null, 'TEXTURE_2D must be unbound after resize failure')

    // uploadDataTexture initial failure and resize failure must delete staged handle and keep existing live.
    texImageCalls = 0
    failAt = 1
    threw = false
    try {
        backend.uploadDataTexture('d0', data2x2, 2, 2)
    } catch (err) {
        threw = /mock texImage2D failure #1/.test(err.message)
    }
    assert(threw, 'initial uploadDataTexture must propagate failure')
    assert(!backend.textures.has('d0'), 'failed initial uploadDataTexture must not register entry')
    assertEqual(live.textures.size, liveBeforeResize, 'failed initial uploadDataTexture must not leak handle')
    assertEqual(lastBoundTexture, null, 'TEXTURE_2D must be unbound after initial uploadDataTexture failure')

    failAt = 0
    backend.uploadDataTexture('d0', data2x2, 2, 2)
    const origDataTex = backend.textures.get('d0').handle
    const liveWithData = live.textures.size

    texImageCalls = 0
    failAt = 1
    threw = false
    try {
        backend.uploadDataTexture('d0', data4x4, 4, 4)
    } catch (err) {
        threw = /mock texImage2D failure #1/.test(err.message)
    }
    assert(threw, 'resize uploadDataTexture must propagate failure')
    assertEqual(live.textures.size, liveWithData, 'failed resize uploadDataTexture must not leak replacement handle')
    assertEqual(backend.textures.get('d0').handle, origDataTex, 'existing data texture must remain registered')
    assert(live.textures.has(origDataTex), 'existing data texture handle must remain live')
    assertEqual(lastBoundTexture, null, 'TEXTURE_2D must be unbound after resize uploadDataTexture failure')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'uploadMeshData + uploadDataTexture error cleanup + destroy')
})

test('updateTextureFromSource and _uploadDisplayP3 clean up staged resources and preserve existing entries on error', async () => {
    class FakeCanvas { constructor(w, h) { this.width = w; this.height = h } }
    const origCanvas = globalThis.HTMLCanvasElement
    const origVideo = globalThis.HTMLVideoElement
    const origImage = globalThis.HTMLImageElement
    const origBitmap = globalThis.ImageBitmap
    globalThis.HTMLCanvasElement = FakeCanvas
    globalThis.HTMLVideoElement = class FakeVideo {}
    globalThis.HTMLImageElement = class FakeImage {}
    globalThis.ImageBitmap = class FakeBitmap {}

    try {
        let texImageCalls = 0
        let failTexImageAt = 0
        let failDraw = false
        let lastTexture = 'unset'
        let lastFbo = 'unset'
        const { gl, live, doubleDeletes } = createTrackingGL({
            onTexImage2D: () => {
                texImageCalls++
                if (failTexImageAt > 0 && texImageCalls === failTexImageAt) {
                    throw new Error(`mock texImage2D failure #${texImageCalls}`)
                }
            },
            onBindTexture: (_t, h) => { lastTexture = h },
            onBindFramebuffer: (_t, f) => { lastFbo = f },
            onDrawArrays: () => {
                if (failDraw) throw new Error('mock drawArrays failure')
            }
        })
        gl.unpackColorSpace = 'srgb'
        const backend = new WebGL2Backend(gl, null)
        await backend.init()
        backend._mediaDisplayP3Program = { handle: gl.createProgram(), uniforms: { texture: 0 } }

        // updateTextureFromSource: initial failure must delete staged handle and not register entry.
        const liveBaseline = live.textures.size
        texImageCalls = 0
        failTexImageAt = 1
        let threw = false
        try {
            backend.updateTextureFromSource('cam0', new FakeCanvas(2, 2))
        } catch (err) {
            threw = /mock texImage2D failure #1/.test(err.message)
        }
        assert(threw, 'initial updateTextureFromSource must propagate texImage2D failure')
        assert(!backend.textures.has('cam0'), 'failed initial updateTextureFromSource must not register entry')
        assertEqual(live.textures.size, liveBaseline, 'failed initial updateTextureFromSource must not leak texture')
        assertEqual(lastTexture, null, 'TEXTURE_2D must be unbound after initial failure')

        // Succeed at 2x2, then fail resize to 4x4: old handle stays live and registered.
        failTexImageAt = 0
        backend.updateTextureFromSource('cam0', new FakeCanvas(2, 2))
        const origHandle = backend.textures.get('cam0').handle
        const liveWithCam = live.textures.size

        texImageCalls = 0
        failTexImageAt = 1
        threw = false
        try {
            backend.updateTextureFromSource('cam0', new FakeCanvas(4, 4))
        } catch (err) {
            threw = /mock texImage2D failure #1/.test(err.message)
        }
        assert(threw, 'resize updateTextureFromSource must propagate failure')
        assertEqual(live.textures.size, liveWithCam, 'failed resize must not leak replacement texture')
        assertEqual(backend.textures.get('cam0').handle, origHandle, 'existing texture must remain registered on resize failure')
        assert(live.textures.has(origHandle), 'existing texture handle must remain live')
        assertEqual(lastTexture, null, 'TEXTURE_2D must be unbound after resize failure')

        // _uploadDisplayP3: failure on staging texture allocation leaks no texture or FBO, and preserves existing entry.
        const fbosBeforeP3 = live.framebuffers.size
        texImageCalls = 0
        failTexImageAt = 2
        threw = false
        try {
            backend._uploadDisplayP3('cam0', new FakeCanvas(4, 4), 4, 4, true, null)
        } catch (err) {
            threw = /mock texImage2D failure #2/.test(err.message)
        }
        assert(threw, '_uploadDisplayP3 must propagate staging texImage2D failure')
        assertEqual(live.textures.size, liveWithCam, 'failed _uploadDisplayP3 staging must not leak textures')
        assertEqual(live.framebuffers.size, fbosBeforeP3, 'failed _uploadDisplayP3 staging must not leak FBO')
        assertEqual(backend.textures.get('cam0').handle, origHandle, 'existing entry must stay intact after _uploadDisplayP3 staging failure')
        assert(live.textures.has(origHandle), 'existing handle must stay live')
        assertEqual(lastTexture, null, 'TEXTURE_2D must be unbound after _uploadDisplayP3 failure')
        assertEqual(lastFbo, null, 'FRAMEBUFFER must be unbound after _uploadDisplayP3 failure')

        // _uploadDisplayP3: failure during conversion draw cleans up both textures and FBO and preserves existing entry.
        failTexImageAt = 0
        failDraw = true
        threw = false
        try {
            backend._uploadDisplayP3('cam0', new FakeCanvas(4, 4), 4, 4, true, null)
        } catch (err) {
            threw = /mock drawArrays failure/.test(err.message)
        }
        assert(threw, '_uploadDisplayP3 must propagate drawArrays failure')
        assertEqual(live.textures.size, liveWithCam, 'failed _uploadDisplayP3 draw must not leak textures')
        assertEqual(live.framebuffers.size, fbosBeforeP3, 'failed _uploadDisplayP3 draw must not leak FBO')
        assertEqual(backend.textures.get('cam0').handle, origHandle, 'existing entry must stay intact after draw failure')
        assertEqual(lastTexture, null, 'TEXTURE_2D must be unbound after draw failure')
        assertEqual(lastFbo, null, 'FRAMEBUFFER must be unbound after draw failure')

        backend.destroy()
        assertAllReleased(live, doubleDeletes, 'updateTextureFromSource + _uploadDisplayP3 error cleanup + destroy')
    } finally {
        globalThis.HTMLCanvasElement = origCanvas
        globalThis.HTMLVideoElement = origVideo
        globalThis.HTMLImageElement = origImage
        globalThis.ImageBitmap = origBitmap
    }
})

test('an incomplete replacement framebuffer preserves the original render target', () => {
    let incomplete = false
    const { gl, live, doubleDeletes } = createTrackingGL({
        onCheckFramebufferStatus: () => incomplete ? 0x8cdd : gl.FRAMEBUFFER_COMPLETE
    })
    const backend = new WebGL2Backend(gl, null)
    const spec = { width: 4, height: 4, format: 'rgba8', usage: ['render'] }
    const texture = backend.createTexture('rt', spec)
    const fbo = backend.fbos.get('rt')
    incomplete = true
    let error
    try {
        backend.createTexture('rt', { ...spec, width: 8 })
    } catch (err) {
        error = err
    }
    assert(/FBO incomplete/.test(error?.message), 'expected incomplete framebuffer error')
    assertEqual(backend.textures.get('rt').handle, texture, 'original texture')
    assertEqual(backend.fbos.get('rt'), fbo, 'original framebuffer')
    assert(live.textures.has(texture) && live.framebuffers.has(fbo), 'original render target is live')
    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'incomplete replacement framebuffer')
})

test('createTexture, createTexture3D, createCubeTexture, createFBO, createMRTFBO, and ensureDepthBuffer clean up and preserve state on error', async () => {
    let failTex2D = false
    let failTex3D = false
    let failFboAttach = false
    let failDrawBuffers = false
    let failRbStorage = false
    let failFboRbAttach = false
    let boundTex = null
    let boundFbo = null
    let boundRb = null

    const { gl, live, doubleDeletes } = createTrackingGL({
        onTexImage2D: () => { if (failTex2D) throw new Error('mock texImage2D error') },
        onTexImage3D: () => { if (failTex3D) throw new Error('mock texImage3D error') },
        onFramebufferTexture2D: () => { if (failFboAttach) throw new Error('mock framebufferTexture2D error') },
        onDrawBuffers: () => { if (failDrawBuffers) throw new Error('mock drawBuffers error') },
        onRenderbufferStorage: () => { if (failRbStorage) throw new Error('mock renderbufferStorage error') },
        onFramebufferRenderbuffer: () => { if (failFboRbAttach) throw new Error('mock framebufferRenderbuffer error') },
        onBindTexture: (_t, h) => { boundTex = h },
        onBindFramebuffer: (_t, f) => { boundFbo = f },
        onBindRenderbuffer: (_t, r) => { boundRb = r },
        getFramebufferBinding: () => boundFbo
    })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const baselineTex = live.textures.size
    const baselineFbo = live.framebuffers.size
    const baselineRb = live.renderbuffers.size

    // 1. createTexture failure during texImage2D deletes staged texture and unbinds TEXTURE_2D.
    failTex2D = true
    let threw = false
    try {
        backend.createTexture('t2d', { width: 4, height: 4, format: 'rgba8', usage: ['render'] })
    } catch (err) {
        threw = /mock texImage2D error/.test(err.message)
    }
    assert(threw, 'createTexture must propagate texImage2D failure')
    assertEqual(live.textures.size, baselineTex, 'failed createTexture must not leak texture')
    assert(!backend.textures.has('t2d'), 'failed createTexture must not register entry')
    assertEqual(boundTex, null, 'TEXTURE_2D must be unbound after createTexture failure')

    // 2. Replacing an existing render target when FBO attach throws preserves prior texture & FBO and leaks neither new handle.
    failTex2D = false
    const origTex = backend.createTexture('t2d', { width: 4, height: 4, format: 'rgba8', usage: ['render'] })
    const origFbo = backend.fbos.get('t2d')
    failFboAttach = true
    threw = false
    try {
        backend.createTexture('t2d', { width: 8, height: 8, format: 'rgba8', usage: ['render'] })
    } catch (err) {
        threw = /mock framebufferTexture2D error/.test(err.message)
    }
    assert(threw, 'replacement createTexture must propagate FBO attachment failure')
    assertEqual(live.textures.size, baselineTex + 1, 'failed replacement createTexture must delete staged texture')
    assertEqual(live.framebuffers.size, baselineFbo + 1, 'failed replacement createTexture must delete staged FBO')
    assertEqual(backend.textures.get('t2d').handle, origTex, 'prior texture must remain registered on replacement failure')
    assertEqual(backend.fbos.get('t2d'), origFbo, 'prior FBO must remain registered on replacement failure')
    assert(live.textures.has(origTex) && live.framebuffers.has(origFbo), 'prior texture and FBO must remain live')
    assertEqual(boundFbo, null, 'FRAMEBUFFER must be unbound after failed FBO attach')

    // 3. Direct createFBO failure leaks no FBO and keeps previous FBO intact.
    threw = false
    try {
        backend.createFBO('t2d', origTex)
    } catch (err) {
        threw = /mock framebufferTexture2D error/.test(err.message)
    }
    assert(threw, 'createFBO must propagate attachment failure')
    assertEqual(live.framebuffers.size, baselineFbo + 1, 'failed createFBO must delete staged FBO')
    assertEqual(backend.fbos.get('t2d'), origFbo, 'prior FBO must remain intact after failed createFBO')
    assertEqual(boundFbo, null, 'FRAMEBUFFER must be unbound after failed createFBO')
    failFboAttach = false

    // 4. createTexture3D failure deletes staged 3D texture and unbinds TEXTURE_3D.
    failTex3D = true
    threw = false
    try {
        backend.createTexture3D('vol0', { width: 4, height: 4, depth: 4, format: 'rgba8' })
    } catch (err) {
        threw = /mock texImage3D error/.test(err.message)
    }
    assert(threw, 'createTexture3D must propagate texImage3D failure')
    assertEqual(live.textures.size, baselineTex + 1, 'failed createTexture3D must not leak texture')
    assert(!backend.textures.has('vol0'), 'failed createTexture3D must not register entry')
    assertEqual(boundTex, null, 'TEXTURE_3D must be unbound after createTexture3D failure')
    failTex3D = false

    // 5. createCubeTexture failure on FBO attachment cleans up both cube texture and FBO and preserves any existing cube.
    const origCube = backend.createCubeTexture('cube0', { size: 4, usage: ['render'] })
    const origCubeFbo = backend.fbos.get('cube0')
    failFboAttach = true
    threw = false
    try {
        backend.createCubeTexture('cube0', { size: 8, usage: ['render'] })
    } catch (err) {
        threw = /mock framebufferTexture2D error/.test(err.message)
    }
    assert(threw, 'createCubeTexture must propagate FBO attachment failure')
    assertEqual(live.textures.size, baselineTex + 2, 'failed createCubeTexture must delete staged cube texture')
    assertEqual(live.framebuffers.size, baselineFbo + 2, 'failed createCubeTexture must delete staged cube FBO')
    assertEqual(backend.textures.get('cube0').handle, origCube.handle, 'prior cube texture must remain registered')
    assertEqual(backend.fbos.get('cube0'), origCubeFbo, 'prior cube FBO must remain registered')
    assertEqual(boundFbo, null, 'FRAMEBUFFER must be unbound after createCubeTexture failure')
    failFboAttach = false

    // 6. createMRTFBO failure deletes staged MRT FBO and unbinds FRAMEBUFFER.
    failDrawBuffers = true
    threw = false
    try {
        backend.createMRTFBO('mrt0', [origTex, origCube.handle])
    } catch (err) {
        threw = /mock drawBuffers error/.test(err.message)
    }
    assert(threw, 'createMRTFBO must propagate drawBuffers failure')
    assertEqual(live.framebuffers.size, baselineFbo + 2, 'failed createMRTFBO must delete staged FBO')
    assert(!backend.fbos.has('mrt0'), 'failed createMRTFBO must not register entry')
    assertEqual(boundFbo, null, 'FRAMEBUFFER must be unbound after createMRTFBO failure')
    failDrawBuffers = false

    // 7. ensureDepthBuffer failures delete staged renderbuffer, unbind RENDERBUFFER, and restore caller FRAMEBUFFER.
    boundFbo = origCubeFbo
    failRbStorage = true
    threw = false
    try {
        backend.ensureDepthBuffer(origFbo, 4, 4)
    } catch (err) {
        threw = /mock renderbufferStorage error/.test(err.message)
    }
    assert(threw, 'ensureDepthBuffer must propagate renderbufferStorage failure')
    assertEqual(live.renderbuffers.size, baselineRb, 'failed ensureDepthBuffer must delete renderbuffer')
    assert(!backend.depthBuffers.has(origFbo), 'failed ensureDepthBuffer must not register depth entry')
    assertEqual(boundRb, null, 'RENDERBUFFER must be unbound after renderbufferStorage failure')
    assertEqual(boundFbo, origCubeFbo, 'previous FRAMEBUFFER binding must be restored after renderbufferStorage failure')
    failRbStorage = false

    failFboRbAttach = true
    threw = false
    try {
        backend.ensureDepthBuffer(origFbo, 4, 4)
    } catch (err) {
        threw = /mock framebufferRenderbuffer error/.test(err.message)
    }
    assert(threw, 'ensureDepthBuffer must propagate framebufferRenderbuffer failure')
    assertEqual(live.renderbuffers.size, baselineRb, 'failed depth attach must delete renderbuffer')
    assert(!backend.depthBuffers.has(origFbo), 'failed depth attach must not register depth entry')
    assertEqual(boundRb, null, 'RENDERBUFFER must be unbound after depth attach failure')
    assertEqual(boundFbo, origCubeFbo, 'previous FRAMEBUFFER binding must be restored after depth attach failure')
    failFboRbAttach = false

    // Succeed initial ensureDepthBuffer, then fail resize: RENDERBUFFER unbound and dimensions preserved.
    backend.ensureDepthBuffer(origFbo, 4, 4)
    failRbStorage = true
    threw = false
    try {
        backend.ensureDepthBuffer(origFbo, 8, 8)
    } catch (err) {
        threw = /mock renderbufferStorage error/.test(err.message)
    }
    assert(threw, 'ensureDepthBuffer resize must propagate renderbufferStorage failure')
    assertEqual(boundRb, null, 'RENDERBUFFER must be unbound after resize failure')
    assertEqual(backend.depthBuffers.get(origFbo).width, 4, 'depth buffer width must not update on failed resize')
    assertEqual(backend.depthBuffers.get(origFbo).height, 4, 'depth buffer height must not update on failed resize')
    failRbStorage = false
    boundFbo = null

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'texture/FBO/depth creation error cleanup + destroy')
})

test('createTexture, createCubeTexture, createFBO, createMRTFBO, createTexture3D, and ensureDepthBuffer reject null GL allocations without replacing existing entries', async () => {
    let returnNullTexture = false
    let returnNullFbo = false
    let returnNullRb = false
    const { gl, live, doubleDeletes } = createTrackingGL({
        onCreateTexture: () => (returnNullTexture ? null : undefined),
        onCreateFramebuffer: () => (returnNullFbo ? null : undefined),
        onCreateRenderbuffer: () => (returnNullRb ? null : undefined)
    })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const origTex = backend.createTexture('rt0', { width: 4, height: 4, format: 'rgba8', usage: ['render'] })
    const origFbo = backend.fbos.get('rt0')
    const origCube = backend.createCubeTexture('cube0', { size: 4, usage: ['render'] })
    const origCubeFbo = backend.fbos.get('cube0')
    const origVol = backend.createTexture3D('vol0', { width: 4, height: 4, depth: 4, format: 'rgba8' })
    const liveTexCount = live.textures.size
    const liveFboCount = live.framebuffers.size
    const liveRbCount = live.renderbuffers.size

    // 1. Replacing a render texture when createFramebuffer() returns null must throw, delete staged texture, and keep prior texture + FBO live.
    returnNullFbo = true
    let threw = false
    try {
        backend.createTexture('rt0', { width: 8, height: 8, format: 'rgba8', usage: ['render'] })
    } catch (err) {
        threw = /Failed to create framebuffer for texture rt0/.test(err.message)
    }
    assert(threw, 'createTexture must throw when createFramebuffer returns null')
    assertEqual(live.textures.size, liveTexCount, 'staged texture must be deleted when createFramebuffer returns null')
    assertEqual(live.framebuffers.size, liveFboCount, 'live FBO count must stay unchanged when createFramebuffer returns null')
    assertEqual(backend.textures.get('rt0').handle, origTex, 'prior render texture must stay registered')
    assertEqual(backend.fbos.get('rt0'), origFbo, 'prior render FBO must stay registered')
    assert(live.textures.has(origTex) && live.framebuffers.has(origFbo), 'prior render texture and FBO must stay live')

    // 2. Replacing a render cube when createFramebuffer() returns null must throw, delete staged cube texture, and keep prior cube + FBO live.
    threw = false
    try {
        backend.createCubeTexture('cube0', { size: 8, usage: ['render'] })
    } catch (err) {
        threw = /Failed to create framebuffer for cube texture cube0/.test(err.message)
    }
    assert(threw, 'createCubeTexture must throw when createFramebuffer returns null')
    assertEqual(live.textures.size, liveTexCount, 'staged cube texture must be deleted when createFramebuffer returns null')
    assertEqual(backend.textures.get('cube0').handle, origCube.handle, 'prior cube texture must stay registered')
    assertEqual(backend.fbos.get('cube0'), origCubeFbo, 'prior cube FBO must stay registered')
    assert(live.textures.has(origCube.handle) && live.framebuffers.has(origCubeFbo), 'prior cube texture and FBO must stay live')

    // 3. Direct createFBO and createMRTFBO must reject null createFramebuffer() without overwriting or caching null.
    threw = false
    try {
        backend.createFBO('rt0', origTex)
    } catch (err) {
        threw = /Failed to create framebuffer for texture rt0/.test(err.message)
    }
    assert(threw, 'createFBO must throw when createFramebuffer returns null')
    assertEqual(backend.fbos.get('rt0'), origFbo, 'prior FBO must remain intact after null createFBO')

    threw = false
    try {
        backend.createMRTFBO('mrt_null', [origTex])
    } catch (err) {
        threw = /Failed to create MRT framebuffer for mrt_null/.test(err.message)
    }
    assert(threw, 'createMRTFBO must throw when createFramebuffer returns null')
    assert(!backend.fbos.has('mrt_null'), 'createMRTFBO must not cache null FBO')
    returnNullFbo = false

    // 4. Null createTexture() must reject without clobbering existing 2D, 3D, or cube entries.
    returnNullTexture = true
    for (const [label, fn, pattern] of [
        ['createTexture', () => backend.createTexture('rt0', { width: 8, height: 8, format: 'rgba8', usage: ['render'] }), /Failed to create texture rt0/],
        ['createTexture3D', () => backend.createTexture3D('vol0', { width: 8, height: 8, depth: 8, format: 'rgba8' }), /Failed to create 3D texture vol0/],
        ['createCubeTexture', () => backend.createCubeTexture('cube0', { size: 8, usage: ['render'] }), /Failed to create cube texture cube0/]
    ]) {
        threw = false
        try {
            fn()
        } catch (err) {
            threw = pattern.test(err.message)
        }
        assert(threw, `${label} must throw when createTexture returns null`)
    }
    assertEqual(backend.textures.get('rt0').handle, origTex, 'prior 2D texture must remain intact after null createTexture')
    assertEqual(backend.textures.get('vol0').handle, origVol, 'prior 3D texture must remain intact after null createTexture')
    assertEqual(backend.textures.get('cube0').handle, origCube.handle, 'prior cube texture must remain intact after null createTexture')
    returnNullTexture = false

    // 5. Null createRenderbuffer() in ensureDepthBuffer must throw without caching a null depth entry.
    returnNullRb = true
    threw = false
    try {
        backend.ensureDepthBuffer(origFbo, 4, 4)
    } catch (err) {
        threw = /Failed to create depth renderbuffer/.test(err.message)
    }
    assert(threw, 'ensureDepthBuffer must throw when createRenderbuffer returns null')
    assert(!backend.depthBuffers.has(origFbo), 'ensureDepthBuffer must not cache null renderbuffer')
    assertEqual(live.renderbuffers.size, liveRbCount, 'live renderbuffer count must remain unchanged')
    returnNullRb = false

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'null GL handle rejection + destroy')
})

test('clearTexture, copyTexture, and generateMipmaps clean up partial FBOs and unbind on error', async () => {
    let failAttach = false
    let failAttachAt = 0
    let attachCalls = 0
    let failClear = false
    let failCreateFboAt = 0
    let nullCreateFboAt = 0
    let createFboCalls = 0
    let failBlit = false
    let boundFbo = null
    let boundRead = null
    let boundDraw = null

    const { gl, live, doubleDeletes } = createTrackingGL({
        onCreateFramebuffer: () => {
            createFboCalls++
            if (failCreateFboAt > 0 && createFboCalls === failCreateFboAt) {
                throw new Error(`mock createFramebuffer failure #${createFboCalls}`)
            }
            if (nullCreateFboAt > 0 && createFboCalls === nullCreateFboAt) {
                return null
            }
        },
        onFramebufferTexture2D: () => {
            attachCalls++
            if (failAttach || (failAttachAt > 0 && attachCalls === failAttachAt)) {
                throw new Error(`mock framebufferTexture2D failure #${attachCalls}`)
            }
        },
        onClear: () => {
            if (failClear) throw new Error('mock clear failure')
        },
        onBindFramebuffer: (target, fbo) => {
            if (target === gl.FRAMEBUFFER) boundFbo = fbo
            if (target === gl.READ_FRAMEBUFFER) boundRead = fbo
            if (target === gl.DRAW_FRAMEBUFFER) boundDraw = fbo
        }
    })
    const origBlit = gl.blitFramebuffer
    const wrappedGl = new Proxy(gl, {
        get(target, prop) {
            if (prop === 'blitFramebuffer') {
                return (...args) => {
                    if (failBlit) throw new Error('mock blitFramebuffer failure')
                    return origBlit(...args)
                }
            }
            return target[prop]
        }
    })

    const backend = new WebGL2Backend(wrappedGl, null)
    await backend.init()
    backend.createTexture('src', { width: 4, height: 4, format: 'rgba8' })
    backend.createTexture('dst', { width: 4, height: 4, format: 'rgba8' })
    backend.createTexture('mip', { width: 4, height: 4, format: 'rgba8', mipmaps: true })
    const baselineFbos = live.framebuffers.size

    // 1. clearTexture attachment failure deletes uncached FBO and unbinds FRAMEBUFFER.
    failAttach = true
    let threw = false
    try {
        backend.clearTexture('src')
    } catch (err) {
        threw = /mock framebufferTexture2D failure/.test(err.message)
    }
    assert(threw, 'clearTexture must propagate attachment failure')
    assertEqual(live.framebuffers.size, baselineFbos, 'clearTexture must delete uncached FBO on attach failure')
    assert(!backend.fbos.has('src'), 'clearTexture must not cache failed FBO')
    assertEqual(boundFbo, null, 'FRAMEBUFFER must be unbound after clearTexture attach failure')
    failAttach = false

    // clearTexture clear() failure unbinds FRAMEBUFFER while keeping the valid cached FBO.
    failClear = true
    threw = false
    try {
        backend.clearTexture('src')
    } catch (err) {
        threw = /mock clear failure/.test(err.message)
    }
    assert(threw, 'clearTexture must propagate clear failure')
    assert(backend.fbos.has('src'), 'valid FBO cached before clear error')
    assertEqual(boundFbo, null, 'FRAMEBUFFER must be unbound after clearTexture clear failure')
    failClear = false
    // Remove src FBO so copyTexture exercises both temporaryReadFbo and uncachedDrawFbo.
    gl.deleteFramebuffer(backend.fbos.get('src'))
    backend.fbos.delete('src')
    assertEqual(live.framebuffers.size, baselineFbos, 'baseline FBO count restored')

    // 2. copyTexture drawFbo attach failure deletes BOTH temporary readFbo and uncached drawFbo and unbinds.
    attachCalls = 0
    failAttachAt = 2
    threw = false
    try {
        backend.copyTexture('src', 'dst')
    } catch (err) {
        threw = /mock framebufferTexture2D failure #2/.test(err.message)
    }
    assert(threw, 'copyTexture must propagate drawFbo attachment failure')
    assertEqual(live.framebuffers.size, baselineFbos, 'copyTexture must delete both readFbo and uncached drawFbo on attach failure')
    assert(!backend.fbos.has('dst'), 'copyTexture must not cache failed drawFbo')
    assertEqual(boundRead, null, 'READ_FRAMEBUFFER must be unbound after copyTexture attach failure')
    assertEqual(boundDraw, null, 'DRAW_FRAMEBUFFER must be unbound after copyTexture attach failure')
    failAttachAt = 0

    // 3. generateMipmaps failure on _mipDrawFbo creation deletes _mipReadFbo and leaves neither cached.
    createFboCalls = 0
    failCreateFboAt = 2
    threw = false
    try {
        backend.generateMipmaps(['mip'])
    } catch (err) {
        threw = /mock createFramebuffer failure #2/.test(err.message)
    }
    assert(threw, 'generateMipmaps must propagate _mipDrawFbo creation failure')
    assertEqual(live.framebuffers.size, baselineFbos, 'generateMipmaps must delete _mipReadFbo when _mipDrawFbo fails')
    assert(!backend._mipReadFbo && !backend._mipDrawFbo, 'neither mip FBO may be cached after partial init failure')
    failCreateFboAt = 0

    // 3b. generateMipmaps treats null _mipDrawFbo allocation as failure, deletes staged read FBO, and leaves both unset.
    createFboCalls = 0
    nullCreateFboAt = 2
    threw = false
    try {
        backend.generateMipmaps(['mip'])
    } catch (err) {
        threw = /Failed to create mipmap draw framebuffer/.test(err.message)
    }
    assert(threw, 'generateMipmaps must throw when _mipDrawFbo allocation returns null')
    assertEqual(live.framebuffers.size, baselineFbos, 'generateMipmaps must delete staged read FBO when draw FBO returns null')
    assert(!backend._mipReadFbo && !backend._mipDrawFbo, 'both _mipReadFbo and _mipDrawFbo must remain unset after null draw FBO')

    // 3c. clearTexture and copyTexture reject null createFramebuffer() without leaking or caching null.
    createFboCalls = 0
    nullCreateFboAt = 1
    threw = false
    try {
        backend.clearTexture('src')
    } catch (err) {
        threw = /Failed to create framebuffer for clearTexture\(src\)/.test(err.message)
    }
    assert(threw, 'clearTexture must throw when createFramebuffer returns null')
    assert(!backend.fbos.has('src'), 'clearTexture must not cache null FBO')
    assertEqual(live.framebuffers.size, baselineFbos, 'clearTexture null FBO must leave live FBO count unchanged')
    assertEqual(boundFbo, null, 'FRAMEBUFFER must stay unbound after clearTexture null FBO')

    createFboCalls = 0
    nullCreateFboAt = 2
    threw = false
    try {
        backend.copyTexture('src', 'dst')
    } catch (err) {
        threw = /Failed to create draw framebuffer for copyTexture\(src, dst\)/.test(err.message)
    }
    assert(threw, 'copyTexture must throw when drawFbo allocation returns null')
    assert(!backend.fbos.has('dst'), 'copyTexture must not cache null drawFbo')
    assertEqual(live.framebuffers.size, baselineFbos, 'copyTexture must delete temporary readFbo when drawFbo returns null')
    assertEqual(boundRead, null, 'READ_FRAMEBUFFER must be unbound after copyTexture null drawFbo')
    assertEqual(boundDraw, null, 'DRAW_FRAMEBUFFER must be unbound after copyTexture null drawFbo')
    nullCreateFboAt = 0

    // 4. generateMipmaps blitFramebuffer failure unbinds READ_FRAMEBUFFER and DRAW_FRAMEBUFFER.
    failBlit = true
    threw = false
    try {
        backend.generateMipmaps(['mip'])
    } catch (err) {
        threw = /mock blitFramebuffer failure/.test(err.message)
    }
    assert(threw, 'generateMipmaps must propagate blitFramebuffer failure')
    assertEqual(boundRead, null, 'READ_FRAMEBUFFER must be unbound after generateMipmaps blit failure')
    assertEqual(boundDraw, null, 'DRAW_FRAMEBUFFER must be unbound after generateMipmaps blit failure')
    failBlit = false

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'clearTexture + copyTexture + generateMipmaps error cleanup + destroy')
})

test('init, probeColorBytesPerSample, createDefaultTexture, createFullscreenVAO, _linkPresentProgram, compileShader, and extractUniformBlocks clean up and reject null handles on error', async () => {
    const wrapGL = (gl, overrides) => new Proxy(gl, {
        get(target, prop) {
            if (Object.prototype.hasOwnProperty.call(overrides, prop)) {
                return overrides[prop]
            }
            return target[prop]
        }
    })

    // 1. probeColorBytesPerSample: error mid-loop deletes FBO + all created textures and unbinds FRAMEBUFFER & TEXTURE_2D; null FBO/texture rejected.
    {
        let texCalls = 0
        let boundFbo = 'unset'
        let boundTex = 'unset'
        const { gl, live, doubleDeletes } = createTrackingGL({
            onTexImage2D: () => {
                texCalls++
                if (texCalls === 2) throw new Error('mock probe texImage2D failure')
            },
            onBindFramebuffer: (_t, f) => { boundFbo = f },
            onBindTexture: (_t, t) => { boundTex = t }
        })
        const backend = new WebGL2Backend(gl, null)
        let threw = false
        try {
            backend.probeColorBytesPerSample()
        } catch (err) {
            threw = /mock probe texImage2D failure/.test(err.message)
        }
        assert(threw, 'probeColorBytesPerSample must propagate texImage2D failure')
        assertEqual(boundFbo, null, 'probeColorBytesPerSample must unbind FRAMEBUFFER on error')
        assertEqual(boundTex, null, 'probeColorBytesPerSample must unbind TEXTURE_2D on error')
        assertAllReleased(live, doubleDeletes, 'probeColorBytesPerSample mid-loop failure')

        const nullFboBackend = new WebGL2Backend(wrapGL(gl, { createFramebuffer: () => null }), null)
        threw = false
        try {
            nullFboBackend.probeColorBytesPerSample()
        } catch (err) {
            threw = /Failed to create probe framebuffer/.test(err.message)
        }
        assert(threw, 'probeColorBytesPerSample must reject null FBO')

        let created = 0
        const origCreateTex = gl.createTexture
        const nullTexBackend = new WebGL2Backend(wrapGL(gl, {
            createTexture: () => (++created === 2 ? null : origCreateTex())
        }), null)
        texCalls = 0
        threw = false
        try {
            nullTexBackend.probeColorBytesPerSample()
        } catch (err) {
            threw = /Failed to create probe texture/.test(err.message)
        }
        assert(threw, 'probeColorBytesPerSample must reject null probe texture')
        assertAllReleased(live, doubleDeletes, 'probeColorBytesPerSample null texture failure')
    }

    // 2. createDefaultTexture: deletes texture and unbinds TEXTURE_2D on error, unbinds on success, rejects null.
    {
        let failTex = true
        let boundTex = 'unset'
        const { gl, live, doubleDeletes } = createTrackingGL({
            onTexImage2D: () => { if (failTex) throw new Error('mock default texImage2D failure') },
            onBindTexture: (_t, t) => { boundTex = t }
        })
        const backend = new WebGL2Backend(gl, null)
        let threw = false
        try {
            backend.createDefaultTexture()
        } catch (err) {
            threw = /mock default texImage2D failure/.test(err.message)
        }
        assert(threw, 'createDefaultTexture must propagate texImage2D failure')
        assertEqual(boundTex, null, 'createDefaultTexture must unbind TEXTURE_2D on error')
        assertAllReleased(live, doubleDeletes, 'createDefaultTexture error')

        const nullTexBackend = new WebGL2Backend(wrapGL(gl, { createTexture: () => null }), null)
        threw = false
        try {
            nullTexBackend.createDefaultTexture()
        } catch (err) {
            threw = /Failed to create default texture/.test(err.message)
        }
        assert(threw, 'createDefaultTexture must reject null texture')

        failTex = false
        boundTex = 'unset'
        const tex = backend.createDefaultTexture()
        assertEqual(boundTex, null, 'createDefaultTexture must unbind TEXTURE_2D on success')
        gl.deleteTexture(tex)
        assertAllReleased(live, doubleDeletes, 'createDefaultTexture success cleanup')
    }

    // 3. createFullscreenVAO: deletes VAO & VBO, unbinds both, preserves existing fullscreenVBO on error, rejects null handles.
    {
        let boundVao = 'unset'
        let boundBuf = 'unset'
        let failVAP = false
        let nullBuf = false
        let nullVao = false
        const { gl, live, doubleDeletes } = createTrackingGL()
        const origCreateBuffer = gl.createBuffer
        const origCreateVao = gl.createVertexArray
        const wrapped = wrapGL(gl, {
            createBuffer: () => (nullBuf ? null : origCreateBuffer()),
            createVertexArray: () => (nullVao ? null : origCreateVao()),
            bindVertexArray: (v) => { boundVao = v },
            bindBuffer: (_t, b) => { boundBuf = b },
            vertexAttribPointer: () => { if (failVAP) throw new Error('mock vertexAttribPointer failure') }
        })
        const backend = new WebGL2Backend(wrapped, null)
        const initialVao = backend.createFullscreenVAO()
        const initialVbo = backend.fullscreenVBO
        assertEqual(boundVao, null, 'createFullscreenVAO must unbind VAO on success')
        assertEqual(boundBuf, null, 'createFullscreenVAO must unbind ARRAY_BUFFER on success')

        failVAP = true
        boundVao = 'unset'
        boundBuf = 'unset'
        let threw = false
        try {
            backend.createFullscreenVAO()
        } catch (err) {
            threw = /mock vertexAttribPointer failure/.test(err.message)
        }
        assert(threw, 'createFullscreenVAO must propagate vertexAttribPointer failure')
        assertEqual(boundVao, null, 'createFullscreenVAO must unbind VAO on error')
        assertEqual(boundBuf, null, 'createFullscreenVAO must unbind ARRAY_BUFFER on error')
        assertEqual(backend.fullscreenVBO, initialVbo, 'createFullscreenVAO must preserve existing fullscreenVBO on error')
        assertEqual(live.buffers.size, 1, 'failed createFullscreenVAO must delete staged buffer')
        assertEqual(live.vertexArrays.size, 1, 'failed createFullscreenVAO must delete staged VAO')
        failVAP = false

        nullVao = true
        threw = false
        try {
            backend.createFullscreenVAO()
        } catch (err) {
            threw = /Failed to create fullscreen vertex array/.test(err.message)
        }
        assert(threw, 'createFullscreenVAO must reject null VAO')
        assertEqual(live.buffers.size, 1, 'null VAO must delete staged buffer')
        assertEqual(backend.fullscreenVBO, initialVbo, 'null VAO must preserve existing fullscreenVBO')
        nullVao = false

        nullBuf = true
        threw = false
        try {
            backend.createFullscreenVAO()
        } catch (err) {
            threw = /Failed to create fullscreen vertex buffer/.test(err.message)
        }
        assert(threw, 'createFullscreenVAO must reject null buffer')
        nullBuf = false

        gl.deleteVertexArray(initialVao)
        backend.destroy()
        assertAllReleased(live, doubleDeletes, 'createFullscreenVAO cleanup')
    }

    // 4. _linkPresentProgram: deletes linked program when getUniformLocation throws, rejects null program, and avoids double-deletes on !LINK_STATUS.
    {
        const { gl, live, doubleDeletes } = createTrackingGL()
        let failUniformLoc = true
        const backend = new WebGL2Backend(wrapGL(gl, {
            getUniformLocation: () => {
                if (failUniformLoc) throw new Error('mock getUniformLocation failure')
                return 0
            }
        }), null)
        let threw = false
        try {
            backend.createPresentProgram()
        } catch (err) {
            threw = /mock getUniformLocation failure/.test(err.message)
        }
        assert(threw, '_linkPresentProgram must propagate getUniformLocation failure')
        assertAllReleased(live, doubleDeletes, '_linkPresentProgram getUniformLocation failure')
        failUniformLoc = false

        const nullProgBackend = new WebGL2Backend(wrapGL(gl, { createProgram: () => null }), null)
        threw = false
        try {
            nullProgBackend.createPresentProgram()
        } catch (err) {
            threw = /Failed to create present program/.test(err.message)
        }
        assert(threw, '_linkPresentProgram must reject null program')
        assertAllReleased(live, doubleDeletes, '_linkPresentProgram null program')

        const { gl: glFailLink, live: liveFailLink, doubleDeletes: ddFailLink } = createTrackingGL({ failLink: true })
        const origDeleteProg = glFailLink.deleteProgram
        const failLinkBackend = new WebGL2Backend(wrapGL(glFailLink, {
            deleteProgram: (p) => {
                origDeleteProg(p)
                throw new Error('mock deleteProgram error')
            }
        }), null)
        const res = failLinkBackend.createPresentProgram()
        assertEqual(res, null, '!LINK_STATUS must return null even if deleteProgram throws')
        assertAllReleased(liveFailLink, ddFailLink, '_linkPresentProgram !LINK_STATUS throwing deleteProgram')
    }

    for (const failLink of [true, false]) {
        const { gl, live, doubleDeletes } = createTrackingGL({ failLink })
        const backend = new WebGL2Backend(wrapGL(gl, {
            deleteShader(shader) {
                gl.deleteShader(shader)
                throw new Error('mock shader deletion error')
            }
        }), null)
        const error = await backend.compileProgram('cleanup', VALID_SPEC).catch(err => err)
        if (failLink) assertEqual(error.code, 'ERR_SHADER_LINK', 'cleanup must preserve the link diagnostic')
        else assertEqual(error.message, 'mock shader deletion error', 'cleanup propagates the first failure')
        assertAllReleased(live, doubleDeletes, 'program build with throwing deleteShader')
    }

    // 5. compileShader: deletes shader if shaderSource throws and rejects null shader without double-delete on !COMPILE_STATUS.
    {
        const { gl, live, doubleDeletes } = createTrackingGL()
        const backend = new WebGL2Backend(wrapGL(gl, {
            shaderSource: () => { throw new Error('mock shaderSource failure') }
        }), null)
        let threw = false
        try {
            backend.compileShader(gl.VERTEX_SHADER, '#version 300 es')
        } catch (err) {
            threw = /mock shaderSource failure/.test(err.message)
        }
        assert(threw, 'compileShader must propagate shaderSource failure')
        assertAllReleased(live, doubleDeletes, 'compileShader shaderSource failure')

        const nullShaderBackend = new WebGL2Backend(wrapGL(gl, { createShader: () => null }), null)
        threw = false
        try {
            nullShaderBackend.compileShader(gl.VERTEX_SHADER, '#version 300 es')
        } catch (err) {
            threw = /Failed to create shader/.test(err.message)
        }
        assert(threw, 'compileShader must reject null shader')
        assertAllReleased(live, doubleDeletes, 'compileShader null shader')
    }

    // 6. init(): rolls back all allocated resources when a later step fails or emptyVAO is null, leaving fields null for safe destroy().
    {
        let failDefaultTex = true
        const { gl, live, doubleDeletes } = createTrackingGL({
            onTexImage2D: () => { if (failDefaultTex) throw new Error('mock init default texture failure') }
        })
        const backend = new WebGL2Backend(gl, null)
        let threw = false
        try {
            await backend.init()
        } catch (err) {
            threw = /mock init default texture failure/.test(err.message)
        }
        assert(threw, 'init must propagate createDefaultTexture failure')
        assert(!backend.fullscreenVAO, 'failed init must leave fullscreenVAO unset')
        assert(!backend.fullscreenVBO, 'failed init must leave fullscreenVBO unset')
        assert(!backend.emptyVAO, 'failed init must leave emptyVAO unset')
        assert(!backend.presentProgram, 'failed init must leave presentProgram unset')
        assert(!backend.defaultTexture, 'failed init must leave defaultTexture unset')
        assertAllReleased(live, doubleDeletes, 'init failure rollback')
        backend.destroy()
        assertAllReleased(live, doubleDeletes, 'destroy after failed init')

        failDefaultTex = false
        let vaoCalls = 0
        const origCreateVao = gl.createVertexArray
        const nullEmptyVaoBackend = new WebGL2Backend(wrapGL(gl, {
            createVertexArray: () => (++vaoCalls === 2 ? null : origCreateVao())
        }), null)
        threw = false
        try {
            await nullEmptyVaoBackend.init()
        } catch (err) {
            threw = /Failed to create empty vertex array/.test(err.message)
        }
        assert(threw, 'init must reject null emptyVAO')
        assertAllReleased(live, doubleDeletes, 'init null emptyVAO rollback')
    }

    // 7. extractUniformBlocks: rejects null createBuffer() and frees current + earlier buffers even if cleanup unbind throws.
    {
        const { gl, live, doubleDeletes } = createTrackingGL({
            activeUniformBlocks: 2,
            uniformBlockSizes: [16, 16]
        })
        let bufCalls = 0
        const origCreateBuf = gl.createBuffer
        const nullUboBackend = new WebGL2Backend(wrapGL(gl, {
            createBuffer: () => (++bufCalls === 2 ? null : origCreateBuf())
        }), null)
        let threw = false
        try {
            nullUboBackend.extractUniformBlocks({}, { uniformLayout: { u: { slot: 0, components: 4 } } })
        } catch (err) {
            threw = /Failed to create uniform buffer/.test(err.message)
        }
        assert(threw, 'extractUniformBlocks must reject null UBO buffer')
        assertAllReleased(live, doubleDeletes, 'extractUniformBlocks null buffer rollback')

        const throwingUnbindBackend = new WebGL2Backend(wrapGL(gl, {
            bufferData: () => { throw new Error('mock ubo bufferData failure') },
            bindBuffer: (_target, buf) => {
                if (buf === null) throw new Error('mock unbind failure')
            }
        }), null)
        threw = false
        try {
            throwingUnbindBackend.extractUniformBlocks({}, { uniformLayout: { u: { slot: 0, components: 4 } } })
        } catch (err) {
            threw = /mock ubo bufferData failure/.test(err.message)
        }
        assert(threw, 'extractUniformBlocks must preserve bufferData error when cleanup unbind throws')
        assertAllReleased(live, doubleDeletes, 'extractUniformBlocks throwing unbind cleanup')
    }
})

test('swapGraph reclaims programs, textures and FBOs the new graph drops', async () => {
    const { gl, live, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const texSpec = { width: 8, height: 8, format: 'rgba16f' }
    const graphA = {
        passes: [
            { id: 'a0', program: 'prog_a', inputs: { src: 'global_gA' }, outputs: { color: 'texA' } },
            { id: 'a1', program: 'prog_b', inputs: { src: 'texA' }, outputs: { color: 'o0' } }
        ],
        programs: new Map([['prog_a', VALID_SPEC], ['prog_b', VALID_SPEC]]),
        textures: new Map([['texA', texSpec], ['global_gA', { ...texSpec }]])
    }
    const graphB = {
        passes: [
            { id: 'b0', program: 'prog_c', inputs: { src: 'global_gB' }, outputs: { color: 'texB' } },
            { id: 'b1', program: 'prog_b', inputs: { src: 'texB' }, outputs: { color: 'o0' } }
        ],
        programs: new Map([['prog_c', VALID_SPEC], ['prog_b', VALID_SPEC]]),
        textures: new Map([['texB', texSpec], ['global_gB', { ...texSpec }]])
    }

    const pipeline = new Pipeline(graphA, backend)
    pipeline.width = 8
    pipeline.height = 8
    assert(swapGraph(pipeline, graphA), 'first install must succeed')
    await pipeline.compilePrograms(graphA)
    assert(backend.programs.has('prog_a'), 'precondition: prog_a compiled')
    assert(backend.textures.has('texA'), 'precondition: texA allocated')
    assert(pipeline.surfaces.get('gA'), 'precondition: gA surface allocated')
    backend.clearTexture('texA')
    const fbosBeforeKeys = new Set(backend.fbos.keys())
    assert(backend.fbos.has('texA') && backend.fbos.has('global_gA_read'),
        'precondition: graph framebuffers exist beside the fixed runtime globals')

    // The real compile path runs the new graph's programs before the swap hands over.
    await pipeline.compilePrograms(graphB)
    assert(swapGraph(pipeline, graphB), 'the swap must succeed')

    assert(!backend.programs.has('prog_a'), 'program only graph A rendered with must be released')
    assert(backend.programs.has('prog_b'), 'program both graphs render with must survive')
    assert(backend.programs.has('prog_c'), 'the new graph program must be present')
    assert(!backend.textures.has('texA'), 'dropped graph texture must be destroyed')
    assert(!backend.textures.has('global_gA_read') && !backend.textures.has('global_gA_write'),
        'dropped surface textures must be destroyed')
    assert(!pipeline.surfaces.has('gA'), 'dropped surface entry must be removed')
    assert(backend.textures.has('texB'), 'new graph texture must exist')
    assert(pipeline.surfaces.get('gB'), 'new surface entry must exist')
    assert(!backend.fbos.has('texA') && !backend.fbos.has('global_gA_read'),
        'framebuffers of destroyed textures must be released')
    assert(!backend.fbos.has('global_gA_write'), 'the write half of the dropped surface must lose its framebuffer')
    assert(backend.fbos.has('global_gB_read') && backend.fbos.has('global_gB_write'),
        'the replacement surface must hold both framebuffers')
    for (const id of fbosBeforeKeys) {
        if (id === 'texA' || id === 'global_gA_read' || id === 'global_gA_write') continue
        assert(backend.fbos.has(id), `framebuffer ${id} must survive the swap`)
    }

    const programsSteady = backend.programs.size
    const texturesSteady = backend.textures.size
    const fbosSteady = backend.fbos.size
    for (let i = 0; i < 3; i++) {
        await pipeline.compilePrograms(graphA)
        assert(swapGraph(pipeline, graphA), 'swap back to A must succeed')
        await pipeline.compilePrograms(graphB)
        assert(swapGraph(pipeline, graphB), 'swap back to B must succeed')
    }
    assertEqual(backend.programs.size, programsSteady, 'program count must stay bounded across swaps')
    assertEqual(backend.textures.size, texturesSteady, 'texture count must stay bounded across swaps')
    assertEqual(backend.fbos.size, fbosSteady, 'framebuffer count must stay bounded across swaps')
    assertEqual(doubleDeletes.length, 0, 'no GL double-deletes across swaps')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'swap pruning + destroy')
})

test('a refused swapGraph preserves the accepted graph and its GPU resources', async () => {
    const { gl, live, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const texSpec = { width: 8, height: 8, format: 'rgba16f' }
    const graphA = {
        passes: [
            { id: 'a0', program: 'prog_a', inputs: { src: 'global_gA' }, outputs: { color: 'texA' } },
            { id: 'a1', program: 'prog_b', inputs: { src: 'texA' }, outputs: { color: 'o0' } }
        ],
        programs: new Map([['prog_a', VALID_SPEC], ['prog_b', VALID_SPEC]]),
        textures: new Map([['texA', texSpec], ['global_gA', { ...texSpec }]])
    }
    const graphB = {
        passes: [{ id: 'b0', program: 'prog_c', outputs: { color: 'o0' } }],
        programs: new Map([['prog_c', VALID_SPEC]]),
        textures: new Map()
    }

    const pipeline = new Pipeline(graphA, backend)
    pipeline.width = 8
    pipeline.height = 8
    assert(swapGraph(pipeline, graphA), 'first install must succeed')
    await pipeline.compilePrograms(graphA)
    backend.clearTexture('texA')

    const programsBefore = new Map(backend.programs)
    const textureIdsBefore = Array.from(backend.textures.keys()).sort()
    const surfacesBefore = new Map(pipeline.surfaces)

    // Refuse the swap at its first step, before any resource is touched.
    pipeline.resetSceneVolumeAtlasWarnings = () => {
        throw { code: 'ERR_SWAP_REFUSED' }
    }
    assertEqual(swapGraph(pipeline, graphB), false, 'the swap must refuse')
    assertEqual(pipeline.graph, graphA, 'the accepted graph must stay installed')
    for (const [id, program] of programsBefore) {
        assertEqual(backend.programs.get(id), program, `program ${id} must survive a refused swap`)
    }
    assertEqual(backend.programs.size, programsBefore.size, 'no program may be added or lost')
    assertEqual(Array.from(backend.textures.keys()).sort().join(','), textureIdsBefore.join(','),
        'no texture may be created or destroyed by a refused swap')
    for (const [name, surface] of surfacesBefore) {
        assertEqual(pipeline.surfaces.get(name), surface, `surface ${name} must survive`)
    }
    assertEqual(doubleDeletes.length, 0, 'no GL double-deletes on refusal')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'refused swap + destroy')
})

test('a swap refused mid-rebuild restores the accepted graph and its GPU resources', async () => {
    const { gl, live, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const texSpec = { width: 8, height: 8, format: 'rgba16f' }
    const graphA = {
        passes: [
            { id: 'a0', program: 'prog_a', inputs: { src: 'global_gA' }, outputs: { color: 'texA' } },
            { id: 'a1', program: 'prog_b', inputs: { src: 'texA' }, outputs: { color: 'o0' } }
        ],
        programs: new Map([['prog_a', VALID_SPEC], ['prog_b', VALID_SPEC]]),
        textures: new Map([['texA', texSpec], ['global_gA', { ...texSpec }]])
    }
    // The candidate re-reads the accepted gA surface at a larger size, so a
    // refusal at the last swap step catches the case where createSurfaces()
    // already reshaped an accepted surface before the candidate threw.
    const graphB = {
        passes: [
            { id: 'b0', program: 'prog_c', inputs: { src: 'global_gB' }, outputs: { color: 'texB' } },
            { id: 'b1', program: 'prog_b', inputs: { src: 'texB' }, outputs: { color: 'o0' } },
            { id: 'b2', program: 'prog_a', inputs: { src: 'global_gA' }, outputs: { color: 'o1' } }
        ],
        programs: new Map([['prog_c', VALID_SPEC], ['prog_b', VALID_SPEC], ['prog_a', VALID_SPEC]]),
        textures: new Map([
            ['texB', texSpec],
            ['global_gB', { ...texSpec }],
            ['global_gA', { width: 16, height: 16, format: 'rgba16f' }]
        ])
    }

    const pipeline = new Pipeline(graphA, backend)
    pipeline.width = 8
    pipeline.height = 8
    assert(swapGraph(pipeline, graphA), 'first install must succeed')
    await pipeline.compilePrograms(graphA)
    const acceptedReadWidth = backend.textures.get('global_gA_read').width
    assertEqual(acceptedReadWidth, 8, 'precondition: the accepted surface is 8 wide')

    // Refuse at the last swap step, after createSurfaces() and
    // recreateTextures() already reshaped accepted resources.
    const realPrune = pipeline.pruneUnreferencedPrograms.bind(pipeline)
    let refuse = true
    pipeline.pruneUnreferencedPrograms = (graph) => {
        if (refuse) {
            refuse = false
            throw { code: 'ERR_SWAP_REFUSED' }
        }
        realPrune(graph)
    }

    await pipeline.compilePrograms(graphB)
    assertEqual(swapGraph(pipeline, graphB), false, 'the swap must refuse')

    assertEqual(pipeline.graph, graphA, 'the accepted graph must stay installed')
    assertEqual(backend.textures.get('global_gA_read').width, acceptedReadWidth,
        'the accepted surface must be rebuilt at its accepted size after the refusal')
    assert(pipeline.surfaces.get('gA'), 'the accepted surface entry must survive')
    assert(!pipeline.surfaces.has('gB'), 'the candidate surface entry must be dropped')
    assert(!backend.textures.has('texB') && !backend.textures.has('global_gB_read') &&
        !backend.textures.has('global_gB_write'),
        'textures the refused candidate allocated must be reclaimed')
    assert(backend.textures.has('texA'), 'accepted graph textures must survive')
    assert(!backend.programs.has('prog_c'),
        'a program no accepted pass renders with must be released after a refusal')
    assert(backend.programs.has('prog_a') && backend.programs.has('prog_b'),
        'accepted programs must survive the refusal')
    assertEqual(doubleDeletes.length, 0, 'no GL double-deletes on a mid-rebuild refusal')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'mid-rebuild refusal + destroy')
})

test('an early lifecycle refusal releases candidate programs and keeps the accepted ones', async () => {
    const { gl, live, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()
    const graph = id => ({
        passes: [{ id, program: id, inputs: {}, outputs: { color: 'o0' } }],
        programs: new Map([[id, VALID_SPEC]]), textures: new Map()
    })
    const current = graph('prog_a'), candidate = graph('prog_b')
    const pipeline = new Pipeline(current, backend)
    await pipeline.compilePrograms(current)
    await pipeline.compilePrograms(candidate)
    const accepted = backend.programs.get('prog_a')
    assert(accepted && backend.programs.has('prog_b'), 'both programs are compiled')
    const refusal = new Error('candidate refused')
    pipeline.runPendingLifecycleInits = () => { throw refusal }
    assertEqual(swapGraph(pipeline, candidate), false)
    assertEqual(pipeline.swapRefusal, refusal)
    assertEqual(pipeline.graph, current)
    assertEqual(backend.programs.get('prog_a'), accepted)
    assert(!backend.programs.has('prog_b'), 'refused program must be released')
    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'early refusal + destroy')
})

test('a repeatable late init-hook failure cannot abort the rollback cleanup', async () => {
    const { gl, live, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const texSpec = { width: 8, height: 8, format: 'rgba16f' }
    const graphA = {
        passes: [
            { id: 'a0', program: 'prog_a', inputs: { src: 'global_gA' }, outputs: { color: 'texA' } },
            { id: 'a1', program: 'prog_b', inputs: { src: 'texA' }, outputs: { color: 'o0' } }
        ],
        programs: new Map([['prog_a', VALID_SPEC], ['prog_b', VALID_SPEC]]),
        textures: new Map([['texA', texSpec], ['global_gA', { ...texSpec }]])
    }
    const graphB = {
        passes: [
            { id: 'b0', program: 'prog_c', inputs: { src: 'global_gB' }, outputs: { color: 'texB' } },
            { id: 'b1', program: 'prog_b', inputs: { src: 'texB' }, outputs: { color: 'o0' } },
            { id: 'b2', program: 'prog_a', inputs: { src: 'global_gA' }, outputs: { color: 'o1' } }
        ],
        programs: new Map([['prog_c', VALID_SPEC], ['prog_b', VALID_SPEC], ['prog_a', VALID_SPEC]]),
        textures: new Map([
            ['texB', texSpec],
            ['global_gB', { ...texSpec }],
            ['global_gA', { width: 16, height: 16, format: 'rgba16f' }]
        ])
    }

    const pipeline = new Pipeline(graphA, backend)
    pipeline.width = 8
    pipeline.height = 8
    assert(swapGraph(pipeline, graphA), 'first install must succeed')
    await pipeline.compilePrograms(graphA)

    // Pin the exact accepted records before the refused swap: the rollback
    // must hand back these very handles, not rebuilt stand-ins.
    const acceptedTexA = backend.textures.get('texA')
    const acceptedRead = backend.textures.get('global_gA_read')
    const acceptedWrite = backend.textures.get('global_gA_write')
    const surfacesBefore = new Map(pipeline.surfaces)

    // The late hook fails every time. The forward swap refuses at the hook
    // step, after the candidate already reshaped accepted surfaces, and the
    // rollback's hook phase fails again — the cleanup must still complete.
    pipeline.initLifecycleEffects = () => {
        throw { code: 'ERR_INIT_HOOK' }
    }

    await pipeline.compilePrograms(graphB)
    assertEqual(swapGraph(pipeline, graphB), false, 'the swap must refuse')

    assertEqual(pipeline.graph, graphA, 'the accepted graph must stay installed')
    assertEqual(backend.textures.get('texA'), acceptedTexA,
        'the accepted texA record must be handed back as the same handle')
    assertEqual(backend.textures.get('global_gA_read'), acceptedRead,
        'the accepted gA read record must be handed back as the same handle')
    assertEqual(backend.textures.get('global_gA_write'), acceptedWrite,
        'the accepted gA write record must be handed back as the same handle')
    assertEqual(backend.textures.get('global_gA_read').width, 8,
        'the accepted surface must be back at its accepted size')
    for (const [name, surface] of surfacesBefore) {
        assertEqual(pipeline.surfaces.get(name), surface, `surface ${name} must survive`)
    }
    assert(!backend.textures.has('texB') && !backend.textures.has('global_gB_read') &&
        !backend.textures.has('global_gB_write'),
        'candidate allocations must be reclaimed despite the hook failure')
    assert(!backend.programs.has('prog_c'),
        'a program no accepted pass renders with must be released despite the hook failure')
    assert(backend.programs.has('prog_a') && backend.programs.has('prog_b'),
        'accepted programs must survive the refusal')
    assertEqual(doubleDeletes.length, 0, 'no GL double-deletes on a hook-failure refusal')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'hook-failure refusal + destroy')
})

test('WebGL2Backend reuses compiled programs across identical recompiles and alternating graph swaps', async () => {
    const { gl, live, counts, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const specOverlayA = { fragment: 'out vec4 fragColor; void main() { fragColor = vec4(0.1); }', uniformLayout: [{ name: 'u_a', slot: 0, components: 1 }] }
    const specOverlayB = { fragment: 'out vec4 fragColor; void main() { fragColor = vec4(0.2); }', uniformLayout: [{ name: 'u_b', slot: 0, components: 1 }] }
    const specOverlayC = { fragment: 'out vec4 fragColor; void main() { fragColor = vec4(0.3); }', uniformLayout: [{ name: 'u_c', slot: 0, components: 1 }] }

    // Same-ID identical compile reuses the existing program without compiling or deleting
    const first = await backend.compileProgram('solid', VALID_SPEC)
    const repeat = await backend.compileProgram('solid', VALID_SPEC)
    assertEqual(repeat, first, 'identical compileProgram call must return the existing program')
    assertEqual(counts.createProgram, 2, 'only presentProgram + solid should be created')
    assertEqual(counts.deleteProgram, 0, 'identical recompile must not delete the program')

    const makeGraph = (overlaySpec) => ({
        passes: [
            { id: 'p0', program: 'solid', outputs: { color: 'o0' } },
            { id: 'p1', program: 'overlay', outputs: { color: 'o0' } }
        ],
        programs: new Map([
            ['solid', VALID_SPEC],
            ['overlay', overlaySpec]
        ]),
        textures: new Map()
    })

    const graphs = [makeGraph(specOverlayA), makeGraph(specOverlayB), makeGraph(specOverlayC)]
    const pipeline = new Pipeline(graphs[0], backend)
    pipeline.width = 8
    pipeline.height = 8

    for (let i = 0; i < graphs.length; i++) {
        await pipeline.compilePrograms(graphs[i])
        assert(swapGraph(pipeline, graphs[i]), `initial install of graph ${i} must succeed`)
    }
    const createdAfterWarmup = counts.createProgram
    const deletedAfterWarmup = counts.deleteProgram
    const shadersAfterWarmup = counts.createShader
    assertEqual(backend.programs.size, 2, 'active programs remain strictly scoped to the current graph')
    assertEqual(backend._programCache.size, 2, 'two idle overlays should sit in the bounded program cache')

    for (let cycle = 0; cycle < 5; cycle++) {
        for (let i = 0; i < graphs.length; i++) {
            await pipeline.compilePrograms(graphs[i])
            assert(swapGraph(pipeline, graphs[i]), `cached swap to graph ${i} must succeed`)
            assertEqual(backend.programs.size, 2, 'active program count stays invariant')
            assertEqual(backend._programCache.size, 2, 'idle program cache size stays invariant')
        }
    }
    assertEqual(counts.createProgram, createdAfterWarmup, 'cached swaps must not create additional GL programs')
    assertEqual(counts.deleteProgram, deletedAfterWarmup, 'cached swaps must not delete cached GL programs')
    assertEqual(counts.createShader, shadersAfterWarmup, 'cached swaps must not recompile shaders')
    assertEqual(doubleDeletes.length, 0, 'no GL double-deletes during cached swaps')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'program cache swaps + destroy')
})

test('WebGL2Backend program cache evicts LRU entries past its cap and bypasses cache on lost context', async () => {
    const { gl, live, counts, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)

    const compiled = []
    for (let i = 0; i < 40; i++) {
        const spec = {
            fragment: `out vec4 fragColor; void main() { fragColor = vec4(${i}.0 / 40.0); }`,
            uniformLayout: [{ name: 'u_gain', slot: 0, components: 1 }]
        }
        const prog = await backend.compileProgram(`prog_${i}`, spec)
        compiled.push({ id: `prog_${i}`, prog, handle: prog.handle, ubo: prog.uniformBlocks[0].buffer })
    }
    for (const entry of compiled) {
        backend.programs.delete(entry.id)
        backend.recycleProgram(entry.prog)
    }

    assertEqual(backend._programCache.size, 32, 'program cache must cap idle programs at 32')
    assertEqual(counts.deleteProgram, 8, '8 oldest cached programs must be evicted and deleted')
    assertEqual(counts.deleteBuffer, 8, '8 evicted program UBO buffers must be deleted')
    for (let i = 0; i < 8; i++) {
        assert(!live.programs.has(compiled[i].handle), `evicted program ${i} handle must be deleted`)
        assert(!live.buffers.has(compiled[i].ubo), `evicted program ${i} UBO must be deleted`)
    }
    for (let i = 8; i < 40; i++) {
        assert(live.programs.has(compiled[i].handle), `retained program ${i} handle must stay live`)
    }

    // Context loss must prevent caching new recycled entries and bypass cached reuse
    const lostProg = await backend.compileProgram('lost_p', VALID_SPEC)
    backend.isContextLost = true
    backend.programs.delete('lost_p')
    backend.recycleProgram(lostProg)
    const failure = await backend.compileProgram('lost_p', VALID_SPEC).then(() => null, err => err)
    assert(/context lost/.test(failure?.message), 'no cached program is installed on a lost context')
    assert(!backend._programCache.has(lostProg), 'lost context must release rather than cache recycled programs')
    assert(!live.programs.has(lostProg.handle), 'recycled program on lost context must be deleted immediately')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'program cache LRU eviction + lost context + destroy')
})

test('convertComputeToRender preserves storageTextures alone, outputs alone, and both combined', async () => {
    const backend = new WebGL2Backend({})

    const storageOnly = backend.convertComputeToRender({
        id: 'sim_storage',
        type: 'compute',
        storageTextures: { stateOut: 'tex_state', velOut: 'tex_vel' }
    })
    assert(storageOnly.type === 'render', `expected render type, got ${storageOnly.type}`)
    assert(storageOnly._originalType === 'compute', `expected _originalType compute, got ${storageOnly._originalType}`)
    assert(
        JSON.stringify(storageOnly.outputs) === JSON.stringify({ stateOut: 'tex_state', velOut: 'tex_vel' }),
        `storageOnly outputs mismatch: ${JSON.stringify(storageOnly.outputs)}`
    )

    const outputsOnly = backend.convertComputeToRender({
        id: 'sim_outputs',
        type: 'compute',
        outputs: { outputBuffer: 'tex_main', auxOut: 'tex_aux' }
    })
    assert(
        JSON.stringify(outputsOnly.outputs) === JSON.stringify({ color: 'tex_main', auxOut: 'tex_aux' }),
        `outputsOnly outputs mismatch: ${JSON.stringify(outputsOnly.outputs)}`
    )

    const combined = backend.convertComputeToRender({
        id: 'sim_combined',
        type: 'compute',
        storageTextures: { stateOut: 'tex_state' },
        outputs: { outputBuffer: 'tex_main', auxOut: 'tex_aux' }
    })
    assert(
        JSON.stringify(combined.outputs) === JSON.stringify({
            stateOut: 'tex_state',
            color: 'tex_main',
            auxOut: 'tex_aux'
        }),
        `combined outputs must retain storageTextures alongside normalized outputs, got ${JSON.stringify(combined.outputs)}`
    )

    const empty = backend.convertComputeToRender({
        id: 'sim_empty',
        type: 'compute'
    })
    assert(
        JSON.stringify(empty.outputs) === JSON.stringify({ color: 'outputTex' }),
        `empty outputs mismatch: ${JSON.stringify(empty.outputs)}`
    )
})

test('destroyTexture invalidates only MRT FBOs that actually attach the destroyed texture ID', async () => {
    const { gl, live, doubleDeletes } = createTrackingGL()
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const spec = { width: 8, height: 8, format: 'rgba16f', usage: ['render', 'sample'] }
    backend.createTexture('phys_1', spec)
    backend.createTexture('phys_10', spec)
    backend.createTexture('phys_11', spec)
    backend.createTexture('a', spec)
    backend.createTexture('a_b', spec)
    backend.createTexture('c', spec)
    backend.createTexture('pass0', spec)

    // Exercise executePass -> createMRTFBO(mrtId, textures, resolvedOutputIds) end-to-end.
    await backend.compileProgram('mrt_prog', VALID_SPEC)
    backend.executePass(
        { id: 'pass0', program: 'mrt_prog', inputs: {}, outputs: { a: 'phys_10', b: 'phys_11' } },
        {}
    )
    const mrtPhys = backend.fbos.get('mrt_pass0_phys_10_phys_11')
    assert(mrtPhys, 'executePass must cache MRT FBO under mrt_pass0_phys_10_phys_11')
    assert(backend.mrtAttachments.get('mrt_pass0_phys_10_phys_11')?.has('phys_10') &&
        backend.mrtAttachments.get('mrt_pass0_phys_10_phys_11')?.has('phys_11'),
        'executePass must record exact attached texture IDs for the MRT FBO')
    backend.ensureDepthBuffer(mrtPhys, 8, 8)

    const mrtUnderscore = backend.createMRTFBO(
        'mrt_pass0_a_b_c',
        [backend.textures.get('a_b').handle, backend.textures.get('c').handle],
        ['a_b', 'c']
    )
    backend.ensureDepthBuffer(mrtUnderscore, 8, 8)

    // Unrecorded fallback entry (no mrtAttachments metadata): delimiter-bounded matching must hold.
    const mrtFallback = backend.createMRTFBO(
        'mrt_fallback_phys_10_phys_11',
        [backend.textures.get('phys_10').handle, backend.textures.get('phys_11').handle]
    )

    backend.destroyTexture('phys_1')
    assertEqual(backend.fbos.get('mrt_pass0_phys_10_phys_11'), mrtPhys,
        'destroying phys_1 must not delete MRT FBO attaching phys_10/phys_11')
    assert(live.framebuffers.has(mrtPhys), 'mrt_pass0_phys_10_phys_11 GL handle must stay live')
    assert(backend.depthBuffers.has(mrtPhys), 'mrt_pass0_phys_10_phys_11 depth buffer must stay live')
    assertEqual(backend.fbos.get('mrt_fallback_phys_10_phys_11'), mrtFallback,
        'destroying phys_1 must not delete unrecorded fallback MRT FBO for phys_10/phys_11')

    // Exact attachment tracking prevents collisions with embedded segments or pass IDs.
    backend.destroyTexture('a')
    backend.destroyTexture('pass0')
    assertEqual(backend.fbos.get('mrt_pass0_a_b_c'), mrtUnderscore,
        'destroying a or pass0 must not delete MRT FBO attaching a_b and c')
    assert(backend.depthBuffers.has(mrtUnderscore), 'mrt_pass0_a_b_c depth buffer must stay live')

    // Destroying an actually attached texture invalidates both recorded and fallback MRT FBOs.
    backend.destroyTexture('phys_10')
    assert(!backend.fbos.has('mrt_pass0_phys_10_phys_11'), 'MRT FBO attaching phys_10 must be deleted')
    assert(!backend.mrtAttachments.has('mrt_pass0_phys_10_phys_11'), 'MRT attachment metadata must be removed')
    assert(!live.framebuffers.has(mrtPhys), 'mrt_pass0_phys_10_phys_11 GL handle must be deleted')
    assert(!backend.depthBuffers.has(mrtPhys), 'mrt_pass0_phys_10_phys_11 depth buffer must be released')
    assert(!backend.fbos.has('mrt_fallback_phys_10_phys_11'), 'fallback MRT FBO attaching phys_10 must be deleted')
    assert(!live.framebuffers.has(mrtFallback), 'fallback MRT FBO GL handle must be deleted')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'MRT destroyTexture exact matching + destroy')
})

test('moveTexture invalidates MRT FBOs attaching fromId and cleans up pre-existing FBO at toId without a texture record', () => {
    const { gl, live, doubleDeletes } = createTrackingGL()
    const backend = new WebGL2Backend(gl, null)

    const spec = { width: 8, height: 8, format: 'rgba16f', usage: ['render', 'sample'] }
    backend.createTexture('node_0_xyz', spec)
    backend.createTexture('node_0_vel', spec)
    const singleXyzFbo = backend.fbos.get('node_0_xyz')

    const mrtXyzVel = backend.createMRTFBO(
        'mrt_pass0_node_0_xyz_node_0_vel',
        [backend.textures.get('node_0_xyz').handle, backend.textures.get('node_0_vel').handle],
        ['node_0_xyz', 'node_0_vel']
    )
    backend.ensureDepthBuffer(mrtXyzVel, 8, 8)

    // Pre-existing FBO + depth buffer at toId even though this.textures does not contain toId.
    const orphanToFbo = gl.createFramebuffer()
    backend.fbos.set('custom_xyz', orphanToFbo)
    backend.ensureDepthBuffer(orphanToFbo, 8, 8)
    assert(!backend.textures.has('custom_xyz'), 'precondition: custom_xyz has no texture entry')

    assertEqual(backend.moveTexture('node_0_xyz', 'custom_xyz'), true, 'moveTexture must succeed')

    assert(!live.framebuffers.has(orphanToFbo), 'pre-existing FBO at toId must be deleted')
    assert(!backend.depthBuffers.has(orphanToFbo), 'pre-existing FBO depth buffer at toId must be released')
    assertEqual(backend.fbos.get('custom_xyz'), singleXyzFbo, 'single-texture FBO must move to toId')
    assert(!backend.fbos.has('node_0_xyz'), 'fromId single-texture FBO key must be removed')
    assert(!backend.fbos.has('mrt_pass0_node_0_xyz_node_0_vel'), 'MRT FBO attaching fromId must be invalidated')
    assert(!backend.mrtAttachments.has('mrt_pass0_node_0_xyz_node_0_vel'), 'MRT attachment metadata must be cleared')
    assert(!live.framebuffers.has(mrtXyzVel), 'invalidated MRT FBO GL handle must be deleted')
    assert(!backend.depthBuffers.has(mrtXyzVel), 'invalidated MRT FBO depth buffer must be released')
    assertEqual(live.renderbuffers.size, 0, 'all depth renderbuffers must be freed after moveTexture')

    backend.destroyTexture('custom_xyz')
    assert(!live.framebuffers.has(singleXyzFbo), 'moved single-texture FBO must be deleted with toId')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'moveTexture MRT invalidation + destroy')
})

test('swapGraph parks and reclaims MRT FBOs by exact attachment IDs across refusal and commit', async () => {
    const { gl, live, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)
    await backend.init()

    const texSpec = { width: 8, height: 8, format: 'rgba16f' }
    const graphA = {
        passes: [
            { id: 'p0', program: 'prog_a', outputs: { a: 'phys_1', b: 'phys_10', c: 'phys_11' } },
            { id: 'p1', program: 'prog_a', inputs: { src: 'phys_10' }, outputs: { color: 'o0' } }
        ],
        programs: new Map([['prog_a', VALID_SPEC]]),
        textures: new Map([
            ['phys_1', texSpec],
            ['phys_10', texSpec],
            ['phys_11', texSpec]
        ])
    }
    const graphB = {
        passes: [
            { id: 'p0', program: 'prog_a', outputs: { a: 'phys_10', b: 'phys_11' } },
            { id: 'p1', program: 'prog_a', inputs: { src: 'phys_10' }, outputs: { color: 'o0' } }
        ],
        programs: new Map([['prog_a', VALID_SPEC]]),
        textures: new Map([
            ['phys_10', texSpec],
            ['phys_11', texSpec]
        ])
    }
    const graphC = {
        passes: [{ id: 'p0', program: 'prog_a', outputs: { color: 'o0' } }],
        programs: new Map([['prog_a', VALID_SPEC]]),
        textures: new Map()
    }

    const pipeline = new Pipeline(graphA, backend)
    pipeline.width = 8
    pipeline.height = 8
    assert(swapGraph(pipeline, graphA), 'initial install of graphA must succeed')
    await pipeline.compilePrograms(graphA)

    const mrtKeep = backend.createMRTFBO(
        'mrt_pass0_phys_10_phys_11',
        [backend.textures.get('phys_10').handle, backend.textures.get('phys_11').handle],
        ['phys_10', 'phys_11']
    )
    backend.ensureDepthBuffer(mrtKeep, 8, 8)

    const mrtDrop = backend.createMRTFBO(
        'mrt_pass0_phys_1_phys_11',
        [backend.textures.get('phys_1').handle, backend.textures.get('phys_11').handle],
        ['phys_1', 'phys_11']
    )
    backend.ensureDepthBuffer(mrtDrop, 8, 8)

    // 1. Refused swap mid-rebuild (after recreateTextures parks dropped resources) restores parked MRT FBO and its attachment metadata.
    const realPrune = pipeline.pruneUnreferencedPrograms.bind(pipeline)
    let refuse = true
    pipeline.pruneUnreferencedPrograms = (graph) => {
        if (refuse) {
            refuse = false
            throw { code: 'ERR_SWAP_REFUSED' }
        }
        realPrune(graph)
    }
    assertEqual(swapGraph(pipeline, graphB), false, 'swap to graphB must refuse on pruneUnreferencedPrograms error')
    pipeline.pruneUnreferencedPrograms = realPrune

    assertEqual(backend.fbos.get('mrt_pass0_phys_10_phys_11'), mrtKeep, 'refused swap must preserve mrtKeep')
    assertEqual(backend.fbos.get('mrt_pass0_phys_1_phys_11'), mrtDrop, 'refused swap must restore mrtDrop')
    assert(backend.mrtAttachments.get('mrt_pass0_phys_1_phys_11')?.has('phys_1'),
        'refused swap must restore mrtDrop attachment metadata')
    assert(backend.depthBuffers.has(mrtKeep) && backend.depthBuffers.has(mrtDrop),
        'refused swap must preserve both MRT depth buffers')

    // 2. Committed swap dropping phys_1 reclaims mrtDrop and leaves mrtKeep untouched.
    assert(swapGraph(pipeline, graphB), 'swap to graphB must succeed')
    assertEqual(backend.fbos.get('mrt_pass0_phys_10_phys_11'), mrtKeep,
        'dropping phys_1 in swapGraph must leave mrt_pass0_phys_10_phys_11 intact')
    assert(live.framebuffers.has(mrtKeep), 'mrtKeep GL handle must stay live')
    assert(backend.depthBuffers.has(mrtKeep), 'mrtKeep depth buffer must stay live')
    assert(backend.mrtAttachments.get('mrt_pass0_phys_10_phys_11')?.has('phys_10'),
        'mrtKeep attachment metadata must stay intact')
    assert(!backend.fbos.has('mrt_pass0_phys_1_phys_11'), 'mrtDrop must be reclaimed')
    assert(!backend.mrtAttachments.has('mrt_pass0_phys_1_phys_11'), 'mrtDrop metadata must be removed')
    assert(!live.framebuffers.has(mrtDrop), 'mrtDrop GL handle must be deleted')
    assert(!backend.depthBuffers.has(mrtDrop), 'mrtDrop depth buffer must be released')

    // 3. Committed swap dropping BOTH phys_10 and phys_11 reclaims mrtKeep cleanly once.
    assert(swapGraph(pipeline, graphC), 'swap to graphC must succeed')
    assert(!backend.fbos.has('mrt_pass0_phys_10_phys_11'), 'mrtKeep must be reclaimed when both attachments drop')
    assert(!backend.mrtAttachments.has('mrt_pass0_phys_10_phys_11'), 'mrtKeep metadata must be removed')
    assert(!live.framebuffers.has(mrtKeep), 'mrtKeep GL handle must be deleted')
    assert(!backend.depthBuffers.has(mrtKeep), 'mrtKeep depth buffer must be released')
    assertEqual(doubleDeletes.length, 0, 'no GL double-deletes across MRT swaps')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'swapGraph MRT parking + destroy')
})

test('resolveBlendFactor and resolveFormat ignore Object.prototype keys (GAP-231)', () => {
    const { gl } = createTrackingGL()
    gl.ZERO = 0
    gl.ONE = 1
    gl.SRC_ALPHA = 0x0302
    gl.ONE_MINUS_SRC_ALPHA = 0x0303
    const backend = new WebGL2Backend(gl, null)

    const protoKeys = ['toString', 'constructor', 'valueOf', '__proto__']
    for (const key of protoKeys) {
        assertEqual(backend.resolveBlendFactor(key), gl.ONE, `resolveBlendFactor('${key}') must fall back to gl.ONE`)
        const resolved = backend.resolveFormat(key)
        assertEqual(resolved.internalFormat, gl.RGBA8, `resolveFormat('${key}') must fall back to rgba8 internalFormat`)
        assertEqual(resolved.format, gl.RGBA, `resolveFormat('${key}') must fall back to rgba8 format`)
        assertEqual(resolved.type, gl.UNSIGNED_BYTE, `resolveFormat('${key}') must fall back to rgba8 type`)
    }
    const unknownDiags = backend.diagnostics.records.filter(d => d.code === 'ERR_UNKNOWN_FORMAT_FALLBACK')
    assertEqual(unknownDiags.length, protoKeys.length, 'each prototype key triggers unknown-format fallback diagnostic')

    // Valid blend factors and formats/aliases still resolve cleanly
    assertEqual(backend.resolveBlendFactor('SRC_ALPHA'), gl.SRC_ALPHA, 'valid uppercase blend factor')
    assertEqual(backend.resolveBlendFactor('one-minus-src-alpha'), gl.ONE_MINUS_SRC_ALPHA, 'valid lowercase blend factor')
    assertEqual(backend.resolveFormat('rgba16float').internalFormat, gl.RGBA16F, 'valid format alias')
    backend.destroy()
})

test('_programCacheKey separates byte-form layouts and normalizePackedUniformLayout guards null entries (GAP-280)', () => {
    const { gl } = createTrackingGL()
    const backend = new WebGL2Backend(gl, null)

    const layoutA = { type: 'byte', layout: [{ name: 'a', offset: 0, size: 4, type: 'f32' }] }
    const layoutB = { type: 'byte', layout: [{ name: 'b', offset: 0, size: 16, type: 'vec4f' }] }
    const layoutA2 = { type: 'byte', layout: [{ name: 'a', offset: 0, size: 4, type: 'f32' }] }
    const layoutAComponents = { type: 'byte', layout: [{ name: 'a', offset: 0, size: 4, type: 'f32', components: 2 }] }

    const kA = backend._programCacheKey('vs', 'fs', true, layoutA)
    const kB = backend._programCacheKey('vs', 'fs', true, layoutB)
    const kA2 = backend._programCacheKey('vs', 'fs', true, layoutA2)
    const kAComp = backend._programCacheKey('vs', 'fs', true, layoutAComponents)

    assert(kA !== kB, 'distinct byte-form uniform layouts must produce distinct _programCacheKey values')
    assertEqual(kA, kA2, 'identical byte-form uniform layouts must produce identical _programCacheKey values')
    assert(kA !== kAComp, 'byte-form uniform layouts differing in components must produce distinct keys')

    const normalized = backend.normalizePackedUniformLayout({ a: null, b: undefined, c: { slot: 1, components: 'xy' } })
    assertEqual(normalized.length, 1, 'normalizePackedUniformLayout skips null/undefined entries')
    assertEqual(normalized[0].name, 'c', 'valid entry survives null filtering')
    assertEqual(normalized[0].slot, 1, 'valid entry keeps slot')
    assertEqual(backend.normalizePackedUniformLayout([null, { name: 'x', slot: 0, components: 'x' }]).length, 1, 'array form skips null entries')

    backend.destroy()
})

test('generateSceneSpecularMipmaps allocates FBOs atomically, normalizes firstFace, and unbinds in finally (GAP-280)', () => {
    // 1. Failing second FBO creation must clean up the first FBO and allow retry
    let failSecondFbo = true
    let createCount = 0
    const { gl: gl1, live: live1, doubleDeletes: dd1 } = createTrackingGL({
        onCreateFramebuffer() {
            createCount++
            if (failSecondFbo && createCount === 2) {
                throw new Error('draw FBO creation failed')
            }
        }
    })
    const backend1 = new WebGL2Backend(gl1, null)
    backend1.textures.set('env', { handle: gl1.createTexture(), width: 8, height: 8, mipmaps: true, mipLevels: 2, cube: false })
    let threw1 = false
    try {
        backend1.generateSceneSpecularMipmaps('env')
    } catch (err) {
        threw1 = err.message === 'draw FBO creation failed'
    }
    assert(threw1, 'second FBO failure must propagate')
    assert(!backend1._sceneMipReadFbo && !backend1._sceneMipDrawFbo, 'failed atomic FBO allocation must not leave partial _sceneMipReadFbo')
    assertEqual(live1.framebuffers.size, 0, 'failed atomic FBO allocation must delete the read FBO with zero leaks')

    // Retry once creation succeeds
    failSecondFbo = false
    backend1.generateSceneSpecularMipmaps('env')
    assert(backend1._sceneMipReadFbo && backend1._sceneMipDrawFbo, 'retry after failed FBO creation must allocate both FBOs')
    backend1.destroy()
    assertAllReleased(live1, dd1, 'generateSceneSpecularMipmaps retry + destroy')

    // 2. Failing framebufferTexture2D must still unbind READ_FRAMEBUFFER and DRAW_FRAMEBUFFER
    let boundRead = 'unset'
    let boundDraw = 'unset'
    const { gl: gl2, live: live2, doubleDeletes: dd2 } = createTrackingGL({
        onBindFramebuffer(target, fbo) {
            if (target === gl2.READ_FRAMEBUFFER) boundRead = fbo
            if (target === gl2.DRAW_FRAMEBUFFER) boundDraw = fbo
        },
        onFramebufferTexture2D() {
            throw new Error('attach failed')
        }
    })
    const backend2 = new WebGL2Backend(gl2, null)
    backend2.textures.set('env', { handle: gl2.createTexture(), width: 8, height: 8, mipmaps: true, mipLevels: 2, cube: false })
    let threw2 = false
    try {
        backend2.generateSceneSpecularMipmaps('env')
    } catch (err) {
        threw2 = err.message === 'attach failed'
    }
    assert(threw2, 'framebufferTexture2D error must propagate')
    assertEqual(boundRead, null, 'READ_FRAMEBUFFER must be unbound to null in finally')
    assertEqual(boundDraw, null, 'DRAW_FRAMEBUFFER must be unbound to null in finally')
    backend2.destroy()
    assertAllReleased(live2, dd2, 'generateSceneSpecularMipmaps attach failure + destroy')

    // 3. Negative firstFace normalizes modulo 6 and destroy cleans up lone _sceneMipDrawFbo
    const attachedTargets = []
    const { gl: gl3, live: live3, doubleDeletes: dd3 } = createTrackingGL({
        onFramebufferTexture2D(_target, _att, texTarget) {
            if (texTarget !== gl3.TEXTURE_2D) attachedTargets.push(texTarget)
        }
    })
    const backend3 = new WebGL2Backend(gl3, null)
    backend3.textures.set('cubeEnv', { handle: gl3.createTexture(), width: 8, height: 8, mipmaps: true, mipLevels: 2, cube: true })
    backend3.generateSceneSpecularMipmaps('cubeEnv', -1, 1)
    assert(attachedTargets.length > 0, 'cube mip generation must attach cube faces')
    for (const t of attachedTargets) {
        assertEqual(t, gl3.TEXTURE_CUBE_MAP_POSITIVE_X + 5, 'negative firstFace=-1 must wrap modulo 6 to face 5')
    }
    // Simulate a lone draw FBO without a read FBO on a fresh backend to confirm independent destroy cleanup
    backend3.destroy()
    const backend4 = new WebGL2Backend(gl3, null)
    const orphanDraw = gl3.createFramebuffer()
    backend4._sceneMipReadFbo = null
    backend4._sceneMipDrawFbo = orphanDraw
    backend4.destroy()
    assertEqual(backend4._sceneMipDrawFbo, null, 'destroy() must delete _sceneMipDrawFbo even when _sceneMipReadFbo is null')
    assertAllReleased(live3, dd3, 'generateSceneSpecularMipmaps cube wrap + independent destroy')
})

test('compileProgram guards null spec and null createProgram, present guards null options, and uniform lookups isolate Object.prototype (GAP-280)', async () => {
    let returnNullProgram = false
    const { gl, live, doubleDeletes } = createTrackingGL({
        onCreateProgram: () => (returnNullProgram ? null : undefined)
    })
    const backend = new WebGL2Backend(gl, null)

    for (const badSpec of [null, undefined, 123]) {
        let caught = null
        try {
            await backend.compileProgram('null_spec', badSpec)
        } catch (err) {
            caught = err
        }
        assert(caught !== null, `compileProgram must throw for ${String(badSpec)}`)
        assertEqual(caught.code, 'ERR_SHADER_MISSING', `compileProgram(${String(badSpec)}) must throw ERR_SHADER_MISSING`)
    }

    // gl.createProgram() returning null must clean up both compiled shaders and fail cleanly
    returnNullProgram = true
    let createNullErr = null
    try {
        await backend.compileProgram('create_null', { fragment: '#version 300 es\nvoid main() {}' })
    } catch (err) {
        createNullErr = err
    } finally {
        returnNullProgram = false
    }
    assert(createNullErr !== null, 'null gl.createProgram() must throw')
    assertEqual(live.shaders.size, 0, 'null gl.createProgram() must delete both vertShader and fragShader')

    // present(id, null) must not throw TypeError destructuring options
    backend.present('missing_tex', null)

    // Uniform lookups and extractUniforms must isolate Object.prototype keys
    assertEqual(backend._resolveUniformAlias('toString', {}), undefined, '_resolveUniformAlias must ignore Object.prototype.toString')
    assertEqual(backend._resolveUniformAlias('constructor', {}), undefined, '_resolveUniformAlias must ignore Object.prototype.constructor')
    assertEqual(backend._resolveUniformAlias('valueOf', { valueOf: 7 }), 7, '_resolveUniformAlias must still return own properties')

    const compiled = await backend.compileProgram('proto_test', { fragment: '#version 300 es\nvoid main() {}' })
    assertEqual(Object.getPrototypeOf(compiled.uniforms), null, 'extractUniforms must return a null-prototype dictionary')

    // bindTextures / bindUniforms / bindUniformBlocks must not throw or leak on prototype-named keys
    backend.bindTextures(
        { inputs: { toString: 'missing' } },
        { uniforms: { valueOf: { location: 0, type: gl.SAMPLER_2D, size: 1 } } },
        { globalTextures: {}, readSurfaces: {} }
    )
    backend.bindUniforms(
        { uniforms: {} },
        { uniforms: { toString: { location: 1, type: gl.FLOAT, size: 1 } } },
        { globalUniforms: { toString: 3.5 } }
    )
    // bindTextures / bindUniforms / bindUniformBlocks must preserve zero Object.keys allocations while ignoring inherited keys
    const protoProgramUniforms = Object.create({
        inheritedSampler: { location: 9, type: gl.SAMPLER_2D, size: 1 },
        inheritedUniform: { location: 10, type: gl.FLOAT, size: 1 }
    })
    protoProgramUniforms.tex = { location: 0, type: gl.SAMPLER_2D, size: 1 }
    protoProgramUniforms.uPass = { location: 1, type: gl.FLOAT, size: 1 }
    protoProgramUniforms.uGlobal = { location: 2, type: gl.FLOAT, size: 1 }
    const protoPassUniforms = Object.create({ inheritedUniform: 99, uGlobal: 77 })
    protoPassUniforms.uPass = 1.25
    const protoGlobalUniforms = Object.create({ inheritedUniform: 88 })
    protoGlobalUniforms.uGlobal = 2.5
    const blockLayout = [
        { name: 'uPass', slot: 0, components: 'x' },
        { name: 'uGlobal', slot: 0, components: 'y' },
        { name: 'inheritedUniform', slot: 0, components: 'z' }
    ]
    const blockProgram = {
        uniforms: protoProgramUniforms,
        uniformBlocks: [{ bindingPoint: 0, buffer: gl.createBuffer(), size: 16, layout: blockLayout }]
    }
    const origObjectKeys = Object.keys
    let hotLoopKeyAllocations = 0
    Object.keys = (obj) => {
        if (obj === protoProgramUniforms || obj === protoPassUniforms || obj === protoGlobalUniforms) {
            hotLoopKeyAllocations++
        }
        return origObjectKeys(obj)
    }
    try {
        backend.bindTextures({ inputs: {} }, blockProgram, { globalTextures: {}, readSurfaces: {} })
        backend.bindUniforms({ uniforms: protoPassUniforms }, blockProgram, { globalUniforms: protoGlobalUniforms })
        backend.bindUniformBlocks({ uniforms: protoPassUniforms }, blockProgram, { globalUniforms: protoGlobalUniforms })
        assertEqual(hotLoopKeyAllocations, 0, 'bindTextures/bindUniforms/bindUniformBlocks must not call Object.keys on hot-path uniform maps')
        assertEqual(backend._mergedUniforms.uPass, 1.25, 'own pass uniform must merge into uniform block')
        assertEqual(backend._mergedUniforms.uGlobal, 2.5, 'own global uniform must not be shadowed by inherited pass key')
        assertEqual(backend._mergedUniforms.inheritedUniform, undefined, 'inherited prototype uniforms must not merge into uniform block')
        assertEqual(backend.normalizePackedUniformLayout(blockLayout), blockLayout, 'normalizePackedUniformLayout must return valid array layouts without copying')
    } finally {
        Object.keys = origObjectKeys
        gl.deleteBuffer(blockProgram.uniformBlocks[0].buffer)
    }

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'GAP-280 compileProgram/present/uniform isolation')
})

test('GAP-661: WebGL2Backend validates constructor context, normalizes null options, and validates createTexture/3D specs', () => {
    let threwNullContext = false
    try {
        new WebGL2Backend(null)
    } catch (err) {
        threwNullContext = err instanceof TypeError && /WebGL2 rendering context/.test(err.message)
    }
    assert(threwNullContext, 'WebGL2Backend(null) must throw descriptive TypeError')

    const { gl } = createTrackingGL()
    const backend = new WebGL2Backend(gl, null, null)
    assertEqual(backend.colorOutput, 'srgb', 'null constructor options must default cleanly')

    let threw2d = false
    try {
        backend.createTexture('t2d', null)
    } catch (err) {
        threw2d = err instanceof TypeError && /texture spec object/.test(err.message)
    }
    assert(threw2d, 'createTexture(id, null) must throw descriptive TypeError')

    let threw3d = false
    try {
        backend.createTexture3D('t3d', null)
    } catch (err) {
        threw3d = err instanceof TypeError && /texture spec object/.test(err.message)
    }
    assert(threw3d, 'createTexture3D(id, null) must throw descriptive TypeError')

    const nullAllocBackend = new WebGL2Backend({ RGBA8: 1, RGBA: 2, UNSIGNED_BYTE: 3, createTexture: () => null }, null, null)
    let threwSym = false
    try {
        nullAllocBackend.createTexture(Symbol('tex'), { width: 4, height: 4, format: 'rgba8' })
    } catch (err) {
        threwSym = err instanceof Error && /Failed to create texture Symbol\(tex\)/.test(err.message)
    }
    assert(threwSym, 'createTexture allocation failure must format Symbol id safely')

    let threwSym3d = false
    try {
        nullAllocBackend.createTexture3D(Symbol('tex3d'), { width: 4, height: 4, depth: 4, format: 'rgba8' })
    } catch (err) {
        threwSym3d = err instanceof Error && /Failed to create 3D texture Symbol\(tex3d\)/.test(err.message)
    }
    assert(threwSym3d, 'createTexture3D allocation failure must format Symbol id safely')

    backend.destroy()
})

test('readPixels throws when createFramebuffer returns null', () => {
    let boundFbo = 'unset'
    const gl = {
        FRAMEBUFFER: 0x8d40,
        COLOR_ATTACHMENT0: 0x8ce0,
        TEXTURE_2D: 0x0de1,
        FRAMEBUFFER_COMPLETE: 0x8cd5,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        createFramebuffer: () => null,
        bindFramebuffer: (_target, fbo) => { boundFbo = fbo },
        framebufferTexture2D: () => {},
        checkFramebufferStatus: () => 0x8cd5,
        readPixels: () => {},
        deleteFramebuffer: () => {}
    }
    const backend = Object.create(WebGL2Backend.prototype)
    backend.gl = gl
    backend.textures = new Map([['t', { handle: {}, width: 1, height: 1, glFormat: { format: 0x1908, type: 0x1401 } }]])

    let threw = false
    try {
        backend.readPixels('t')
    } catch (err) {
        threw = err instanceof Error && /Failed to create framebuffer for readPixels\(t\)/.test(err.message)
    }
    assert(threw, 'readPixels must throw when gl.createFramebuffer() returns null')
    assertEqual(boundFbo, 'unset', 'readPixels must not bind null default framebuffer on allocation failure')

    backend.textures.set(Symbol('symTex'), { handle: {}, width: 1, height: 1, glFormat: { format: 0x1908, type: 0x1401 } })
    const symId = [...backend.textures.keys()].find(k => typeof k === 'symbol')
    let threwSym = false
    try {
        backend.readPixels(symId)
    } catch (err) {
        threwSym = err instanceof Error && /Failed to create framebuffer for readPixels\(Symbol\(symTex\)\)/.test(err.message)
    }
    assert(threwSym, 'readPixels null framebuffer error must format Symbol id safely')
})

test('webgl2 resource error messages format Symbol, null-prototype, and throwing IDs safely', async () => {
    const nullAllocGL = {
        RGBA8: 1, RGBA: 2, UNSIGNED_BYTE: 3,
        VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30,
        FRAMEBUFFER: 0x8d40, READ_FRAMEBUFFER: 0x8ca8, DRAW_FRAMEBUFFER: 0x8ca9,
        TEXTURE_CUBE_MAP: 0x8513,
        COMPILE_STATUS: 0x8b81,
        createFramebuffer: () => null,
        createTexture: () => null,
        createProgram: () => null,
        createShader: () => ({}),
        shaderSource: () => {},
        compileShader: () => {},
        getShaderParameter: () => true,
        deleteShader: () => {},
        bindFramebuffer: () => {},
        deleteFramebuffer: () => {}
    }
    const b = Object.create(WebGL2Backend.prototype)
    b.gl = nullAllocGL
    b.isContextLost = false
    b._programCache = new Map()
    b.textures = new Map()
    b.fbos = new Map()
    b.mrtAttachments = new Map()
    b.programs = new Map()
    b.diagnostics = { add: () => {} }
    b._warnedFormatFallbacks = new Set()
    b.resolveFormat = () => ({ internalFormat: 1, format: 2, type: 3 })

    const toxic = [
        [Symbol('sym'), 'Symbol\\(sym\\)'],
        [Object.create(null), '\\[object Object\\]'],
        [{ toString() { throw new Error('boom') } }, '\\[object Object\\]']
    ]

    for (const [bad, pattern] of toxic) {
        const re = new RegExp(pattern)
        for (const [label, fn, prefix] of [
            ['_buildFBO', () => b._buildFBO(bad, {}, 1, 1), /^Failed to create framebuffer for texture /],
            ['createMRTFBO', () => b.createMRTFBO(bad, []), /^Failed to create MRT framebuffer for /],
            ['createCubeTexture', () => b.createCubeTexture(bad, { size: 4, format: 'rgba8' }), /^Failed to create cube texture /],
            ['readPixels missing', () => b.readPixels(bad), /^Texture .* not found$/],
            ['clearTexture', () => { b.textures.set(bad, { handle: {}, width: 1, height: 1 }); b.clearTexture(bad) }, /^Failed to create framebuffer for clearTexture\(/],
            ['copyTexture read', () => { b.textures.set(bad, { handle: {}, width: 1, height: 1 }); b.textures.set('ok', { handle: {}, width: 1, height: 1 }); b.copyTexture(bad, 'ok') }, /^Failed to create read framebuffer for copyTexture\(/],
            ['copyTexture draw', () => { b.textures.set('ok', { handle: {}, width: 1, height: 1 }); b.fbos.set('ok', {}); b.textures.set(bad, { handle: {}, width: 1, height: 1 }); b.copyTexture('ok', bad) }, /^Failed to create draw framebuffer for copyTexture\(/],
            ['compileProgram', () => b.compileProgram(bad, { fragment: 'void main() {}' }), /^Failed to create WebGL2 program '/]
        ]) {
            let caught = null
            try {
                await fn()
            } catch (err) {
                caught = err
            }
            assert(caught instanceof Error, `${label} must throw Error`)
            assert(prefix.test(caught.message), `${label} threw unexpected message: ${caught.message}`)
            assert(re.test(caught.message), `${label} must safely format toxic id, got: ${caught.message}`)
        }
        b.textures.clear()
        b.fbos.clear()
    }
})

test('GAP-814: updateTextureFromSource requires own flipY and context2d option properties', () => {
    const prevCanvas = globalThis.HTMLCanvasElement
    const prevVideo = globalThis.HTMLVideoElement
    const prevImage = globalThis.HTMLImageElement
    const prevBitmap = globalThis.ImageBitmap
    globalThis.HTMLCanvasElement = class {}
    globalThis.HTMLVideoElement = class {}
    globalThis.HTMLImageElement = class {}
    globalThis.ImageBitmap = class {}
    try {
        const make = () => {
            const flips = []
            const b = Object.create(WebGL2Backend.prototype)
            b.gl = {
                UNPACK_FLIP_Y_WEBGL: 1,
                TEXTURE_2D: 2, RGBA: 3, UNSIGNED_BYTE: 4,
                LINEAR: 5, CLAMP_TO_EDGE: 6,
                TEXTURE_MIN_FILTER: 7, TEXTURE_MAG_FILTER: 8, TEXTURE_WRAP_S: 9, TEXTURE_WRAP_T: 10,
                createTexture: () => ({}), bindTexture: () => {},
                pixelStorei: (p, v) => { if (p === 1) flips.push(v) },
                texParameteri: () => {}, texImage2D: () => {},
            }
            b.textures = new Map()
            b.capabilities = {}
            b.gamutOf = () => 'srgb'
            b._budget = null
            return { b, flips }
        }
        const canvas = Object.assign(new globalThis.HTMLCanvasElement(), { width: 2, height: 2 })

        const inh = make()
        inh.b.updateTextureFromSource('t1', canvas, Object.create({ flipY: false }))
        assertEqual(inh.flips[0], true, 'inherited flipY: false must be ignored')

        const own = make()
        own.b.updateTextureFromSource('t1', canvas, { flipY: false })
        assertEqual(own.flips[0], false, 'own flipY: false must apply')

        const shadowed = make()
        shadowed.b.updateTextureFromSource('t1', canvas, Object.assign(Object.create({ flipY: false }), { flipY: undefined }))
        assertEqual(shadowed.flips[0], true, 'own undefined flipY must fall back to default true')

        const nil = make()
        nil.b.updateTextureFromSource('t1', canvas, null)
        assertEqual(nil.flips[0], true, 'null options must fall back to default true')

        let ctxGetterCalls = 0
        const ctxProto = {}
        Object.defineProperty(ctxProto, 'context2d', { get() { ctxGetterCalls++; return { getContextAttributes: () => ({ colorSpace: 'display-p3' }) } } })
        const p3 = make()
        p3.b.gamutOf = () => 'p3'
        p3.b.gl.unpackColorSpace = 'srgb'
        p3.b._canConvertDisplayP3 = () => false
        p3.b.updateTextureFromSource('t1', canvas, Object.create(ctxProto))
        assertEqual(ctxGetterCalls, 0, 'inherited context2d getter must not be invoked')
    } finally {
        globalThis.HTMLCanvasElement = prevCanvas
        globalThis.HTMLVideoElement = prevVideo
        globalThis.HTMLImageElement = prevImage
        globalThis.ImageBitmap = prevBitmap
    }
})

test('GAP-824: WebGL2Backend.destroy requires own skipTextures and loseContext option properties', () => {
    const make = () => {
        const { gl: rawGl } = createTrackingGL()
        let lostCount = 0
        const gl = new Proxy(rawGl, {
            get(target, prop, receiver) {
                if (prop === 'getExtension') {
                    return (name) => name === 'WEBGL_lose_context' ? { loseContext: () => { lostCount++ } } : target.getExtension(name)
                }
                const value = Reflect.get(target, prop, receiver)
                return typeof value === 'function' ? value.bind(target) : value
            }
        })
        const b = new WebGL2Backend(gl)
        b.init()
        let destroyed = 0
        b.textures.set('t1', { handle: {} })
        b.destroyTexture = (id) => { destroyed++; b.textures.delete(id) }
        return { b, getLost: () => lostCount, getDestroyed: () => destroyed }
    }

    const inhSkip = make()
    inhSkip.b.destroy(Object.create({ skipTextures: true, loseContext: true }))
    assertEqual(inhSkip.getDestroyed(), 1, 'inherited skipTextures must be ignored')
    assertEqual(inhSkip.getLost(), 0, 'inherited loseContext must be ignored')

    const shadowed = make()
    shadowed.b.destroy(Object.assign(Object.create({ skipTextures: true, loseContext: true }), { skipTextures: undefined, loseContext: undefined }))
    assertEqual(shadowed.getDestroyed(), 1, 'own undefined skipTextures must shadow prototype')
    assertEqual(shadowed.getLost(), 0, 'own undefined loseContext must shadow prototype')

    const own = make()
    own.b.destroy({ skipTextures: true, loseContext: true })
    assertEqual(own.getDestroyed(), 0, 'own skipTextures: true must skip texture destruction')
    assertEqual(own.getLost(), 1, 'own loseContext: true must trigger loseContext')

    const nil = make()
    nil.b.destroy(null)
    assertEqual(nil.getDestroyed(), 1, 'null options must destroy textures')
    assertEqual(nil.getLost(), 0, 'null options must not lose context')
})

test('createDisplayP3PresentProgram requires own unclamped option and tolerates null (GAP-830)', () => {
    const capture = (options) => {
        const b = Object.create(WebGL2Backend.prototype)
        let fsSeen = null
        b._linkPresentProgram = (fs) => { fsSeen = fs; return 'ok' }
        b.createDisplayP3PresentProgram(options)
        return fsSeen.includes('fragColor = nmPresentDisplayP3Unclamped(')
    }
    assertEqual(capture(null), false, 'null options must default unclamped to false')
    assertEqual(capture(undefined), false, 'undefined options must default unclamped to false')
    assertEqual(capture(Object.create({ unclamped: true })), false, 'inherited unclamped must be ignored')
    Object.prototype.unclamped = true
    try {
        assertEqual(capture({}), false, 'Object.prototype.unclamped must be ignored')
        assertEqual(capture({ unclamped: undefined }), false, 'undefined own unclamped must default to false')
        assertEqual(capture({ unclamped: true }), true, 'own unclamped: true must be honored')
    } finally {
        delete Object.prototype.unclamped
    }
})

async function warmupFixture() {
    const draws = []
    const attachments = new Map()
    const enabled = new Set()
    const values = new Map()
    const units = new Map()
    const formats = new Map()
    const depthTargets = new Set()
    let unit, sampler = 5, expected
    const syncs = new Set()
    let fbo = null
    let viewport, program, vao
    let active = false
    let lost = false
    let error = 0
    let backend
    const stats = { calls: 0, allocations: 0, polls: 0, checks: 0, fault: null }
    const { gl, live, doubleDeletes } = createTrackingGL({
        onCreateTexture() {
            if (!active) return
            assertEqual(draws.length, 0, 'allocate before submitting any draw')
            if (++stats.allocations === 2 && stats.fault === 'texture') return null
        },
        onCreateRenderbuffer() {
            if (active && stats.fault === 'depth') return null
        },
        onDrawBuffers() {
            if (active && stats.fault === 'MRT') throw new Error('mock MRT attachment failure')
        },
        onTexImage2D(_target, _level, format) {
            formats.set(units.get(unit), format === gl.RGBA16F ? 'rgba16f' : 'rgba8')
        },
        onFramebufferRenderbuffer() { depthTargets.add(fbo) },
        onBindTexture(target, texture) {
            if (target === gl.TEXTURE_2D) units.set(unit, texture)
        },
        onBindRenderbuffer(_target, handle) { values.set(gl.RENDERBUFFER_BINDING, handle) },
        onBindFramebuffer(_target, handle) { fbo = handle },
        getFramebufferBinding: () => fbo,
        onFramebufferTexture2D(_target, slot, _type, tex) {
            if (!attachments.has(fbo)) attachments.set(fbo, [])
            attachments.get(fbo)[slot - gl.COLOR_ATTACHMENT0] = tex
        },
        onClear() {
            if (active) assert(fbo && !originalFbos.has(fbo), 'never clear a live target or the canvas')
        },
        onDrawArrays(mode, _first, count) {
            assert(program && vao && fbo, 'draw requires a program, vertex array and offscreen target')
            const textures = attachments.get(fbo).map(handle => {
                if (active) assert(!originalTextures.has(handle), 'never write to live textures')
                return formats.get(handle)
            })
            draws.push({
                mode, count, textures, viewport, depth: depthTargets.has(fbo),
                test: enabled.has(gl.DEPTH_TEST), blend: enabled.has(gl.BLEND)
            })
            if (stats.fault === 'draw' && enabled.has(gl.DEPTH_TEST)) throw new Error('mock draw failure')
            if (stats.fault === 'error') error = gl.INVALID_OPERATION
        }
    })
    const hooks = {
        getExtension: name => ['EXT_color_buffer_float', 'OES_texture_float_linear', 'EXT_float_blend'].includes(name) ? {} : null,
        isContextLost: () => lost,
        getParameter(key) {
            if (key === gl.ACTIVE_TEXTURE) return unit
            if (key === gl.TEXTURE_BINDING_2D) return units.get(unit) ?? null
            if (values.has(key)) return values.get(key)
            if (key === gl.VIEWPORT) return new Int32Array([2, 1, 64, 32])
            if (key === gl.VERTEX_ARRAY_BINDING || key === gl.CURRENT_PROGRAM) return null
            return gl.getParameter(key)
        },
        activeTexture(key) { unit = key },
        isEnabled: cap => enabled.has(cap),
        getUniform: () => sampler,
        uniform1i(_loc, value) { sampler = value },
        depthFunc: value => values.set(gl.DEPTH_FUNC, value),
        depthMask: value => values.set(gl.DEPTH_WRITEMASK, value),
        frontFace: value => values.set(gl.FRONT_FACE, value),
        cullFace: value => values.set(gl.CULL_FACE_MODE, value),
        clearColor: (...args) => values.set(gl.COLOR_CLEAR_VALUE, args),
        blendFunc(src, dst) { hooks.blendFuncSeparate(src, dst, src, dst) },
        blendFuncSeparate(src, dst, srcA, dstA) {
            values.set(gl.BLEND_SRC_RGB, src)
            values.set(gl.BLEND_DST_RGB, dst)
            values.set(gl.BLEND_SRC_ALPHA, srcA)
            values.set(gl.BLEND_DST_ALPHA, dstA)
        },
        drawArraysInstanced(mode, start, count, instances) {
            assertEqual(instances, 1, 'one instance')
            stats.instanced = true
            gl.drawArrays(mode, start, count)
        },
        useProgram: handle => { program = handle },
        bindVertexArray: handle => { vao = handle },
        enable: cap => enabled.add(cap),
        disable: cap => enabled.delete(cap),
        viewport: (...args) => { viewport = args.join(',') },
        getError() {
            if (active) assert(stats.polls > 0, 'no error query before the batch fence')
            stats.checks++
            const result = error
            error = gl.NO_ERROR
            return result
        },
        fenceSync() {
            if (stats.fault === 'fence') return null
            const sync = {}
            syncs.add(sync)
            return sync
        },
        clientWaitSync(sync) {
            assert(syncs.has(sync), 'poll a live fence')
            stats.polls++
            if (stats.fault === 'failed') return gl.WAIT_FAILED
            if (stats.fault === 'wait') {
                lost = true
                return gl.WAIT_FAILED
            }
            return gl.CONDITION_SATISFIED
        },
        deleteSync(sync) { assert(syncs.delete(sync), 'delete each fence once') }
    }
    backend = new WebGL2Backend(new Proxy(gl, {
        get(target, key) {
            const value = Object.hasOwn(hooks, key) ? hooks[key] : target[key]
            if (typeof value !== 'function') return value
            return (...args) => {
                stats.calls++
                return value(...args)
            }
        }
    }), null)
    await backend.init()
    await backend.compileProgram('fill', VALID_SPEC)
    await backend.compileProgram('mesh', VALID_SPEC_B)
    for (const id of ['field', 'write', '__warmup_0', 'mrt_live___warmup_1']) {
        backend.createTexture(id, {
            width: 64, height: 32, format: id === 'field' ? 'rgba16f' : 'rgba8', usage: ['render']
        })
    }
    const ids = ['field', 'write']
    const pair = backend.createMRTFBO('mrt_live', ids.map(id => backend.textures.get(id).handle), ids)
    backend.ensureDepthBuffer(pair, 64, 32)
    backend.ensureDepthBuffer(backend.fbos.get('mrt_live___warmup_1'), 64, 32)
    backend.programs.get('fill').uniforms.image = { location: {}, type: gl.SAMPLER_2D, size: 1 }
    const originalFbos = new Set(live.framebuffers)
    const originalTextures = new Set(live.textures)
    const passes = [
        { id: 'clear', program: 'fill', inputs: { image: 'write' }, clear: true, blend: true, outputs: { color: 'field' }, viewport: { x: 3, y: 2, w: 10, h: 8 } },
        { id: 'mesh', program: 'mesh', drawMode: 'triangles', count: 900, instanceCount: 30,
            countUniform: 'amount', uniforms: { amount: 300 }, outputs: { color: 'field' } },
        { id: 'pair', program: 'mesh', drawMode: 'triangles', outputs: { a: 'field', b: 'global_o0' } },
        { id: 'dots', program: 'fill', drawMode: 'points', count: 'auto', blend: true, outputs: { color: 'global_o0' } },
        { id: 'compute', program: 'fill', storageTextures: { outputBuffer: 'field' }, outputs: { color: 'write' } },
        { id: 'screen', program: 'fill', outputs: { color: 'screen' }, viewportResolved: { x: 0, y: 0, w: 64, h: 32 } }
    ]
    const state = { globalUniforms: { amount: 1200 }, writeSurfaces: { o0: 'write' } }
    const original = JSON.stringify([passes, state])
    const maps = [backend.textures, backend.fbos, backend.depthBuffers, backend.mrtAttachments, backend.programs]
        .map(map => [map, new Map(map)])
    const resources = Object.entries(live).map(([kind, set]) => [kind, new Set(set)])
    const warm = async (fault = null, armed = false) => {
        backend.glErrorCheckFrames = armed ? 2 : 0
        backend._glCheckThisFrame = armed
        hooks.enable(gl.BLEND)
        hooks.depthFunc(gl.GREATER)
        hooks.depthMask(false)
        hooks.frontFace(gl.CW)
        hooks.cullFace(gl.FRONT)
        hooks.clearColor(0.5, 0.25, 0, 1)
        hooks.blendFuncSeparate(gl.ONE, gl.ZERO, gl.ZERO, gl.ONE)
        values.set(gl.RENDERBUFFER_BINDING, backend.depthBuffers.get(pair).buffer)
        expected = new Map(values)
        units.set(gl.TEXTURE0, backend.textures.get('field').handle)
        unit = gl.TEXTURE0 + 3
        units.set(unit, backend.textures.get('write').handle)
        stats.checks = 0
        stats.fault = fault
        if (fault === 'prior') error = gl.INVALID_OPERATION
        lost = fault === 'lost'
        active = true
        try {
            await backend.warmupPasses(passes, state)
        } finally {
            active = false
        }
    }
    const check = (armed = false) => {
        assertEqual(backend.glErrorCheckFrames, armed ? 2 : 0, 'preserve startup diagnostic window')
        assertEqual(backend._glCheckThisFrame, armed, 'preserve latched error checks')
        assertEqual(JSON.stringify([passes, state]), original, 'preserve authored passes and frame state')
        for (const [map, saved] of maps) {
            assertEqual(map.size, saved.size, 'no temporary names')
            for (const [key, record] of saved) assert(map.get(key) === record, 'preserve each original record')
        }
        for (const [kind, saved] of resources) {
            assertEqual(live[kind].size, saved.size, 'no leaked ' + kind)
            for (const handle of saved) assert(live[kind].has(handle), 'retain original ' + kind)
        }
        assertEqual(doubleDeletes.length, 0, 'no double deletion')
        assertEqual(syncs.size, 0, 'release warm-up fence')
        if (!lost) {
            assertEqual(viewport, '2,1,64,32', 'restore the viewport')
            assert(!fbo && !program && !vao, 'release draw bindings')
            assert(enabled.has(gl.BLEND) && enabled.size === 1, 'restore draw state')
            for (const [key, value] of expected) {
                if (key === gl.COLOR_CLEAR_VALUE) assertEqual(values.get(key).join(), value.join(), 'restore clear color')
                else assertEqual(values.get(key), value, 'restore draw parameter ' + key)
            }
            assertEqual(unit, gl.TEXTURE0 + 3, 'restore active texture')
            assert(units.get(unit) === backend.textures.get('write').handle, 'restore allocation unit')
            assert(units.get(gl.TEXTURE0) === backend.textures.get('field').handle, 'restore input binding')
            assertEqual(sampler, 5, 'restore sampler assignment')
        }
    }
    const destroy = () => {
        backend.destroy()
        assertAllReleased(live, doubleDeletes, 'warm-up')
    }
    return { backend, gl, draws, stats, passes, state, warm, check, destroy }
}

test('warmupPasses draws matching formats and depth variants offscreen before waiting', async () => {
    const { warm, check, destroy, gl, draws, stats } = await warmupFixture()
    await warm()
    check()
    assertEqual(stats.polls, 1, 'one completion fence for the batch')
    assertEqual(stats.checks, 1, 'one error check after the entire batch')
    const formats = draws.map(d => d.textures.join('+') + (d.depth ? ':depth' : ''))
    assertEqual(formats.join(','), 'rgba16f,rgba16f:depth,rgba16f:depth,rgba16f+rgba8:depth,rgba8,rgba16f+rgba8,rgba8', 'ordered render targets')
    assert(draws.every(d => d.viewport === '0,0,1,1'), 'ignore authored viewport sizes')
    assert(!draws[1].test && draws[2].test && draws[3].test, 'distinguish depth attachment from depth testing')
    assert(draws[4].mode === gl.POINTS && draws[4].blend, 'warm the blended point variant')
    assert(stats.instanced && draws[2].count === 3, 'draw one complete instance')
    assert(draws.every(d => d.count > 0 && d.count <= 3), 'bound vertex work')
    destroy()
})

for (const [fault, pattern] of [
    ['texture', /create texture/i], ['depth', /depth renderbuffer/i],
    ['MRT', /mock MRT attachment failure/], ['draw', /mock draw failure/]
]) {
    test('warmupPasses releases temporary resources after ' + fault + ' failure', async () => {
        const { warm, check, destroy, draws } = await warmupFixture()
        const error = await warm(fault, true).then(() => null, err => err)
        assert(pattern.test(error?.message), 'preserve original failure: ' + error?.message)
        if (fault !== 'draw') assertEqual(draws.length, 0, 'no partial submission on allocation failure')
        check(true)
        destroy()
    })
}

for (const fault of ['lost', 'wait']) {
    test('warmupPasses reports context loss ' + (fault === 'lost' ? 'before allocation' : 'during the fence wait'), async () => {
        const { warm, check, destroy, stats } = await warmupFixture()
        const error = await warm(fault).then(() => null, err => err)
        assert(/context lost/i.test(error?.message), 'report context loss')
        if (fault === 'lost') assertEqual(stats.allocations, 0, 'no allocations on a lost context')
        else assertEqual(stats.polls, 1, 'do not keep polling after loss')
        check()
        destroy()
    })
}

test('warmupPasses preserves first-frame WebGL error reporting', async () => {
    const { warm, check, destroy, backend, passes, state, stats } = await warmupFixture()
    await warm('error', true)
    check(true)
    const previousChecks = stats.checks
    const messages = []
    const log = console.error
    console.error = message => messages.push(message)
    try {
        backend.executePass(passes[0], state)
    } finally {
        console.error = log
    }
    assert(messages.some(m => m.includes('WebGL Error') && m.includes('pass clear')), 'report actual first-pass errors')
    assert(stats.checks > previousChecks, 'first real pass checked GL errors')
    destroy()
})

for (const fault of ['prior', 'error']) {
    test('warmupPasses retries after a GL error with a signalled fence: ' + fault, async () => {
        const { warm, draws, stats, check, destroy } = await warmupFixture()
        await warm(fault, true)
        check(true)
        assertEqual(stats.polls, 1, 'the failed batch reached its fence')
        draws.length = 0
        await warm()
        assertEqual(draws.length, 7, 'no link from the failed batch was cached')
        check()
        const before = stats.calls
        await warm()
        assertEqual(stats.calls, before, 'the clean retry was cached')
        destroy()
    })
}

test('warmupPasses skips every GL call for a warm graph and submits only new variants', async () => {
    const { backend, warm, passes, state, draws, stats, destroy } = await warmupFixture()
    await warm()
    const calls = stats.calls
    const renamed = { ...passes[5], id: 'again', outputs: { color: 'write' }, uniforms: { phase: 1 } }
    await backend.warmupPasses([...passes, renamed], state)
    assertEqual(stats.calls, calls, 'cached graph must not query, allocate, draw or wait')
    const extra = { ...renamed, outputs: { color: 'field' } }
    const before = draws.length
    await backend.warmupPasses([renamed, extra, extra], state)
    assertEqual(draws.length - before, 1, 'one new format, even when repeated')
    assertEqual(draws.at(-1).textures[0], 'rgba16f')
    assertEqual(stats.polls, 2, 'one fence per nonempty batch')
    destroy()
})

test('warmupPasses distinguishes ordered outputs, topology, blend and mesh state', async () => {
    const { backend, state, draws, stats, destroy } = await warmupFixture()
    const pass = { id: 'test', program: 'fill', outputs: { a: 'field', b: 'write' } }
    const apply = async (options = {}, expected = 1) => {
        const before = draws.length
        const calls = stats.calls
        await backend.warmupPasses([{ ...pass, ...options }], { ...state, scenePasses: true })
        assertEqual(draws.length - before, expected, 'variant ' + JSON.stringify(options))
        if (!expected) assertEqual(stats.calls, calls, 'equivalent state is a cache hit')
    }
    await apply()
    await apply({ outputs: { x: 'write', y: 'field' } })
    await apply({ blend: true })
    await apply({ blend: ['ONE', 'one'] }, 0)
    await apply({ blend: ['src-alpha', 'one-minus-src-alpha'] })
    await apply({ drawMode: 'points' })
    const mesh = { drawMode: 'triangles', cullMode: 'back' }
    await apply(mesh)
    await apply({ ...mesh, cullMode: 'front' })
    await apply({ ...mesh, depthWrite: false })
    await apply({ ...mesh, instanceCount: 100 })
    await apply({ ...mesh, instanceCount: 200 }, 0)
    destroy()
})

test('warmupPasses follows linked programs through recycling and replacement', async () => {
    const { backend, passes, state, stats, draws, destroy } = await warmupFixture()
    const original = backend.programs.get('fill')
    await backend.warmupPasses([passes[5]], state)
    backend.programs.delete('fill')
    backend.recycleProgram(original)
    await backend.compileProgram('other', VALID_SPEC)
    assert(backend.programs.get('other').handle === original.handle, 'reused linked handle')
    const calls = stats.calls
    await backend.warmupPasses([{ ...passes[5], program: 'other' }], state)
    assertEqual(stats.calls, calls, 'recycled handle keeps its draw variants')
    await backend.compileProgram('fill', VALID_SPEC_B)
    await backend.warmupPasses([passes[5]], state)
    assertEqual(draws.length, 2, 'a different program with the old name is cold')
    await backend.compileProgram('fill', VALID_SPEC)
    await backend.warmupPasses([passes[5]], state)
    assertEqual(draws.length, 3, 'a fresh link has no variants')
    destroy()
})

for (const failure of ['draw', 'wait', 'failed', 'fence']) {
    test('warmupPasses retries the whole batch after ' + failure, async () => {
        const { warm, draws, check, destroy } = await warmupFixture()
        const error = await warm(failure).then(() => null, err => err)
        assert(error, 'failed batch must not look complete')
        draws.length = 0
        await warm()
        assertEqual(draws.length, 7, 'all variants retried')
        check()
        destroy()
    })
}

async function runTests() {
    console.log('\n=== Running WebGL2 Resource Lifecycle Tests ===\n')
    for (const { name, fn } of tests) {
        try {
            await fn()
            console.log(`PASS: ${name}`)
        } catch (err) {
            console.error(`FAIL: ${name}`)
            console.error(err)
            process.exit(1)
        }
    }
    console.log(`\nAll ${tests.length} WebGL2 resource lifecycle tests passed.\n`)
}

runTests()
