// The shaders pragma directive: a 2.x program may declare `shaders 1`,
// `shaders 1.0`, or `shaders 1.0.353` after `search` and before the first
// statement, at most once, in any order with `migration`, `gamut`, and `seed`.
// The unparser writes it after `search` and before `migration`/`gamut`/`seed`,
// `migrate()` leaves pragma programs unchanged, and `CanvasRenderer`
// loads/compiles 1.x shader editions in completely isolated registries.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
    CanvasRenderer,
    Effect,
    compile,
    compileGraph,
    DEFAULT_SHADERS_CDN_ORIGIN,
    extractShadersPragma,
    getEffect,
    migrate,
    parseShadersPragma,
    registerEffect,
    registerStarterOps,
    resolveShadersPragmaSource,
    unparse,
} from '../src/index.js'
import stdEnums, { mergeIntoEnums } from '../src/lang/enums.js'
import { ops } from '../src/lang/ops.js'
import { getParamAliases } from '../src/lang/paramAliases.js'
import { checkEffectAlias } from '../src/lang/effectAliases.js'
import { isStarterOp } from '../src/lang/validator.js'

const noiseV2 = new Effect({
    name: 'Noise',
    namespace: 'synth',
    func: 'noise',
    starter: true,
    globals: {
        scaleX: { type: 'float', default: 4, min: 1, max: 100, uniform: 'scaleX' },
        mode: { type: 'int', default: 0, choices: { smooth: 0, sharp: 1 }, uniform: 'mode' },
    },
    passes: [{ name: 'main', program: 'noise', outputs: { fragColor: 'outputTex' } }],
    shaders: {
        noise: {
            glsl: '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(0.2,0.0,0.0,1.0);}',
            wgsl: '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(0.2,0.0,0.0,1.0); }',
        },
    },
})

const bloomV2 = new Effect({
    name: 'Bloom',
    namespace: 'filter',
    func: 'bloom',
    globals: {
        amount: { type: 'float', default: 0.5, min: 0, max: 1, uniform: 'amount' },
    },
    passes: [{ name: 'main', program: 'bloom', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }],
    shaders: {
        bloom: {
            glsl: '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(1.0);}',
            wgsl: '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }',
        },
    },
})

const setupRenderer = new CanvasRenderer()
for (const [namespace, name, instance] of [['synth', 'Noise', noiseV2], ['filter', 'Bloom', bloomV2]]) {
    const choices = setupRenderer.registerEffectWithRuntime({ namespace, name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
}
registerStarterOps(['synth.noise', 'noise'])

const errors = c => c.diagnostics.filter(d => d.severity === 'error')

function parseError(src) {
    try {
        compile(src)
    } catch (error) {
        return error
    }
    assert.fail(`expected a parse error for:\n${src}`)
}

const EXAMPLE = 'search synth, filter\nshaders 1\n\nnoise(scaleX: 4)\n  .bloom()\n  .write(o0)\n\nrender(o0)'

test('a program with shaders 1, 1.0, or 1.0.353 compiles with its exact version string, and one without has none', () => {
    for (const version of ['1', '1.0', '1.0.353', '1.5', '1.5.12']) {
        const src = EXAMPLE.replace('shaders 1', `shaders ${version}`)
        const declared = compile(src)
        assert.deepEqual(errors(declared), [], version)
        assert.equal(declared.shaders, version, version)
        assert.equal(compileGraph(src).shaders, version, version)
        assert.equal(extractShadersPragma(src), version, version)
    }
    const plainSrc = EXAMPLE.replace('shaders 1\n', '')
    const plain = compile(plainSrc)
    assert.deepEqual(errors(plain), [])
    assert.equal('shaders' in plain, false)
    assert.equal(compileGraph(plainSrc).shaders, null)
    assert.equal(extractShadersPragma(plainSrc), null)
})

test('a shaders comment cannot inherit a pragma from the parsed program prototype', () => {
    const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'shaders')
    Object.defineProperty(Object.prototype, 'shaders', {
        configurable: true, writable: true, value: { value: 'inherited' }
    })
    try {
        assert.equal(extractShadersPragma('search synth\n// shaders\nnoise().write(o0)'), null)
    } finally {
        if (previous) Object.defineProperty(Object.prototype, 'shaders', previous)
        else delete Object.prototype.shaders
    }
})

test('the shaders directive may sit in any order with migration, gamut, and seed', () => {
    const headers = ['shaders 1.0.353', 'migration 2', 'gamut p3', 'seed 7']
    const perms = [
        [0, 1, 2, 3],
        [3, 2, 1, 0],
        [1, 0, 3, 2],
        [2, 3, 0, 1],
        [3, 0, 2, 1],
        [1, 2, 3, 0],
    ]
    for (const order of perms) {
        const src = `search synth\n${order.map(i => headers[i]).join('\n')}\nnoise().write(o0)`
        const c = compile(src)
        assert.deepEqual(errors(c), [], src)
        assert.equal(c.shaders, '1.0.353', src)
        assert.equal(c.migration, 2, src)
        assert.equal(c.gamut, 'p3', src)
        assert.equal(c.seed, 7, src)
        const graph = compileGraph(src)
        assert.equal(graph.shaders, '1.0.353', src)
        assert.equal(graph.gamut, 'p3', src)
    }
})

test('invalid, duplicate, misplaced, split, leading-zero, 4-part, or non-1.x shaders directives fail with P014 and locations', () => {
    const cases = [
        ['search synth\nshaders 1\nshaders 1\nnoise().write(o0)', /Only one shaders directive/, { line: 3, column: 1 }],
        ['search synth\nnoise().write(o0)\nshaders 1', /must appear before other statements/, { line: 3, column: 1 }],
        ['search synth\nlet a = 1\nshaders 1\nnoise().write(o0)', /must appear before other statements/, { line: 3, column: 1 }],
        ['search synth\npart edge {\n  .bloom()\n}\nshaders 1\nnoise().write(o0)', /must appear before other statements/, { line: 5, column: 1 }],
        ['search synth\ncamera(fov: 30)\nshaders 1\nnoise().write(o0)', /must appear before other statements/, { line: 3, column: 1 }],
        ['search synth\nrender(o0)\nshaders 1', /must appear before other statements/, { line: 3, column: 1 }],
        ['shaders 1\nsearch synth\nnoise().write(o0)', /must follow the search directive/, { line: 1, column: 1 }],
        ['search synth\nshaders 1.0 .353\nnoise().write(o0)', /Unexpected token/, { line: 2, column: 13 }],
        ['search synth\nshaders 1.0.353.1\nnoise().write(o0)', /must be a 1\.x version/, { line: 2, column: 9 }],
        ['search synth\nshaders 1.00\nnoise().write(o0)', /must be a 1\.x version/, { line: 2, column: 9 }],
        ['search synth\nshaders 1.0.01\nnoise().write(o0)', /must be a 1\.x version/, { line: 2, column: 9 }],
        ['search synth\nshaders 01\nnoise().write(o0)', /must be a 1\.x version/, { line: 2, column: 9 }],
        ['search synth\nshaders 2\nnoise().write(o0)', /must be a 1\.x version/, { line: 2, column: 9 }],
        ['search synth\nshaders 2.0\nnoise().write(o0)', /must be a 1\.x version/, { line: 2, column: 9 }],
        ['search synth\nshaders 0.9\nnoise().write(o0)', /must be a 1\.x version/, { line: 2, column: 9 }],
        ['search synth\nshaders 1 foo\nnoise().write(o0)', /Unexpected token/, { line: 2, column: 11 }],
        ['search synth\nshaders one\nnoise().write(o0)', /must be a 1\.x version/, { line: 2, column: 9 }],
        ['search synth\nshaders\nnoise().write(o0)', /must be a 1\.x version/, { line: 3, column: 1 }],
    ]
    for (const [src, pattern, expectedLoc] of cases) {
        const error = parseError(src)
        assert.equal(error.diagnostic?.code, 'P014', src)
        assert.match(error.message, pattern, src)
        assert.match(error.message, /at line \d+ col \d+/, src)
        assert.deepEqual(error.diagnostic.location, expectedLoc, src)
    }
})

test('shaders stays an ordinary identifier or call name, and a comment may precede the directive', () => {
    const named = compile('search synth\nlet shaders = 4\nnoise(scaleX: shaders).write(o0)')
    assert.deepEqual(errors(named), [])
    assert.equal('shaders' in named, false)

    const commented = compile('search synth\n// pinned to 1.x\nshaders 1.0.353\nnoise().write(o0)')
    assert.deepEqual(errors(commented), [])
    assert.equal(commented.shaders, '1.0.353')

    const call = compile('search synth\nshaders().write(o0)')
    assert.equal('shaders' in call, false)
    assert.equal(call.diagnostics.some(d => d.code === 'P014'), false)
})

test('unparser writes shaders after search and before migration/gamut/seed in both omitSearchDirective modes and round-trips identically', () => {
    assert.match(unparse(compile(EXAMPLE)), /^search synth, filter\nshaders 1\n\n/)
    assert.match(
        unparse(compile('search synth\nseed 7\ngamut p3\nmigration 3\nshaders 1.0.353\nnoise().write(o0)')),
        /^search synth\nshaders 1\.0\.353\nmigration 3\ngamut p3\nseed 7\n\n/
    )
    assert.match(
        unparse(compile('search synth\nseed 7\ngamut p3\nshaders 1.0\nnoise().write(o0)'), {}, { omitSearchDirective: true }),
        /^shaders 1\.0\ngamut p3\nseed 7\n\n/
    )

    for (const version of ['1', '1.0', '1.0.353']) {
        const variants = [
            EXAMPLE.replace('shaders 1', `shaders ${version}`),
            `search synth\nshaders ${version}\ngamut p3\nseed 7\n\nnoise(scaleX: 4)\n  .write(o0)\n\nrender(o0)`,
        ]
        for (const src of variants) {
            const once = unparse(compile(src))
            const recompiled = compile(once)
            assert.deepEqual(errors(recompiled), [], src)
            assert.equal(recompiled.shaders, version, src)
            const again = unparse(recompiled)
            assert.equal(again, once, src)
        }
    }
    assert.doesNotMatch(unparse(compile(EXAMPLE.replace('shaders 1\n', ''))), /shaders/)
})

test('migrate() leaves any valid shaders 1.x pragma program byte-for-byte unchanged', () => {
    for (const version of ['1', '1.0', '1.0.353']) {
        const src = `search synth, render\nshaders ${version}\nnoise().pointsRender(viewMode: perspective).write(o0)\nrender(o0)\n`
        const result = migrate(src)
        assert.equal(result.changed, false, version)
        assert.equal(result.source, src, version)
    }
})

test('host shader provider URLs trim whitespace before resolving paths', () => {
    const resolve = supplied => resolveShadersPragmaSource('1', { legacyShadersProvider: () => supplied })
    const baseUrl = 'https://assets.test/edition'
    for (const provider of ['  ' + baseUrl + '/ ', { baseUrl: ' ' + baseUrl + '/  ' }]) {
        assert.equal(resolve(provider).baseUrl, baseUrl)
        assert.equal(resolve(provider).manifestUrl, baseUrl + '/effects/manifest.json')
    }
    assert.equal(resolve('   ').kind, 'cdn')
    assert.equal(resolve({ baseUrl: '  ' }).manifestUrl, null)
})

test('resolveShadersPragmaSource maps 1, 1.0, and 1.0.353 to CDN paths and honors host-supplied providers', () => {
    for (const [version, precision] of [['1', 'major'], ['1.0', 'minor'], ['1.0.353', 'patch']]) {
        const parsed = parseShadersPragma(version)
        assert.equal(parsed.precision, precision)
        assert.equal(parsed.pathSegment, `/${version}/`)

        const cdn = resolveShadersPragmaSource(version)
        assert.equal(cdn.kind, 'cdn')
        assert.equal(cdn.baseUrl, `${DEFAULT_SHADERS_CDN_ORIGIN}/${version}`)
        assert.equal(cdn.manifestUrl, `${DEFAULT_SHADERS_CDN_ORIGIN}/${version}/effects/manifest.json`)
        assert.equal(cdn.effectBundleUrl('synth', 'noise'), `${DEFAULT_SHADERS_CDN_ORIGIN}/${version}/effects/synth/noise.js`)
    }

    const customOrigin = resolveShadersPragmaSource('1.0', { legacyShadersOrigin: 'https://cdn.example.test/' })
    assert.equal(customOrigin.manifestUrl, 'https://cdn.example.test/1.0/effects/manifest.json')

    const byUrlMap = resolveShadersPragmaSource('1.0.353', {
        legacyShadersProvider: { '1.0.353': 'https://local.bundle.test/1.0.353/' },
    })
    assert.equal(byUrlMap.kind, 'host-url')
    assert.equal(byUrlMap.manifestUrl, 'https://local.bundle.test/1.0.353/effects/manifest.json')
    assert.equal(byUrlMap.effectBundleUrl('filter', 'bloom'), 'https://local.bundle.test/1.0.353/effects/filter/bloom.js')

    const byWildcard = resolveShadersPragmaSource('1', {
        legacyShadersProvider: new Map([['*', (v) => `https://bundled.test/${v}`]]),
    })
    assert.equal(byWildcard.kind, 'cdn') // non-string/non-object map value falls back

    const byFn = resolveShadersPragmaSource('1', {
        legacyShadersProvider: (version) => ({
            baseUrl: `file:///bundled/${version}`,
            manifest: { 'synth/noise': { starter: true } },
            loadEffect: async () => null,
        }),
    })
    assert.equal(byFn.kind, 'host-provider')
    assert.deepEqual(byFn.manifest, { 'synth/noise': { starter: true } })
    assert.equal(typeof byFn.loadEffect, 'function')

    assert.throws(() => parseShadersPragma('2.0'), /Invalid shaders pragma version/)
    assert.throws(() => parseShadersPragma('1.0.01'), /Invalid shaders pragma version/)
})

test('isolated 1.x editions compile with legacy aliases, enums, bundled Effect stubs, and user.* without mutating 2.x globals', async () => {
    // Simulate a bundled 1.x Effect base class (esbuild inlines its own Effect class in 1.x bundles).
    class BundledLegacyEffect {
        constructor(cfg = {}) {
            Object.assign(this, cfg)
            if (cfg.asyncInit) this._configAsyncInit = cfg.asyncInit
            if (cfg.onUpdate) this._configOnUpdate = cfg.onUpdate
        }
        onInit() { this._configOnInit && this._configOnInit.call(this) }
        onUpdate(e) { return this._configOnUpdate ? this._configOnUpdate.call(this, e) : {} }
        onDestroy() { this._configOnDestroy && this._configOnDestroy.call(this) }
        asyncInit(e) { return this._configAsyncInit ? this._configAsyncInit.call(this, e) : Promise.resolve() }
    }

    const legacyNoiseV1 = new BundledLegacyEffect({
        name: 'Noise',
        namespace: 'synth',
        func: 'noise',
        starter: true,
        paramAliases: { legacyScale: 'scaleX' },
        globals: {
            scaleX: { type: 'float', default: 75, min: 1, max: 100, uniform: 'scaleX' },
            mode: { type: 'int', default: 0, choices: { legacyOnlyChoice: 7 }, uniform: 'mode' },
        },
        passes: [{ name: 'main', program: 'noise', outputs: { fragColor: 'outputTex' } }],
        shaders: {
            noise: {
                glsl: '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(0.9,0.0,0.0,1.0);}',
                wgsl: '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(0.9,0.0,0.0,1.0); }',
            },
        },
    })

    const legacyAsyncEffect = new BundledLegacyEffect({
        name: 'LegacyText',
        namespace: 'synth',
        func: 'legacyText',
        starter: true,
        asyncInit() { return Promise.resolve() },
        globals: {
            size: { type: 'float', default: 12, min: 1, max: 64, uniform: 'size' },
        },
        passes: [{ name: 'main', program: 'legacyText', outputs: { fragColor: 'outputTex' } }],
        shaders: {
            legacyText: {
                glsl: '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(0.5);}',
                wgsl: '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(0.5); }',
            },
        },
    })

    const legacyNoisePinned = new BundledLegacyEffect({
        name: 'Noise',
        namespace: 'synth',
        func: 'noise',
        starter: true,
        globals: {
            scaleX: { type: 'float', default: 50, min: 1, max: 100, uniform: 'scaleX' },
        },
        passes: [{ name: 'main', program: 'noise', outputs: { fragColor: 'outputTex' } }],
        shaders: {
            noise: {
                glsl: '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(0.3,0.3,0.0,1.0);}',
                wgsl: '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(0.3,0.3,0.0,1.0); }',
            },
        },
    })

    const loadCounts = new Map()
    const provider = (version) => ({
        manifest: {
            'synth/noise': { starter: true },
            'synth/legacyText': { starter: true },
        },
        loadEffect: async (effectId) => {
            const key = `${version}:${effectId}`
            loadCounts.set(key, (loadCounts.get(key) || 0) + 1)
            // Yield microtask to verify concurrent load deduplication.
            await Promise.resolve()
            if (effectId === 'synth/legacyText') return legacyAsyncEffect
            if (version === '1.0.353') return legacyNoisePinned
            return legacyNoiseV1
        },
    })

    const renderer = new CanvasRenderer({ legacyShadersProvider: provider })
    // Snapshot 2.x globals before touching any 1.x pragma edition.
    const beforeNoiseV2 = getEffect('synth.noise')
    const beforeOpsKeys = Object.keys(ops).sort()
    const beforeNoiseAliases = { ...getParamAliases('synth.noise') }
    const beforeEnumKeys = Object.keys(stdEnums.synth?.noise?.mode || {}).sort()
    const beforeManifestKeys = Object.keys(renderer._manifest)

    // Load a `user.*` portable effect on the renderer and verify it works inside `shaders 1`.
    const userTint = new Effect({
        name: 'myTint',
        namespace: 'user',
        func: 'myTint',
        globals: { gain: { type: 'float', default: 1.0, uniform: 'gain' } },
        passes: [{ name: 'main', program: 'myTint', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }],
        shaders: {
            myTint: {
                glsl: '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(1.0);}',
                wgsl: '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }',
            },
        },
    })
    renderer._loadedEffects.set('user/myTint', { namespace: 'user', name: 'myTint', instance: userTint })

    // Concurrent + interleaved edition loads across `1` and `1.0.353`.
    const dslV1 = 'search synth, user\nshaders 1\ngamut p3\nlet fn = noise\nfn(legacyScale: 12, mode: legacyOnlyChoice).myTint(gain: 0.5).write(o0)\nrender(o0)'
    const dslV10353 = 'search synth\nshaders 1.0.353\nnoise(scaleX: 22).write(o0)\nrender(o0)'
    const dslAsync = 'search synth\nshaders 1\nlegacyText(size: 18).write(o0)\nrender(o0)'

    const [ed1a, ed1b, edPinned, edAsync] = await Promise.all([
        renderer._ensureLegacyEditionForDsl('1', dslV1),
        renderer._ensureLegacyEditionForDsl('1', dslV1),
        renderer._ensureLegacyEditionForDsl('1.0.353', dslV10353),
        renderer._ensureLegacyEditionForDsl('1', dslAsync),
    ])

    assert.equal(ed1a, ed1b)
    assert.equal(ed1a, edAsync)
    assert.notEqual(ed1a, edPinned)
    assert.equal(loadCounts.get('1:synth/noise'), 1, 'concurrent loads in edition 1 must deduplicate')
    assert.equal(loadCounts.get('1.0.353:synth/noise'), 1, 'edition 1.0.353 loads independently')

    // Bundled no-op hooks normalized to Effect.prototype, real hooks preserved.
    assert.equal(legacyNoiseV1.asyncInit, Effect.prototype.asyncInit)
    assert.equal(legacyNoiseV1.onUpdate, Effect.prototype.onUpdate)
    assert.notEqual(legacyAsyncEffect.asyncInit, Effect.prototype.asyncInit)
    assert.equal(typeof legacyAsyncEffect._configAsyncInit, 'function')

    // Compile 1.x programs inside their isolated editions.
    const { withLegacyEdition } = await import('../src/runtime/shaders-pragma.js')
    const graphV1 = withLegacyEdition(ed1a, () => compileGraph(dslV1), { userEffects: renderer._loadedEffects })
    assert.equal(graphV1.shaders, '1')
    assert.equal(graphV1.gamut, 'p3')
    assert.equal(graphV1.passes[0].uniforms.scaleX, 12, '1.x legacyScale param alias resolves in edition 1')
    assert.equal(graphV1.passes[0].uniforms.mode, 7, '1.x legacyOnlyChoice enum resolves in edition 1')
    assert.equal(graphV1.passes[1].uniforms.gain, 0.5, 'user.* effect resolves alongside shaders 1')

    const graphPinned = withLegacyEdition(edPinned, () => compileGraph(dslV10353), { userEffects: renderer._loadedEffects })
    assert.equal(graphPinned.shaders, '1.0.353')
    assert.equal(graphPinned.passes[0].uniforms.scaleX, 22)

    // Verify ZERO mutation of 2.x global registries and renderer state!
    assert.equal(getEffect('synth.noise'), beforeNoiseV2)
    assert.equal(getEffect('synth.legacyText'), undefined)
    assert.deepEqual(Object.keys(ops).sort(), beforeOpsKeys)
    assert.deepEqual(getParamAliases('synth.noise'), beforeNoiseAliases)
    assert.equal(checkEffectAlias('synth.legacyText'), null)
    assert.equal(isStarterOp('synth.legacyText'), false)
    assert.deepEqual(Object.keys(stdEnums.synth?.noise?.mode || {}).sort(), beforeEnumKeys)
    assert.deepEqual(Object.keys(renderer._manifest), beforeManifestKeys)
    assert.equal(renderer._loadedEffects.has('synth/noise'), false)
    assert.equal(renderer._effectLoadingPromises.size, 0)

    // And a 2.x compile still sees 2.x's choices/aliases only (legacyScale/legacyOnlyChoice do NOT leak).
    const v2Compiled = compile('search synth\nnoise(scaleX: 8, mode: sharp).write(o0)\nrender(o0)')
    assert.deepEqual(errors(v2Compiled), [])
    assert.equal(compile('search synth\nnoise(mode: legacyOnlyChoice).write(o0)').diagnostics.some(d => d.severity === 'error'), true)
})

test('isLegacy1xEdition gates 2.x-only pipeline transforms (simulation clock, rotation radians, int automation) on major version 1 only', async () => {
    const { isLegacy1xEdition } = await import('../src/runtime/shaders-pragma.js')
    const { Pipeline } = await import('../src/runtime/pipeline.js')

    for (const v of ['1', '1.0', '1.0.353', { shaders: '1' }, { shaders: '1.0' }, { shaders: '1.0.353' }]) {
        assert.equal(isLegacy1xEdition(v), true, `expected 1.x edition for ${JSON.stringify(v)}`)
    }
    for (const v of [null, undefined, '', '2', '2.0', { shaders: null }, { shaders: '2' }, { shaders: '2.0.0' }]) {
        assert.equal(isLegacy1xEdition(v), false, `expected non-1.x edition for ${JSON.stringify(v)}`)
    }

    const makePipeline = (shadersVersion) => {
        const uploadedPasses = []
        const stubBackend = {
            getName: () => 'WebGL2',
            executePass: (pass) => { uploadedPasses.push(structuredClone(pass.uniforms)) },
            textures: new Map(),
            programs: new Map(),
        }
        const graph = {
            shaders: shadersVersion,
            passes: [
                {
                    id: 'step0',
                    program: 'feedback',
                    effectNamespace: 'filter',
                    effectFunc: 'feedback',
                    inputs: { prevTex: 'global_fb_chain_0' },
                    outputs: { fragColor: 'global_fb_chain_0' },
                    uniforms: {},
                },
                {
                    id: 'step1',
                    program: 'render',
                    effectNamespace: 'render',
                    effectFunc: 'pointsRender',
                    inputs: {},
                    outputs: { fragColor: 'global_o0' },
                    uniforms: { rotation: [90, 180, 0] },
                },
            ],
            textures: new Map(),
        }
        const pipeline = new Pipeline(graph, stubBackend)
        pipeline._simulation = pipeline.analyzeSimulation()
        return { pipeline, uploadedPasses, graph }
    }

    const p2x = makePipeline(null)
    const p1x = makePipeline('1')
    const pFuture = makePipeline('2')

    // 1. Simulation clock gate: active on 2.x and non-1.x pragma, off on shaders 1.
    assert.equal(p2x.pipeline.hasSimulation, true)
    assert.equal(pFuture.pipeline.hasSimulation, true)
    assert.equal(p1x.pipeline.hasSimulation, false)

    // 2. Rotation degrees-to-radians conversion: active on 2.x and non-1.x pragma, off on shaders 1.
    p2x.pipeline.executeGraphPass(p2x.graph.passes[1], 0, new Set())
    pFuture.pipeline.executeGraphPass(pFuture.graph.passes[1], 0, new Set())
    p1x.pipeline.executeGraphPass(p1x.graph.passes[1], 0, new Set())
    assert.ok(Math.abs(p2x.uploadedPasses[0].rotation[0] - Math.PI / 2) < 1e-12)
    assert.ok(Math.abs(pFuture.uploadedPasses[0].rotation[0] - Math.PI / 2) < 1e-12)
    assert.deepEqual(p1x.uploadedPasses[0].rotation, [90, 180, 0])

    // 3. Automated int coercion: active on 2.x and non-1.x pragma, uncoerced on shaders 1.
    const sawAutomation = { type: 'Oscillator', oscType: 2, min: 0, max: 1, speed: 1, offset: 0 }
    const intSpec = { type: 'int', min: 0, max: 10 }
    const v2Val = p2x.pipeline.resolveUniformValue(sawAutomation, 0.37, intSpec)
    const vFutureVal = pFuture.pipeline.resolveUniformValue(sawAutomation, 0.37, intSpec)
    const v1Val = p1x.pipeline.resolveUniformValue(sawAutomation, 0.37, intSpec)
    assert.equal(v2Val, 4)
    assert.equal(vFutureVal, 4)
    assert.ok(Math.abs(v1Val - 3.7) < 1e-9, `expected unrounded 3.7 under shaders 1, got ${v1Val}`)
})

test('shaders 1 loads from(namespace, call(...)) targets and shares legacy particle globals without cooperatingGroups', async () => {
    const { withLegacyEdition } = await import('../src/runtime/shaders-pragma.js')
    const loaded = []

    const mkEffect = (cfg) => new Effect({
        shaders: {
            main: {
                glsl: '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(1.0);}',
                wgsl: '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }',
            },
        },
        ...cfg,
    })

    const legacyEffects = {
        'classicNoisedeck/noise': mkEffect({
            name: 'Noise',
            namespace: 'classicNoisedeck',
            func: 'noise',
            starter: true,
            globals: { xScale: { type: 'float', default: 50, uniform: 'xScale' } },
            passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
        }),
        'render/pointsEmit': mkEffect({
            name: 'PointsEmit',
            namespace: 'render',
            func: 'pointsEmit',
            globals: {},
            textures: {
                global_xyz: { width: 64, height: 64, format: 'rgba32f' },
                global_vel: { width: 64, height: 64, format: 'rgba32f' },
                global_rgba: { width: 64, height: 64, format: 'rgba8' },
            },
            outputXyz: 'global_xyz',
            outputVel: 'global_vel',
            outputRgba: 'global_rgba',
            passes: [{ name: 'init', program: 'main', inputs: { inputTex: 'inputTex' }, outputs: { xyz: 'global_xyz', vel: 'global_vel', rgba: 'global_rgba' } }],
        }),
        'points/flow': mkEffect({
            name: 'Flow',
            namespace: 'points',
            func: 'flow',
            globals: {},
            passes: [{ name: 'agent', program: 'main', inputs: { xyzTex: 'global_xyz', velTex: 'global_vel', rgbaTex: 'global_rgba' }, outputs: { xyz: 'global_xyz', vel: 'global_vel', rgba: 'global_rgba' } }],
        }),
        'render/pointsRender': mkEffect({
            name: 'PointsRender',
            namespace: 'render',
            func: 'pointsRender',
            globals: {},
            passes: [{ name: 'draw', program: 'main', inputs: { xyzTex: 'global_xyz', rgbaTex: 'global_rgba' }, outputs: { fragColor: 'outputTex' } }],
        }),
    }

    const renderer = new CanvasRenderer({
        legacyShadersProvider: {
            '1': {
                manifest: {
                    'synth/noise': { starter: true },
                    'classicNoisedeck/noise': { starter: true },
                    'render/pointsEmit': {},
                    'points/flow': {},
                    'render/pointsRender': {},
                },
                loadEffect: async (id) => {
                    loaded.push(id)
                    return legacyEffects[id] || null
                },
            },
        },
    })

    const dsl = [
        'search synth, classicNoisedeck, points, render',
        'shaders 1',
        'from(classicNoisedeck, noise(xScale: 20)).pointsEmit().flow().pointsRender().write(o0)',
        'render(o0)',
    ].join('\n')

    const edition = await renderer._ensureLegacyEditionForDsl('1', dsl)
    assert.ok(loaded.includes('classicNoisedeck/noise'), `expected classicNoisedeck/noise to load via from(), loaded: ${loaded.join(', ')}`)
    const graph = withLegacyEdition(edition, () => compileGraph(dsl), { userEffects: renderer._loadedEffects })
    assert.equal(graph.shaders, '1')
    const emitXyz = graph.passes[1].outputs.xyz
    const flowInXyz = graph.passes[2].inputs.xyzTex
    const renderInXyz = graph.passes[3].inputs.xyzTex
    assert.ok(emitXyz && emitXyz.startsWith('global_xyz_'), `expected scoped global_xyz, got ${emitXyz}`)
    assert.equal(flowInXyz, emitXyz, '1.x behavior must read the same global_xyz as pointsEmit without cooperatingGroups')
    assert.equal(renderInXyz, emitXyz, '1.x renderer must read the same global_xyz as pointsEmit without cooperatingGroups')
})

test('legacy 1.x WebGL2 truncates non-choice int uniforms like ToInt32 while WebGPU, choices ints, and 2.x keep Math.round', async () => {
    const { Pipeline } = await import('../src/runtime/pipeline.js')
    const { WebGL2Backend } = await import('../src/runtime/backends/webgl2.js')
    const { WebGPUBackend } = await import('../src/runtime/backends/webgpu.js')

    const uploadedWebGL2 = (shadersVersion, value, spec) => {
        const calls = []
        const fakeGl = {
            FLOAT: 0x1406,
            INT: 0x1404,
            BOOL: 0x8B56,
            FLOAT_VEC2: 0x8B50,
            FLOAT_VEC3: 0x8B51,
            FLOAT_VEC4: 0x8B52,
            uniform1i: (loc, v) => calls.push({ loc, v }),
        }
        const backend = Object.create(WebGL2Backend.prototype)
        backend.gl = fakeGl
        const program = { uniforms: { speed: { location: 'loc_speed', type: fakeGl.INT } } }
        const pass = {
            id: 'pass0',
            program: 'warp',
            uniforms: { speed: value },
            uniformSpecs: { speed: spec },
        }
        const pipeline = new Pipeline({ shaders: shadersVersion, passes: [pass], textures: new Map() }, backend)
        const resolvedPass = pipeline.resolvePassUniforms(pass, 0)
        backend.bindUniforms(resolvedPass, program, { graph: pipeline.graph, globalUniforms: {} })
        assert.equal(calls.length, 1)
        return calls[0].v
    }

    const uploadedWebGPU = (shadersVersion, value, spec) => {
        const backend = Object.create(WebGPUBackend.prototype)
        backend._byteLayoutBuffer = new ArrayBuffer(64)
        backend._byteLayoutView = new DataView(backend._byteLayoutBuffer)
        backend._byteLayoutBytes = new Uint8Array(backend._byteLayoutBuffer)
        const pass = {
            id: 'pass0',
            program: 'warp',
            uniforms: { speed: value },
            uniformSpecs: { speed: spec },
        }
        const pipeline = new Pipeline({ shaders: shadersVersion, passes: [pass], textures: new Map() }, backend)
        const resolvedPass = pipeline.resolvePassUniforms(pass, 0)
        const bytes = backend.packUniformsWithByteLayout(resolvedPass.uniforms, [
            { name: 'speed', offset: 0, type: 'int', components: 1, size: 4 },
        ])
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, true)
    }

    const nonChoiceSpec = { type: 'int', min: -10, max: 10 }
    const conditionalChoiceSpec = { type: 'int', legacyRound: true, min: -10, max: 10 }
    const scaledAudio = (targetVal, spec) => {
        const norm = (targetVal - spec.min) / (spec.max - spec.min)
        return { type: 'Audio', band: 0, min: norm, max: norm }
    }

    const matrix = [
        // [input, 1.x WebGL2 non-choice/unconditional, 1.x WebGPU, 2.x WebGL2, 2.x WebGPU, 1.x conditional choices]
        [2.5, 2, 3, 3, 3, 3],
        [1.5, 1, 2, 2, 2, 2],
        [-1.5, -1, -1, -1, -1, -1],
        [5.0, 5, 5, 5, 5, 5],
        [-2.7, -2, -3, -3, -3, -3],
    ]

    for (const [val, exp1xGl, exp1xGpu, exp2xGl, exp2xGpu, exp1xCond] of matrix) {
        // Direct float uniform values
        assert.equal(uploadedWebGL2('1', val, nonChoiceSpec), exp1xGl, `1.x WebGL2 static non-choice ${val}`)
        assert.equal(uploadedWebGPU('1', val, nonChoiceSpec), exp1xGpu, `1.x WebGPU static non-choice ${val}`)
        assert.equal(uploadedWebGL2(null, val, nonChoiceSpec), exp2xGl, `2.x WebGL2 static non-choice ${val}`)
        assert.equal(uploadedWebGPU(null, val, nonChoiceSpec), exp2xGpu, `2.x WebGPU static non-choice ${val}`)
        assert.equal(uploadedWebGL2('1', val, conditionalChoiceSpec), exp1xCond, `1.x WebGL2 static conditional choices ${val}`)
        assert.equal(uploadedWebGPU('1', val, conditionalChoiceSpec), exp1xCond, `1.x WebGPU static conditional choices ${val}`)
        // Unconditional choices int has no uniformSpec in 1.x (matches 1.5.47): truncated on WebGL2, rounded on WebGPU.
        assert.equal(uploadedWebGL2('1', val, undefined), exp1xGl, `1.x WebGL2 static unconditional choices ${val}`)
        assert.equal(uploadedWebGPU('1', val, undefined), exp1xGpu, `1.x WebGPU static unconditional choices ${val}`)

        // Automated values via Pipeline.resolvePassUniforms (exercises _oscillatorPassProxy.uniformSpecs too)
        const autoNonChoice = scaledAudio(val, nonChoiceSpec)
        const autoCondChoice = scaledAudio(val, conditionalChoiceSpec)
        const rawAuto = { type: 'Audio', band: 0, min: val, max: val }
        assert.equal(uploadedWebGL2('1', autoNonChoice, nonChoiceSpec), exp1xGl, `1.x WebGL2 automated non-choice ${val}`)
        assert.equal(uploadedWebGPU('1', autoNonChoice, nonChoiceSpec), exp1xGpu, `1.x WebGPU automated non-choice ${val}`)
        assert.equal(uploadedWebGL2(null, autoNonChoice, nonChoiceSpec), exp2xGl, `2.x WebGL2 automated non-choice ${val}`)
        assert.equal(uploadedWebGPU(null, autoNonChoice, nonChoiceSpec), exp2xGpu, `2.x WebGPU automated non-choice ${val}`)
        assert.equal(uploadedWebGL2('1', autoCondChoice, conditionalChoiceSpec), exp1xCond, `1.x WebGL2 automated conditional choices ${val}`)
        assert.equal(uploadedWebGPU('1', autoCondChoice, conditionalChoiceSpec), exp1xCond, `1.x WebGPU automated conditional choices ${val}`)
        assert.equal(uploadedWebGL2('1', rawAuto, undefined), exp1xGl, `1.x WebGL2 automated unconditional choices ${val}`)
        assert.equal(uploadedWebGPU('1', rawAuto, undefined), exp1xGpu, `1.x WebGPU automated unconditional choices ${val}`)
    }

    // Exact filter/warp.speed [0, 5] audio automation cases matching curated/ayzavq (0.5 -> 2.5) and curated/lcu5gq (0.3 -> 1.5).
    const warpSpeedSpec = { type: 'int', min: 0, max: 5 }
    assert.equal(uploadedWebGL2('1', { type: 'Audio', band: 1, min: 0.5, max: 1.7 }, warpSpeedSpec), 2)
    assert.equal(uploadedWebGPU('1', { type: 'Audio', band: 1, min: 0.5, max: 1.7 }, warpSpeedSpec), 3)
    assert.equal(uploadedWebGL2('1', { type: 'Audio', band: 0, min: 0.3, max: 2.2 }, warpSpeedSpec), 1)
    assert.equal(uploadedWebGPU('1', { type: 'Audio', band: 0, min: 0.3, max: 2.2 }, warpSpeedSpec), 2)

    // Verify expander emits uniformSpecs for conditional choices ints only under shaders 1, and for all choices ints under 2.x.
    const { withLegacyEdition, createLegacyEdition, registerLegacyEffectInEdition } = await import('../src/runtime/shaders-pragma.js')
    const choiceTestEffect = new Effect({
        name: 'ChoiceCondProbe',
        namespace: 'synth',
        func: 'choiceCondProbe',
        starter: true,
        globals: {
            condMode: { type: 'int', default: 0, uniform: 'condMode', choices: { off: 0, a: 1, b: 2, c: 3 } },
            plainMode: { type: 'int', default: 0, uniform: 'plainMode', choices: { zero: 0, one: 1, two: 2, three: 3 } },
        },
        passes: [
            { name: 'p0', program: 'main', outputs: { fragColor: 'outputTex' }, conditions: { runIf: [{ uniform: 'condMode', equals: 1 }] } },
        ],
        shaders: {
            main: {
                glsl: '#version 300 es\nprecision highp float;\nuniform int condMode;\nuniform int plainMode;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(float(condMode),float(plainMode),0.0,1.0);}',
                wgsl: '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }',
            },
        },
    })
    const edition1x = createLegacyEdition('1', { kind: 'host-provider' })
    registerLegacyEffectInEdition(edition1x, { namespace: 'synth', name: 'choiceCondProbe', instance: choiceTestEffect })
    const graph1x = withLegacyEdition(edition1x, () => compileGraph('search synth\nshaders 1\nchoiceCondProbe().write(o0)\nrender(o0)'))
    assert.equal(graph1x.passes[0].uniformSpecs.condMode?.type, 'int')
    assert.equal(graph1x.passes[0].uniformSpecs.condMode?.legacyRound, true)
    assert.equal(graph1x.passes[0].uniformSpecs.plainMode, undefined, 'unconditional choices int must have no uniformSpec under shaders 1')

    const edition2x = createLegacyEdition('2', { kind: 'host-provider' })
    registerLegacyEffectInEdition(edition2x, { namespace: 'synth', name: 'choiceCondProbe', instance: choiceTestEffect })
    const graph2x = withLegacyEdition(edition2x, () => compileGraph('search synth\nchoiceCondProbe().write(o0)\nrender(o0)'))
    assert.equal(graph2x.passes[0].uniformSpecs.condMode?.type, 'int')
    assert.equal(graph2x.passes[0].uniformSpecs.plainMode?.type, 'int')
})

test('legacy 1.x edition enum store starts from standard language enums without 2.x effect choices', async () => {
    const renderer = new CanvasRenderer({
        legacyShadersProvider: {
            '1': { manifest: {}, loadEffect: async () => null },
        },
    })
    renderer._enums = {
        oscKind: { sine: { type: 'Number', value: 0 } },
        synth: { twoXOnlyEffect: { mode: { exclusive2x: { type: 'Number', value: 99 } } } },
    }
    const edition = await renderer._ensureLegacyEditionForDsl('1', 'search synth\nshaders 1\nrender(o0)')
    assert.ok(edition.enumStore.frozen.oscKind, 'standard language enums must remain available in 1.x edition')
    assert.equal(edition.enumStore.frozen.synth?.twoXOnlyEffect, undefined, '2.x effect choices must not leak into 1.x edition enum store')
})

test('resolveShadersPragmaSource, withLegacyEdition, and registerLegacyEffectInEdition guard null options/specs and prototype keys (GAP-247)', async () => {
    const { createLegacyEdition, withLegacyEdition, registerLegacyEffectInEdition } = await import('../src/runtime/shaders-pragma.js')

    const nullOpts = resolveShadersPragmaSource('1.0', null)
    assert.equal(nullOpts.kind, 'cdn')
    assert.equal(nullOpts.baseUrl, `${DEFAULT_SHADERS_CDN_ORIGIN}/1.0`)

    const numOrigin = resolveShadersPragmaSource('1.0', { legacyShadersOrigin: 123 })
    assert.equal(numOrigin.kind, 'cdn')
    assert.equal(numOrigin.baseUrl, `${DEFAULT_SHADERS_CDN_ORIGIN}/1.0`)

    const blankOrigin = resolveShadersPragmaSource('1.0', { legacyShadersOrigin: '   ' })
    assert.equal(blankOrigin.baseUrl, `${DEFAULT_SHADERS_CDN_ORIGIN}/1.0`)

    const ed = createLegacyEdition('1.0', null)
    assert.equal(withLegacyEdition(ed, () => 42, null), 42)

    const userEffectsWithNullSpec = new Map([
        ['user/bad', {
            name: 'bad',
            instance: {
                func: 'bad',
                globals: {
                    badSpec: null,
                    goodSpec: { type: 'float', default: 1 },
                },
            },
        }],
    ])
    assert.equal(withLegacyEdition(ed, () => 'ok', { userEffects: userEffectsWithNullSpec }), 'ok')

    const hadToStringFoo = Object.hasOwn(Object.prototype.toString, 'foo')
    const hadObjectMode = Object.hasOwn(Object, 'mode')
    try {
        registerLegacyEffectInEdition(ed, {
            namespace: 'toString',
            name: 'foo',
            instance: {
                func: 'foo',
                globals: {
                    mode: { type: 'int', default: 0, choices: { a: 0, b: 1, toString: 2 } },
                    nullSpec: null,
                    nonObjChoices: { type: 'int', default: 0, choices: 42 },
                },
            },
        })
        assert.equal(Object.hasOwn(Object.prototype.toString, 'foo'), hadToStringFoo, 'must not mutate Object.prototype.toString')
        assert.equal(ed.enumStore.frozen.toString?.foo?.mode?.a?.value, 0)
        assert.equal(ed.enumStore.frozen.toString?.foo?.mode?.toString?.value, 2)

        registerLegacyEffectInEdition(ed, {
            namespace: 'ns',
            name: 'constructor',
            instance: {
                func: 'constructor',
                globals: {
                    mode: { type: 'int', default: 0, choices: { a: 0 } },
                },
            },
        })
        assert.equal(Object.hasOwn(Object, 'mode'), hadObjectMode, 'must not mutate global Object')
    } finally {
        if (!hadToStringFoo && Object.hasOwn(Object.prototype.toString, 'foo')) delete Object.prototype.toString.foo
        if (!hadObjectMode && Object.hasOwn(Object, 'mode')) delete Object.mode
    }
})

test('GAP-321: withLegacyEdition validates edition, skips non-string userEffects keys, and rolls back on setup/callback failure', async () => {
    const { createLegacyEdition, withLegacyEdition, registerLegacyEffectInEdition } = await import('../src/runtime/shaders-pragma.js')
    for (const badEdition of [null, undefined, 42, {}, { enumStore: null }]) {
        assert.throws(
            () => withLegacyEdition(badEdition, () => 'never'),
            { name: 'TypeError', message: /edition/ }
        )
    }

    const ed = createLegacyEdition('1.0.353', 'https://example.test/1.0.353')

    // Non-string userEffects keys are skipped cleanly without throwing or leaking
    const mixedUserEffects = new Map([
        ['user/good', { namespace: 'user', name: 'good', instance: { func: 'good', passes: [] } }],
        [123, { namespace: 'user', name: 'bad', instance: { func: 'bad', passes: [] } }],
        [null, { namespace: 'user', name: 'badNull', instance: { func: 'badNull', passes: [] } }],
    ])
    let sawGoodInside = false
    assert.equal(
        withLegacyEdition(ed, () => {
            sawGoodInside = ed.effects.has('user.good') && 'user.good' in ed.ops
            return 'ok'
        }, { userEffects: mixedUserEffects }),
        'ok'
    )
    assert.equal(sawGoodInside, true)
    assert.equal(ed.effects.has('user.good'), false)
    assert.equal(ed.effects.has('user/good'), false)
    assert.equal('user.good' in ed.ops, false)
    assert.equal(ed.starterOps.has('user.good'), false)

    // Throwing during userEffects population rolls back all earlier temporary entries in finally
    const throwingEffect = {
        namespace: 'user',
        name: 'boom',
        get instance() {
            throw new Error('getter explosion')
        },
    }
    const throwingUserEffects = new Map([
        ['user/first', { namespace: 'user', name: 'first', instance: { func: 'first', passes: [] } }],
        ['user/boom', throwingEffect],
    ])
    assert.throws(
        () => withLegacyEdition(ed, () => 'never', { userEffects: throwingUserEffects }),
        /getter explosion/
    )
    assert.equal(ed.effects.has('user.first'), false, 'must roll back edition.effects on setup throw')
    assert.equal(ed.effects.has('user/first'), false, 'must roll back edition.effects slash key on setup throw')
    assert.equal('user.first' in ed.ops, false, 'must roll back edition.ops on setup throw')
    assert.equal(ed.starterOps.has('user.first'), false, 'must roll back edition.starterOps on setup throw')
    assert.equal(ed.starterOps.has('first'), false, 'must roll back bare starter op on setup throw')

    // registerLegacyEffectInEdition validates edition, effect, and effect.instance explicitly
    const beforeEffectsSize = ed.effects.size
    for (const badEdition of [null, undefined, {}]) {
        assert.throws(
            () => registerLegacyEffectInEdition(badEdition, { namespace: 'synth', name: 'x', instance: { func: 'x' } }),
            { name: 'TypeError', message: /edition/ }
        )
    }
    for (const badEffect of [null, undefined, 42, 'bad']) {
        assert.throws(
            () => registerLegacyEffectInEdition(ed, badEffect),
            { name: 'TypeError', message: /effect/ }
        )
    }
    for (const badInstanceEffect of [
        { namespace: 'synth', name: 'x', instance: null },
        { namespace: 'synth', name: 'x', instance: undefined },
        { namespace: 'synth', name: 'x', instance: 42 },
    ]) {
        assert.throws(
            () => registerLegacyEffectInEdition(ed, badInstanceEffect),
            { name: 'TypeError', message: /instance/ }
        )
    }
    assert.equal(ed.effects.size, beforeEffectsSize)
})

test('parseShadersPragma formats Symbol, null-prototype, and unformattable versions in Error without TypeError (GAP-343)', async () => {
    const { parseShadersPragma } = await import('../src/runtime/shaders-pragma.js')
    const np = Object.create(null)
    const unformattable = Object.create(null)
    Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('no tag') } })

    for (const [bad, pattern] of [
        [Symbol('v'), /Symbol\(v\)/],
        [np, /\[object Object\]/],
        [unformattable, /\[unformattable\]/],
    ]) {
        assert.throws(
            () => parseShadersPragma(bad),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Invalid shaders pragma version/.test(err.message) && pattern.test(err.message)
        )
    }
})

test('shaders-pragma skips null choice headers, validates effect names, ignores array providers/non-string manifestUrl, and guards registerLegacyManifestStarterOps (GAP-361)', async () => {
    const {
        createLegacyEdition,
        registerLegacyEffectInEdition,
        registerLegacyManifestStarterOps,
    } = await import('../src/runtime/shaders-pragma.js')

    // 1. Null-valued dropdown section headers without trailing ':' are omitted from the enum store
    const ed = createLegacyEdition('1', 'cdn')
    registerLegacyEffectInEdition(ed, {
        namespace: 'synth',
        name: 'hdr361',
        instance: {
            func: 'hdr361',
            globals: {
                mode: { type: 'int', default: 1, choices: { 'Section Header': null, 'Group:': null, fast: 1 } }
            }
        }
    })
    assert.deepEqual(Object.keys(ed.enumStore.frozen.synth.hdr361.mode), ['fast'])
    assert.equal(ed.enumStore.frozen.synth.hdr361.mode.fast.value, 1)

    // 2. Invalid namespace, name, or func throws explicit TypeError without Symbol/null-prototype coercion crashes
    const np = Object.create(null)
    for (const bad of [
        { namespace: Symbol('ns'), name: 'x', instance: { func: 'x' } },
        { namespace: np, name: 'x', instance: { func: 'x' } },
        { namespace: '', name: 'x', instance: { func: 'x' } },
        { namespace: 'synth', name: Symbol('n'), instance: { func: 'x' } },
        { namespace: 'synth', name: 'x', instance: { func: Symbol('f') } },
        { namespace: 'synth', name: 'x', instance: { func: np } },
    ]) {
        assert.throws(
            () => registerLegacyEffectInEdition(ed, bad),
            (err) => err instanceof TypeError && !/Cannot convert a Symbol/.test(err.message)
        )
    }

    // 3. Array provider return falls back to CDN; non-string or blank manifestUrl falls back to baseUrl
    assert.equal(resolveShadersPragmaSource('1', { legacyShadersProvider: () => [] }).kind, 'cdn')
    const badManifestUrl = resolveShadersPragmaSource('1', {
        legacyShadersProvider: () => ({ baseUrl: 'https://x.test/', manifestUrl: 123 })
    })
    assert.equal(badManifestUrl.manifestUrl, 'https://x.test/effects/manifest.json')
    const blankManifestUrl = resolveShadersPragmaSource('1', {
        legacyShadersProvider: () => ({ baseUrl: 'https://x.test/', manifestUrl: '   ' })
    })
    assert.equal(blankManifestUrl.manifestUrl, 'https://x.test/effects/manifest.json')
    const noBaseBadManifest = resolveShadersPragmaSource('1', {
        legacyShadersProvider: () => ({ manifestUrl: 123 })
    })
    assert.equal(noBaseBadManifest.manifestUrl, null)

    // 4. registerLegacyManifestStarterOps safely ignores non-plain manifest or non-Set starterOps
    assert.doesNotThrow(() => registerLegacyManifestStarterOps(null))
    assert.doesNotThrow(() => registerLegacyManifestStarterOps({ manifest: 'bad', manifestStartersRegistered: false, starterOps: new Set() }))
    assert.doesNotThrow(() => registerLegacyManifestStarterOps({ manifest: [], manifestStartersRegistered: false, starterOps: new Set() }))
    assert.doesNotThrow(() => registerLegacyManifestStarterOps({ manifest: { 'a/b': { starter: true } }, manifestStartersRegistered: false, starterOps: null }))
})

test('withLegacyEdition classifies Portable v2 pipeline inputs as non-starters, guards missing effect.name, and scopes user starters to user.*', async () => {
    const { createLegacyEdition, withLegacyEdition } = await import('../src/runtime/shaders-pragma.js')
    const ed = createLegacyEdition('1', 'cdn')

    const userEffects = new Map()
    const nonStarterBindings = ['inputColor', 'inputGeo', 'inputXyz', 'inputVel', 'inputRgba', 'src']
    for (const [index, binding] of nonStarterBindings.entries()) {
        const func = `portableFilter${index}`
        userEffects.set(`user/${func}`, {
            namespace: 'user',
            name: func,
            instance: {
                func,
                passes: [{ name: 'main', program: func, inputs: { source: binding }, outputs: { fragColor: 'outputColor' } }],
            },
        })
    }
    userEffects.set('user/nameless', {
        namespace: 'user',
        instance: {
            func: 'nameless',
            passes: [{ name: 'main', program: 'nameless', inputs: {}, outputs: { fragColor: 'outputColor' } }],
        },
    })
    userEffects.set('user/blur', {
        namespace: 'user',
        name: 'blur',
        instance: {
            func: 'blur',
            passes: [{ name: 'main', program: 'blur', inputs: {}, outputs: { fragColor: 'outputColor' } }],
        },
    })

    withLegacyEdition(ed, () => {
        for (const [index, binding] of nonStarterBindings.entries()) {
            const func = `portableFilter${index}`
            assert.equal(isStarterOp(`user.${func}`), false, `user.${func} (${binding}) must not be a starter`)
            assert.equal(isStarterOp(func), false, `${func} (${binding}) must not be a starter`)
        }
        assert.equal(ed.effects.has('user.undefined'), false, 'missing effect.name must not register user.undefined')
        assert.equal(ed.effects.has('user/undefined'), false, 'missing effect.name must not register user/undefined')
        assert.equal(ed.effects.has('user.nameless'), true)
        assert.equal(isStarterOp('user.blur'), true, 'user starter registers user.blur')
        assert.equal(isStarterOp('blur'), false, 'user starter must not pollute bare starter name')
    }, { userEffects })

    assert.equal(ed.effects.has('user.nameless'), false)
    assert.equal(ed.starterOps.has('user.blur'), false)
})

test('GAP-637: withLegacyEdition validates fn before mutating edition and registerLegacyEffectInEdition ignores non-object paramAliases', async () => {
    const { createLegacyEdition, withLegacyEdition, registerLegacyEffectInEdition } = await import('../src/runtime/shaders-pragma.js')
    const ed = createLegacyEdition('1', 'cdn')
    const userEffects = new Map([['user/probe', { namespace: 'user', name: 'probe', instance: { func: 'probe' } }]])

    for (const badFn of [null, undefined, 123, {}]) {
        assert.throws(
            () => withLegacyEdition(ed, badFn, { userEffects }),
            (err) => err instanceof TypeError && err.message.includes('withLegacyEdition'),
        )
    }
    assert.equal(ed.effects.size, 0, 'edition.effects remains untouched when fn is invalid')
    assert.equal(Object.keys(ed.ops).length, 0, 'edition.ops remains untouched when fn is invalid')

    assert.doesNotThrow(() => registerLegacyEffectInEdition(ed, {
        namespace: 'synth',
        name: 'aliasProbe',
        instance: { func: 'aliasProbe', paramAliases: 'abc' },
    }))
    assert.equal(Object.keys(ed.paramAliases).length, 0, 'string paramAliases is not registered')
})

test('GAP-787: withLegacyEdition ignores prototype-inherited userEffects option', async () => {
    const { createLegacyEdition, withLegacyEdition } = await import('../src/runtime/shaders-pragma.js')
    const ed = createLegacyEdition('1', 'cdn')
    const userEffects = new Map([['user/inh787', { namespace: 'user', name: 'inh787', instance: { func: 'inh787' } }]])

    let inheritedSize = -1
    withLegacyEdition(ed, () => { inheritedSize = ed.effects.size }, Object.create({ userEffects }))
    assert.equal(inheritedSize, 0)

    let ownSize = -1
    withLegacyEdition(ed, () => { ownSize = ed.effects.size }, { userEffects })
    assert.equal(ownSize, 2)
})

// Keep import referenced even if no test adds a global effect directly.
assert.equal(typeof registerEffect, 'function')
