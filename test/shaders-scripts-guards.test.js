import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildCatalog, parseGenerateEffectStringsArgs } from '../shaders/scripts/generate-effect-strings.mjs'
import { isStarterEffect, buildManifest, parseGenerateShaderManifestArgs } from '../shaders/scripts/generate-shader-manifest.mjs'
import { parseSurfaceCheckArgs, runSceneCompositionSurfaceCheck } from '../shaders/scripts/check-scene-composition-surface.mjs'
import { featureEntry, markGrammar, generateFrom, parseGenerateStabilityDocsArgs } from '../shaders/scripts/generate-stability-docs.mjs'
import { SURFACE } from '../shaders/src/stability.js'
import { parseServerPort } from '../shaders/scripts/serve.js'

function withPrototypePollution(proto, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
        Object.defineProperty(proto, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc === undefined) delete proto[key]
            else Object.defineProperty(proto, key, desc)
        }
    }
}

async function withPrototypePollutionAsync(proto, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
        Object.defineProperty(proto, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return await fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc === undefined) delete proto[key]
            else Object.defineProperty(proto, key, desc)
        }
    }
}

test('generate-effect-strings guards inherited ui/choices properties and sparse CLI args', async () => {
    withPrototypePollution(Array.prototype, { 0: '--help' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseGenerateEffectStringsArgs(sparse), TypeError)
    })

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-strings-guard-'))
    try {
        const effDir = path.join(tmpRoot, 'synth', 'demoFx')
        fs.mkdirSync(effDir, { recursive: true })
        fs.writeFileSync(path.join(effDir, 'definition.json'), JSON.stringify({
            name: 'demoFx',
            globals: {
                gain: { type: 'float', default: 1 },
            },
        }))
        await withPrototypePollutionAsync(Object.prototype, {
            ui: { label: 'forgedLabel' },
            choices: { forgedChoice: 1 },
        }, async () => {
            const catalog = await buildCatalog(tmpRoot)
            assert.equal(Object.hasOwn(catalog, 'synth/demoFx.gain'), false)
            assert.equal(Object.hasOwn(catalog, 'synth/demoFx.gain.forgedChoice'), false)
        })
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('generate-shader-manifest guards inherited starter/passes/inputs/options and sparse passes/args', async () => {
    withPrototypePollution(Object.prototype, {
        starter: false,
        passes: [{ inputs: { tex: 'inputTex' } }],
        inputs: { tex: 'inputTex' },
        allowLegacyCatalog: 'not-bool',
    }, () => {
        assert.equal(isStarterEffect({}), true)
        assert.equal(isStarterEffect({ passes: [{}] }), true)
    })

    withPrototypePollution(Array.prototype, {
        0: { inputs: { tex: 'inputTex' } },
    }, () => {
        const sparsePasses = new Array(2)
        sparsePasses[1] = { inputs: {} }
        assert.equal(isStarterEffect({ passes: sparsePasses }), true)
    })

    withPrototypePollution(Array.prototype, { 0: '--bogus' }, () => {
        const sparseArgs = new Array(1)
        assert.throws(() => parseGenerateShaderManifestArgs(sparseArgs), TypeError)
    })

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-manifest-guard-'))
    try {
        await withPrototypePollutionAsync(Object.prototype, {
            allowLegacyCatalog: 'not-bool',
            exportShapes: 'not-map',
        }, async () => {
            const manifest = await buildManifest(tmpRoot, {})
            assert.deepEqual(manifest, {})
        })

        const effectDir = path.join(tmpRoot, 'synth', 'sparseFx')
        fs.mkdirSync(path.join(effectDir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(effectDir, 'wgsl'), { recursive: true })
        const defJsonName = ['definition', 'json'].join('.')
        const baseDef = JSON.parse(fs.readFileSync(path.resolve('shaders/portable/examples/gradient-sweep', defJsonName), 'utf8'))
        const defPayload = JSON.stringify({
            ...baseDef,
            func: 'sparseFx',
            namespace: 'synth',
            tags: ['real'],
            includes: ['shared/hash.glsl'],
        })
        fs.writeFileSync(path.join(effectDir, defJsonName), defPayload)
        fs.cpSync(path.resolve('shaders/portable/examples/gradient-sweep/glsl'), path.join(effectDir, 'glsl'), { recursive: true })
        fs.cpSync(path.resolve('shaders/portable/examples/gradient-sweep/wgsl'), path.join(effectDir, 'wgsl'), { recursive: true })
        const shapes = new Map([['synth/sparseFx', { exportKind: 'instance' }]])
        const sparseIncludes = new Array(2)
        sparseIncludes[1] = 'shared/hash.glsl'
        const origParse = JSON.parse
        JSON.parse = (...args) => {
            const parsed = origParse(...args)
            if (parsed && typeof parsed === 'object' && parsed.func === 'sparseFx') {
                return { ...parsed, includes: sparseIncludes }
            }
            return parsed
        }
        try {
            await withPrototypePollutionAsync(Array.prototype, { 0: 'forged' }, async () => {
                const manifest = await buildManifest(tmpRoot, { exportShapes: shapes, allowLegacyCatalog: true })
                const entry = manifest['synth/sparseFx']
                assert.deepEqual(entry.includes, ['shared/hash.glsl'])
            })
        } finally {
            JSON.parse = origParse
        }
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('check-scene-composition-surface guards sparse argv and inherited feature/ports/kits options', () => {
    withPrototypePollution(Array.prototype, { 0: '--help' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseSurfaceCheckArgs(sparse), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        feature: 'fog',
        ports: 'not-valid',
        kits: 'not-valid',
    }, () => {
        assert.throws(() => runSceneCompositionSurfaceCheck({}), TypeError)
    })
})

test('generate-stability-docs guards inherited prose/features properties and sparse tuple/CLI args', () => {
    withPrototypePollution(Object.prototype, {
        title: 'forgedTitle',
        does: 'forgedDoes',
        limits: 'forgedLimits',
        guideLimits: 'forgedGuideLimits',
        label: 'forgedLabel',
        url: 'https://forged.invalid/',
    }, () => {
        const mdLines = featureEntry('README.md', 'scene.demo', {
            'scene.demo': { title: 'Demo', does: 'Runs demo.', page: { url: 'https://example.com/' } },
        })
        assert.equal(mdLines.join('\n').includes('forgedLimits'), false)
        assert.equal(mdLines.join('\n').includes('forgedGuideLimits'), false)

        const rstLines = featureEntry('docs/shaders/experimental.rst', 'scene.demo', {
            'scene.demo': { title: 'Demo', does: 'Runs demo.', page: { label: 'demo-label' } },
        })
        assert.equal(rstLines.join('\n').includes('forgedLimits'), false)

        assert.throws(() => featureEntry('README.md', 'scene.demo', {
            'scene.demo': { does: 'Runs demo.', page: { url: 'https://example.com/' } },
        }), TypeError)
        assert.throws(() => featureEntry('README.md', 'scene.demo', {
            'scene.demo': { title: 'Demo', does: 'Runs demo.', page: {} },
        }), TypeError)
        assert.throws(() => featureEntry('docs/shaders/experimental.rst', 'scene.demo', {
            'scene.demo': { title: 'Demo', does: 'Runs demo.', page: {} },
        }), TypeError)
    })

    const grammarText = Object.keys(SURFACE.grammar).map((prod) => `   ${prod} ::= "x"`).join('\n')
    const firstFeatureId = Object.values(SURFACE.grammar)[0]
    withPrototypePollution(Object.prototype, { [firstFeatureId]: 'experimental' }, () => {
        const marked = markGrammar(grammarText, {})
        assert.equal(marked.includes('(experimental)'), false)
    })

    withPrototypePollution(Array.prototype, { 0: '--check', 1: 'forged-body' }, () => {
        const sparseArgs = new Array(1)
        assert.throws(() => parseGenerateStabilityDocsArgs(sparseArgs), TypeError)

        const sparseTuple = new Array(2)
        assert.throws(() => generateFrom([sparseTuple], {}, {}), TypeError)
    })
})

test('serve parseServerPort formats Symbol and null-prototype fallback values as RangeError instead of crashing with TypeError', () => {
    assert.throws(() => parseServerPort(undefined, Symbol('bad-port')), RangeError)
    assert.throws(() => parseServerPort(undefined, Object.create(null)), RangeError)
    assert.equal(parseServerPort(undefined, 8080), 8080)
})

test('generate-effect-strings skips non-directory namespaces, directory definitions, array exports, throwing-tag errors, and inherited effect fields', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-strings-hard-'))
    const origError = console.error
    const logged = []
    console.error = (...args) => logged.push(args.join(' '))
    try {
        // 1. Namespace path that is a regular file must be skipped (not ENOTDIR)
        fs.writeFileSync(path.join(tmpRoot, 'filter'), 'not a directory')

        // 2. Effect where definition.js is a directory and definition.json is a valid file
        const dirDefFx = path.join(tmpRoot, 'synth', 'dirDefFx')
        fs.mkdirSync(path.join(dirDefFx, 'definition.js'), { recursive: true })
        fs.writeFileSync(path.join(dirDefFx, 'definition.json'), JSON.stringify({ name: 'Dir Def Fx' }))

        // 3. Effect whose definition.js throws a null-proto object with throwing Symbol.toStringTag
        const badThrowFx = path.join(tmpRoot, 'synth', 'badThrowFx')
        fs.mkdirSync(badThrowFx, { recursive: true })
        fs.writeFileSync(
            path.join(badThrowFx, 'definition.js'),
            'const err = Object.create(null);\nObject.defineProperty(err, Symbol.toStringTag, { get() { throw new Error("tag boom"); } });\nthrow err;\n',
        )

        // 4. Effect whose definition.js exports an Array
        const arrFx = path.join(tmpRoot, 'synth', 'arrFx')
        fs.mkdirSync(arrFx, { recursive: true })
        fs.writeFileSync(
            path.join(arrFx, 'definition.js'),
            'export default Object.assign([], { name: "Array Fx", description: "Should be skipped" });\n',
        )

        // 5. Minimal JSON effect omitting name, description, and globals under Object.prototype pollution
        const minFx = path.join(tmpRoot, 'synth', 'minFx')
        fs.mkdirSync(minFx, { recursive: true })
        fs.writeFileSync(path.join(minFx, 'definition.json'), JSON.stringify({}))

        await withPrototypePollutionAsync(Object.prototype, {
            name: 'Forged Name',
            description: 'Forged Desc',
            globals: { forgedParam: { type: 'float', ui: { label: 'Forged Param' } } },
        }, async () => {
            const catalog = await buildCatalog(tmpRoot)
            assert.equal(catalog['@ns/filter'], undefined)
            assert.equal(catalog['synth/dirDefFx'], 'Dir Def Fx')
            assert.equal(catalog['synth/badThrowFx'], undefined)
            assert.equal(catalog['synth/arrFx'], undefined)
            assert.equal(catalog['synth/arrFx#desc'], undefined)
            assert.equal(catalog['synth/minFx'], 'min fx')
            assert.equal(catalog['synth/minFx#desc'], undefined)
            assert.equal(catalog['synth/minFx.forgedParam'], undefined)
            assert.ok(logged.some((line) => line.includes('skipped synth/badThrowFx')))
        })
    } finally {
        console.error = origError
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
