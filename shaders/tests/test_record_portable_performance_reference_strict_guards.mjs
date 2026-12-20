import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/record-portable-performance-reference.mjs')
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href

test('record-portable-performance-reference.mjs guards direct entry and exposes CLI parser', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(SCRIPT_URL)}).then((m) => process.stdout.write([typeof m.recordPerformanceReference, typeof m.parseReferenceCliArgs, typeof m.isDirectEntry].join(':')))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing record-portable-performance-reference.mjs must not run CLI: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function')

    const { isDirectEntry, parseReferenceCliArgs } = await import(SCRIPT_URL)
    assert.equal(isDirectEntry(''), false)
    assert.equal(isDirectEntry(null), false)
    assert.equal(isDirectEntry(path.join(REPO_ROOT, 'scripts/run-js-tests.js')), false)
    assert.equal(isDirectEntry(SCRIPT_PATH), true)

    assert.throws(() => parseReferenceCliArgs('bad'), TypeError)
    assert.throws(() => parseReferenceCliArgs([123]), TypeError)
    assert.throws(() => parseReferenceCliArgs([]), /--out|--bundles/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '   ', '--bundles', '/tmp/b']), /--out/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/out\0.json', '--bundles', '/tmp/b']), /NUL/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/out.json', '--bundles', '']), /--bundles/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/out.json', '--bundles', '/tmp/b\0dir']), /NUL/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/out.json', '--bundles', '/tmp/b', '--effects', '']), /--effects/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/out.json', '--bundles', '/tmp/b', '--effects', 'synth/noise,,filter/blur']), /--effects/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/out.json', '--bundles', '/tmp/b', '--effects', 'synth/noise\0x']), /NUL/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/a', '--out', '/tmp/b', '--bundles', '/tmp/b']), /Duplicate|--out/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/a', '--bundles', '/tmp/b', '--bundles', '/tmp/c']), /Duplicate|--bundles/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/a', '--bundles', '/tmp/b', '--effects', 'synth/noise', '--effects', 'filter/blur']), /Duplicate|--effects/i)
    assert.throws(() => parseReferenceCliArgs(['--out', '/tmp/out.json', '--bundles', '/tmp/b', 'extra']), /position|unexpected|extra/i)

    assert.deepEqual(
        parseReferenceCliArgs(['--out', '/tmp/out.json', '--bundles', '/tmp/bundles']),
        { output: '/tmp/out.json', bundles: '/tmp/bundles', effects: undefined }
    )
    assert.deepEqual(
        parseReferenceCliArgs(['--out', '/tmp/out.json', '--bundles', '/tmp/bundles', '--effects', 'synth/noise,filter/blur']),
        { output: '/tmp/out.json', bundles: '/tmp/bundles', effects: ['synth/noise', 'filter/blur'] }
    )
})

test('recordPerformanceReference rejects malformed repo, options, paths, and effects before I/O', async () => {
    const { recordPerformanceReference } = await import(SCRIPT_URL)

    await assert.rejects(() => recordPerformanceReference(null, { output: '/tmp/o', bundles: '/tmp/b' }), TypeError)
    await assert.rejects(() => recordPerformanceReference('', { output: '/tmp/o', bundles: '/tmp/b' }), /repo/i)
    await assert.rejects(() => recordPerformanceReference('   ', { output: '/tmp/o', bundles: '/tmp/b' }), /repo/i)
    await assert.rejects(() => recordPerformanceReference('/tmp/bad\0repo', { output: '/tmp/o', bundles: '/tmp/b' }), /NUL/i)

    await assert.rejects(() => recordPerformanceReference(REPO_ROOT), /options/i)
    await assert.rejects(() => recordPerformanceReference(REPO_ROOT, null), /options/i)
    await assert.rejects(() => recordPerformanceReference(REPO_ROOT, []), /options/i)

    await assert.rejects(() => recordPerformanceReference(REPO_ROOT, { output: 123, bundles: '/tmp/b' }), TypeError)
    await assert.rejects(() => recordPerformanceReference(REPO_ROOT, { output: '   ', bundles: '/tmp/b' }), /output|--out/i)
    await assert.rejects(() => recordPerformanceReference(REPO_ROOT, { output: '/tmp/o\0.json', bundles: '/tmp/b' }), /NUL/i)
    await assert.rejects(() => recordPerformanceReference(REPO_ROOT, { output: '/tmp/o.json', bundles: {} }), TypeError)
    await assert.rejects(() => recordPerformanceReference(REPO_ROOT, { output: '/tmp/o.json', bundles: '   ' }), /bundles|--bundles/i)
    await assert.rejects(() => recordPerformanceReference(REPO_ROOT, { output: '/tmp/o.json', bundles: '/tmp/b\0dir' }), /NUL/i)

    await assert.rejects(
        () => recordPerformanceReference(REPO_ROOT, { output: '/tmp/o.json', bundles: '/tmp/b', effects: 'synth/noise' }),
        TypeError
    )
    await assert.rejects(
        () => recordPerformanceReference(REPO_ROOT, { output: '/tmp/o.json', bundles: '/tmp/b', effects: [123] }),
        TypeError
    )
    await assert.rejects(
        () => recordPerformanceReference(REPO_ROOT, { output: '/tmp/o.json', bundles: '/tmp/b', effects: ['  '] }),
        /effect/i
    )
    await assert.rejects(
        () => recordPerformanceReference(REPO_ROOT, { output: '/tmp/o.json', bundles: '/tmp/b', effects: ['synth/noise\0x'] }),
        /NUL/i
    )
})

test('record-portable-performance-reference rejects sparse arrays and inherited indexes', async (t) => {
    const { parseReferenceCliArgs, recordPerformanceReference } = await import(SCRIPT_URL)
    const withProto0 = async (value, fn) => {
        Object.defineProperty(Object.prototype, 0, { value, configurable: true, writable: true, enumerable: true })
        try {
            return await fn()
        } finally {
            delete Object.prototype[0]
        }
    }

    const sparseArgs = new Array(1)
    await withProto0('--help', async () => {
        assert.throws(() => parseReferenceCliArgs(sparseArgs), TypeError)
    })

    const sparseEffects = new Array(1)
    await withProto0('synth/noise', async () => {
        await assert.rejects(
            () => recordPerformanceReference(REPO_ROOT, { output: '/tmp/o.json', bundles: '/tmp/b', effects: sparseEffects }),
            TypeError
        )
    })

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-perf-ref-sparse-'))
    try {
        const fixturesDir = path.join(tmp, 'shaders/tests/fixtures/portable')
        fs.mkdirSync(fixturesDir, { recursive: true })
        fs.writeFileSync(path.join(fixturesDir, 'catalog-baseline.json'), '{"marker":"cat"}')
        fs.writeFileSync(path.join(fixturesDir, 'render-cases.json'), '{"cases":{"synth/noise":{}}}')
        const realParse = JSON.parse
        const sparseCatalogIds = new Array(1)
        t.mock.method(JSON, 'parse', (...args) => {
            if (String(args[0]) === '{"marker":"cat"}') return { effectIds: sparseCatalogIds, sourceSha: '0'.repeat(40) }
            return realParse(...args)
        })
        await withProto0('synth/noise', async () => {
            await assert.rejects(
                () => recordPerformanceReference(tmp, { output: path.join(tmp, 'out.json'), bundles: tmp }),
                TypeError
            )
        })
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
