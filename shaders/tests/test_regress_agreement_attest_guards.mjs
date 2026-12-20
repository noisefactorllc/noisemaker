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

    const tmpTypes = fs.mkdtempSync(path.join(os.tmpdir(), 'attest-cat-types-'))
    try {
        const baselineDir = path.join(tmpTypes, 'shaders/tests/fixtures/portable')
        const baselinePath = path.join(baselineDir, 'catalog-baseline.json')
        fs.mkdirSync(baselinePath, { recursive: true })
        assert.throws(() => mod.attestPortableCatalog(tmpTypes), /catalog baseline is missing/i)

        fs.rmSync(baselinePath, { recursive: true, force: true })
        fs.writeFileSync(baselinePath, JSON.stringify({ effectIds: ['synth/solid'] }))

        // Regular file at shaders/effects must fail as missing effects directory rather than ENOTDIR.
        const effectsRoot = path.join(tmpTypes, 'shaders/effects')
        fs.mkdirSync(path.dirname(effectsRoot), { recursive: true })
        fs.writeFileSync(effectsRoot, 'not-a-dir')
        assert.throws(() => mod.attestPortableCatalog(tmpTypes), /effects directory is missing/i)

        // Subdirectory named like a definition file must not be counted as a catalog effect or native definition.
        fs.rmSync(effectsRoot, { force: true })
        const solidDir = path.join(effectsRoot, 'synth/solid')
        const defJsonName = ['definition', 'json'].join('.')
        const defJsName = ['definition', 'js'].join('.')
        fs.mkdirSync(path.join(solidDir, defJsonName), { recursive: true })
        fs.writeFileSync(path.join(solidDir, 'parity-case.json'), '{}')
        assert.throws(() => mod.attestPortableCatalog(tmpTypes), /catalog ID set differs from the migration baseline/i)

        // With a regular JS wrapper present, a directory at the JSON definition path must still fail line-88 native check.
        fs.writeFileSync(path.join(solidDir, defJsName), 'export default {}\n')
        assert.throws(() => mod.attestPortableCatalog(tmpTypes), /synth\/solid: native catalog .* is missing/i)
    } finally {
        fs.rmSync(tmpTypes, { recursive: true, force: true })
    }
})

test('scripts/regress.js guards spawn result own properties, array results, Buffer/non-string streams, non-Error py.error, and Symbol signal/status', async () => {
    const mod = await import('../../scripts/regress.js')

    // 1. Array spawn result is rejected as non-plain
    assert.throws(
        () => mod.runRegression({ spawn: () => [] }),
        /returned no result/,
    )

    // 2. Buffer stderr decodes cleanly instead of throwing TypeError on .trim()
    assert.throws(
        () => mod.runRegression({
            spawn: () => ({ status: 2, stderr: Buffer.from('  python stderr detail  '), stdout: '' }),
        }),
        err => err instanceof Error && err.exitCode === 2 && err.message === 'python stderr detail',
    )

    // 3. Non-Error py.error (Symbol / null-prototype) preserves formatted message; Symbol signal/status and NaN status are handled safely
    assert.throws(
        () => mod.runRegression({
            spawn: () => ({ status: null, error: Symbol('spawnErr'), stderr: '', stdout: '' }),
        }),
        err => err instanceof Error && err.exitCode === 1 && err.message.includes('Symbol(spawnErr)'),
    )
    assert.throws(
        () => mod.runRegression({
            spawn: () => ({ status: Number.NaN, signal: Symbol('SIGKILL'), stderr: '', stdout: '' }),
        }),
        err => err instanceof Error && err.exitCode === 1 && err.message.includes('Symbol(SIGKILL)'),
    )
    assert.throws(
        () => mod.runRegression({
            spawn: () => ({ status: Object.create(null), stderr: '', stdout: '' }),
        }),
        err => err instanceof Error && err.exitCode === 1 && err.message.includes('[object Object]'),
    )

    // 4. Non-string/non-Buffer stdout throws descriptive Error rather than raw TypeError on .trim()
    assert.throws(
        () => mod.runRegression({
            spawn: () => ({ status: 0, stdout: 123, stderr: '' }),
        }),
        err => err instanceof Error && !(err instanceof TypeError) && /output/i.test(err.message),
    )

    // 5. Prototype pollution on Object.prototype (error/status/stderr/signal/stdout) must not hijack spawn result
    const protoKeys = { error: new Error('leaked-error'), status: 0, stderr: 'leaked-stderr', signal: 'SIGLEAK', stdout: '[[0]]' }
    for (const [k, v] of Object.entries(protoKeys)) {
        Object.defineProperty(Object.prototype, k, { value: v, configurable: true, writable: true })
    }
    try {
        // Empty object has no own status=0 and must ignore inherited status/stdout/error/stderr/signal
        assert.throws(
            () => mod.runRegression({ spawn: () => ({}) }),
            err => err instanceof Error && err.exitCode === 1 && !err.message.includes('leaked') && !err.message.includes('SIGLEAK'),
        )
        // Explicit own status=0 and Buffer stdout must ignore inherited Object.prototype.error
        assert.throws(
            () => mod.runRegression({ shape: [1, 1], spawn: () => ({ status: 0, stdout: Buffer.from('[]') }) }),
            err => err instanceof Error && /non-empty|length mismatch/i.test(err.message) && !err.message.includes('leaked-error'),
        )
    } finally {
        for (const k of Object.keys(protoKeys)) delete Object.prototype[k]
    }
})

test('scripts/regress.js rejects detached typed arrays, detached stdout/stderr buffers, and overflowing shape products', async () => {
    const mod = await import('../../scripts/regress.js')

    const valid = new Float32Array([0.1, 0.2])
    const detachedA = new Float32Array(2)
    const detachedB = new Float32Array(2)
    structuredClone(detachedA, { transfer: [detachedA.buffer] })
    structuredClone(detachedB, { transfer: [detachedB.buffer] })

    assert.throws(
        () => mod.compareSimplexValues(detachedA, detachedB),
        (err) => err instanceof TypeError && /attached buffers/i.test(err.message),
    )
    assert.throws(
        () => mod.compareSimplexValues(detachedA, valid),
        (err) => err instanceof TypeError && /attached buffers/i.test(err.message),
    )
    assert.throws(
        () => mod.compareSimplexValues(valid, detachedB),
        (err) => err instanceof TypeError && /attached buffers/i.test(err.message),
    )

    let spawnCalled = false
    assert.throws(
        () => mod.runRegression({
            shape: [1e9, 1e9],
            spawn: () => {
                spawnCalled = true
                return { status: 0, stdout: '[]', stderr: '' }
            },
        }),
        RangeError,
    )
    assert.equal(spawnCalled, false)

    const detachedBuf = Buffer.from(new ArrayBuffer(8))
    structuredClone(detachedBuf, { transfer: [detachedBuf.buffer] })
    assert.throws(
        () => mod.runRegression({
            shape: [1, 1],
            spawn: () => ({ status: 0, stdout: detachedBuf, stderr: '' }),
        }),
        /Python simplex output must be a JSON string/,
    )
})

test('scripts/cross-backend-agreement.mjs rejects NUL flagName/CLI tokens, guards isDirectEntry, and safely formats throwing errors', async () => {
    const mod = await import('../../scripts/cross-backend-agreement.mjs')

    assert.throws(() => mod.parseCommaList('synth/noise', '--effects\0bad'), TypeError)
    assert.throws(() => mod.parseCliArgs(['--list\0']), /NUL/i)
    assert.throws(() => mod.parseCliArgs(['--help\0']), /NUL/i)

    assert.equal(typeof mod.isDirectEntry, 'function')
    assert.equal(mod.isDirectEntry(null), false)
    assert.equal(mod.isDirectEntry(123), false)
    assert.equal(mod.isDirectEntry(''), false)
    assert.equal(mod.isDirectEntry('/tmp/bad\0script.mjs'), false)
    assert.equal(mod.isDirectEntry(path.join(repoRoot, 'scripts/cross-backend-agreement.mjs')), true)

    assert.equal(typeof mod.formatErrorMessage, 'function')
    assert.equal(mod.formatErrorMessage(new Error('boom')), 'boom')
    assert.equal(mod.formatErrorMessage(Symbol('sym')), 'Symbol(sym)')
    assert.equal(mod.formatErrorMessage(Object.create(null)), '[object Object]')
    const throwingGetterErr = {
        get message() {
            throw new Error('getter threw')
        },
        toString() {
            throw new Error('toString threw')
        },
        get [Symbol.toStringTag]() {
            throw new Error('toStringTag threw')
        },
    }
    assert.equal(mod.formatErrorMessage(throwingGetterErr), '[unprintable error]')
})

test('scripts/attest-portable-catalog.mjs validates trailing CLI entries upfront and guards isDirectEntry argv1', async () => {
    const mod = await import('../../scripts/attest-portable-catalog.mjs')
    assert.throws(() => mod.parseCliArgs(['--unknown', 123]), TypeError)
    assert.throws(() => mod.parseCliArgs(['--write', '--write', 123]), TypeError)
    const trailingHole = ['--unknown', undefined]
    delete trailingHole[1]
    Object.defineProperty(Array.prototype, 1, { value: '--help', configurable: true, writable: true })
    try {
        assert.throws(() => mod.parseCliArgs(trailingHole), TypeError)
    } finally {
        delete Array.prototype[1]
    }

    assert.equal(typeof mod.isDirectEntry, 'function')
    const scriptPath = path.join(repoRoot, 'scripts/attest-portable-catalog.mjs')
    assert.equal(mod.isDirectEntry(scriptPath), true)
    assert.equal(mod.isDirectEntry(''), false)
    assert.equal(mod.isDirectEntry(null), false)
    assert.equal(mod.isDirectEntry(123), false)
    assert.equal(mod.isDirectEntry(`${scriptPath}\0bad`), false)
    assert.equal(mod.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(mod.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(mod.isDirectEntry(path.join(repoRoot, 'scripts/does-not-exist.mjs')), false)
})
