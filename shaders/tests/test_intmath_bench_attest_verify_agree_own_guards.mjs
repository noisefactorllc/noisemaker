import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
    discreteIntProblems,
    parseIntegerMathArgs,
} from '../../scripts/check-w25-integer-math.mjs'
import {
    parseBenchmarkArgs,
    runPrepareMatchedParticleBenchmark,
} from '../../scripts/prepare-matched-particle-benchmark.mjs'
import {
    attestPortableCatalog,
    parseCliArgs as parseAttestCliArgs,
} from '../../scripts/attest-portable-catalog.mjs'
import * as parityVerifier from '../../scripts/verify-shader-parity-attestations.mjs'
const { parseVerifierArgs } = parityVerifier
import { parseCliArgs as parseAgreementCliArgs } from '../../scripts/cross-backend-agreement.mjs'

function withPrototypePollution(entries, fn) {
    const saved = []
    for (const [target, key, value] of entries) {
        const had = Object.hasOwn(target, key)
        const desc = had ? Object.getOwnPropertyDescriptor(target, key) : null
        saved.push([target, key, had, desc])
        Object.defineProperty(target, key, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    const restore = () => {
        for (let i = saved.length - 1; i >= 0; i--) {
            const [target, key, had, desc] = saved[i]
            if (had) Object.defineProperty(target, key, desc)
            else delete target[key]
        }
    }
    let result
    try {
        result = fn()
    } catch (err) {
        restore()
        throw err
    }
    if (result && typeof result.then === 'function') {
        return result.finally(restore)
    }
    restore()
    return result
}

test('CLI arg parsers reject sparse arrays even under Array.prototype index pollution', () => {
    withPrototypePollution([[Array.prototype, 0, '--write-expected']], () => {
        assert.throws(() => parseIntegerMathArgs(new Array(1)), TypeError)
    })
    withPrototypePollution([[Array.prototype, 0, 'cfg.json'], [Array.prototype, 1, 'out']], () => {
        assert.throws(() => parseBenchmarkArgs(new Array(2)), TypeError)
    })
    withPrototypePollution([[Array.prototype, 0, '--write']], () => {
        assert.throws(() => parseAttestCliArgs(new Array(1)), TypeError)
    })
    withPrototypePollution([[Array.prototype, 0, '--help']], () => {
        assert.throws(() => parseVerifierArgs(new Array(1)), TypeError)
        assert.throws(() => parseAgreementCliArgs(new Array(1)), TypeError)
    })
})

test('check-w25-integer-math ignores inherited approvedParams while preserving explicit null rejection', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'intmath-own-'))
    try {
        fs.mkdirSync(path.join(tmpRoot, 'shaders/effects'), { recursive: true })
        const problems = await discreteIntProblems(tmpRoot, Object.create({ approvedParams: 'not-an-array' }))
        assert.ok(Array.isArray(problems) && problems.length > 0)
        await assert.rejects(() => discreteIntProblems(tmpRoot, { approvedParams: null }), TypeError)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('prepare-matched-particle-benchmark and attest-portable-catalog reject array/polluted JSON payloads', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-attest-own-'))
    try {
        // 1. Array config JSON rejected explicitly
        const arrayCfg = path.join(tmpRoot, 'array-cfg.json')
        fs.writeFileSync(arrayCfg, '[]\n')
        assert.throws(
            () => runPrepareMatchedParticleBenchmark([arrayCfg, path.join(tmpRoot, 'out1')]),
            /Benchmark config must be a JSON object/,
        )

        // 2. Polluted Object.prototype.revisions must not satisfy pinned baseline check
        const emptyCfg = path.join(tmpRoot, 'empty-cfg.json')
        fs.writeFileSync(emptyCfg, '{}\n')
        withPrototypePollution([[Object.prototype, 'revisions', { A: '5a0a12ef1ffb7f44cff0fcfd8aba06c205d70bc5' }]], () => {
            assert.throws(
                () => runPrepareMatchedParticleBenchmark([emptyCfg, path.join(tmpRoot, 'out2')]),
                /Expected the pinned particle baseline/,
            )
        })

        // 3. NUL-byte or missing config.programs rejected before readFileSync
        const nulCfg = path.join(tmpRoot, 'nul-cfg.json')
        fs.writeFileSync(nulCfg, JSON.stringify({
            revisions: { A: '5a0a12ef1ffb7f44cff0fcfd8aba06c205d70bc5' },
            programs: 'bad\0programs.json',
            tool: tmpRoot,
        }))
        assert.throws(
            () => runPrepareMatchedParticleBenchmark([nulCfg, path.join(tmpRoot, 'out3')]),
            /programs.*without NUL bytes|programs must be a non-empty string/,
        )

        // 4. Polluted Object.prototype.effectIds must not satisfy catalog-baseline.json
        const baselineDir = path.join(tmpRoot, 'shaders/tests/fixtures/portable')
        fs.mkdirSync(baselineDir, { recursive: true })
        fs.writeFileSync(path.join(baselineDir, 'catalog-baseline.json'), '{}\n')
        withPrototypePollution([[Object.prototype, 'effectIds', ['synth/noise']]], () => {
            assert.throws(
                () => attestPortableCatalog(tmpRoot),
                /baseline effectIds must be non-empty/,
            )
        })
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('verify-shader-parity-attestations guards trailing --files Array.prototype lookahead and SHADER_PARITY_BASE validation', () => {
    withPrototypePollution([[Array.prototype, 1, 'shaders/a.wgsl']], () => {
        assert.throws(
            () => parseVerifierArgs(['--files']),
            /--files requires a comma-separated list of file paths/,
        )
    })

    withPrototypePollution([[Array.prototype, 2, '--bogus']], () => {
        assert.deepEqual(
            parseVerifierArgs(['--files', 'shaders/a.wgsl']),
            { help: false, files: ['shaders/a.wgsl'] },
        )
    })

    assert.equal(typeof parityVerifier.resolveBase, 'function')
    assert.throws(() => parityVerifier.resolveBase(null), TypeError)
    assert.throws(() => parityVerifier.resolveBase([]), TypeError)
    assert.throws(
        () => parityVerifier.resolveBase({ SHADER_PARITY_BASE: 'HEAD\0x' }),
        /SHADER_PARITY_BASE commit is unavailable/,
    )
    assert.throws(
        () => parityVerifier.resolveBase({ SHADER_PARITY_BASE: '--help' }),
        /SHADER_PARITY_BASE commit is unavailable/,
    )
    assert.throws(
        () => parityVerifier.resolveBase({ SHADER_PARITY_BASE: 'HEAD main' }),
        /SHADER_PARITY_BASE commit is unavailable/,
    )
    assert.equal(
        parityVerifier.resolveBase({ SHADER_PARITY_BASE: '0000000000000000000000000000000000000000' }),
        null,
    )
    withPrototypePollution(
        [
            [Object.prototype, 'SHADER_PARITY_BASE', '--forged'],
            [Object.prototype, 'CI', '1'],
        ],
        () => {
            assert.equal(parityVerifier.resolveBase({}), null)
        },
    )
})

test('verify-shader-parity-attestations guards isDirectEntry argv1 and checks regular files safely', () => {
    assert.equal(typeof parityVerifier.isDirectEntry, 'function')
    assert.equal(parityVerifier.isDirectEntry(''), false)
    assert.equal(parityVerifier.isDirectEntry(null), false)
    assert.equal(parityVerifier.isDirectEntry(123), false)
    assert.equal(parityVerifier.isDirectEntry('/tmp/verify\0.mjs'), false)
    assert.equal(parityVerifier.isDirectEntry(path.resolve('scripts/verify-shader-parity-attestations.mjs')), true)
    assert.equal(parityVerifier.isDirectEntry(path.resolve('scripts/bundle.js')), false)

    assert.equal(typeof parityVerifier.isRegularFile, 'function')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-verify-regfile-'))
    try {
        const f = path.join(tmp, 'file.json')
        const d = path.join(tmp, 'dir')
        fs.writeFileSync(f, '{}\n')
        fs.mkdirSync(d)
        assert.equal(parityVerifier.isRegularFile(f), true)
        assert.equal(parityVerifier.isRegularFile(d), false)
        assert.equal(parityVerifier.isRegularFile(path.join(tmp, 'missing.json')), false)
        assert.equal(parityVerifier.isRegularFile('/tmp/bad\0.json'), false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
