import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')

test('scripts/regress.js has no side effects on import, validates CLI flags, fails closed on missing python/NaN/length mismatch', async () => {
    const scriptUrl = pathToFileURL(path.join(repoRoot, 'scripts/regress.js')).href
    const imp = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `const m = await import(${JSON.stringify(scriptUrl)}); console.log(JSON.stringify(Object.keys(m).sort()))`],
        { cwd: repoRoot, encoding: 'utf8', timeout: 15000 }
    )
    assert.equal(imp.status, 0, imp.stderr)
    const exportedKeys = JSON.parse(imp.stdout.trim())
    assert.ok(exportedKeys.includes('parseArgs'))
    assert.ok(exportedKeys.includes('compareSimplexValues'))
    assert.ok(exportedKeys.includes('runRegression'))

    const help = spawnSync(process.execPath, ['scripts/regress.js', '--help'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage:/)

    const badFlag = spawnSync(process.execPath, ['scripts/regress.js', '--bogus'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(badFlag.status, 2)
    assert.match(badFlag.stderr, /Unknown argument: --bogus/)

    const mod = await import('../../scripts/regress.js')
    assert.deepEqual(mod.parseArgs(['--help']), { help: true })
    assert.deepEqual(mod.parseArgs([]), { help: false })
    assert.throws(() => mod.parseArgs('not-an-array'), TypeError)
    assert.throws(() => mod.parseArgs(['extra']), /Unknown argument/)

    // Silent false-pass fixes: empty/mismatched/NaN arrays must throw, not pass.
    assert.throws(() => mod.compareSimplexValues([], []), /non-empty/)
    assert.throws(() => mod.compareSimplexValues([0.1, 0.2], [0.1]), /length mismatch/i)
    assert.throws(() => mod.compareSimplexValues([0.1, 0.2], [0.1, Number.NaN]), /Non-finite/)
    assert.throws(() => mod.compareSimplexValues([0.1, 0.2], [0.1, Number.POSITIVE_INFINITY]), /Non-finite/)
    assert.throws(() => mod.compareSimplexValues([0.1, 0.2], [0.1, 0.2], -1), /tolerance/)
    assert.throws(() => mod.compareSimplexValues([0.1, 0.2], [0.1, 0.3], 1e-6), /Regression mismatch/)
    const ok = mod.compareSimplexValues([0.1, 0.2], [0.1, 0.2], 1e-6)
    assert.equal(ok.count, 2)
    assert.equal(ok.meanAbsDiff, 0)

    // Spawn failure (status: null, error: ENOENT) must throw with non-zero exitCode (not exit(null) -> 0).
    assert.throws(
        () => mod.runRegression({
            spawn: () => ({ status: null, error: Object.assign(new Error('spawn python3 ENOENT'), { code: 'ENOENT' }), stdout: '', stderr: '' }),
        }),
        (err) => err instanceof Error && err.exitCode === 1 && /ENOENT/.test(err.message)
    )
    assert.throws(
        () => mod.runRegression({
            spawn: () => ({ status: 0, stdout: '[]', stderr: '' }),
        }),
        /length mismatch|non-empty/i
    )
})

test('scripts/cross-backend-agreement.mjs has no side effects on import, handles --help, and rejects empty --effects / --cases filters', async () => {
    const scriptUrl = pathToFileURL(path.join(repoRoot, 'scripts/cross-backend-agreement.mjs')).href
    const imp = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `const m = await import(${JSON.stringify(scriptUrl)}); console.log(JSON.stringify(Object.keys(m).sort()))`],
        { cwd: repoRoot, encoding: 'utf8', timeout: 15000 }
    )
    assert.equal(imp.status, 0, imp.stderr)
    const exportedKeys = JSON.parse(imp.stdout.trim())
    assert.ok(exportedKeys.includes('parseCliArgs'))
    assert.ok(exportedKeys.includes('parseCommaList'))

    const help = spawnSync(process.execPath, ['scripts/cross-backend-agreement.mjs', '--help'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage:/)

    const emptyEffects = spawnSync(process.execPath, ['scripts/cross-backend-agreement.mjs', '--list', '--effects', ''], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(emptyEffects.status, 2)
    assert.match(emptyEffects.stderr, /--effects/)

    const emptyCases = spawnSync(process.execPath, ['scripts/cross-backend-agreement.mjs', '--list', '--effects', 'synth3d/noise3d', '--cases', 'default,'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(emptyCases.status, 2)
    assert.match(emptyCases.stderr, /--cases/)

    const unknown = spawnSync(process.execPath, ['scripts/cross-backend-agreement.mjs', '--bogus'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(unknown.status, 2)

    const mod = await import('../../scripts/cross-backend-agreement.mjs')
    assert.deepEqual(mod.parseCliArgs(['--help']), { help: true, effects: null, cases: null, list: false })
    assert.deepEqual(mod.parseCliArgs(['--list', '--effects', 'a/b,c/d', '--cases', 'default']), {
        help: false,
        effects: ['a/b', 'c/d'],
        cases: ['default'],
        list: true,
    })
    assert.throws(() => mod.parseCommaList('', '--effects'), /--effects/)
    assert.throws(() => mod.parseCommaList('a/b,', '--effects'), /--effects/)
    assert.throws(() => mod.parseCommaList(',default', '--cases'), /--cases/)
})

test('scripts/attest-portable-catalog.mjs supports --help, validates CLI flags and malformed baseline/repoRoot', async () => {
    const help = spawnSync(process.execPath, ['scripts/attest-portable-catalog.mjs', '--help'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage:/)

    const noArgs = spawnSync(process.execPath, ['scripts/attest-portable-catalog.mjs'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(noArgs.status, 2)
    assert.match(noArgs.stderr, /Usage:/)

    const unknown = spawnSync(process.execPath, ['scripts/attest-portable-catalog.mjs', '--write', '--bogus'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(unknown.status, 2)
    assert.match(unknown.stderr, /Unknown argument|--bogus/)

    const mod = await import('../../scripts/attest-portable-catalog.mjs')
    assert.deepEqual(mod.parseCliArgs(['--help']), { help: true, write: false })
    assert.deepEqual(mod.parseCliArgs(['--write']), { help: false, write: true })
    assert.throws(() => mod.parseCliArgs([]), /Usage:/)
    assert.throws(() => mod.parseCliArgs(['--write', '--write']), /Duplicate|--write/)
    assert.throws(() => mod.attestPortableCatalog(null), TypeError)
    assert.throws(() => mod.attestPortableCatalog(''), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'attest-cat-guard-'))
    try {
        const baselineDir = path.join(tmp, 'shaders/tests/fixtures/portable')
        fs.mkdirSync(baselineDir, { recursive: true })
        fs.writeFileSync(path.join(baselineDir, 'catalog-baseline.json'), 'null\n')
        assert.throws(() => mod.attestPortableCatalog(tmp), /baseline must be a JSON object/i)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
