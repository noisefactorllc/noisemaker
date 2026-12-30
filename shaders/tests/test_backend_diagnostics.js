/**
 * Regression tests for the unified backend diagnostic union.
 *
 * Before the fix the WebGL2 and WebGPU backends threw ad-hoc plain object
 * literals (`{ code, detail, ... }`) from their compile/link paths and the
 * WebGPU bind-group retry re-parsed raw browser error strings with inline
 * regexes. These tests pin the normalized `ShaderDiagnostic` union surfaced
 * through the public backend entry points:
 *   - both backends throw `ShaderDiagnostic` instances (real `Error`s) with
 *     `code`, `backend`, `stage`, `program`, `detail`, and a parsed
 *     `messages` array derived from the browser/compiler strings;
 *   - the legacy `detail` text stays byte-identical so existing consumers
 *     (`err.detail || err.message` fallbacks) keep their output;
 *   - the bind-group retry consumes the structured union (parsed
 *     `bindingIndex`) instead of string matching.
 *
 * Run:  node shaders/tests/test_backend_diagnostics.js
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { Backend } from '../src/runtime/backend.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import {
    DIAGNOSTIC_CODES,
    DiagnosticCollector,
    ShaderDiagnostic,
    parseDiagnosticText,
    parseGLSLInfoLog,
    parseWebGPUCompilationMessages,
    toDiagnostic,
    validateDefineEntry
} from '../src/runtime/backends/diagnostics.js'
import { Pipeline } from '../src/runtime/pipeline.js'

// ---------------------------------------------------------------------------
// WebGL2 stub GL context (Proxy-based, per the gl-error-gating test pattern)
// ---------------------------------------------------------------------------

function createStubGL({ shaderLog = '', linkLog = '', fragmentCompileOk = true, linkOk = true, uniformBlocks = null, getErrorValues = null } = {}) {
    const cache = new Map()
    let nextConst = 1
    const errorQueue = getErrorValues ? [...getErrorValues] : null

    const gl = new Proxy({}, {
        get(_target, prop) {
            if (cache.has(prop)) return cache.get(prop)

            let value
            if (prop === 'NO_ERROR') {
                value = 0
            } else if (prop === 'getError') {
                value = errorQueue
                    ? () => (errorQueue.length > 0 ? errorQueue.shift() : 0)
                    : () => 0
            } else if (prop === 'shaderSource') {
                // The probe source contains 'void main()'; compiling it fails
                // so compile failures surface through getShaderParameter.
                value = (shader, source) => {
                    cache.set('_probeFails', String(source).includes('void main()'))
                }
            } else if (prop === 'getShaderParameter') {
                value = () => (cache.get('_probeFails') ? fragmentCompileOk : true)
            } else if (prop === 'getShaderInfoLog') {
                value = () => shaderLog
            } else if (prop === 'getProgramParameter') {
                value = (_program, pname) => {
                    if (pname === gl.LINK_STATUS) return linkOk
                    if (uniformBlocks && pname === gl.ACTIVE_UNIFORM_BLOCKS) return 1
                    return 0
                }
            } else if (prop === 'getParameter') {
                value = pname => (uniformBlocks && pname === gl.MAX_UNIFORM_BLOCK_SIZE
                    ? uniformBlocks.maxBlockSize
                    : undefined)
            } else if (prop === 'getActiveUniformBlockName') {
                value = () => (uniformBlocks ? uniformBlocks.name : null)
            } else if (prop === 'getActiveUniformBlockParameter') {
                value = (_program, _index, pname) => (uniformBlocks && pname === gl.UNIFORM_BLOCK_DATA_SIZE
                    ? uniformBlocks.declaredSize
                    : 0)
            } else if (prop === 'getProgramInfoLog') {
                value = () => linkLog
            } else if (prop === 'getAttribLocation' || prop === 'getUniformLocation') {
                value = () => -1
            } else if (prop === 'createProgram' || prop === 'createShader'
                || prop === 'createBuffer' || prop === 'createVertexArray') {
                value = () => ({})
            } else if (prop === 'canvas') {
                value = null
            } else if (prop === 'drawingBufferWidth' || prop === 'drawingBufferHeight') {
                value = 8
            } else if (typeof prop === 'string' && /^[A-Z][A-Z0-9_]*$/.test(prop)) {
                value = nextConst++
            } else {
                value = () => undefined
            }

            cache.set(prop, value)
            return value
        }
    })

    return gl
}

// ---------------------------------------------------------------------------
// WebGPU stub device
// ---------------------------------------------------------------------------

function createStubGPUDevice({ messages = [] } = {}) {
    const calls = []
    const device = {
        queue: {},
        addEventListener() {},
        createShaderModule(descriptor) {
            calls.push(['createShaderModule', descriptor])
            return {
                getCompilationInfo: async () => ({ messages })
            }
        },
        createBindGroup(descriptor) {
            calls.push(['createBindGroup', descriptor])
            return { kind: 'bind-group' }
        },
        createBindGroupLayout(descriptor) {
            calls.push(['createBindGroupLayout', descriptor])
            return { kind: 'bind-group-layout' }
        }
    }
    device.calls = calls
    device.listeners = {}
    const originalAddEventListener = device.addEventListener.bind(device)
    device.addEventListener = (type, fn) => {
        device.listeners[type] = fn
        return originalAddEventListener(type, fn)
    }
    return device
}

// ---------------------------------------------------------------------------
// Part 1: WebGL2 compile / link / missing-source diagnostics
// ---------------------------------------------------------------------------

test('WebGL2 compile failure surfaces one structured ShaderDiagnostic', async () => {
    const log = "ERROR: 0:5: 'foo' : syntax error\nERROR: 0:12: 'bar' : undeclared identifier\nWARNING: 0:20: something dodgy"
    const gl = createStubGL({ fragmentCompileOk: false, shaderLog: log })
    const backend = new WebGL2Backend(gl, null)

    await assert.rejects(
        () => backend.compileProgram('prog0', { source: 'void main() {}' }),
        err => {
            assert.ok(err instanceof ShaderDiagnostic, 'expected a ShaderDiagnostic instance')
            assert.ok(err instanceof Error, 'diagnostic must be a real Error')
            assert.equal(err.name, 'ShaderDiagnostic')
            assert.equal(err.code, 'ERR_SHADER_COMPILE')
            assert.equal(err.backend, 'webgl2')
            assert.equal(err.stage, 'compile')
            assert.equal(err.detail, log, 'legacy detail text must stay byte-identical')
            assert.deepEqual(err.messages, [
                { severity: 'error', line: 5, column: undefined, message: "'foo' : syntax error" },
                { severity: 'error', line: 12, column: undefined, message: "'bar' : undeclared identifier" },
                { severity: 'warning', line: 20, column: undefined, message: 'something dodgy' }
            ])
            assert.equal(err.source.includes('void main()'), true, 'compile diagnostics echo the offending source')
            return true
        }
    )
})

test('WebGL2 link failure surfaces a structured diagnostic with the program id', async () => {
    const log = 'ERROR: One or more attached shaders not successfully compiled'
    const gl = createStubGL({ linkOk: false, linkLog: log })
    const backend = new WebGL2Backend(gl, null)

    await assert.rejects(
        () => backend.compileProgram('prog1', { source: 'void main() {}', vertex: 'void main() {}' }),
        err => {
            assert.ok(err instanceof ShaderDiagnostic)
            assert.equal(err.code, 'ERR_SHADER_LINK')
            assert.equal(err.backend, 'webgl2')
            assert.equal(err.stage, 'link')
            assert.equal(err.program, 'prog1')
            assert.equal(err.detail, log)
            // Program info logs carry prose without line prefixes, so the
            // parser preserves them as info entries rather than dropping them.
            assert.deepEqual(err.messages, [
                { severity: 'info', line: undefined, column: undefined, message: log }
            ])
            return true
        }
    )
})

test('WebGL2 missing shader source keeps its legacy message and gains structure', async () => {
    const gl = createStubGL()
    const backend = new WebGL2Backend(gl, null)

    await assert.rejects(
        () => backend.compileProgram('prog2', {}),
        err => {
            assert.ok(err instanceof ShaderDiagnostic)
            assert.equal(err.code, 'ERR_SHADER_MISSING')
            assert.equal(err.backend, 'webgl2')
            assert.equal(err.stage, 'missing-source')
            assert.equal(err.program, 'prog2')
            assert.equal(
                err.message,
                "Shader source missing for program 'prog2'. You may need to regenerate the shader manifest.",
                'legacy message must stay byte-identical'
            )
            return true
        }
    )
})

// ---------------------------------------------------------------------------
// Part 2: GLSL info-log parser (browser/compiler string -> structured union)
// ---------------------------------------------------------------------------

test('parseGLSLInfoLog parses ERROR/WARNING lines and passes through prose', () => {
    const messages = parseGLSLInfoLog(
        'ERROR: 0:3: bad thing\n'
        + 'WARNING: 1:7: mild thing\n'
        + 'some driver prose without a prefix'
    )
    assert.deepEqual(messages, [
        { severity: 'error', line: 3, column: undefined, message: 'bad thing' },
        { severity: 'warning', line: 7, column: undefined, message: 'mild thing' },
        { severity: 'info', line: undefined, column: undefined, message: 'some driver prose without a prefix' }
    ])
})

// ---------------------------------------------------------------------------
// Part 3: WebGPU compile diagnostics
// ---------------------------------------------------------------------------

test('WebGPU compile failure surfaces one structured ShaderDiagnostic', async () => {
    const device = createStubGPUDevice({
        messages: [
            { type: 'error', lineNum: 4, linePos: 9, message: 'cannot infer type' },
            { type: 'warning', lineNum: 8, linePos: 1, message: 'unused variable' }
        ]
    })
    const backend = new WebGPUBackend(device, {
        configuration: { device },
        getConfiguration() { return this.configuration }
    })

    await assert.rejects(
        () => backend.compileProgram('wprog0', { wgsl: '@fragment\nfn main() {}' }),
        err => {
            assert.ok(err instanceof ShaderDiagnostic)
            assert.equal(err.code, 'ERR_SHADER_COMPILE')
            assert.equal(err.backend, 'webgpu')
            assert.equal(err.stage, 'compile')
            assert.equal(err.program, 'wprog0')
            assert.equal(err.detail, 'Line 4: cannot infer type',
                'legacy detail text must stay byte-identical (error entries only)')
            assert.deepEqual(err.messages, [
                { severity: 'error', line: 4, column: 9, message: 'cannot infer type' }
            ])
            return true
        }
    )
})

test('WebGPU missing WGSL source keeps its legacy detail and gains structure', async () => {
    const device = createStubGPUDevice()
    const backend = new WebGPUBackend(device, {
        configuration: { device },
        getConfiguration() { return this.configuration }
    })

    await assert.rejects(
        () => backend.compileProgram('wprog1', { glsl: 'not wgsl' }),
        err => {
            assert.ok(err instanceof ShaderDiagnostic)
            assert.equal(err.code, 'ERR_NO_WGSL_SOURCE')
            assert.equal(err.backend, 'webgpu')
            assert.equal(err.stage, 'missing-source')
            assert.equal(err.program, 'wprog1')
            assert.equal(
                err.detail,
                "No WGSL shader source found for program 'wprog1'. Available keys: glsl",
                'legacy detail text must stay byte-identical'
            )
            return true
        }
    )
})

// ---------------------------------------------------------------------------
// Part 4: WebGPU bind-group retry consumes the structured diagnostic union
// ---------------------------------------------------------------------------

function bindGroupBackend(device) {
    const backend = new WebGPUBackend(device, {
        configuration: { device },
        getConfiguration() { return this.configuration }
    })
    return { backend }
}

test('bind-group retry filters the parsed binding index through the union', async () => {
    const device = createStubGPUDevice()
    let createCalls = 0
    device.createBindGroup = descriptor => {
        createCalls++
        if (createCalls === 1) {
            throw new Error('binding index 2 not present in the bind group layout')
        }
        assert.deepEqual(descriptor.entries, [{ binding: 0, resource: {} }],
            'retry must drop the parsed problem binding')
        return { kind: 'bind-group', descriptor }
    }
    const { backend } = bindGroupBackend(device)
    const layout = { kind: 'layout' }

    const bindGroup = await backend.createBindGroupFromEntries(layout, [
        { binding: 0, resource: {} },
        { binding: 2, resource: {} }
    ])

    assert.ok(bindGroup, 'retry must succeed after filtering the parsed binding')
    assert.equal(createCalls, 2, 'exactly one retry after the binding-index diagnostic')
})

test('bind-group creation without a binding-index diagnostic is not retried', async () => {
    const device = createStubGPUDevice()
    let calls = 0
    device.createBindGroup = () => {
        calls++
        throw new Error('some unrelated validation failure')
    }
    const { backend } = bindGroupBackend(device)

    await assert.rejects(
        async () => backend.createBindGroupFromEntries({ kind: 'layout' }, [{ binding: 0, resource: {} }]),
        err => {
            assert.equal(err.message, 'some unrelated validation failure')
            return true
        }
    )
    assert.equal(calls, 1, 'unrelated errors must not enter the retry loop')
})

// ---------------------------------------------------------------------------
// Part 5: the WebGL2 uniform-block
// device-limit throw and the silent WebGL format / dimension fallbacks
// ---------------------------------------------------------------------------

test('WebGL2 uniform-block device-limit failure surfaces the structured union', async () => {
    const gl = createStubGL({
        uniformBlocks: { name: 'Scene', declaredSize: 1048576, maxBlockSize: 16384 }
    })
    const backend = new WebGL2Backend(gl, null)

    await assert.rejects(
        () => backend.compileProgram('progUB', {
            source: 'void main() {}',
            vertex: 'void main() {}',
            uniformLayout: { Scene: { slot: 0 } }
        }),
        err => {
            assert.ok(err instanceof ShaderDiagnostic,
                'expected a ShaderDiagnostic, got an ad-hoc plain-object throw')
            assert.ok(err instanceof Error)
            assert.equal(err.code, 'ERR_UNIFORM_BLOCK_TOO_LARGE')
            assert.equal(err.backend, 'webgl2')
            assert.equal(err.stage, 'uniform-block')
            assert.ok(err.program !== undefined && typeof err.program === 'object',
                'legacy throw passed the raw GL program handle; that surface is preserved')
            assert.equal(
                err.detail,
                'Uniform block Scene requires 1048576 bytes; device limit is 16384',
                'legacy detail text must stay byte-identical'
            )
            assert.deepEqual(err.messages, [
                {
                    severity: 'info',
                    line: undefined,
                    column: undefined,
                    message: 'Uniform block Scene requires 1048576 bytes; device limit is 16384'
                }
            ])
            // Legacy enumerable surface preserved for the err.detail/JSON
            // serialization fallbacks in pipeline.js/canvas.js.
            const json = JSON.parse(JSON.stringify(err))
            assert.equal(json.code, 'ERR_UNIFORM_BLOCK_TOO_LARGE')
            assert.equal(json.detail, err.detail)
            assert.ok(json.program !== undefined, 'legacy program field stays enumerable')
            return true
        }
    )
})

test('WebGL2 unknown texture format keeps the rgba8 fallback but records a structured diagnostic', () => {
    const gl = createStubGL()
    const backend = new WebGL2Backend(gl, null)

    const warnings = []
    const originalWarn = console.warn
    console.warn = message => warnings.push(String(message))
    try {
        const resolved = backend.resolveFormat('banana')
        assert.deepEqual(
            resolved,
            { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE },
            'behavior unchanged: unknown formats still resolve to rgba8'
        )

        assert.equal(backend.diagnostics.records.length, 1)
        const record = backend.diagnostics.records[0]
        assert.equal(record.code, 'ERR_UNKNOWN_FORMAT_FALLBACK')
        assert.equal(record.backend, 'webgl2')
        assert.equal(record.stage, 'texture-create')
        assert.equal(record.format, 'banana')
        assert.equal(record.fallback, 'rgba8')

        backend.resolveFormat('banana')
        assert.equal(backend.diagnostics.records.length, 1, 'the same fallback is deduplicated')
        assert.equal(warnings.length, 1, 'the warning is emitted once per unknown format')

        backend.resolveFormat('rgba16f')
        assert.equal(backend.diagnostics.records.length, 1, 'known formats add no diagnostic')

        backend.resolveFormat(undefined)
        assert.equal(backend.diagnostics.records.length, 1, 'an absent format is the default, not a fallback')
    } finally {
        console.warn = originalWarn
    }
})

test('WebGL2 resolves the WebGPU spellings of supported formats without a fallback', () => {
    // filter/bloom (rgba16float) and points/buddhabrot (rgba32float) used to
    // fall back to rgba8 on WebGL2 only.
    const gl = createStubGL()
    const backend = new WebGL2Backend(gl, null)
    const originalWarn = console.warn
    const warnings = []
    console.warn = message => warnings.push(String(message))
    try {
        const pairs = [
            ['rgba8unorm', 'rgba8'], ['rgba16float', 'rgba16f'], ['rgba32float', 'rgba32f'],
            ['r8unorm', 'r8'], ['r16float', 'r16f'], ['r32float', 'r32f'], ['rg32float', 'rg32f'],
        ]
        for (const [alias, canonical] of pairs) {
            assert.deepEqual(backend.resolveFormat(alias), backend.resolveFormat(canonical), alias)
        }
        assert.equal(backend.diagnostics.records.length, 0, 'no fallback diagnostic')
        assert.deepEqual(warnings, [], 'no fallback warning')
    } finally {
        console.warn = originalWarn
    }
})

test('Pipeline unknown dimension form keeps the screen-size fallback but records a structured diagnostic', () => {
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, {})

    const warnings = []
    const originalWarn = console.warn
    console.warn = message => warnings.push(String(message))
    try {
        assert.equal(
            pipeline.resolveDimension('zoom', 1000),
            1000,
            'behavior unchanged: unknown forms resolve to screen size'
        )
        assert.equal(pipeline.diagnostics.records.length, 1)
        const record = pipeline.diagnostics.records[0]
        assert.equal(record.code, 'ERR_DIMENSION_FALLBACK')
        assert.equal(record.stage, 'dimension')
        assert.equal(record.spec, 'zoom')
        assert.equal(record.fallback, 'screen')

        pipeline.resolveDimension('zoom', 1000)
        assert.equal(pipeline.diagnostics.records.length, 1, 'the same fallback is deduplicated')
        assert.equal(warnings.length, 1, 'the warning is emitted once per unknown spec')

        pipeline.resolveDimension({ bogus: true }, 1000)
        assert.equal(pipeline.diagnostics.records.length, 2, 'each distinct unknown form is recorded once')

        for (const spec of ['screen', 'auto', 'input', 'resolution', 64, '50%', { param: 'x' }, { screenDivide: 'z' }, { scale: 0.5 }, undefined, null]) {
            pipeline.resolveDimension(spec, 1000)
        }
        assert.equal(pipeline.diagnostics.records.length, 2, 'recognized forms and absent specs add no diagnostic')
        assert.equal(warnings.length, 2)
    } finally {
        console.warn = originalWarn
    }
})

// ---------------------------------------------------------------------------
// Part 6: the runtime resource and device-validation bypass paths — WebGL2
// missing-FBO/MRT warnings, post-draw gl.getError() draining, and WebGPU
// `uncapturederror` — recorded (non-throwing) in backend.diagnostics
// ---------------------------------------------------------------------------

test('WebGL2 missing render-target paths record structured diagnostics without changing behavior', () => {
    const gl = createStubGL()
    const backend = new WebGL2Backend(gl, null)
    backend.programs.set('prog', { handle: {} })
    backend.textures.set('t1', { handle: {}, width: 8, height: 8 })
    const state = {}

    const warnings = []
    const originalWarn = console.warn
    console.warn = (...args) => warnings.push(args.map(String).join(' '))
    try {
        // Single-output pass whose FBO was never created
        backend.executePass({ id: 'p1', program: 'prog', outputs: { color: 't1' } }, state)
        // MRT pass whose output textures were never created
        backend.executePass({ id: 'p2', program: 'prog', outputs: { a: 't9', b: 't10' }, drawBuffers: 2 }, state)

        assert.equal(backend.diagnostics.records.length, 3)
        assert.deepEqual(
            { ...backend.diagnostics.records[0] },
            {
                code: 'ERR_MISSING_RENDER_TARGET',
                backend: 'webgl2',
                stage: 'render',
                kind: 'fbo',
                pass: 'p1',
                output: 't1'
            }
        )
        assert.deepEqual(
            { ...backend.diagnostics.records[1] },
            {
                code: 'ERR_MISSING_RENDER_TARGET',
                backend: 'webgl2',
                stage: 'render',
                kind: 'mrt',
                pass: 'p2',
                output: 't9'
            }
        )
        assert.deepEqual(
            { ...backend.diagnostics.records[2] },
            {
                code: 'ERR_MISSING_RENDER_TARGET',
                backend: 'webgl2',
                stage: 'render',
                kind: 'mrt',
                pass: 'p2',
                output: 't10'
            }
        )

        // Legacy console behavior unchanged: every occurrence still warns.
        const firstRound = warnings.length
        assert.equal(firstRound, 3, 'one warn per missing target (1 fbo + 2 mrt)')
        backend.executePass({ id: 'p1', program: 'prog', outputs: { color: 't1' } }, state)
        backend.executePass({ id: 'p2', program: 'prog', outputs: { a: 't9', b: 't10' }, drawBuffers: 2 }, state)
        assert.equal(warnings.length, firstRound * 2, 'warnings still fire on every occurrence')
        assert.equal(backend.diagnostics.records.length, 3, 'records are deduplicated per target')
    } finally {
        console.warn = originalWarn
    }
})

test('WebGL2 post-draw GL errors record a structured diagnostic alongside the drained log', () => {
    const gl = createStubGL({ getErrorValues: [0, 1284] })
    const backend = new WebGL2Backend(gl, null)
    backend.programs.set('prog', { handle: {} })
    backend.textures.set('t1', { handle: {}, width: 8, height: 8 })
    // Arm the error check through the public frame entry point
    backend.glErrorCheckFrames = 1
    backend.beginFrame()

    const errors = []
    const originalError = console.error
    console.error = (...args) => errors.push(args.map(String).join(' '))
    try {
        backend.executePass({ id: 'p3', program: 'prog', outputs: { color: 't1' }, effectKey: 'synth/noise' }, {})

        assert.equal(errors.filter(m => m.includes('WebGL Error 1284 in pass p3')).length, 1,
            'the legacy per-pass console error is unchanged')
        assert.equal(backend.diagnostics.records.length, 2,
            'the missing-FBO record and the post-draw GL error record')
        const record = backend.diagnostics.records[1]
        assert.equal(record.code, 'ERR_GL_ERROR')
        assert.equal(record.backend, 'webgl2')
        assert.equal(record.stage, 'render')
        assert.equal(record.pass, 'p3')
        assert.equal(record.effect, 'synth/noise')
        assert.equal(record.program, 'prog')
        assert.equal(record.output, 't1')
        assert.equal(record.error, 1284)
    } finally {
        console.error = originalError
    }
})

test('WebGPU uncapturederror device validation records a structured diagnostic', () => {
    const device = createStubGPUDevice()
    const backend = new WebGPUBackend(device, {
        configuration: { device },
        getConfiguration() { return this.configuration }
    })

    const errors = []
    const originalError = console.error
    console.error = (...args) => errors.push(args.map(String).join(' '))
    try {
        assert.ok(device.listeners['uncapturederror'], 'the uncapturederror listener stays registered')
        device.listeners['uncapturederror']({ error: { message: 'Validation failed: bind group mismatch' } })

        assert.equal(errors.length, 1, 'the legacy console message is unchanged')
        assert.equal(errors[0], 'WebGPU uncaptured error: Validation failed: bind group mismatch')
        assert.equal(backend.diagnostics.records.length, 1)
        const record = backend.diagnostics.records[0]
        assert.equal(record.code, 'ERR_DEVICE_VALIDATION')
        assert.equal(record.backend, 'webgpu')
        assert.equal(record.stage, 'device-validation')
        assert.equal(record.detail, 'Validation failed: bind group mismatch')
    } finally {
        console.error = originalError
    }
})

// ---------------------------------------------------------------------------

test('WebGPU missing render targets record the same structured diagnostic as WebGL2', () => {
    const device = createStubGPUDevice()
    const backend = new WebGPUBackend(device, {
        configuration: { device },
        getConfiguration() { return this.configuration }
    })
    const warnings = []
    const originalWarn = console.warn
    console.warn = message => warnings.push(String(message))
    try {
        // Render surface write texture missing: the storage fallback is used.
        backend.storageTextures = new Map([['outputStorage_1280x720', { view: 'fallback-view' }]])
        const state = { graph: { renderSurface: 'o0' }, writeSurfaces: {} }
        assert.equal(backend.getOutputStorageView(state), 'fallback-view', 'fallback behavior unchanged')
        backend.getOutputStorageView(state)

        // Buffer-copy output texture missing.
        backend.storageBuffers.set('output_buffer', { buffer: {} })
        backend.copyBufferToTexture({ writeSurfaces: {} }, 'nope')

        assert.equal(warnings.length, 3, 'the legacy console warnings still fire on every occurrence')
        assert.deepEqual(
            backend.diagnostics.records.map(r => [r.code, r.backend, r.stage, r.kind, r.output, r.pass]),
            [
                ['ERR_MISSING_RENDER_TARGET', 'webgpu', 'render', 'storage-surface', 'o0', null],
                ['ERR_MISSING_RENDER_TARGET', 'webgpu', 'render', 'copy-output', 'nope', null],
            ],
            'one deduplicated record per missing target'
        )
    } finally {
        console.warn = originalWarn
    }
})

test('structured diagnostics serialize their legacy fields', () => {
    const diagnostic = new ShaderDiagnostic({
        code: 'ERR_SHADER_COMPILE',
        backend: 'webgl2',
        stage: 'compile',
        detail: 'boom',
        messages: []
    })
    const json = JSON.parse(JSON.stringify(diagnostic))
    assert.equal(json.code, 'ERR_SHADER_COMPILE')
    assert.equal(json.detail, 'boom')
    assert.equal(json.backend, 'webgl2')
    assert.equal(json.stage, 'compile')
})

test('WebGL2Backend.injectDefines strips active #version directives without corrupting comments', () => {
    const gl2 = Object.create(WebGL2Backend.prototype)

    const spaced = gl2.injectDefines('#  version 300 es\nvoid main() {}', { FOO: 1 })
    assert.equal((spaced.match(/#\s*version\b/g) || []).length, 1)
    assert.ok(spaced.startsWith('#version 300 es\nprecision highp float;\nprecision highp int;\n#define FOO 1\n'))
    assert.ok(spaced.endsWith('\nvoid main() {}'))

    const multilineComment = gl2.injectDefines(
        '/* note\n#version 300 es */\n#version 300 es\nvoid main() {}',
        { FOO: 1 }
    )
    assert.ok(multilineComment.includes('/* note\n#version 300 es */'), 'multiline block comment stays intact and closed')
    assert.equal(
        multilineComment,
        '#version 300 es\nprecision highp float;\nprecision highp int;\n#define FOO 1\n/* note\n#version 300 es */\n\nvoid main() {}'
    )

    const inlineComment = gl2.injectDefines('/* header */ #version 300 es\nvoid main() {}', { FOO: 1 })
    assert.ok(inlineComment.includes('/* header */'), 'leading inline block comment stays intact')
    assert.equal((inlineComment.match(/#\s*version\b/g) || []).length, 1)

    const lineComment = gl2.injectDefines('// #version 300 es\n#\t/* c */ version 300 es // keep\nvoid main() {}', { FOO: 1 })
    assert.ok(lineComment.includes('// #version 300 es\n'), 'line comment stays untouched')
    assert.ok(lineComment.includes('// keep\n'), 'trailing line comment stays untouched')
    assert.equal(
        lineComment.replace(/^\/\/.*$/gm, '').match(/#\s*version\b/g)?.length,
        1
    )
})

test('WebGPUBackend.injectDefines places injected consts after leading WGSL global directives', () => {
    const gpu = Object.create(WebGPUBackend.prototype)

    const withDirectives = gpu.injectDefines(
        'enable f16;\ndiagnostic(off, derivative_uniformity);\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
        { MODE: 2 }
    )
    assert.equal(
        withDirectives,
        'enable f16;\ndiagnostic(off, derivative_uniformity);\nconst MODE: i32 = 2;\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }'
    )

    const withCommentsAndRequires = gpu.injectDefines(
        '/* outer /* nested */ comment */\n// header\nrequires readonly_and_readwrite_storage_textures; // ext\nenable /* half */ f16;\n/* body */\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
        { FLAG: true }
    )
    assert.equal(
        withCommentsAndRequires,
        '/* outer /* nested */ comment */\n// header\nrequires readonly_and_readwrite_storage_textures; // ext\nenable /* half */ f16;\nconst FLAG: bool = true;\n/* body */\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }'
    )

    const noDirectives = gpu.injectDefines(
        '@diagnostic(off, derivative_uniformity)\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
        { MODE: 1 }
    )
    assert.ok(noDirectives.startsWith('const MODE: i32 = 1;\n@diagnostic('))
})

test('WebGL2Backend.injectDefines preserves the body and a single version across bare CR', () => {
    const gl2 = Object.create(WebGL2Backend.prototype)
    for (const banner of ['', '// header\r']) {
        const result = gl2.injectDefines(banner + '#version 300 es\rvoid main() {}', { MODE: 2 })
        assert.equal(result.match(/#version/g)?.length, 1)
        assert.ok(result.endsWith(banner + '\rvoid main() {}'))
    }
})

test('WebGPUBackend.injectDefines recognizes bare CR before, inside and between directives', () => {
    const gpu = Object.create(WebGPUBackend.prototype)
    for (const prefix of [
        '// header\renable f16;\r',
        'enable // comment\rf16;\r',
        'enable f16;\r// header\rdiagnostic(off, derivative_uniformity); // keep\r'
    ]) {
        const result = gpu.injectDefines(prefix + 'fn main() {}', { MODE: 2 })
        assert.equal(result, prefix + 'const MODE: i32 = 2;\nfn main() {}')
    }
})

test('injectDefines rejects invalid keys, non-finite numbers, out-of-range i32, newlines, and non-primitive values with ShaderDiagnostic', () => {
    const gl2 = Object.create(WebGL2Backend.prototype)
    const gpu = Object.create(WebGPUBackend.prototype)

    const assertRejectsDiagnostic = (fn, backend) => {
        assert.throws(fn, (err) => {
            assert.ok(err instanceof ShaderDiagnostic)
            assert.equal(err.code, DIAGNOSTIC_CODES.COMPILE)
            assert.equal(err.backend, backend)
            assert.equal(err.stage, 'compile')
            return true
        })
    }

    assert.equal(
        gpu.injectDefines('fn main() {}', { FLAG: true, COUNT: -2147483648, MAX_I: 2147483647, SCALE: 1.5, EXPR: 'vec2f(1.0)' }),
        'const FLAG: bool = true;\nconst COUNT: i32 = -2147483648;\nconst MAX_I: i32 = 2147483647;\nconst SCALE: f32 = 1.5;\nconst EXPR = vec2f(1.0);\nfn main() {}'
    )
    assert.equal(
        gl2.injectDefines('void main() {}', { FLAG: false, COUNT: 3, SCALE: 0.5, EXPR: 'vec2(1.0)' }),
        '#version 300 es\nprecision highp float;\nprecision highp int;\n#define FLAG false\n#define COUNT 3\n#define SCALE 0.5\n#define EXPR vec2(1.0)\nvoid main() {}'
    )

    for (const [label, defines] of [
        ['space in key', { 'BAD KEY': 1 }],
        ['newline in key', { 'BAD\nKEY': 1 }],
        ['leading digit key', { '1BAD': 1 }],
        ['NaN', { X: NaN }],
        ['Infinity', { X: Infinity }],
        ['-Infinity', { X: -Infinity }],
        ['newline in value', { X: '1\n#define EVIL 2' }],
        ['CR in value', { X: '1\r// evil' }],
        ['symbol', { X: Symbol('s') }],
        ['null-proto object', { X: Object.create(null) }],
        ['null', { X: null }],
        ['undefined', { X: undefined }]
    ]) {
        assertRejectsDiagnostic(() => gl2.injectDefines('void main() {}', defines), 'webgl2')
        assertRejectsDiagnostic(() => gpu.injectDefines('fn main() {}', defines), 'webgpu')
        assert.ok(label.length > 0)
    }

    assertRejectsDiagnostic(() => gpu.injectDefines('fn main() {}', { X: 2147483648 }), 'webgpu')
    assertRejectsDiagnostic(() => gpu.injectDefines('fn main() {}', { X: -2147483649 }), 'webgpu')
})

test('parseGLSLInfoLog parses CRLF and CR line endings without trailing carriage returns', () => {
    const messages = parseGLSLInfoLog(
        'ERROR: 0:12: undeclared\r\n'
        + 'WARNING: 1:4: shadowed\r'
        + 'extra info\r\n'
    )
    assert.deepEqual(messages, [
        { severity: 'error', line: 12, column: undefined, message: 'undeclared' },
        { severity: 'warning', line: 4, column: undefined, message: 'shadowed' },
        { severity: 'info', line: undefined, column: undefined, message: 'extra info' }
    ])
})

test('DiagnosticCollector enforces a bounded finite positive integer cap on invalid cap inputs', () => {
    for (const badCap of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -5, '10', null]) {
        const col = new DiagnosticCollector(badCap)
        assert.ok(Number.isInteger(col.cap) && col.cap > 0, `invalid cap ${String(badCap)} normalizes to positive integer`)
        for (let i = 0; i < col.cap + 25; i++) col.add({ i })
        assert.equal(col.records.length, col.cap, `records stay bounded for cap ${String(badCap)}`)
        assert.equal(col.records[col.records.length - 1].i, col.cap + 24)
    }

    const fractional = new DiagnosticCollector(3.9)
    assert.equal(fractional.cap, 3)
    for (let i = 0; i < 6; i++) fractional.add({ i })
    assert.equal(fractional.records.length, 3)
    assert.deepEqual(fractional.records.map(r => r.i), [3, 4, 5])
})

test('toDiagnostic parses legacy detail when there is no useful message', () => {
    const detail = 'ERROR: 0:9: bad value'
    const context = { backend: 'webgl2', stage: 'compile' }
    const diagnostic = toDiagnostic({ detail }, context)
    assert.equal(diagnostic.detail, detail)
    assert.deepEqual(diagnostic.messages, toDiagnostic(new Error(detail), context).messages)
    assert.equal(toDiagnostic({ message: 'first', detail }, context).detail, 'first')
    assert.equal(toDiagnostic({ message: '', detail }, context).detail, detail)
    assert.doesNotThrow(() => toDiagnostic({ get detail() { throw new Error('unavailable') } }, context))
})

test('ShaderDiagnostic, parseWebGPUCompilationMessages, and toDiagnostic guard missing or null arguments', () => {
    const emptyDiag = new ShaderDiagnostic()
    assert.ok(emptyDiag instanceof ShaderDiagnostic)
    assert.equal(emptyDiag.detail, '')
    assert.deepEqual(emptyDiag.messages, [])

    const nullDiag = new ShaderDiagnostic(null)
    assert.ok(nullDiag instanceof ShaderDiagnostic)
    assert.equal(nullDiag.detail, '')
    assert.deepEqual(nullDiag.messages, [])

    const gpuMessages = parseWebGPUCompilationMessages([
        null,
        undefined,
        42,
        { type: 'error', lineNum: 2, linePos: 7, message: 'bad' }
    ])
    assert.deepEqual(gpuMessages, [
        { severity: 'error', line: 2, column: 7, message: 'bad' }
    ])

    const d1 = toDiagnostic(new Error('x'))
    assert.ok(d1 instanceof ShaderDiagnostic)
    assert.equal(d1.detail, 'x')
    assert.equal(d1.backend, undefined)
    assert.equal(d1.stage, undefined)

    const d2 = toDiagnostic(new Error('ERROR: 0:9: boom\r\n'), null)
    assert.ok(d2 instanceof ShaderDiagnostic)
    assert.deepEqual(d2.messages, [
        { severity: 'error', line: 9, column: undefined, message: 'boom' }
    ])
})

test('GAP-321: toDiagnostic stringifies null-prototype objects, symbols, throwing toString, and primitives without throwing', () => {
    const nullProto = Object.create(null)
    const dNullProto = toDiagnostic(nullProto, { backend: 'webgl2', stage: 'compile' })
    assert.ok(dNullProto instanceof ShaderDiagnostic)
    assert.equal(dNullProto.backend, 'webgl2')
    assert.equal(dNullProto.stage, 'compile')
    assert.equal(typeof dNullProto.detail, 'string')
    assert.ok(dNullProto.detail.length > 0)

    const nullProtoWithMsg = Object.assign(Object.create(null), { message: 'explicit msg' })
    const dNullProtoMsg = toDiagnostic(nullProtoWithMsg, { backend: 'webgpu', stage: 'compile' })
    assert.equal(dNullProtoMsg.detail, 'explicit msg')

    const throwingToString = { toString() { throw new Error('cannot stringify') } }
    const dThrowing = toDiagnostic(throwingToString, { backend: 'webgl2', stage: 'link' })
    assert.ok(dThrowing instanceof ShaderDiagnostic)
    assert.equal(typeof dThrowing.detail, 'string')

    const dSym = toDiagnostic(Symbol('gpu-err'), { backend: 'webgpu', stage: 'bind' })
    assert.ok(dSym instanceof ShaderDiagnostic)
    assert.equal(dSym.detail, 'Symbol(gpu-err)')

    for (const [val, expected] of [[null, 'null'], [undefined, 'undefined'], [42, '42'], ['plain', 'plain']]) {
        const d = toDiagnostic(val, { backend: 'webgl2', stage: 'compile' })
        assert.ok(d instanceof ShaderDiagnostic)
        assert.equal(d.detail, expected)
    }
})

test('ShaderDiagnostic safely formats null-prototype, symbol, and unformattable detail values', () => {
    const nullProto = Object.create(null)
    const dNullProto = new ShaderDiagnostic({ code: 'ERR', backend: 'webgl2', stage: 'compile', detail: nullProto })
    assert.equal(dNullProto.detail, '[object Object]')
    assert.equal(dNullProto.message, '[object Object]')

    const dSym = new ShaderDiagnostic({ code: 'ERR', backend: 'webgpu', stage: 'compile', detail: Symbol('detail-sym') })
    assert.equal(dSym.detail, 'Symbol(detail-sym)')
    assert.equal(dSym.message, 'Symbol(detail-sym)')

    const throwingToString = { toString() { throw new Error('toString boom') } }
    const dThrowing = new ShaderDiagnostic({ code: 'ERR', backend: 'webgl2', stage: 'link', detail: throwingToString })
    assert.equal(dThrowing.detail, '[object Object]')

    const unformattable = {
        toString() { throw new Error('toString boom') },
        get [Symbol.toStringTag]() { throw new Error('tag boom') }
    }
    const dUnformattable = new ShaderDiagnostic({ code: 'ERR', backend: 'webgpu', stage: 'bind', detail: unformattable })
    assert.equal(dUnformattable.detail, '[Unformattable error]')

    assert.equal(new ShaderDiagnostic({ detail: null }).detail, '')
    assert.equal(new ShaderDiagnostic({ detail: undefined }).detail, '')
})

test('WebGL2Backend resolves two-channel texture aliases without an RGBA fallback', () => {
    const backend = Object.create(WebGL2Backend.prototype)
    const gl = { RG8: 1, RG16F: 2, RG: 3, UNSIGNED_BYTE: 4, HALF_FLOAT: 5 }
    Object.assign(backend, { gl, _warnedFormatFallbacks: new Set(), diagnostics: new DiagnosticCollector() })
    for (const format of ['rg8', 'rg8unorm', 'rg16f', 'rg16float']) {
        const half = format.startsWith('rg16')
        assert.deepEqual(backend.resolveFormat(format), {
            internalFormat: half ? gl.RG16F : gl.RG8,
            format: gl.RG,
            type: half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE
        })
    }
    assert.equal(backend._warnedFormatFallbacks.size, 0)
})

test('WebGL2Backend uploads unsigned scalar and signed, unsigned and boolean vectors', () => {
    const backend = Object.create(WebGL2Backend.prototype)
    const calls = []
    const gl = { UNSIGNED_INT: 1, uniform1ui: (loc, v) => calls.push([loc, v]) }
    backend._setUniform(gl, { type: gl.UNSIGNED_INT, location: 7 }, -1)
    assert.deepEqual(calls.shift(), [7, 0xffffffff])
    for (const kind of ['INT', 'UNSIGNED_INT', 'BOOL']) {
        for (const n of [2, 3, 4]) {
            const type = kind + '_VEC' + n
            gl[type] = type
            const fn = 'uniform' + n + (kind === 'UNSIGNED_INT' ? 'uiv' : 'iv')
            gl[fn] = (loc, data) => calls.push([fn, loc, Array.from(data)])
            const input = kind === 'BOOL' ? [true, false, true, false] : [-1, 1.7, 3, 4]
            const expected = kind === 'BOOL' ? [1, 0, 1, 0] : [kind === 'INT' ? -1 : 0xffffffff, 2, 3, 4]
            backend._setUniform(gl, { type, location: n }, input)
            assert.deepEqual(calls.shift(), [fn, n, expected.slice(0, n)])
        }
    }
    backend._setUniform(gl, { type: gl.INT_VEC2, location: 1 }, new Float32Array([1.9, -2.9]), true, true)
    assert.deepEqual(calls.shift(), ['uniform2iv', 1, [1, -2]])
    backend._setUniform(gl, { type: gl.BOOL_VEC3, location: 2 }, true)
    assert.deepEqual(calls.shift(), ['uniform3iv', 2, [1, 1, 1]])
})

test('GAP-356: WebGL2Backend.resolveFormat formats null-prototype/unformattable inputs and _setUniform excludes DataView and BigInt typed arrays', () => {
    const calls = []
    const gl = {
        RGBA8: 1,
        RGBA: 2,
        UNSIGNED_BYTE: 3,
        FLOAT_VEC2: 4,
        FLOAT_VEC3: 5,
        FLOAT_VEC4: 6,
        uniform2fv: (loc, arr) => calls.push(['vec2', loc, Array.from(arr)]),
        uniform3fv: (loc, arr) => calls.push(['vec3', loc, Array.from(arr)]),
        uniform4fv: (loc, arr) => calls.push(['vec4', loc, Array.from(arr)])
    }
    const backend = Object.create(WebGL2Backend.prototype)
    backend.gl = gl
    backend._warnedFormatFallbacks = new Set()
    backend.diagnostics = new DiagnosticCollector()
    backend._vec2Buf = new Float32Array(2)
    backend._vec3Buf = new Float32Array(3)
    backend._vec4Buf = new Float32Array(4)

    const np = Object.create(null)
    const unformattable = {
        toString() { throw new Error('toString boom') },
        get [Symbol.toStringTag]() { throw new Error('tag boom') }
    }
    const fallback = { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE }
    assert.deepEqual(backend.resolveFormat(np), fallback)
    assert.deepEqual(backend.resolveFormat(unformattable), fallback)
    assert.deepEqual(backend.resolveFormat(Symbol('fmt')), fallback)
    const diags = backend.diagnostics.records.filter(d => d.code === 'ERR_UNKNOWN_FORMAT_FALLBACK')
    assert.equal(diags.length, 3)

    const dv = new DataView(new ArrayBuffer(16))
    const b64 = new BigInt64Array([1n, 2n, 3n, 4n])
    const bu64 = new BigUint64Array([1n, 2n, 3n, 4n])
    backend._setUniform(gl, { type: gl.FLOAT_VEC2, location: 1 }, dv, true, false)
    assert.equal(calls.length, 1)
    assert.ok(calls[0][2].every(Number.isNaN), 'DataView must not be unpacked as [0, 0] for FLOAT_VEC2')

    backend._setUniform(gl, { type: gl.FLOAT_VEC3, location: 2 }, b64, true, false)
    assert.equal(calls.length, 2)
    assert.ok(calls[1][2].every(Number.isNaN), 'BigInt64Array must not throw or unpack for FLOAT_VEC3')

    backend._setUniform(gl, { type: gl.FLOAT_VEC4, location: 3 }, bu64, true, false)
    assert.equal(calls.length, 3)
    assert.ok(calls[2][2].every(Number.isNaN), 'BigUint64Array must not throw or unpack for FLOAT_VEC4')

    backend._setUniform(gl, { type: gl.FLOAT_VEC3, location: 4 }, new Float32Array([1, 2, 3]), true, false)
    assert.deepEqual(calls[3], ['vec3', 4, [1, 2, 3]])
})

test('GAP-356: WebGPUBackend._onUncapturedError guards null/null-prototype events and createFrameExportQueue(null) defaults options', () => {
    let listener = null
    const mockDevice = {
        queue: {},
        addEventListener: (ev, fn) => {
            if (ev === 'uncapturederror') listener = fn
        }
    }
    const backend = new WebGPUBackend(mockDevice, {})
    assert.equal(typeof listener, 'function')

    const np = Object.create(null)
    const unformattable = {
        toString() { throw new Error('boom') },
        get [Symbol.toStringTag]() { throw new Error('tag boom') }
    }
    assert.doesNotThrow(() => listener(null))
    assert.doesNotThrow(() => listener(undefined))
    assert.doesNotThrow(() => listener({ error: np }))
    assert.doesNotThrow(() => listener({ error: { message: np } }))
    assert.doesNotThrow(() => listener({ error: unformattable }))
    assert.doesNotThrow(() => listener({ error: { message: 'explicit message' } }))

    const diags = backend.diagnostics.records.filter(d => d.code === 'ERR_DEVICE_VALIDATION')
    assert.equal(diags.length, 6)
    assert.equal(diags[5].detail, 'explicit message')

    const queueFromNull = backend.createFrameExportQueue(null)
    assert.ok(queueFromNull && typeof queueFromNull.close === 'function')
    const queueFromPrim = backend.createFrameExportQueue(42)
    assert.ok(queueFromPrim && typeof queueFromPrim.close === 'function')
})

test('toDiagnostic handles throwing err.message getter without throwing', () => {
    const throwingMsg = {
        get message() { throw new Error('boom-msg') },
        toString() { return 'fallback-detail' }
    }
    const diag = toDiagnostic(throwingMsg, { backend: 'webgl2', stage: 'compile', program: 'p0' })
    assert.ok(diag instanceof ShaderDiagnostic)
    assert.equal(diag.detail, 'fallback-detail')
    assert.equal(diag.backend, 'webgl2')
    assert.equal(diag.stage, 'compile')

    const toxicAll = Object.create(null)
    Object.defineProperty(toxicAll, 'message', { get() { throw new Error('boom-msg') } })
    Object.defineProperty(toxicAll, Symbol.toStringTag, { get() { throw new Error('boom-tag') } })
    const diag2 = toDiagnostic(toxicAll, { backend: 'webgpu', stage: 'link' })
    assert.ok(diag2 instanceof ShaderDiagnostic)
    assert.equal(diag2.detail, '[Unformattable error]')
})

test('parseGLSLInfoLog and parseDiagnosticText reject unsafe and overflowing integers (GAP-700)', () => {
    const overflow = '9'.repeat(400)

    const glslOverflow = parseGLSLInfoLog(`ERROR: 0:${overflow}: boom`)
    assert.equal(glslOverflow.length, 1)
    assert.equal(glslOverflow[0].severity, 'error')
    assert.equal(glslOverflow[0].line, undefined)

    const glslUnsafe = parseGLSLInfoLog('ERROR: 0:9007199254740993: boom')
    assert.equal(glslUnsafe.length, 1)
    assert.equal(glslUnsafe[0].line, undefined)

    const glslValid = parseGLSLInfoLog('WARNING: 0:42: check precision')
    assert.equal(glslValid[0].line, 42)

    const bindOverflow = parseDiagnosticText(`binding index ${overflow} not present`)
    assert.equal(bindOverflow.stage, undefined)
    assert.equal(bindOverflow.bindingIndex, undefined)

    const bindUnsafe = parseDiagnosticText('binding index 9007199254740993 not present')
    assert.equal(bindUnsafe.stage, undefined)
    assert.equal(bindUnsafe.bindingIndex, undefined)

    const bindValid = parseDiagnosticText('binding index 7 not present')
    assert.equal(bindValid.stage, 'bind')
    assert.equal(bindValid.bindingIndex, 7)
})

test('GAP-772: Backend byte-layout helpers require own properties', () => {
    const backend = new Backend({})
    backend._resolveUniformAlias = (name, uniforms) => (
        Object.hasOwn(uniforms, name) ? uniforms[name] : undefined
    )

    assert.equal(backend._isByteLayout(Object.create({ type: 'byte', layout: [] })), false)
    assert.equal(backend._isByteLayout(Object.assign(Object.create({ type: 'byte' }), { layout: [] })), false)
    assert.equal(backend._isByteLayout(Object.assign(Object.create({ layout: [] }), { type: 'byte' })), false)
    assert.equal(backend._isByteLayout({ type: 'byte', layout: [] }), true)

    const entriesInhStructSize = []
    Object.setPrototypeOf(entriesInhStructSize, Object.assign(Object.create(Array.prototype), { structSize: 64 }))
    assert.equal(backend._byteLayoutSize(entriesInhStructSize), 16)
    assert.equal(backend._byteLayoutSize([Object.create({ offset: 32, size: 16 })]), 16)
    assert.equal(backend._byteLayoutSize([{ offset: 32, size: 16 }]), 48)
    const entriesOwnStructSize = []
    entriesOwnStructSize.structSize = 64
    assert.equal(backend._byteLayoutSize(entriesOwnStructSize), 64)

    const buf = new ArrayBuffer(16)
    const view = new DataView(buf)
    backend._writeByteUniforms(view, { x: 1.5, y: [2.0, 3.0] }, [
        Object.create({ name: 'x', offset: 0, size: 4, type: 'f32' }),
        Object.assign(Object.create({ name: 'x' }), { offset: 0, size: 4, type: 'f32' }),
        Object.assign(Object.create({ offset: 0 }), { name: 'x', size: 4, type: 'f32' }),
        Object.assign(Object.create({ size: 4 }), { name: 'x', offset: 0, type: 'f32' }),
        Object.assign(Object.create({ type: 'i32' }), { name: 'x', offset: 4, size: 4 }),
        Object.assign(Object.create({ components: 1 }), { name: 'y', offset: 8, size: 8, type: 'vec2<f32>' }),
    ])
    assert.equal(view.getFloat32(0, true), 0)
    // Inherited type 'i32' must not force integer rounding; falls back to f32 write
    assert.equal(view.getFloat32(4, true), 1.5)
    // Inherited components=1 must not truncate vec2<f32>
    assert.equal(view.getFloat32(8, true), 2.0)
    assert.equal(view.getFloat32(12, true), 3.0)

    const ownBuf = new ArrayBuffer(16)
    const ownView = new DataView(ownBuf)
    backend._writeByteUniforms(ownView, { x: 1.5 }, [{ name: 'x', offset: 0, size: 4, type: 'f32' }])
    assert.equal(ownView.getFloat32(0, true), 1.5)
})

test('GAP-829: validateDefineEntry tolerates null options and requires own checkInt32', () => {
    assert.doesNotThrow(() => validateDefineEntry('FOO', 2147483648, 'webgpu', null))
    assert.doesNotThrow(() => validateDefineEntry('FOO', 2147483648, 'webgpu', undefined))
    assert.doesNotThrow(() => validateDefineEntry('FOO', 2147483648, 'webgpu', Object.create({ checkInt32: true })))

    Object.prototype.checkInt32 = true
    try {
        assert.doesNotThrow(() => validateDefineEntry('FOO', 2147483648, 'webgpu', {}))
        assert.doesNotThrow(() => validateDefineEntry('FOO', 2147483648, 'webgpu', { checkInt32: undefined }))
        assert.throws(() => validateDefineEntry('FOO', 2147483648, 'webgpu', { checkInt32: true }), ShaderDiagnostic)
    } finally {
        delete Object.prototype.checkInt32
    }
})

test('GPU diagnostics bound live entry counts and keep WebIDL fields without Object.prototype defaults', () => {
    let reads = 0
    const entries = new Proxy([{ type: 'warning', message: 'warning' }], {
        get(target, key) {
            if (key === 'length' && ++reads > 1) throw new Error('live length')
            return target[key]
        }
    })
    const saved = Object.getOwnPropertyDescriptor(Object.prototype, 'lineNum')
    let parsed
    try {
        Object.defineProperty(Object.prototype, 'lineNum', { value: 33, configurable: true })
        parsed = parseWebGPUCompilationMessages(entries)
    } finally {
        if (saved) Object.defineProperty(Object.prototype, 'lineNum', saved)
        else delete Object.prototype.lineNum
    }
    assert.equal(reads, 1)
    assert.equal(parsed[0].line, undefined)
    const invalid = new Proxy([], { get(_, key) {
        if (key === 'length') return 1.5
        throw new Error('invalid index')
    }, getOwnPropertyDescriptor() { throw new Error('invalid slot') } })
    assert.deepEqual(parseWebGPUCompilationMessages(invalid), [])
    const view = Object.assign(new Uint8Array(1), { message: 'ignored' })
    assert.deepEqual(parseWebGPUCompilationMessages([view]), [])
})

test('GLSL log parsing and capped diagnostics use own slots without inherited list operations', () => {
    const collector = new DiagnosticCollector(1)
    const original = Array.prototype[Symbol.iterator]
    let messages
    try {
        Array.prototype[Symbol.iterator] = () => { throw new Error('inherited log iterator') }
        messages = parseGLSLInfoLog('ERROR: 0:7: first\r\nWARNING: 0:8: second')
    } finally {
        Array.prototype[Symbol.iterator] = original
    }
    const fail = () => { throw new Error('inherited diagnostic operation') }
    collector.records.push = collector.records.shift = fail
    collector.add(messages[0])
    collector.add(messages[1])
    assert.equal(collector.records.length, 1)
    assert.equal(collector.records[0].line, 8)
})
