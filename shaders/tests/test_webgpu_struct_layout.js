/**
 * WGSL struct bodies must be extracted by counting braces, not by a regex.
 *
 * getBindingStructLayout used `struct\s+X\s*\{([^}]+)\}`. `[^}]+` stops at the
 * FIRST closing brace, so a struct whose body contains any inner brace — a
 * comment mentioning `{rgb}`, for instance — parses truncated: the fields after
 * that point vanish from the layout and the struct size comes out short. The
 * caller in createBindGroup then fell back to the shared program-wide uniform
 * buffer with no diagnostic, and that buffer's own comment says it cannot
 * represent scene structs. Wrong uniforms, silently.
 *
 * Run: node shaders/tests/test_webgpu_struct_layout.js
 */

import assert from 'node:assert'
import { WebGPUBackend, extractWgslStructBody } from '../src/runtime/backends/webgpu.js'

let passed = 0
let failed = 0

function test(name, fn) {
    try {
        fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (err) {
        console.error(`FAIL: ${name}`)
        console.error(err.message)
        failed++
    }
}

function backend() {
    return Object.create(WebGPUBackend.prototype)
}

/** A program record shaped the way compileRenderProgram builds one. */
function programWith(...sources) {
    return { _wgslSources: sources, _bindingLayoutCache: new Map() }
}

function entryNames(layout) {
    return layout ? layout.entries.map(e => e.name) : null
}

/** Capture console.warn for the duration of fn. */
function captureWarnings(fn) {
    const warnings = []
    const original = console.warn
    console.warn = (...args) => warnings.push(args.join(' '))
    try { fn() } finally { console.warn = original }
    return warnings
}

const COMMENT_BRACE_STRUCT = `
struct SceneUniforms {
  u_viewMatrix: mat4x4f,   // camera basis, column-major {c0,c1,c2,c3}
  u_lightCount: i32,
}

@group(0) @binding(0) var<uniform> uniforms: SceneUniforms;
`

const NESTED_COMMENT_BRACE_STRUCT = `
struct Light {
  position: vec4f,   // world space {x,y,z}, w unused
  colour: vec4f,
}

struct SceneUniforms {
  u_lights: array<Light, 2>,
  u_lightCount: i32,
}

@group(0) @binding(0) var<uniform> uniforms: SceneUniforms;
`

const UNRESOLVABLE_STRUCT = `
struct OddUniforms {
  u_weird: UndeclaredType,
}

@group(0) @binding(0) var<uniform> uniforms: OddUniforms;
`

test('extractWgslStructBody keeps everything up to the matching brace', () => {
    const body = extractWgslStructBody(COMMENT_BRACE_STRUCT, 'SceneUniforms')
    assert.ok(body, 'the struct must be found')
    assert.ok(body.includes('u_lightCount'),
        `body was truncated at an inner brace: ${JSON.stringify(body)}`)
})

test('a comment containing a brace does not truncate the layout', () => {
    const layout = backend().getBindingStructLayout(programWith(COMMENT_BRACE_STRUCT), 'SceneUniforms')
    assert.ok(layout, 'the struct is declared, so a layout must be produced')
    assert.deepStrictEqual(entryNames(layout), ['u_viewMatrix', 'u_lightCount'],
        'every declared field must appear in the layout')
    const lightCount = layout.entries.find(e => e.name === 'u_lightCount')
    assert.strictEqual(lightCount.offset, 64, 'u_lightCount sits after the mat4x4')
    assert.strictEqual(lightCount.kind, 'i32')
    assert.strictEqual(layout.structSize, 80, 'struct size rounds 68 up to the 16-byte alignment')
})

test('a brace comment inside a nested element struct does not truncate it', () => {
    const layout = backend().getBindingStructLayout(programWith(NESTED_COMMENT_BRACE_STRUCT), 'SceneUniforms')
    assert.ok(layout, 'the struct is declared, so a layout must be produced')
    assert.deepStrictEqual(entryNames(layout), [
        'u_lights[0].position', 'u_lights[0].colour',
        'u_lights[1].position', 'u_lights[1].colour',
        'u_lightCount'
    ], 'the array element struct must contribute both of its fields')
    const second = layout.entries.find(e => e.name === 'u_lights[1].position')
    assert.strictEqual(second.offset, 32, 'the element stride is two vec4s, not one')
})

test('the parsed struct is cached so repeat lookups are free', () => {
    const program = programWith(COMMENT_BRACE_STRUCT)
    const b = backend()
    const first = b.getBindingStructLayout(program, 'SceneUniforms')
    const second = b.getBindingStructLayout(program, 'SceneUniforms')
    assert.strictEqual(first, second, 'the layout must come from the cache the second time')
})

test('an undeclared struct still returns null, and says so', () => {
    const program = programWith(COMMENT_BRACE_STRUCT)
    let layout
    const warnings = captureWarnings(() => {
        layout = backend().getBindingStructLayout(program, 'NoSuchUniforms')
    })
    assert.strictEqual(layout, null)
    assert.ok(warnings.some(w => w.includes('NoSuchUniforms')),
        `the fallback must name the struct it could not resolve, got: ${JSON.stringify(warnings)}`)
})

test('a declared but unlayoutable struct warns instead of falling back in silence', () => {
    const program = programWith(UNRESOLVABLE_STRUCT)
    let layout
    const warnings = captureWarnings(() => {
        layout = backend().getBindingStructLayout(program, 'OddUniforms')
    })
    assert.strictEqual(layout, null, 'an unresolvable member type still bails to the shared buffer')
    assert.ok(warnings.some(w => w.includes('OddUniforms')),
        `the fallback must name the struct it could not lay out, got: ${JSON.stringify(warnings)}`)
})

test('the warning fires once per struct, not once per frame', () => {
    const program = programWith(UNRESOLVABLE_STRUCT)
    const b = backend()
    const warnings = captureWarnings(() => {
        for (let i = 0; i < 5; i++) b.getBindingStructLayout(program, 'OddUniforms')
    })
    assert.strictEqual(warnings.length, 1,
        `a render-loop warning storm is not a diagnostic, got ${warnings.length} warnings`)
})

test('parseDeclaredUniformBufferSize sizes a struct past a brace comment', () => {
    const size = backend().parseDeclaredUniformBufferSize(COMMENT_BRACE_STRUCT)
    assert.strictEqual(size, 80,
        'the uniform buffer floor must cover u_lightCount, not stop at the comment')
})

test('extractWgslStructBody handles // /* line comments and nested block comments', () => {
    const wgslLineBlock = `
// note: /* starts in a line comment
struct FragOut {
    @location(0) albedo: vec4f,
    @location(1) normal: vec4f,
}
// end */
`
    const lineBody = extractWgslStructBody(wgslLineBlock, 'FragOut')
    assert.ok(lineBody && lineBody.includes('albedo') && lineBody.includes('normal'),
        `line-comment /* must not swallow struct body, got: ${JSON.stringify(lineBody)}`)

    const wgslNested = `
struct FragOut {
    @location(0) color: vec4f,
    /* outer /* inner */ } @location(1) fake: vec4f, */
    @location(1) normal: vec4f,
}
`
    const nestedBody = extractWgslStructBody(wgslNested, 'FragOut')
    assert.ok(nestedBody && nestedBody.includes('color') && nestedBody.includes('normal'),
        `nested block comment must not truncate struct body, got: ${JSON.stringify(nestedBody)}`)
    assert.ok(!nestedBody.includes('fake'), 'commented fake member must be stripped')
})

test('binding offsets and declared size agree for typed array lengths and spaced attributes', () => {
    for (const [body, size, offsets] of [
        ['weights: array<vec4f, 4u>,', 64, [['weights[0]', 0], ['weights[3]', 48]]],
        ['first: f32, @align (16) @size(24) next: f32, tail: f32,', 48, [['first', 0], ['next', 16], ['tail', 40]]],
        ['first: f32, @size(48) @align(32) a: array<vec4f, 2i>, end: f32,', 96, [['a[1]', 48], ['end', 80]]],
    ]) {
        const b = backend()
        const source = 'struct Params { ' + body + ' } var<uniform> p: Params;'
        const layout = b.getBindingStructLayout({ _wgslSources: [source] }, 'Params')
        assert.strictEqual(b.parseDeclaredUniformBufferSize(source), size, body)
        assert.strictEqual(layout?.structSize, size, body)
        for (const [name, offset] of offsets) {
            assert.strictEqual(layout.entries.find(entry => entry.name === name)?.offset, offset, name)
        }
    }
})

test('binding layouts pack rectangular matrix columns and half vectors without overlapping fields', () => {
    const b = backend()
    const source = `struct Params {
        a: mat2x2f, b: mat4x3<f32>, c: vec2h, d: vec3<f16>, e: vec4h,
    } var<uniform> p: Params;`
    const layout = b.getBindingStructLayout({ _wgslSources: [source] }, 'Params')
    assert.strictEqual(b.parseDeclaredUniformBufferSize(source), 112)
    assert.strictEqual(layout?.structSize, 112)
    assert.deepStrictEqual(layout.entries.map(entry => entry.offset), [0, 16, 80, 88, 96])
    const packed = b.packBindingStruct(layout, {
        a: [1, 2, 3, 4], b: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        c: [1, -2], d: [0.5, 1, 2], e: [3, 4, 5, 6]
    })
    const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength)
    assert.strictEqual(view.getFloat32(12, true), 4)
    assert.strictEqual(view.getFloat32(28, true), 0)
    assert.strictEqual(view.getFloat32(32, true), 4)
    assert.strictEqual(view.getFloat32(72, true), 12)
    assert.strictEqual(view.getUint16(80, true), 0x3c00)
    assert.strictEqual(view.getUint16(82, true), 0xc000)
    assert.strictEqual(view.getUint16(88, true), 0x3800)
    assert.strictEqual(view.getUint16(102, true), 0x4600)
})

test('packed names and swizzles use WGSL member offsets inside each slot', () => {
    const b = backend()
    const source = `struct Params {
        first: f32, second: f32,
        pair: vec2f, // (left, right)
        vector: vec3f,
        last: f32,
    }
    let uv = params.pair.xy;
    let weight = params.vector.z;`
    const values = { first: 1, second: 2, left: 3, right: 4, last: 8 }
    const named = b.packUniformsWithLayout(values, b.parseNamedStructLayout(source))
    assert.deepStrictEqual([...new Float32Array(named.buffer, 0, 8)], [1, 2, 3, 4, 0, 0, 0, 8])
    const access = b.packUniformsWithLayout({ uv: [3, 4], weight: 7 }, b.parseParamsAccessLayout(source))
    assert.deepStrictEqual([...new Float32Array(access.buffer, 0, 8)], [0, 0, 3, 4, 0, 0, 7, 0])
})

test('untyped numbers are floats even when their value is integral', () => {
    const bytes = backend().packUniforms({ gain: 1, offset: -2, enabled: true })
    const view = new DataView(bytes.buffer)
    assert.strictEqual(view.getFloat32(0, true), 1)
    assert.strictEqual(view.getFloat32(4, true), -2)
    assert.strictEqual(view.getInt32(8, true), 1)
})

test('single uniforms keep integer vector bits and default a missing mat4 to identity', () => {
    const b = backend()
    b._singleUniformInt32 = new Int32Array(4)
    b._singleUniformFloat32 = new Float32Array(4)
    b.activeUniformBuffers = []
    b.getBufferFromPool = size => ({ size })
    const writes = []
    b.queue = { writeBuffer(buf, off, data, start, length) { writes.push(data.slice(start, start + length)) } }
    b.device = { createBindGroup: desc => desc }
    b.createSingleUniformBuffer([-2, 3], 'vec2i')
    const bindings = [
        { group: 0, binding: 0, type: 'uniform', name: 'ids', typeDecl: 'vec3<u32>' },
        { group: 0, binding: 1, type: 'uniform', name: 'view', typeDecl: 'mat4x4<f32>' }
    ]
    const uniforms = { ids: new Uint32Array([1, 0xffffffff, 3]) }
    const group = b.createBindGroup({ uniforms }, { bindings, pipeline: { getBindGroupLayout: () => ({}) } }, {})
    assert.deepStrictEqual([...new Int32Array(writes[0])], [-2, 3])
    assert.deepStrictEqual([...new Uint32Array(writes[1])], [1, 0xffffffff, 3, 0])
    assert.strictEqual(group.entries[1].resource.buffer.size, 64)
    assert.deepStrictEqual([...new Float32Array(writes[2])], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
})

test('packUniforms clears alignment gaps and unused words on reuse', () => {
    const b = backend()
    b.packUniforms({ old: [1.5, 2.5, 3.5, 4.5] })
    const bytes = b.packUniforms({ time: 1 })
    assert.strictEqual(new DataView(bytes.buffer).getFloat32(0, true), 1)
    assert.ok(bytes.subarray(4).every(byte => byte === 0))
})

test('createUniformBuffer clears the declared tail when reusing a larger allocation', () => {
    const b = backend()
    const bytes = new Uint8Array(80).fill(255)
    const buffer = { size: bytes.length }
    b._mergedUniforms = Object.create(null)
    b._mergedUniformKeys = []
    b.uniformBufferPool = [buffer]
    b.activeUniformBuffers = []
    b.queue = { writeBuffer(target, offset, data, start, length) {
        assert.strictEqual(target, buffer)
        bytes.set(new Uint8Array(data, start, length), offset)
    } }
    const program = { declaredUniformBufferSize: 64, packedUniformLayout: [{ name: 'time', slot: 0, components: 'x' }] }
    assert.strictEqual(b.createUniformBuffer({ uniforms: { time: 1 } }, {}, program), buffer)
    assert.strictEqual(new DataView(bytes.buffer).getFloat32(0, true), 1)
    assert.ok(bytes.subarray(4, 64).every(byte => byte === 0))
})

test('array unpacking ignores commented reads including nested WGSL comments', () => {
    const layout = backend().parsePackedUniformLayout(`
        // let removed = uniforms.data[3].x;
        /* nested /* let old = uniforms.data[9].z; */ let other = uniforms.data[8].w; */
        let time = uniforms.data[0].y;
    `)
    assert.deepStrictEqual(layout, [{ name: 'time', slot: 0, components: 'y' }])
})

test('parseDeclaredUniformBufferSize ignores commented var<uniform> declarations', () => {
    const wgsl = `
// var<uniform> unusedLine: HugeUnused;
/* outer /* inner */ var<uniform> unusedBlock: HugeUnused; */
struct HugeUnused { data: array<vec4f, 64> }
struct Small { v: vec4f }
@group(0) @binding(0) var<uniform> u: Small;
`
    assert.strictEqual(backend().parseDeclaredUniformBufferSize(wgsl), 16,
        'commented var<uniform> declarations must not inflate declared buffer size')
})

test('parseDeclaredUniformBufferSize resolves direct nested structs, struct arrays, and 16-byte array strides', () => {
    const wgslNestedStructs = `
struct Light { pos: vec4f, color: vec4f, dir: vec4f, extra: vec4f }
struct SceneLights { primary: Light, lights: array<Light, 4> }
@group(0) @binding(0) var<uniform> sceneLights: SceneLights;
`
    assert.strictEqual(backend().parseDeclaredUniformBufferSize(wgslNestedStructs), 320,
        'SceneLights with direct nested Light (64) + array<Light, 4> (256) must size to 320 bytes')

    const wgslNonMultiple16 = `
struct Pair24 { a: vec2f, b: vec2f, c: vec2f }
struct Container { items: array<Pair24, 3> }
@group(0) @binding(0) var<uniform> container: Container;
`
    assert.strictEqual(backend().parseDeclaredUniformBufferSize(wgslNonMultiple16), 96,
        '24-byte struct element stride in uniform array must round up to 32 bytes (3 * 32 = 96)')

    const wgslCycle = `
struct SelfRef { selfField: SelfRef, x: vec4f }
@group(0) @binding(0) var<uniform> cyc: SelfRef;
`
    assert.strictEqual(backend().parseDeclaredUniformBufferSize(wgslCycle), 16,
        'cyclic struct references must terminate safely without stack overflow')
})

test('getBindingStructLayout and packBindingStruct pack signed and unsigned integer vectors accurately', () => {
    const wgsl = `
struct IntVecs {
    signed4: vec4<i32>,
    unsigned4: vec4<u32>,
    signed2: vec2i,
    unsigned3: vec3u,
    uScalar: u32,
}
`
    const b = backend()
    const layout = b.getBindingStructLayout(programWith(wgsl), 'IntVecs')
    assert.ok(layout, 'integer vector struct must lay out cleanly')
    assert.strictEqual(layout.entries.find(e => e.name === 'signed4').kind, 'i32s')
    assert.strictEqual(layout.entries.find(e => e.name === 'unsigned4').kind, 'u32s')
    assert.strictEqual(layout.entries.find(e => e.name === 'signed2').kind, 'i32s')
    assert.strictEqual(layout.entries.find(e => e.name === 'unsigned3').kind, 'u32s')
    assert.strictEqual(layout.entries.find(e => e.name === 'uScalar').kind, 'u32')

    const packed = b.packBindingStruct(layout, {
        signed4: [-1, 2, -3, 4],
        unsigned4: [0, 1, 2, 0xffffffff],
        signed2: [-10, 20],
        unsigned3: [7, 8, 9],
        uScalar: 0x80000001
    })
    const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength)
    const s4 = layout.entries.find(e => e.name === 'signed4').offset
    const u4 = layout.entries.find(e => e.name === 'unsigned4').offset
    const s2 = layout.entries.find(e => e.name === 'signed2').offset
    const u3 = layout.entries.find(e => e.name === 'unsigned3').offset
    const us = layout.entries.find(e => e.name === 'uScalar').offset

    assert.deepStrictEqual(
        [dv.getInt32(s4, true), dv.getInt32(s4 + 4, true), dv.getInt32(s4 + 8, true), dv.getInt32(s4 + 12, true)],
        [-1, 2, -3, 4],
        'vec4<i32> must pack as little-endian int32 values'
    )
    assert.deepStrictEqual(
        [dv.getUint32(u4, true), dv.getUint32(u4 + 4, true), dv.getUint32(u4 + 8, true), dv.getUint32(u4 + 12, true)],
        [0, 1, 2, 0xffffffff],
        'vec4<u32> must pack as little-endian uint32 values'
    )
    assert.deepStrictEqual([dv.getInt32(s2, true), dv.getInt32(s2 + 4, true)], [-10, 20])
    assert.deepStrictEqual([dv.getUint32(u3, true), dv.getUint32(u3 + 4, true), dv.getUint32(u3 + 8, true)], [7, 8, 9])
    assert.strictEqual(dv.getUint32(us, true), 0x80000001)
})

test('getBindingStructLayout and packBindingStruct size and pack matrix arrays with exact strides', () => {
    const wgslMat4 = `
struct TestParams {
    grid: vec4<i32>,
    mats: array<mat4x4f, 2>,
}
`
    const b = backend()
    const layout4 = b.getBindingStructLayout(programWith(wgslMat4), 'TestParams')
    assert.ok(layout4, 'mat4x4 array struct must lay out')
    assert.strictEqual(layout4.structSize, 144, 'grid (16) + 2 * mat4x4f (128) = 144')
    const m0 = layout4.entries.find(e => e.name === 'mats[0]')
    const m1 = layout4.entries.find(e => e.name === 'mats[1]')
    assert.strictEqual(m0.offset, 16)
    assert.strictEqual(m0.count, 16)
    assert.strictEqual(m1.offset, 80)
    assert.strictEqual(m1.count, 16)

    const matA = Array.from({ length: 16 }, (_, i) => i + 1)
    const matB = Array.from({ length: 16 }, (_, i) => (i + 1) * 10)
    const packed4 = b.packBindingStruct(layout4, { grid: [1, 2, 3, 4], 'mats[0]': matA, 'mats[1]': matB })
    const dv4 = new DataView(packed4.buffer, packed4.byteOffset, packed4.byteLength)
    assert.strictEqual(dv4.getInt32(0, true), 1)
    assert.strictEqual(dv4.getFloat32(16 + 15 * 4, true), 16)
    assert.strictEqual(dv4.getFloat32(80, true), 10)
    assert.strictEqual(dv4.getFloat32(80 + 15 * 4, true), 160)

    const wgslMat3 = `
struct Mat3Params {
    mats: array<mat3x3f, 2>,
}
`
    const layout3 = b.getBindingStructLayout(programWith(wgslMat3), 'Mat3Params')
    assert.ok(layout3, 'mat3x3 array struct must lay out')
    assert.strictEqual(layout3.structSize, 96, '2 * mat3x3f (48 each) = 96')
    assert.strictEqual(layout3.entries[0].offset, 0)
    assert.strictEqual(layout3.entries[0].count, 12)
    assert.strictEqual(layout3.entries[1].offset, 48)
    assert.strictEqual(layout3.entries[1].count, 12)

    const packed3 = b.packBindingStruct(layout3, { 'mats[1]': [1, 2, 3, 4, 5, 6, 7, 8, 9] })
    const dv3 = new DataView(packed3.buffer, packed3.byteOffset, packed3.byteLength)
    assert.strictEqual(dv3.getFloat32(48 + 0, true), 1)
    assert.strictEqual(dv3.getFloat32(48 + 12, true), 0, 'column 0 padding slot must stay 0')
    assert.strictEqual(dv3.getFloat32(48 + 16, true), 4)
    assert.strictEqual(dv3.getFloat32(48 + 40, true), 9)
})

test('getBindingStructLayout resolves direct nested structs and rejects cyclic structs safely', () => {
    const wgsl = `
struct Light {
    pos: vec4f,
    color: vec4f,
}
struct SceneLights {
    count: i32,
    primary: Light,
    tail: f32,
}
`
    const b = backend()
    const layout = b.getBindingStructLayout(programWith(wgsl), 'SceneLights')
    assert.ok(layout, 'direct nested struct must lay out cleanly')
    assert.deepStrictEqual(entryNames(layout), ['count', 'primary.pos', 'primary.color', 'tail'])
    assert.strictEqual(layout.entries.find(e => e.name === 'count').offset, 0)
    assert.strictEqual(layout.entries.find(e => e.name === 'primary.pos').offset, 16)
    assert.strictEqual(layout.entries.find(e => e.name === 'primary.color').offset, 32)
    assert.strictEqual(layout.entries.find(e => e.name === 'tail').offset, 48)
    assert.strictEqual(layout.structSize, 64)

    const packed = b.packBindingStruct(layout, {
        count: 3,
        'primary.pos': [1, 2, 3, 1],
        'primary.color': [0.5, 0.25, 0.75, 1],
        tail: 9.5
    })
    const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength)
    assert.strictEqual(dv.getInt32(0, true), 3)
    assert.strictEqual(dv.getFloat32(16, true), 1)
    assert.strictEqual(dv.getFloat32(32 + 4, true), 0.25)
    assert.strictEqual(dv.getFloat32(48, true), 9.5)

    const cycWgsl = 'struct Cycle { selfRef: Cycle, x: f32 }'
    let cycLayout
    captureWarnings(() => {
        cycLayout = b.getBindingStructLayout(programWith(cycWgsl), 'Cycle')
    })
    assert.strictEqual(cycLayout, null, 'cyclic struct must bail to null without stack overflow')
})

test('parsePackedUniformLayout keeps the first unpacked field across WGSL line endings', () => {
    const b = backend()
    const source = `struct Uniforms { data: array<vec4f, 2>, }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@fragment
fn main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let resolution: vec2f = uniforms.data[0].xy;
    let steps = max(1, i32(uniforms.data[1].z));
    return vec4f(pos.xy / resolution, f32(steps), 1.0);
}`
    for (const newline of ['\n', '\r\n', '\r']) {
        const layout = b.parsePackedUniformLayout(source.replaceAll('\n', newline))
        assert.deepStrictEqual(layout, [
            { name: 'resolution', slot: 0, components: 'xy' },
            { name: 'steps', slot: 1, components: 'z' }
        ], `line ending ${JSON.stringify(newline)}`)
    }
})

test('parsePackedUniformLayout skips unsafe uniforms.data slot indices', () => {
    const b = backend()
    b.parseWgslStructByteLayout = () => null
    b.parseNamedStructLayout = () => null
    b.parseParamsAccessLayout = () => null

    const wgsl = `
let bad = uniforms.data[9007199254740993].x;
let huge = uniforms.data[99999999999999999999].y;
let okLead = uniforms.data[01].z;
let ok = uniforms.data[0].w;
`
    assert.deepStrictEqual(b.parsePackedUniformLayout(wgsl), [
        { name: 'ok', slot: 0, components: 'w' },
        { name: 'okLead', slot: 1, components: 'z' }
    ])
    assert.strictEqual(b.parsePackedUniformLayout('let bad = uniforms.data[9007199254740993].x;'), null)
})

test('unsafe WGSL array counts and byte sizes bail cleanly', () => {
    const b = backend()
    assert.deepStrictEqual(
        b.computeWgslTypeSize('array<vec4<f32>, 99999999999999999999>'),
        { size: 0, align: 4 },
        'unsafe array count must return { size: 0, align: 4 }'
    )
    assert.deepStrictEqual(
        b.computeWgslTypeSize('array<vec4<f32>, 562949953421312>'),
        { size: 0, align: 4 },
        'safe count whose stride*count exceeds MAX_SAFE_INTEGER must return { size: 0, align: 4 }'
    )
    assert.deepStrictEqual(
        b.computeWgslTypeSize('array<vec4<f32>, 2>'),
        { size: 32, align: 16 },
        'valid array count must preserve expected byte size and alignment'
    )

    const hugeWgsl = 'struct Huge { items: array<vec4<f32>, 99999999999999999999> }'
    const hugeBytesWgsl = 'struct HugeBytes { items: array<vec4<f32>, 562949953421312> }'
    const hugeNestedWgsl = 'struct Inner { x: vec4<f32> } struct HugeNested { items: array<Inner, 562949953421312> }'
    captureWarnings(() => {
        assert.strictEqual(b.getBindingStructLayout(programWith(hugeWgsl), 'Huge'), null)
        assert.strictEqual(b.getBindingStructLayout(programWith(hugeBytesWgsl), 'HugeBytes'), null)
        assert.strictEqual(b.getBindingStructLayout(programWith(hugeNestedWgsl), 'HugeNested'), null)
    })
})

test('single uniform uploads use initial widths, own components and intrinsic typed view bounds', () => {
    const b = backend()
    b._singleUniformFloat32 = new Float32Array(4)
    b.getBufferFromPool = () => ({})
    let values
    b.queue = { writeBuffer(_buffer, _off, storage, offset, size) {
        values = [...new Float32Array(storage, offset, size / 4)]
    } }
    const vector = [1, 2]
    Object.defineProperty(vector, 0, {
        get() {
            vector.push(3)
            return 1
        }
    })
    b.createSingleUniformBuffer(vector, 'vec2<f32>')
    assert.deepStrictEqual(values, [1, 2])
    const sparse = [1, 2, 3, 4]
    delete sparse[1]
    Object.setPrototypeOf(sparse, { get 1() { return assert.fail('inherited component') } })
    b.createSingleUniformBuffer(sparse, 'vec4<f32>')
    assert.deepStrictEqual(values, [1, 0, 3, 4])

    b._singleUniformMat3Float32 = new Float32Array(12)
    sparse.length = 9
    b.createSingleUniformBuffer(sparse, 'mat3x3<f32>')
    assert.deepStrictEqual(values, [1, 0, 3, 0, 4, 0, 0, 0, 0, 0, 0, 0])

    const data = new Float32Array([99, 1, 2, 3, 4, 5, 6, 88]).subarray(1, 7)
    for (const name of ['length', 'byteLength', 'byteOffset', 'buffer']) {
        Object.defineProperty(data, name, { get() { return assert.fail('shadowed ' + name) } })
    }
    b.createSingleUniformBuffer(data, 'array<f32, 6>')
    assert.deepStrictEqual(values, [1, 2, 3, 4, 5, 6])
    const plain = [1, 2, 3, 4, 5, 6]
    plain[Symbol.iterator] = () => assert.fail('custom iterator')
    b.createSingleUniformBuffer(plain, 'array<f32, 6>')
    assert.deepStrictEqual(values, [1, 2, 3, 4, 5, 6])
})

test('single uniform counts read each device limit once', () => {
    const b = backend()
    let bindings = 0
    let buffers = 0
    b.device = { limits: {
        get maxUniformBufferBindingSize() { return ++bindings === 1 ? 32 : 1024 },
        get maxBufferSize() { return ++buffers === 1 ? 64 : 1024 }
    } }
    assert.strictEqual(b._safeUniformArrayCount(3, 16), null)
    assert.deepStrictEqual([bindings, buffers], [1, 1])
    b.device = { limits: { maxUniformBufferBindingSize: 16 } }
    assert.strictEqual(b.createSingleUniformBuffer([1, 2, 3, 4, 5], 'array<f32, 5>'), null)
})

test('createSingleUniformBuffer and _safeUniformArrayCount guard oversized arrays and non-numeric elements', () => {
    const b = backend()
    b._singleUniformFloat32 = new Float32Array(4)
    b._singleUniformInt32 = new Int32Array(4)
    b._singleUniformMat3Float32 = new Float32Array(12)
    let lastWrite = null
    b.getBufferFromPool = () => ({})
    b.device = { limits: { maxUniformBufferBindingSize: 65536, maxBufferSize: 65536 }, createBuffer: () => ({}) }
    b.queue = {
        writeBuffer(_buf, _off, backing, byteOffset, byteLength) {
            lastWrite = { bytes: new Uint8Array(backing.slice(byteOffset, byteOffset + byteLength)), byteLength }
        }
    }

    assert.strictEqual(b._safeUniformArrayCount('999999999999', 16), null)
    assert.strictEqual(b._safeUniformArrayCount('0', 16), null)
    assert.strictEqual(b._safeUniformArrayCount('5000', 16), null, 'exceeds maxUniformBufferBindingSize 65536')
    assert.strictEqual(b._safeUniformArrayCount('32', 16), 32)

    assert.strictEqual(b.createSingleUniformBuffer([1, 2, 3, 4, 5], 'array<vec4<f32>, 999999999999>'), null)
    assert.strictEqual(b.createSingleUniformBuffer([1, 2, 3, 4, 5], 'array<vec4<f32>, 5000>'), null)

    b.createSingleUniformBuffer([1, Symbol('x')], 'vec2<f32>')
    assert.deepStrictEqual(Array.from(new Float32Array(lastWrite.bytes.buffer)), [1, 0])

    b.createSingleUniformBuffer([1, 2n], 'vec2<f32>')
    assert.deepStrictEqual(Array.from(new Float32Array(lastWrite.bytes.buffer)), [1, 0])

    b.createSingleUniformBuffer([1, 'a', undefined, 4], 'vec4<f32>')
    assert.deepStrictEqual(Array.from(new Float32Array(lastWrite.bytes.buffer)), [1, 0, 0, 4])

    b.createSingleUniformBuffer([1, true, false, null], 'vec4<f32>')
    assert.deepStrictEqual(Array.from(new Float32Array(lastWrite.bytes.buffer)), [1, 1, 0, 0])

    b.createSingleUniformBuffer([1, 2, 3, 4, Symbol('x')], 'array<vec4<f32>, 2>')
    assert.strictEqual(lastWrite.byteLength, 32)
    assert.deepStrictEqual(Array.from(new Float32Array(lastWrite.bytes.buffer)), [1, 2, 3, 4, 0, 0, 0, 0])

    b.createSingleUniformBuffer([1, 2, 3, 4, 5, 6n], 'array<f32, 6>')
    assert.strictEqual(lastWrite.byteLength, 24)
    assert.deepStrictEqual(Array.from(new Float32Array(lastWrite.bytes.buffer)), [1, 2, 3, 4, 5, 0])
})

test('_encodeCanvasCopy and createStorageBuffer reject non-positive and unsafe buffer sizes', () => {
    const prevUsage = globalThis.GPUBufferUsage
    globalThis.GPUBufferUsage = { COPY_DST: 4, MAP_READ: 1, STORAGE: 128, COPY_SRC: 2 }
    try {
        const b = backend()
        let createCalls = 0
        b.canvasFormat = 'rgba8unorm'
        b.storageBuffers = new Map()
        b.retiredStorageBuffers = []
        b.device = {
            limits: { maxBufferSize: 1024 * 1024 },
            createBuffer(desc) {
                createCalls++
                return { size: desc.size, destroy() {} }
            }
        }

        for (const dims of [{ width: 10, height: Number.NaN }, { width: 10, height: -1 }, { width: 0, height: 10 }, { width: 2 ** 52, height: 2 }]) {
            let rejected = null
            b._canvasCopyRequests = [{ reject(err) { rejected = err } }]
            assert.strictEqual(b._encodeCanvasCopy({ copyTextureToBuffer() {} }, dims), null)
            assert.ok(rejected instanceof RangeError, `expected RangeError for ${dims.width}x${dims.height}`)
        }
        assert.strictEqual(createCalls, 0)

        for (const state of [
            { screenWidth: Number.NaN, screenHeight: 10 },
            { screenWidth: -10, screenHeight: 10 },
            { screenWidth: 0, screenHeight: 10 },
            { screenWidth: 1e200, screenHeight: 1e200 },
            { screenWidth: 1024, screenHeight: 1024 }
        ]) {
            assert.strictEqual(b.createStorageBuffer({ name: 'output_buffer' }, {}, state), null)
        }
        assert.strictEqual(createCalls, 0)

        const ok = b.createStorageBuffer({ name: 'output_buffer' }, {}, { screenWidth: 16, screenHeight: 16 })
        assert.strictEqual(ok.size, 4096)
        assert.strictEqual(createCalls, 1)
    } finally {
        globalThis.GPUBufferUsage = prevUsage
    }
})

test('GAP-774: WebGPUBackend._resolveComputeTargetTexture requires own properties', () => {
    const b = new WebGPUBackend({})
    const sentinel = { id: 'sentinel-o9' }
    const ownTex = { id: 'own-o0' }
    b.textures.set('global_o9', sentinel)
    b.textures.set('phys_o0', ownTex)

    assert.strictEqual(
        b._resolveComputeTargetTexture({ outputs: Object.create({ color: 'global_o9' }), storageTextures: {} }, {}),
        null
    )
    assert.strictEqual(
        b._resolveComputeTargetTexture(Object.create({ outputs: { color: 'global_o9' } }), {}),
        null
    )
    assert.strictEqual(
        b._resolveComputeTargetTexture({ outputs: { color: 'o0' } }, { writeSurfaces: Object.create({ o0: 'global_o9' }) }),
        null
    )
    assert.strictEqual(
        b._resolveComputeTargetTexture({ outputs: { color: 'outputTex' } }, {
            graph: Object.create({ renderSurface: 'o0' }),
            writeSurfaces: { o0: 'phys_o0' }
        }),
        null
    )
    assert.strictEqual(
        b._resolveComputeTargetTexture({ outputs: { color: 'outputTex' } }, {
            graph: { renderSurface: 'o0' },
            writeSurfaces: Object.create({ o0: 'phys_o0' })
        }),
        null
    )
    assert.strictEqual(
        b._resolveComputeTargetTexture({ outputs: { color: 'o0' } }, { writeSurfaces: { o0: 'phys_o0' } }),
        ownTex
    )
    assert.strictEqual(
        b._resolveComputeTargetTexture({ outputs: { color: 'outputTex' } }, {
            graph: { renderSurface: 'o0' },
            writeSurfaces: { o0: 'phys_o0' }
        }),
        ownTex
    )
    assert.strictEqual(
        b._resolveComputeTargetTexture({ outputs: { color: 'global_o9' } }, {}),
        sentinel
    )
})

test('GAP-773: WebGPUBackend.packUniformsWithLayout requires own properties', () => {
    const b = new WebGPUBackend({})
    assert.strictEqual(
        b.packUniformsWithLayout({ x: [1, 2] }, [Object.create({ name: 'x', slot: 1, components: 'xy' })]).byteLength,
        16
    )
    assert.strictEqual(
        b.packUniformsWithLayout({ x: [1, 2] }, { x: Object.create({ slot: 1, components: 'xy' }) }).byteLength,
        16
    )
    const inhByte = b.packUniformsWithLayout({ x: 1.5 }, Object.assign(Object.create({ layout: [{ name: 'x', offset: 0, size: 4, type: 'f32' }] }), { type: 'byte' }))
    assert.strictEqual(new DataView(inhByte.buffer, inhByte.byteOffset, inhByte.byteLength).getFloat32(0, true), 0)
    const ownArr = b.packUniformsWithLayout({ x: [1, 2] }, [{ name: 'x', slot: 1, components: 'xy' }])
    assert.strictEqual(ownArr.byteLength, 32)
    const ownView = new DataView(ownArr.buffer, ownArr.byteOffset, ownArr.byteLength)
    assert.strictEqual(ownView.getFloat32(16, true), 1)
    assert.strictEqual(ownView.getFloat32(20, true), 2)
    const ownObj = b.packUniformsWithLayout({ x: [3, 4] }, { x: { slot: 1, components: 'xy' } })
    assert.strictEqual(ownObj.byteLength, 32)
    const ownObjView = new DataView(ownObj.buffer, ownObj.byteOffset, ownObj.byteLength)
    assert.strictEqual(ownObjView.getFloat32(16, true), 3)
    assert.strictEqual(ownObjView.getFloat32(20, true), 4)
})

console.log(`\nWebGPU struct layout: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
