/**
 * WebGL2Backend Resource Lifecycle Tests
 *
 * Verifies balanced WebGL2 resource creation and deletion across:
 * - init() + destroy() (fullscreen VBO, defaultTexture, VAOs, programs, UBOs)
 * - releaseProgram() deleting both program handles and uniform block buffers
 * - compileProgram() overwriting an existing program ID
 * - compileProgram() failure cleanup (fragment compile, link, extractUniformBlocks)
 * - createPresentProgram() failure cleanup (fragment compile, link)
 * - Pipeline.compilePrograms() rollback vs commit program/UBO retention
 * - destroy() during retained program replacement
 */

import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { swapGraph } from '../src/runtime/compiler.js'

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
        framebuffers: new Set()
    }

    const counts = {
        createShader: 0, deleteShader: 0,
        createProgram: 0, deleteProgram: 0,
        createBuffer: 0, deleteBuffer: 0,
        createTexture: 0, deleteTexture: 0,
        createVertexArray: 0, deleteVertexArray: 0,
        createFramebuffer: 0, deleteFramebuffer: 0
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
                value = () => 0x8cd6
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
                    return 0
                }
            } else if (prop === 'createShader') {
                value = (type) => trackCreate('shaders', 'createShader', { type })
            } else if (prop === 'deleteShader') {
                value = (shader) => trackDelete('shaders', 'deleteShader', shader)
            } else if (prop === 'createProgram') {
                value = () => trackCreate('programs', 'createProgram')
            } else if (prop === 'deleteProgram') {
                value = (program) => trackDelete('programs', 'deleteProgram', program)
            } else if (prop === 'createBuffer') {
                value = () => trackCreate('buffers', 'createBuffer')
            } else if (prop === 'deleteBuffer') {
                value = (buffer) => trackDelete('buffers', 'deleteBuffer', buffer)
            } else if (prop === 'createTexture') {
                value = () => trackCreate('textures', 'createTexture')
            } else if (prop === 'deleteTexture') {
                value = (texture) => trackDelete('textures', 'deleteTexture', texture)
            } else if (prop === 'createVertexArray') {
                value = () => trackCreate('vertexArrays', 'createVertexArray')
            } else if (prop === 'deleteVertexArray') {
                value = (vao) => trackDelete('vertexArrays', 'deleteVertexArray', vao)
            } else if (prop === 'createFramebuffer') {
                value = () => trackCreate('framebuffers', 'createFramebuffer')
            } else if (prop === 'deleteFramebuffer') {
                value = (fbo) => trackDelete('framebuffers', 'deleteFramebuffer', fbo)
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

    // Overwrite same program id directly
    const second = await backend.compileProgram('prog_a', VALID_SPEC)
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
        failFragmentCompile: () => failFrag
    })
    const backend = new WebGL2Backend(gl, null)

    const existing = await backend.compileProgram('prog_x', VALID_SPEC)
    const existingHandle = existing.handle
    const existingUbo = existing.uniformBlocks[0].buffer

    failFrag = true
    let threw = false
    try {
        await backend.compileProgram('prog_x', VALID_SPEC)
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

test('createPresentProgram cleans up shaders and program on failure', () => {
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

    const pipeline = new Pipeline(graphA, backend)
    await pipeline.compilePrograms(graphA)
    const acceptedShared = backend.programs.get('shared_id')
    const acceptedSharedHandle = acceptedShared.handle
    const acceptedSharedUbo = acceptedShared.uniformBlocks[0].buffer

    // Candidate overwrites shared_id, then fails on second_id -> rollback must keep acceptedShared LIVE
    failOnProgram = 4 // 1 & 2 were graphA, 3 is candidate shared_id, 4 is candidate second_id
    let rolledBack = false
    try {
        await pipeline.compilePrograms(graphA)
    } catch (err) {
        rolledBack = err.code === 'ERR_SHADER_LINK'
    }
    assert(rolledBack, 'expected candidate compile failure')
    assertEqual(backend.programs.get('shared_id'), acceptedShared, 'rollback must restore accepted program')
    assert(live.programs.has(acceptedSharedHandle), 'accepted program handle must stay alive after rollback')
    assert(live.buffers.has(acceptedSharedUbo), 'accepted program UBO must stay alive after rollback')
    assertEqual(live.programs.size, 2, 'only the two accepted programs should remain live')
    assertEqual(live.buffers.size, 2, 'only the two accepted UBOs should remain live')
    assertEqual(backend._retainedPrograms, null, 'retention set must clear after rollback')

    // Now a succeeding recompile must release the overwritten accepted programs and UBOs
    failOnProgram = 0
    await pipeline.compilePrograms(graphA)
    assert(!live.programs.has(acceptedSharedHandle), 'replaced accepted program must be released on commit')
    assert(!live.buffers.has(acceptedSharedUbo), 'replaced accepted UBO must be released on commit')
    assertEqual(live.programs.size, 2, 'only the two new programs should be live')
    assertEqual(live.buffers.size, 2, 'only the two new UBOs should be live')
    assertEqual(backend._retainedPrograms, null, 'retention set must clear after commit')

    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'pipeline rollback + commit + destroy')
})

test('destroy during active outer program retention frees both current and retained programs once', async () => {
    const { gl, live, doubleDeletes } = createTrackingGL({ activeUniformBlocks: 1 })
    const backend = new WebGL2Backend(gl, null)

    const accepted = await backend.compileProgram('shared_id', VALID_SPEC)
    backend._retainedPrograms = new Set([accepted])
    const candidate = await backend.compileProgram('shared_id', VALID_SPEC)

    assert(live.programs.has(accepted.handle), 'retained accepted program stays live until outer caller finishes')
    assert(live.programs.has(candidate.handle), 'candidate program is live')
    assertEqual(live.programs.size, 2, 'both programs live during retention window')
    assertEqual(live.buffers.size, 2, 'both UBOs live during retention window')

    // Simulate teardown occurring while retention is active
    backend.destroy()
    assertAllReleased(live, doubleDeletes, 'destroy during retention')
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
