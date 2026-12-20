import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const RECOMPILE_URL = pathToFileURL(path.join(TESTS_DIR, 'test-define-recompile.mjs')).href
const VARIANTS_URL = pathToFileURL(path.join(TESTS_DIR, 'test-define-variants.mjs')).href

test('test-define-recompile.mjs guards direct entry and validates CLI args and viewer URLs', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(RECOMPILE_URL)}).then((m) => process.stdout.write(typeof m.parseDefineRecompileArgs + ':' + typeof m.buildViewerUrl + ':' + typeof m.isDirectEntry))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing test-define-recompile.mjs must not launch server/browser: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function')

    const { parseDefineRecompileArgs, buildViewerUrl } = await import(RECOMPILE_URL)
    assert.throws(() => parseDefineRecompileArgs(null), TypeError)
    assert.throws(() => parseDefineRecompileArgs(['--unknown']), /Unknown argument/)
    assert.throws(() => parseDefineRecompileArgs(['--backend']), /--backend/)
    assert.throws(() => parseDefineRecompileArgs(['--backend', '--other']), /--backend/)
    assert.throws(() => parseDefineRecompileArgs(['--backend', 'metal']), /glsl|wgsl/)
    assert.throws(() => parseDefineRecompileArgs(['--backend', 'glsl', '--backend', 'wgsl']), /Duplicate|--backend/)
    assert.deepEqual(parseDefineRecompileArgs([]), { backend: 'glsl' })
    assert.deepEqual(parseDefineRecompileArgs(['--backend', 'wgsl']), { backend: 'wgsl' })

    assert.throws(() => buildViewerUrl('', 'glsl'), TypeError)
    assert.throws(() => buildViewerUrl('not-a-url', 'glsl'), TypeError)
    assert.throws(() => buildViewerUrl('javascript:alert(1)', 'glsl'), RangeError)
    assert.throws(() => buildViewerUrl('http://127.0.0.1:8001/demo/shaders/?a=1', 'glsl'), RangeError)
    assert.throws(() => buildViewerUrl('http://127.0.0.1:8001/demo/shaders/#frag', 'glsl'), RangeError)
    assert.throws(() => buildViewerUrl('http://127.0.0.1:8001/demo/shaders/', 'metal'), RangeError)
    assert.equal(
        buildViewerUrl('http://127.0.0.1:8001/demo/shaders/', 'wgsl'),
        'http://127.0.0.1:8001/demo/shaders/?backend=wgsl&effect=synth.noise'
    )
})

test('test-define-variants.mjs guards direct entry and validates CLI args and variant error filters', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(VARIANTS_URL)}).then((m) => process.stdout.write(Array.isArray(m.SUITES) + ':' + typeof m.parseDefineVariantsArgs + ':' + typeof m.filterVariantErrors + ':' + typeof m.buildVariantViewerUrl + ':' + typeof m.formatVariantError + ':' + typeof m.isDirectEntry))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing test-define-variants.mjs must not launch server/browser: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'true:function:function:function:function:function')

    const { SUITES, parseDefineVariantsArgs, filterVariantErrors, buildVariantViewerUrl, formatVariantError } = await import(VARIANTS_URL)
    assert.ok(SUITES.length > 0)
    assert.throws(() => parseDefineVariantsArgs(null), TypeError)
    assert.throws(() => parseDefineVariantsArgs(['--bogus']), /Unknown argument/)
    assert.deepEqual(parseDefineVariantsArgs([]), {})

    assert.throws(() => filterVariantErrors(null), TypeError)
    assert.throws(() => filterVariantErrors(['bad\0err']), TypeError)
    assert.deepEqual(
        filterVariantErrors(['passive event listener warning', 'GLSL compile error']),
        ['GLSL compile error']
    )

    assert.throws(() => buildVariantViewerUrl('not-a-url', 'synth.noise'), TypeError)
    assert.throws(() => buildVariantViewerUrl('file:///tmp/demo/', 'synth.noise'), RangeError)
    assert.throws(() => buildVariantViewerUrl('http://127.0.0.1:8001/demo/shaders/?x=1', 'synth.noise'), RangeError)
    assert.throws(() => buildVariantViewerUrl('http://127.0.0.1:8001/demo/shaders/', 'synth.noise\0'), TypeError)
    assert.throws(() => buildVariantViewerUrl('http://127.0.0.1:8001/demo/shaders/', '   '), TypeError)
    assert.equal(
        buildVariantViewerUrl('http://127.0.0.1:8001/demo/shaders/', 'synth.noise'),
        'http://127.0.0.1:8001/demo/shaders/?backend=glsl&effect=synth.noise'
    )

    assert.equal(formatVariantError(new Error('first\nsecond')), 'first')
    assert.equal(formatVariantError(Symbol('boom')), 'Symbol(boom)')
    assert.equal(formatVariantError(Object.create(null)), '[object Object]')
    assert.equal(formatVariantError(null), 'null')
})

test('define runners guard bare query/hash suffixes, whitespace/credentials in viewerBase, and throwing error/tag getters', async () => {
    const { buildViewerUrl } = await import(RECOMPILE_URL)
    const { buildVariantViewerUrl, formatVariantError } = await import(VARIANTS_URL)

    const poisonTag = Object.create(null)
    Object.defineProperty(poisonTag, Symbol.toStringTag, {
        get() { throw new Error('tag boom') },
    })
    assert.throws(
        () => buildViewerUrl('http://127.0.0.1:8001/demo/shaders/', poisonTag),
        { name: 'RangeError', message: /\[unprintable\]/ },
    )
    assert.throws(() => buildViewerUrl(' http://127.0.0.1:8001/demo/shaders/ ', 'glsl'), TypeError)
    assert.throws(() => buildViewerUrl('http://user:pass@127.0.0.1:8001/demo/shaders/', 'glsl'), RangeError)
    assert.throws(() => buildViewerUrl('http://127.0.0.1:8001/demo/shaders/?', 'glsl'), RangeError)
    assert.throws(() => buildViewerUrl('http://127.0.0.1:8001/demo/shaders/#', 'glsl'), RangeError)

    assert.throws(() => buildVariantViewerUrl(' http://127.0.0.1:8001/demo/shaders/ ', 'synth.noise'), TypeError)
    assert.throws(() => buildVariantViewerUrl('http://127.0.0.1:8001/demo/shaders/', ' synth.noise '), TypeError)
    assert.throws(() => buildVariantViewerUrl('http://user:pass@127.0.0.1:8001/demo/shaders/', 'synth.noise'), RangeError)
    assert.throws(() => buildVariantViewerUrl('http://127.0.0.1:8001/demo/shaders/?', 'synth.noise'), RangeError)
    assert.throws(() => buildVariantViewerUrl('http://127.0.0.1:8001/demo/shaders/#', 'synth.noise'), RangeError)

    const throwingMessage = Object.create(null)
    Object.defineProperty(throwingMessage, 'message', {
        get() { throw new Error('message boom') },
    })
    Object.defineProperty(throwingMessage, Symbol.toStringTag, {
        get() { throw new Error('tag boom') },
    })
    assert.equal(formatVariantError(throwingMessage), '[unprintable]')

    const throwingMessageWithToString = {
        get message() { throw new Error('message boom') },
        toString() { return 'fallback line\nsecond' },
    }
    assert.equal(formatVariantError(throwingMessageWithToString), 'fallback line')
})
