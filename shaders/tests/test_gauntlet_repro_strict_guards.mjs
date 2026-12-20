import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const GAUNTLET_URL = pathToFileURL(path.join(TESTS_DIR, 'gauntlet.mjs')).href
const REPRO_URL = pathToFileURL(path.join(TESTS_DIR, 'repro-noise-hang.mjs')).href

test('gauntlet.mjs imports cleanly and validates CLI args, compile lines, URLs, and CSV rows', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(GAUNTLET_URL)}).then((m) => process.stdout.write(typeof m.isDirectEntry + ':' + typeof m.parseGauntletArgs + ':' + typeof m.urlForEffect + ':' + typeof m.parseCompileLine + ':' + typeof m.writeCsv))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing gauntlet.mjs must not launch Chrome: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function:function:function')

    const gauntlet = await import(GAUNTLET_URL)
    assert.throws(() => gauntlet.parseGauntletArgs(null), TypeError)
    assert.throws(() => gauntlet.parseGauntletArgs(['--unknown']), /Unknown argument/)
    assert.throws(() => gauntlet.parseGauntletArgs(['--backend']), /requires a value|--backend/)
    assert.throws(() => gauntlet.parseGauntletArgs(['--backend', '--verbose']), /requires a value|backend/i)
    assert.throws(() => gauntlet.parseGauntletArgs(['--backend', 'metal']), /glsl|wgsl|both/)
    assert.throws(() => gauntlet.parseGauntletArgs(['--limit', 'abc']), RangeError)
    assert.throws(() => gauntlet.parseGauntletArgs(['--limit', '-1']), RangeError)
    assert.throws(() => gauntlet.parseGauntletArgs(['--csv', 'out\0.csv']), /NUL/i)
    assert.deepEqual(gauntlet.parseGauntletArgs(['--backend', 'both', '--limit', '10', '--verbose']), {
        backends: ['glsl', 'wgsl'],
        limit: 10,
        filter: null,
        csvPath: null,
        verbose: true,
    })

    assert.throws(() => gauntlet.urlForEffect('', 'glsl'), TypeError)
    assert.throws(() => gauntlet.urlForEffect('synth/noise', 'metal'), RangeError)
    assert.equal(
        gauntlet.urlForEffect('synth/noise', 'wgsl'),
        'http://127.0.0.1:8001/demo/shaders/?backend=wgsl&effect=synth.noise'
    )

    assert.throws(() => gauntlet.parseCompileLine(null), TypeError)
    assert.equal(gauntlet.parseCompileLine('not a compile line'), null)
    const parsed = gauntlet.parseCompileLine('[compile-glsl node_0_noise] vs=0.2ms total=149.3ms src=17907b kind=spoof __proto__=1')
    assert.equal(parsed.kind, 'glsl')
    assert.equal(parsed.programId, 'node_0_noise')
    assert.equal(parsed.total, 149.3)
    assert.equal(parsed.src, 17907)
    assert.equal(Object.hasOwn(parsed, '__proto__'), false)
    assert.throws(() => gauntlet.parseCompileLine('[compile-glsl node_0_noise] total=badms'), RangeError)
    assert.throws(() => gauntlet.parseCompileLine('[compile-glsl node_0_noise] src=12xxb'), RangeError)

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-gauntlet-csv-'))
    try {
        const csvFile = path.join(tmpDir, 'out.csv')
        assert.throws(() => gauntlet.writeCsv('bad\0.csv', [], 'glsl'), /NUL/i)
        assert.throws(() => gauntlet.writeCsv(csvFile, [{
            effectId: 'synth/noise',
            status: 'ok',
            pipelineMs: 10,
            worstProgramMs: NaN,
            sumProgramMs: 5,
            programCount: 1,
            errorCount: 0,
            compileLines: [],
        }], 'glsl'), RangeError)
        gauntlet.writeCsv(csvFile, [{
            effectId: 'synth/noise',
            status: 'ok',
            pipelineMs: 10,
            worstProgramMs: 5.5,
            sumProgramMs: 5.5,
            programCount: 1,
            errorCount: 0,
            compileLines: ['[compile-glsl n] total=5.5ms'],
        }], 'glsl')
        assert.match(fs.readFileSync(csvFile, 'utf8'), /glsl,synth\/noise,ok,10,5\.5,5\.5,1,0/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('repro-noise-hang.mjs imports cleanly and validates CLI args, URLs, and compile-line summaries', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(REPRO_URL)}).then((m) => process.stdout.write(typeof m.isDirectEntry + ':' + typeof m.parseReproArgs + ':' + typeof m.buildReproUrl + ':' + typeof m.summarizeCompileLines))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing repro-noise-hang.mjs must not launch Chrome: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function:function')

    const repro = await import(REPRO_URL)
    assert.throws(() => repro.parseReproArgs(null), TypeError)
    assert.throws(() => repro.parseReproArgs(['--unknown']), /Unknown argument/)
    assert.throws(() => repro.parseReproArgs(['--backend']), /requires a value|backend/i)
    assert.throws(() => repro.parseReproArgs(['--backend', '--warm']), /requires a value|backend/i)
    assert.throws(() => repro.parseReproArgs(['--backend', 'vulkan']), /glsl|wgsl/)
    assert.deepEqual(repro.parseReproArgs(['--backend', 'wgsl', '--warm', '--variants']), {
        backends: ['wgsl'],
        warm: true,
        testVariants: true,
    })

    assert.throws(() => repro.buildReproUrl('metal'), RangeError)
    assert.equal(
        repro.buildReproUrl('glsl'),
        'http://127.0.0.1:8001/demo/shaders/?backend=glsl&effect=synth.noise'
    )

    assert.throws(() => repro.summarizeCompileLines(null), TypeError)
    assert.throws(() => repro.summarizeCompileLines(['[compile-glsl a] total=..ms']), RangeError)
    const top = repro.summarizeCompileLines([
        '[compile-glsl a] total=5.2ms',
        '[compile-glsl b] total=42.5ms',
    ])
    assert.equal(top[0].total, 42.5)
    assert.equal(top[1].total, 5.2)

    assert.equal(repro.isDirectEntry(123), false)
    assert.equal(repro.isDirectEntry(Symbol('argv1')), false)
    assert.equal(repro.isDirectEntry({}), false)
    assert.equal(repro.isDirectEntry('repro\0.mjs'), false)
    assert.throws(() => repro.parseReproArgs(['--warm\0']), TypeError)
    assert.throws(() => repro.parseReproArgs(['--backend', 'glsl\0']), TypeError)
    assert.throws(() => repro.buildReproUrl(Object.create(null)), { name: 'RangeError', message: /\[unprintable\]/ })
    assert.throws(() => repro.summarizeCompileLines(['[compile-glsl a] total=5ms\0']), TypeError)
    assert.throws(() => repro.summarizeCompileLines(['[compile-glsl a] total=-1.5ms']), RangeError)
})

test('gauntlet.mjs guards null-proto formatVal, non-string isDirectEntry, and writeCsv own/dense/string invariants', async () => {
    const gauntlet = await import(GAUNTLET_URL)
    const nullProto = Object.create(null)

    assert.throws(() => gauntlet.urlForEffect('synth/noise', nullProto), { name: 'RangeError', message: /\[unprintable\]/ })
    assert.equal(gauntlet.isDirectEntry(123), false)
    assert.equal(gauntlet.isDirectEntry(Symbol('argv1')), false)
    assert.equal(gauntlet.isDirectEntry({}), false)
    assert.equal(gauntlet.isDirectEntry('gauntlet\0.mjs'), false)

    const validRow = {
        effectId: 'synth/noise',
        status: 'ok',
        pipelineMs: 10,
        worstProgramMs: 5.5,
        sumProgramMs: 5.5,
        programCount: 1,
        errorCount: 0,
        compileLines: ['[compile-glsl n] total=5.5ms'],
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-gauntlet-guards-'))
    try {
        const csvFile = path.join(tmpDir, 'out.csv')
        assert.throws(() => gauntlet.writeCsv(csvFile, [], nullProto), { name: 'RangeError', message: /\[unprintable\]/ })

        const sparseResults = new Array(1)
        Object.setPrototypeOf(sparseResults, Object.assign(Object.create(Array.prototype), { 0: validRow }))
        assert.throws(() => gauntlet.writeCsv(csvFile, sparseResults, 'glsl'), TypeError)

        const arrayRow = Object.assign([], validRow)
        assert.throws(() => gauntlet.writeCsv(csvFile, [arrayRow], 'glsl'), TypeError)

        const inheritedMetrics = Object.create(validRow)
        inheritedMetrics.effectId = 'synth/noise'
        inheritedMetrics.status = 'ok'
        assert.throws(() => gauntlet.writeCsv(csvFile, [inheritedMetrics], 'glsl'), RangeError)

        assert.throws(
            () => gauntlet.writeCsv(csvFile, [{ ...validRow, pipelineMs: Symbol('p') }], 'glsl'),
            { name: 'RangeError', message: /Symbol\(p\)/ }
        )
        assert.throws(
            () => gauntlet.writeCsv(csvFile, [{ ...validRow, pipelineMs: nullProto }], 'glsl'),
            { name: 'RangeError', message: /\[unprintable\]/ }
        )

        const inheritedMeta = Object.create({ effectId: 'synth/noise', status: 'ok' })
        Object.assign(inheritedMeta, { pipelineMs: 1, worstProgramMs: 1, sumProgramMs: 1, programCount: 1, errorCount: 0 })
        assert.throws(() => gauntlet.writeCsv(csvFile, [inheritedMeta], 'glsl'), TypeError)
        assert.throws(() => gauntlet.writeCsv(csvFile, [{ ...validRow, effectId: Symbol('e') }], 'glsl'), TypeError)
        assert.throws(() => gauntlet.writeCsv(csvFile, [{ ...validRow, status: nullProto }], 'glsl'), TypeError)

        const sparseCompile = new Array(1)
        Object.setPrototypeOf(sparseCompile, Object.assign(Object.create(Array.prototype), { 0: '[compile-glsl x] total=1ms' }))
        assert.throws(() => gauntlet.writeCsv(csvFile, [{ ...validRow, compileLines: sparseCompile }], 'glsl'), TypeError)
        assert.throws(() => gauntlet.writeCsv(csvFile, [{ ...validRow, compileLines: [Symbol('c')] }], 'glsl'), TypeError)

        const inheritedCompile = Object.create({ compileLines: ['leaked'] })
        Object.assign(inheritedCompile, {
            effectId: 'synth/noise',
            status: 'ok',
            pipelineMs: 1,
            worstProgramMs: 1,
            sumProgramMs: 1,
            programCount: 1,
            errorCount: 0,
        })
        gauntlet.writeCsv(csvFile, [inheritedCompile], 'glsl')
        const written = fs.readFileSync(csvFile, 'utf8')
        assert.equal(written.includes('leaked'), false)
        assert.match(written, /glsl,synth\/noise,ok,1,1\.0,1\.0,1,0,""\n$/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})
