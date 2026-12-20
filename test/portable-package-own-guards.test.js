import assert from 'node:assert/strict'
import test from 'node:test'

import { loadPortablePackage } from '../shaders/src/portable/package.js'

const FRAGMENT = '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n'
const VERTEX = '#version 300 es\nvoid main() { gl_Position = vec4(0.0, 0.0, 0.0, 1.0); gl_PointSize = 1.0; }\n'
const WGSL = '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n'

function withProtoProps(props, fn) {
    const keys = Object.keys(props)
    try {
        for (const key of keys) {
            Object.defineProperty(Object.prototype, key, {
                value: props[key],
                configurable: true,
                writable: true,
                enumerable: false,
            })
        }
        return fn()
    } finally {
        for (const key of keys) {
            delete Object.prototype[key]
        }
    }
}

function makeV2Package(extraFiles = {}, defOverrides = {}) {
    const def = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'guardTest',
        func: 'guardTest',
        passes: {
            main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } },
        },
        ...defOverrides,
    }
    return new Map([
        ['definition.json', JSON.stringify(def)],
        ['glsl/main.glsl', FRAGMENT],
        ['wgsl/main.wgsl', WGSL],
        ...Object.entries(extraFiles),
    ])
}

function makeLegacyPackage(extraFiles = {}) {
    const def = {
        name: 'legacyGuard',
        func: 'legacyGuard',
        passes: [
            { name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } },
        ],
    }
    return new Map([
        ['definition.json', JSON.stringify(def)],
        ['glsl/main.glsl', FRAGMENT],
        ...Object.entries(extraFiles),
    ])
}

test('loadPortablePackage requires own pass.program and ignores inherited stage keys in partial-language checks', () => {
    const missingPassProgram = new Map([
        ['definition.json', JSON.stringify({
            name: 'missingProgram',
            func: 'missingProgram',
            passes: [{ inputs: {}, outputs: { fragColor: 'outputTex' } }],
        })],
        ['glsl/main.glsl', FRAGMENT],
    ])
    const multiPassGlslOnly = new Map([
        ['definition.json', JSON.stringify({
            format: 'noisemaker-portable-effect',
            version: 2,
            name: 'twoPassGlsl',
            func: 'twoPassGlsl',
            textures: {
                texA: { width: 'screen', height: 'screen' },
            },
            passes: {
                a: { program: 'passA', inputs: {}, outputs: { fragColor: 'texA' } },
                b: { program: 'passB', inputs: { inputTex: 'texA' }, outputs: { fragColor: 'outputTex' } },
            },
        })],
        ['glsl/passA.glsl', FRAGMENT],
        ['glsl/passB.glsl', FRAGMENT],
    ])

    withProtoProps(
        {
            program: 'main',
            wgsl: 'inherited-wgsl',
        },
        () => {
            const missing = loadPortablePackage(missingPassProgram)
            assert.equal(missing.definition, null)
            assert.ok(missing.diagnostics.some(d => d.code === 'missing-field' && d.path === 'passes.0.program'),
                `expected missing-field for passes.0.program under Object.prototype.program, got ${JSON.stringify(missing.diagnostics)}`)

            const multi = loadPortablePackage(multiPassGlslOnly)
            assert.deepEqual(multi.diagnostics, [])
            const needWebgpu = loadPortablePackage(multiPassGlslOnly, { backend: 'webgpu' })
            assert.ok(needWebgpu.diagnostics.some(d => d.code === 'missing-backend'),
                `expected missing-backend for webgpu on multi-pass glsl-only package, got ${JSON.stringify(needWebgpu.diagnostics)}`)
        },
    )
})

test('loadPortablePackage ignores inherited Object.prototype fields on definition.json (format, pointAttributeLayout, includes)', () => {
    const legacyPkg = makeLegacyPackage({
        'capabilities/readme.txt': 'legacy asset text',
        'shared/notes.txt': 'legacy shared asset',
    })

    withProtoProps(
        {
            format: 'noisemaker-portable-effect',
        },
        () => {
            const legacy = loadPortablePackage(legacyPkg)
            assert.deepEqual(legacy.diagnostics, [])
            assert.equal(legacy.profile, 'legacy')
            assert.ok(legacy.assets.has('capabilities/readme.txt'), 'legacy package must retain capabilities/ asset')
            assert.ok(legacy.assets.has('shared/notes.txt'), 'legacy package must retain shared/ asset')
        },
    )

    withProtoProps(
        {
            pointAttributeLayout: {
                version: 1,
                kind: 'points',
                width: 2,
                height: 2,
                capacity: 4,
                attributes: [
                    { name: 'xyz', format: 'rgba32f' },
                    { name: 'vel', format: 'rgba32f' },
                    { name: 'legacyRgba', format: 'rgba8' },
                    { name: 'ids', format: 'rgba32f' },
                ],
            },
            includes: ['shared/unused.glsl'],
        },
        () => {
            const v2 = loadPortablePackage(makeV2Package())
            assert.deepEqual(v2.diagnostics, [])
            assert.equal(v2.profile, 'v2')
            assert.equal(v2.pointAttributeLayout, null)
        },
    )
})

test('loadPortablePackage ignores inherited Object.prototype shader stage keys in completeness and duplicate checks', () => {
    const glslOnly = new Map([
        ['definition.json', JSON.stringify({
            format: 'noisemaker-portable-effect',
            version: 2,
            name: 'glslOnly',
            func: 'glslOnly',
            passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
        })],
        ['glsl/main.glsl', FRAGMENT],
    ])
    const splitGlsl = new Map([
        ['definition.json', JSON.stringify({
            format: 'noisemaker-portable-effect',
            version: 2,
            name: 'splitGlsl',
            func: 'splitGlsl',
            passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
        })],
        ['glsl/main.vert', VERTEX],
        ['glsl/main.frag', FRAGMENT],
    ])
    const wgslOnly = new Map([
        ['definition.json', JSON.stringify({
            format: 'noisemaker-portable-effect',
            version: 2,
            name: 'wgslOnly',
            func: 'wgslOnly',
            passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
        })],
        ['wgsl/main.wgsl', WGSL],
    ])

    withProtoProps(
        {
            vertex: 'inherited-vertex',
            fragment: 'inherited-fragment',
            wgsl: 'inherited-wgsl',
        },
        () => {
            const loaded = loadPortablePackage(glslOnly)
            assert.deepEqual(loaded.diagnostics, [])
            const needWebgpu = loadPortablePackage(glslOnly, { backend: 'webgpu' })
            assert.ok(needWebgpu.diagnostics.some(d => d.code === 'missing-backend'),
                `expected missing-backend for webgpu on glsl-only package, got ${JSON.stringify(needWebgpu.diagnostics)}`)
        },
    )

    withProtoProps(
        {
            glsl: 'inherited-glsl',
            fragment: 'inherited-fragment',
        },
        () => {
            const loadedSplit = loadPortablePackage(splitGlsl)
            assert.deepEqual(loadedSplit.diagnostics, [])

            const needWebgl = loadPortablePackage(wgslOnly, { backend: 'webgl2' })
            assert.ok(needWebgl.diagnostics.some(d => d.code === 'missing-backend'),
                `expected missing-backend for webgl2 on wgsl-only package, got ${JSON.stringify(needWebgl.diagnostics)}`)
        },
    )
})

test('loadPortablePackage requires own stage extension entries so inherited extensions stay assets', () => {
    const pkg = makeV2Package({
        'glsl/notes.txt': 'plain text asset inside glsl/',
        'glsl/meta.toString': 'asset with prototype property name',
    })

    withProtoProps({ '.txt': 'glsl' }, () => {
        const loaded = loadPortablePackage(pkg)
        assert.deepEqual(loaded.diagnostics, [])
        assert.ok(loaded.assets.has('glsl/notes.txt'), 'glsl/notes.txt must remain an asset under prototype .txt')
        assert.ok(loaded.assets.has('glsl/meta.toString'), 'glsl/meta.toString must remain an asset')
        assert.equal(Object.hasOwn(loaded.shaders, 'notes'), false)
        assert.equal(Object.hasOwn(loaded.shaders, 'meta'), false)
    })
})
