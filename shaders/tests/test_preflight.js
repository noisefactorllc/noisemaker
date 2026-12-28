/**
 * Regression test for effect preflight.
 *
 * preflightEffect(definition, capabilities, shaders) statically reports,
 * before any pipeline initialization or compilation:
 *   1. per-backend authorability — WebGL2 needs a GLSL source
 *      (spec.source/glsl/fragment), WebGPU needs WGSL (spec.wgsl or a
 *      non-GLSL source/fragment); a program missing its backend's source
 *      makes that backend not authorable;
 *   2. how device limits change texture formats — MRT attachments that
 *      exceed maxColorBytesPerSample are predicted to be demoted from
 *      rgba32f to rgba16f exactly as Pipeline.applyMrtFormatBudget() does,
 *      and texture dimensions past maxTextureSize are reported as clamps;
 *   3. MRT passes writing more color attachments than maxDrawBuffers make
 *      both backends not renderable.
 *
 * Without shader information the source checks are skipped (unknown), so
 * preflight stays a structural/limit report — it never fabricates a verdict.
 *
 * Run:  node shaders/tests/test_preflight.js
 */

import { preflightEffect, mrtFormatBytes } from '../src/runtime/preflight.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { loadPortablePackage } from '../src/portable/package.js'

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

const assert = {
    equal(actual, expected, msg) {
        if (actual !== expected) {
            throw new Error(`${msg || 'assert.equal'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
        }
    },
    deepEqual(actual, expected, msg) {
        const a = JSON.stringify(actual)
        const b = JSON.stringify(expected)
        if (a !== b) throw new Error(`${msg || 'assert.deepEqual'}: expected ${b}, got ${a}`)
    },
    ok(value, msg) {
        if (!value) throw new Error(msg || 'assert.ok: value is falsy')
    }
}

// ---------------------------------------------------------------------------

await test('programs with only GLSL are webgl2-authorable, not webgpu-authorable', () => {
    const report = preflightEffect(
        { passes: [{ name: 'draw', program: 'p' }] },
        {},
        { p: { fragment: '#version 300 es\nvoid main() {}' } }
    )
    assert.equal(report.backends.webgl2.authorable, true, 'webgl2')
    assert.equal(report.backends.webgpu.authorable, false, 'webgpu')
    assert.equal(report.backends.webgpu.reasons.length, 1, 'one webgpu reason')
    assert.ok(report.backends.webgpu.reasons[0].includes('p'), 'reason names the program')
})

await test('programs with only WGSL are webgpu-authorable, not webgl2-authorable', () => {
    const report = preflightEffect(
        { passes: [{ program: 'p' }] },
        {},
        { p: { wgsl: '@fragment fn main() {}' } }
    )
    assert.equal(report.backends.webgl2.authorable, false, 'webgl2')
    assert.equal(report.backends.webgpu.authorable, true, 'webgpu')
})

await test('a program with both sources is authorable on both backends', () => {
    const report = preflightEffect(
        { passes: [{ program: 'p' }] },
        {},
        { p: { glsl: 'void main() {}', wgsl: '@fragment fn f() {}' } }
    )
    assert.equal(report.backends.webgl2.authorable, true, 'webgl2')
    assert.equal(report.backends.webgpu.authorable, true, 'webgpu')
})

await test('non-GLSL generic source/fragment counts as WGSL for WebGPU', () => {
    const report = preflightEffect(
        { passes: [{ program: 'p' }] },
        {},
        { p: { source: '@compute @workgroup_size(8) fn c() {}' } }
    )
    assert.equal(report.backends.webgpu.authorable, true, 'webgpu')
    assert.equal(report.backends.webgl2.authorable, false, 'webgl2')
})

await test('a vertex shader alone is not a WebGL2 program source', () => {
    // WebGL2 compileProgram() reads source, then glsl, then fragment, and
    // throws ERR_SHADER_MISSING when none is present.
    const report = preflightEffect(
        { passes: [{ program: 'p' }] },
        {},
        { p: { vertex: '#version 300 es\nvoid main() {}', wgsl: '@fragment fn f() {}' } }
    )
    assert.equal(report.backends.webgl2.authorable, false, 'webgl2')
    assert.equal(report.backends.webgpu.authorable, true, 'webgpu')
})

await test('a GLSL generic source beside WGSL is authorable on both backends', () => {
    // WebGL2 selects source first; WebGPU selects wgsl first.
    const report = preflightEffect(
        { passes: [{ program: 'p' }] },
        {},
        { p: { source: '#version 300 es\nvoid main() {}', wgsl: '@fragment fn f() {}' } }
    )
    assert.equal(report.backends.webgl2.authorable, true, 'webgl2')
    assert.equal(report.backends.webgpu.authorable, true, 'webgpu')
})

await test('without shader info, source availability is not judged', () => {
    const report = preflightEffect({ passes: [{ program: 'p' }] }, {})
    assert.equal(report.backends.webgl2.authorable, true, 'webgl2')
    assert.equal(report.backends.webgpu.authorable, true, 'webgpu')
    assert.deepEqual(report.backends.webgl2.reasons, [])
    assert.deepEqual(report.backends.webgpu.reasons, [])
})

await test('MRT outputs past maxDrawBuffers make both backends not renderable', () => {
    const report = preflightEffect(
        {
            passes: [{
                program: 'p',
                outputs: { a: 't1', b: 't2', c: 't3' }
            }]
        },
        { maxDrawBuffers: 2 }
    )
    assert.equal(report.backends.webgl2.authorable, false, 'webgl2')
    assert.equal(report.backends.webgpu.authorable, false, 'webgpu')
    assert.ok(report.backends.webgl2.reasons[0].includes('3 color attachments'), 'reason mentions count')
})

await test('preflight reports attachments that cannot fit after all format demotions', () => {
    const effect = {
        passes: [{ name: 'pair', program: 'p', outputs: { a: 'left', b: 'right' } }],
        textures: { left: { format: 'rgba32f' }, right: { format: 'rgba32f' } }
    }
    const report = preflightEffect(effect, { maxColorBytesPerSample: 12 })
    assert.equal(report.formatChanges.length, 2)
    for (const backend of Object.values(report.backends)) {
        assert.equal(backend.authorable, false)
        assert.ok(/pair.*16.*12/.test(backend.reasons[0]))
    }
    const fit = preflightEffect(effect, { maxColorBytesPerSample: 16 })
    assert.ok(Object.values(fit.backends).every(backend => backend.authorable))
})

await test('over-budget MRT predicts the trailing rgba32f -> rgba16f demotion', () => {
    const textures = {
        xyz: { format: 'rgba32f' },
        vel: { format: 'rgba32f' },
        rgba: { format: 'rgba8' }
    }
    const report = preflightEffect(
        {
            passes: [{
                name: 'emit',
                program: 'p',
                outputs: { pos: 'xyz', vel: 'vel', col: 'rgba' }
            }],
            textures
        },
        { maxColorBytesPerSample: 32 }
    )
    assert.deepEqual(report.formatChanges, [{
        texture: 'vel',
        pass: 'emit',
        from: 'rgba32f',
        to: 'rgba16f',
        budget: 32
    }])
    // And the runtime demotion actually produces the predicted formats.
    assert.equal(mrtFormatBytes('rgba32f'), 16)
    assert.equal(mrtFormatBytes('rgba16f'), 8)
    assert.equal(mrtFormatBytes('rgba8'), 4)
    assert.equal(mrtFormatBytes(undefined), 8)
    // Single-channel formats cost their own size, in both spellings.
    for (const [formats, bytes] of [[['r32f', 'r32float'], 4], [['r16f', 'r16float'], 2], [['r8', 'r8unorm'], 1]]) {
        for (const format of formats) assert.equal(mrtFormatBytes(format), bytes, format)
    }
})

await test('within-budget MRT predicts no format changes', () => {
    const report = preflightEffect(
        {
            passes: [{ program: 'p', outputs: { a: 't1', b: 't2' } }],
            textures: { t1: { format: 'rgba32f' }, t2: { format: 'rgba16f' } }
        },
        { maxColorBytesPerSample: 32 }
    )
    assert.deepEqual(report.formatChanges, [])
})

await test('dimensions past maxTextureSize are reported as clamps', () => {
    const report = preflightEffect(
        { passes: [] },
        { maxTextureSize: 4096 },
        undefined
    )
    // definition-level textures
    const report2 = preflightEffect(
        {
            passes: [],
            textures: {
                big: { width: 8192, height: 4096 },
                ok: { width: 1024, height: 1024 },
                vol: { width: 8192, height: 8192, depth: 8192, is3D: true }
            }
        },
        { maxTextureSize: 4096 }
    )
    assert.deepEqual(report.clamps, [])
    assert.deepEqual(report2.clamps, [
        { texture: 'big', field: 'width', requested: 8192, limit: 4096 },
        { texture: 'vol', field: 'width', requested: 8192, limit: 4096 },
        { texture: 'vol', field: 'height', requested: 8192, limit: 4096 },
        { texture: 'vol', field: 'depth', requested: 8192, limit: 4096 }
    ])
})

await test('preflight uses the same textures3d override as the expander', () => {
    const report = preflightEffect({
        textures: { vol: { width: 8, height: 8 } },
        textures3d: { vol: { width: 8, height: 8, depth: 8192 } },
        passes: []
    }, { maxTextureSize: 4096 })
    assert.deepEqual(report.clamps, [
        { texture: 'vol', field: 'depth', requested: 8192, limit: 4096 }
    ])
})

await test('preflight never mutates the definition', () => {
    const definition = {
        passes: [{ program: 'p', outputs: { a: 't1', b: 't2' } }],
        textures: { t1: { format: 'rgba32f' }, t2: { format: 'rgba32f' } }
    }
    const snapshot = JSON.stringify(definition)
    preflightEffect(definition, { maxColorBytesPerSample: 32 }, {})
    assert.equal(JSON.stringify(definition), snapshot, 'definition unchanged')
})

await test('malformed input is reported, not thrown', () => {
    for (const bad of [null, undefined, 42, 'x']) {
        const report = preflightEffect(bad, {})
        assert.deepEqual(report.formatChanges, [])
        assert.deepEqual(report.clamps, [])
        assert.equal(report.backends.webgl2.authorable, true)
    }
})

class StubBackend {
    constructor(capabilities) {
        this.textures = new Map()
        if (capabilities) this.capabilities = capabilities
    }
    createTexture(id, spec) { this.textures.set(id, { width: spec.width, height: spec.height, format: spec.format }) }
    destroyTexture(id) { this.textures.delete(id) }
}

await test('Pipeline.preflight() matches applyMrtFormatBudget() demotion', async () => {
    const textures = new Map([
        ['global_xyz', { format: 'rgba32f' }],
        ['global_vel', { format: 'rgba32f' }],
        ['global_rgba', { format: 'rgba8' }],
        ['o0', { format: 'rgba16f' }]
    ])
    const graph = {
        passes: [{
            id: 'emit',
            name: 'emit',
            program: 'emitProgram',
            outputs: { pos: 'global_xyz', vel: 'global_vel', col: 'global_rgba' }
        }],
        textures
    }
    const caps = { maxColorBytesPerSample: 32, maxTextureSize: 8192, maxDrawBuffers: 8 }
    const pipeline = new Pipeline(graph, new StubBackend(caps))
    pipeline.width = 256
    pipeline.height = 256

    const report = pipeline.preflight()
    assert.equal(report.backends.webgl2.authorable, true, 'webgl2 authorable')
    assert.equal(report.backends.webgpu.authorable, true, 'webgpu authorable')
    const demoted = report.formatChanges.filter(c => c.from === 'rgba32f' && c.to === 'rgba16f')
    assert.ok(demoted.length >= 1, 'predicted at least one rgba16f demotion')

    // Runtime must agree: after applyMrtFormatBudget the demoted textures match.
    pipeline.createSurfaces()
    for (const change of demoted) {
        const spec = graph.textures.get(change.texture)
        assert.equal(spec.format, 'rgba16f', `texture ${change.texture} actually demoted`)
    }
})

await test('Pipeline.preflight() without shader specs skips source judgments', () => {
    const graph = { passes: [{ program: 'p', outputs: { a: 't1' } }], textures: new Map([['t1', { format: 'rgba16f' }]]) }
    const pipeline = new Pipeline(graph, new StubBackend({ maxTextureSize: 4096 }))
    const report = pipeline.preflight()
    assert.equal(report.backends.webgl2.authorable, true)
    assert.equal(report.backends.webgpu.authorable, true)
})

await test('Pipeline.preflight() tracks earlier-pass MRT demotions on shared attachments without mutating graph', () => {
    const textures = new Map([
        ['t1', { format: 'rgba32f' }],
        ['t2', { format: 'rgba32f' }],
        ['t3', { format: 'rgba8' }],
        ['t4', { format: 'rgba32f' }],
    ])
    const graph = {
        passes: [
            { id: 'p1', name: 'p1', program: 'p1', outputs: { a: 't1', b: 't2', c: 't3' } },
            { id: 'p2', name: 'p2', program: 'p2', outputs: { a: 't2', b: 't4', c: 't3' } },
        ],
        textures,
    }
    const caps = { maxColorBytesPerSample: 32, maxTextureSize: 8192, maxDrawBuffers: 8 }
    const pipeline = new Pipeline(graph, new StubBackend(caps))
    const report = pipeline.preflight()

    assert.deepEqual(report.formatChanges, [
        { texture: 't2', pass: 'p1', from: 'rgba32f', to: 'rgba16f', budget: 32 }
    ])
    // Preflight must not mutate the input graph texture specs.
    assert.equal(graph.textures.get('t2').format, 'rgba32f')
    assert.equal(graph.textures.get('t4').format, 'rgba32f')

    // Runtime applyMrtFormatBudget() must match preflight exactly.
    pipeline.applyMrtFormatBudget()
    assert.equal(graph.textures.get('t1').format, 'rgba32f')
    assert.equal(graph.textures.get('t2').format, 'rgba16f')
    assert.equal(graph.textures.get('t3').format, 'rgba8')
    assert.equal(graph.textures.get('t4').format, 'rgba32f')
})

await test('preflightEffect() handles Portable v2 object-map passes and textures3d clamps', () => {
    const loaded = loadPortablePackage({
        'definition.json': JSON.stringify({
            format: 'noisemaker-portable-effect',
            version: 2,
            name: 'wgslOnlyV2',
            func: 'wgslOnlyV2',
            namespace: 'custom',
            textures: {
                a: { width: 8, height: 8, format: 'rgba32f' },
                b: { width: 8, height: 8, format: 'rgba32f' },
                c: { width: 8, height: 8, format: 'rgba8' },
            },
            textures3d: { vol: { width: 8192, height: 8192, depth: 8192, format: 'rgba16f' } },
            passes: { emit: { program: 'main', inputs: {}, outputs: { pos: 'a', vel: 'b', col: 'c' } } },
            outputTex: 'a',
        }),
        'wgsl/main.wgsl': '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }',
    })
    assert.deepEqual(loaded.diagnostics, [])
    const report = preflightEffect(
        loaded.definition,
        { maxColorBytesPerSample: 32, maxDrawBuffers: 2, maxTextureSize: 4096 },
        loaded.shaders
    )
    assert.equal(report.backends.webgl2.authorable, false)
    assert.ok(report.backends.webgl2.reasons.some(r => r.includes("program 'main' has no GLSL source") && r.includes("pass 'emit'")))
    assert.ok(report.backends.webgl2.reasons.some(r => r.includes("pass 'emit' writes 3 color attachments, device allows 2")))
    assert.equal(report.backends.webgpu.authorable, false)
    assert.ok(report.backends.webgpu.reasons.some(r => r.includes("pass 'emit' writes 3 color attachments, device allows 2")))
    assert.deepEqual(report.formatChanges, [
        { texture: 'b', pass: 'emit', from: 'rgba32f', to: 'rgba16f', budget: 32 }
    ])
    assert.deepEqual(report.clamps, [
        { texture: 'vol', field: 'width', requested: 8192, limit: 4096 },
        { texture: 'vol', field: 'height', requested: 8192, limit: 4096 },
        { texture: 'vol', field: 'depth', requested: 8192, limit: 4096 },
    ])
    // Input definition stays unmutated.
    assert.equal(loaded.definition.textures.b.format, 'rgba32f')
})

await test('WGSL-only fragment buckets are webgpu-authorable and not webgl2-authorable', () => {
    const wgslFrag = '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }'
    const report = preflightEffect(
        { passes: [{ name: 'main', program: 'p' }] },
        {},
        { p: { fragment: wgslFrag } }
    )
    assert.equal(report.backends.webgl2.authorable, false, 'webgl2')
    assert.equal(report.backends.webgpu.authorable, true, 'webgpu')
    const gpu = Object.create(WebGPUBackend.prototype)
    assert.equal(gpu.resolveWGSLSource({ fragment: wgslFrag }), wgslFrag)
})

await test('spaced GLSL #version directives and comment-preceded #version are classified as GLSL', () => {
    const gpu = Object.create(WebGPUBackend.prototype)
    const glslSamples = [
        '/* literal /* marker */ void main() {}',
        '/* literal /* marker */\n#version 300 es\nout vec4 color;',
        '#  version 300 es\nvoid main() {}',
        '/* header */ # /* c */ version 300 es\nvoid main() {}',
        '// note: /* not a block comment\n#version 300 es\nvoid main() {}',
        'out vec4 fragColor; void main() { fragColor = vec4(1.0); }',
    ]
    for (const src of glslSamples) {
        for (const key of ['source', 'fragment']) {
            const report = preflightEffect(
                { passes: [{ name: 'main', program: 'p' }] },
                {},
                { p: { [key]: src } }
            )
            assert.equal(report.backends.webgl2.authorable, true, `webgl2 ${key}: ${src}`)
            assert.equal(report.backends.webgpu.authorable, false, `webgpu ${key}: ${src}`)
            assert.equal(gpu.resolveWGSLSource({ [key]: src }), null, `resolveWGSLSource ${key}: ${src}`)
        }
    }
})

await test('#version inside WGSL comments does not mark WGSL source or fragment as GLSL', () => {
    const gpu = Object.create(WebGPUBackend.prototype)
    const wgslSamples = [
        '/* outer /* inner */ void main() {} */\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
        '// migrated from #version 300 es\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
        '/* #version 300 es */\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
        '/* outer /* inner */ #version 300 es */\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
        '// ported from void main()\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
    ]
    for (const src of wgslSamples) {
        for (const key of ['source', 'fragment']) {
            const report = preflightEffect(
                { passes: [{ name: 'main', program: 'p' }] },
                {},
                { p: { [key]: src } }
            )
            assert.equal(report.backends.webgl2.authorable, false, `webgl2 ${key}: ${src}`)
            assert.equal(report.backends.webgpu.authorable, true, `webgpu ${key}: ${src}`)
            assert.equal(gpu.resolveWGSLSource({ [key]: src }), src, `resolveWGSLSource ${key}: ${src}`)
        }
    }
})

await test('WebGPUBackend.resolveWGSLSource rejects GLSL spec.source and falls through to WGSL fragment', () => {
    const gpu = Object.create(WebGPUBackend.prototype)
    const glsl = '#version 300 es\nvoid main() {}'
    const wgsl = '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }'
    assert.equal(gpu.resolveWGSLSource({ source: glsl }), null)
    assert.equal(gpu.resolveWGSLSource({ source: glsl, fragment: wgsl }), wgsl)
    assert.equal(gpu.resolveWGSLSource(null), null)
    const report = preflightEffect(
        { passes: [{ name: 'main', program: 'p' }] },
        {},
        { p: { source: glsl, fragment: wgsl } }
    )
    assert.equal(report.backends.webgl2.authorable, true)
    assert.equal(report.backends.webgpu.authorable, true)
})

await test('preflightEffect ignores string/array pass.outputs, isolates Object.prototype shader buckets, and ignores non-positive/non-finite limits', () => {
    // 1. Primitive string or array pass.outputs must not be counted as MRT attachments or texture IDs
    const strOut = preflightEffect(
        {
            passes: [{ name: 'main', program: 'main', outputs: 'color' }],
            textures: { c: { format: 'rgba32f' }, o: { format: 'rgba32f' }, l: { format: 'rgba32f' }, r: { format: 'rgba32f' } }
        },
        { maxDrawBuffers: 4, maxColorBytesPerSample: 16 }
    )
    assert.equal(strOut.backends.webgl2.authorable, true, `string pass.outputs should not reject webgl2: ${JSON.stringify(strOut.backends.webgl2)}`)
    assert.equal(strOut.backends.webgpu.authorable, true, `string pass.outputs should not reject webgpu: ${JSON.stringify(strOut.backends.webgpu)}`)
    assert.deepEqual(strOut.formatChanges, [], 'string pass.outputs must not trigger MRT format demotion')

    const arrOut = preflightEffect(
        { passes: [{ name: 'main', program: 'main', outputs: ['a', 'b', 'c', 'd', 'e'] }] },
        { maxDrawBuffers: 4 }
    )
    assert.equal(arrOut.backends.webgl2.authorable, true, 'array pass.outputs must not count as MRT attachments')
    assert.equal(arrOut.backends.webgpu.authorable, true, 'array pass.outputs must not count as MRT attachments')

    // 2. Shader bucket lookup must use Object.hasOwn so inherited prototype entries are ignored
    const inheritedProto = {
        main: { glsl: '#version 300 es\nvoid main() {}', wgsl: '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }' }
    }
    const inheritedBuckets = Object.create(inheritedProto)
    inheritedBuckets.other = { glsl: '#version 300 es\nvoid main() {}', wgsl: '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }' }
    const protoReport = preflightEffect(
        { passes: [{ name: 'main', program: 'main' }, { name: 'p2', program: 'toString' }] },
        {},
        inheritedBuckets
    )
    assert.equal(protoReport.backends.webgl2.authorable, false, 'inherited shader bucket must not count as GLSL source')
    assert.equal(protoReport.backends.webgpu.authorable, false, 'inherited shader bucket must not count as WGSL source')
    assert.equal(protoReport.backends.webgl2.reasons.length, 2)
    assert.equal(protoReport.backends.webgpu.reasons.length, 2)

    // 3. Non-positive or non-finite capability limits must not emit spurious rejections, demotions, or clamps
    const mrtDef = {
        passes: [{ name: 'main', program: 'main', outputs: { a: 't0', b: 't1' } }],
        textures: { t0: { format: 'rgba32f', width: 512, height: 512 }, t1: { format: 'rgba32f', width: 512, height: 512 } }
    }
    for (const invalidLimit of [-16, -1, 0, NaN, Infinity, -Infinity]) {
        const res = preflightEffect(mrtDef, {
            maxDrawBuffers: invalidLimit,
            maxColorBytesPerSample: invalidLimit,
            maxTextureSize: invalidLimit
        })
        assert.equal(res.backends.webgl2.authorable, true, `invalid maxDrawBuffers=${invalidLimit} must not reject webgl2`)
        assert.equal(res.backends.webgpu.authorable, true, `invalid maxDrawBuffers=${invalidLimit} must not reject webgpu`)
        assert.deepEqual(res.formatChanges, [], `invalid maxColorBytesPerSample=${invalidLimit} must not demote formats`)
        assert.deepEqual(res.clamps, [], `invalid maxTextureSize=${invalidLimit} must not clamp textures`)
    }
})

await test('preflightEffect formats Symbol and null-prototype program and pass names without TypeError', () => {
    const nullProto = Object.create(null)
    const unformattable = Object.create(null)
    Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('no tag') } })
    const shaders = { x: { glsl: 'void main(){}' } }

    const symReport = preflightEffect(
        { passes: [{ program: Symbol('p'), outputs: { a: 't0', b: 't1' } }] },
        { maxDrawBuffers: 1 },
        shaders
    )
    assert.equal(symReport.backends.webgl2.authorable, false)
    assert.equal(symReport.backends.webgpu.authorable, false)
    assert.ok(symReport.backends.webgl2.reasons.some(r => r.includes("program 'Symbol(p)'")))
    assert.ok(symReport.backends.webgl2.reasons.some(r => r.includes("pass 'Symbol(p)' writes 2 color attachments")))

    const nullProtoReport = preflightEffect(
        { passes: [{ program: nullProto, name: Symbol('n'), outputs: { a: 't0', b: 't1' } }] },
        { maxDrawBuffers: 1 },
        shaders
    )
    assert.equal(nullProtoReport.backends.webgl2.authorable, false)
    assert.equal(nullProtoReport.backends.webgpu.authorable, false)
    assert.ok(nullProtoReport.backends.webgl2.reasons.some(r => r.includes("program '[object Object]'") && r.includes("pass 'Symbol(n)'")))
    assert.ok(nullProtoReport.backends.webgl2.reasons.some(r => r.includes("pass 'Symbol(n)' writes 2 color attachments")))

    const unformattableReport = preflightEffect(
        { passes: [{ program: 'x', name: unformattable, outputs: { a: 't0', b: 't1' } }] },
        { maxDrawBuffers: 1 },
        shaders
    )
    assert.equal(unformattableReport.backends.webgl2.authorable, false)
    assert.equal(unformattableReport.backends.webgpu.authorable, false)
    assert.ok(unformattableReport.backends.webgpu.reasons.some(r => r.includes("pass '[unformattable]'")))
})

await test('preflightEffect rejects non-string and whitespace-only shader sources (GAP-355)', () => {
    for (const badBucket of [
        { source: Symbol('s') },
        { wgsl: 123, glsl: {} },
        { fragment: true },
        { wgsl: '   \n\t  ', glsl: '   ' },
        { source: '   ' }
    ]) {
        const rep = preflightEffect({ passes: [{ program: 'p' }], shaders: { p: badBucket } }, {})
        assert.equal(rep.backends.webgl2.authorable, false, 'non-string/blank source must not be webgl2 authorable')
        assert.equal(rep.backends.webgpu.authorable, false, 'non-string/blank source must not be webgpu authorable')
    }
})

await test('preflightEffect rejects non-finite texture sizes and array shader/pass/texture tables', () => {
    const infReport = preflightEffect(
        {
            passes: [{ name: 'main', program: 'main' }],
            textures: { t: { width: Infinity, height: -Infinity, depth: NaN } },
        },
        { maxTextureSize: 4096 }
    )
    assert.deepEqual(infReport.clamps, [], 'non-finite dimensions must not emit clamps')

    const arrTexReport = preflightEffect(
        {
            passes: [{ name: 'main', program: 'main' }],
            textures: [{ width: 8192, height: 8192 }],
            textures3d: [{ width: 8192, depth: 8192 }],
        },
        { maxTextureSize: 4096 }
    )
    assert.deepEqual(arrTexReport.clamps, [], 'array textures/textures3d must not produce clamps')

    const arrSpecReport = preflightEffect(
        {
            passes: [{ name: 'main', program: 'main' }],
            textures: { t: Object.assign([], { width: 8192 }) },
        },
        { maxTextureSize: 4096 }
    )
    assert.deepEqual(arrSpecReport.clamps, [], 'array texture spec must be ignored')

    const arrBucket = Object.assign([], {
        glsl: '#version 300 es\nvoid main() {}',
        wgsl: '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
    })
    const arrBucketReport = preflightEffect(
        { passes: [{ name: 'main', program: 'p' }], shaders: { p: arrBucket } },
        {}
    )
    assert.equal(arrBucketReport.backends.webgl2.authorable, false, 'array shader bucket must not count as GLSL')
    assert.equal(arrBucketReport.backends.webgpu.authorable, false, 'array shader bucket must not count as WGSL')
})

// ---------------------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
