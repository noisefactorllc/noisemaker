import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
    computeW25ScopeAndWaves,
    effectSharedShaderFiles,
    evaluateCheckResults,
    hasFloatHash,
    readW25Waves,
    readsTimeUniform,
    validateNoiseRangeTolerances,
    validateW25Ratchet,
    verifyAwaitingReplacement,
} from '../../scripts/lib/w25-waves.mjs'

test('w25-waves effectSharedShaderFiles rejects traversal effect IDs and out-of-shared include paths', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-waves-'))
    try {
        const fxDir = path.join(tmp, 'shaders', 'effects', 'synth', 'probe')
        const glslDir = path.join(fxDir, 'glsl')
        const sharedDir = path.join(tmp, 'shaders', 'shared')
        fs.mkdirSync(glslDir, { recursive: true })
        fs.mkdirSync(sharedDir, { recursive: true })
        fs.writeFileSync(path.join(tmp, 'secret.glsl'), '// outside\n')
        fs.writeFileSync(path.join(sharedDir, 'ok.glsl'), '// shared\n')
        fs.writeFileSync(path.join(glslDir, 'main.glsl'), '#include "../../../../secret.glsl"\n')
        const defName = ['definition', 'json'].join('.')
        fs.writeFileSync(
            path.join(fxDir, defName),
            JSON.stringify({ includes: ['shared/../../secret.glsl', 'shared/ok.glsl'] })
        )

        assert.deepEqual(effectSharedShaderFiles(tmp, '../../escape'), [])
        assert.deepEqual(effectSharedShaderFiles(tmp, null), [])
        assert.deepEqual(effectSharedShaderFiles(tmp, 'synth/probe'), ['shaders/shared/ok.glsl'])
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-waves validateNoiseRangeTolerances, evaluateCheckResults, hasFloatHash, and readsTimeUniform guard prototype keys and null inputs', () => {
    assert.equal(hasFloatHash(null), false)
    assert.equal(readsTimeUniform(undefined), false)

    const prev = {
        toString: {
            webgl2: {
                r: { p005Spread: 0.01, p995Spread: 0.01 },
            },
        },
    }
    const problems = validateNoiseRangeTolerances({}, prev)
    assert.ok(problems.some(p => p.includes('noiseRangeTolerances.toString was removed')), problems.join('\n'))

    const evalProblems = evaluateCheckResults({ expectedFailures: {} }, { toString: ['synth/noise'], loop: null })
    assert.ok(evalProblems.some(p => p.includes('toString: synth/noise failed')), evalProblems.join('\n'))
})

test('w25-waves effectSharedShaderFiles ignores inherited includes on effect metadata', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-waves-inc-'))
    try {
        const fxDir = path.join(tmp, 'shaders', 'effects', 'synth', 'probe')
        const sharedDir = path.join(tmp, 'shaders', 'shared')
        fs.mkdirSync(fxDir, { recursive: true })
        fs.mkdirSync(sharedDir, { recursive: true })
        fs.writeFileSync(path.join(sharedDir, 'inherited.glsl'), '// shared\n')
        const defName = ['definition', 'json'].join('.')
        fs.writeFileSync(path.join(fxDir, defName), JSON.stringify({}))
        Object.defineProperty(Object.prototype, 'includes', {
            value: ['shared/inherited.glsl'],
            configurable: true,
            writable: true,
        })
        try {
            assert.deepEqual(effectSharedShaderFiles(tmp, 'synth/probe'), [])
        } finally {
            delete Object.prototype.includes
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-waves validateW25Ratchet ignores inherited tolerance metrics and non-plain tolerance records in history', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-waves-git-'))
    const git = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' })
    try {
        git('init', '-b', 'main')
        git('config', 'user.name', 'Test User')
        git('config', 'user.email', 'test@example.com')
        const rel = 'shaders/tests/fixtures/w25/waves.json'
        const full = path.join(tmp, rel)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        const waveDoc = {
            through: null,
            awaiting: [],
            expectedFailures: {},
            scopeSets: { noiseRange: ['synth/noise'] },
            noiseRangeTolerances: {
                'synth/noise': {
                    webgl2: {
                        r: {},
                    },
                },
            },
        }
        fs.writeFileSync(full, JSON.stringify(waveDoc, null, 2))
        git('add', rel)
        git('commit', '-m', 'seed wave doc')

        // Modify working tree so priorWaveCommits includes the committed doc.
        const currentDoc = {
            ...waveDoc,
            noiseRangeTolerances: {
                'synth/noise': {
                    webgl2: {
                        r: { p005Spread: 0.5, p995Spread: 0.5 },
                    },
                },
            },
        }
        fs.writeFileSync(full, JSON.stringify(currentDoc, null, 2))

        Object.defineProperty(Object.prototype, 'p005Spread', {
            value: 0.01,
            configurable: true,
            writable: true,
        })
        try {
            const problems = await validateW25Ratchet(tmp, { skipScopeCheck: true, waveFile: currentDoc })
            assert.deepEqual(
                problems.filter(p => p.includes('p005Spread')),
                [],
            )
        } finally {
            delete Object.prototype.p005Spread
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-waves guards directory-named JSON files, file-backed roots, invalid awaiting IDs, baselineRelativePath, and __proto__ failure keys', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-waves-types-'))
    const git = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' })
    try {
        // Directory-named waves.json returns null instead of throwing EISDIR
        fs.mkdirSync(path.join(tmp, 'waves-dir'), { recursive: true })
        assert.equal(readW25Waves(tmp, 'waves-dir'), null)

        // Regular-file repoRoot, effect path, and shared root return [] cleanly
        const fileRoot = path.join(tmp, 'not-a-dir')
        fs.writeFileSync(fileRoot, 'file\n')
        assert.deepEqual(effectSharedShaderFiles(fileRoot, 'synth/probe'), [])

        const fakeRepo = path.join(tmp, 'fake-repo')
        fs.mkdirSync(path.join(fakeRepo, 'shaders', 'effects', 'synth'), { recursive: true })
        fs.writeFileSync(path.join(fakeRepo, 'shaders', 'effects', 'synth', 'asFile'), 'not a dir\n')
        assert.deepEqual(effectSharedShaderFiles(fakeRepo, 'synth/asFile'), [])

        const fxDir = path.join(fakeRepo, 'shaders', 'effects', 'synth', 'probe')
        fs.mkdirSync(fxDir, { recursive: true })
        fs.writeFileSync(path.join(fakeRepo, 'shaders', 'shared'), 'not a dir\n')
        const defName = ['definition', 'json'].join('.')
        fs.writeFileSync(path.join(fxDir, defName), JSON.stringify({ includes: ['shared/util.glsl'] }))
        assert.deepEqual(effectSharedShaderFiles(fakeRepo, 'synth/probe'), [])

        // Directory-named manifest.json rejects cleanly instead of EISDIR
        fs.mkdirSync(path.join(fakeRepo, 'shaders', 'effects', 'manifest.json'), { recursive: true })
        await assert.rejects(() => computeW25ScopeAndWaves(fakeRepo), /Missing or invalid manifest file/)

        // Directory-named parity-case.json and parity-attestation.json report missing instead of EISDIR,
        // and __proto__ checkNames do not mutate prototype or miss failure evaluation
        fs.mkdirSync(path.join(fxDir, 'parity-case.json'), { recursive: true })
        fs.mkdirSync(path.join(fxDir, 'parity-attestation.json'), { recursive: true })
        const protoFailures = Object.create(null)
        Object.defineProperty(protoFailures, '__proto__', {
            value: ['synth/probe'],
            enumerable: true,
            configurable: true,
            writable: true,
        })
        const rep = await verifyAwaitingReplacement(fakeRepo, 'synth/probe', {
            waveFile: { through: null, awaiting: ['synth/probe'], expectedFailures: {}, waves: {} },
            checkFailures: protoFailures,
        })
        assert.equal(rep.ok, false)
        assert.ok(rep.errors.some(e => e.includes('missing parity-case.json')), rep.errors.join('\n'))
        assert.ok(rep.errors.some(e => e.includes('missing parity-attestation.json')), rep.errors.join('\n'))
        assert.ok(rep.errors.some(e => e.includes('__proto__: synth/probe failed')), rep.errors.join('\n'))

        // validateW25Ratchet rejects blank/NUL baselineRelativePath and invalid/Symbol awaiting IDs
        await assert.rejects(() => validateW25Ratchet(tmp, { skipScopeCheck: true, skipGitCheck: true, baselineRelativePath: '' }), TypeError)
        await assert.rejects(() => validateW25Ratchet(tmp, { skipScopeCheck: true, skipGitCheck: true, baselineRelativePath: 'bad\0.json' }), TypeError)

        git('init', '-b', 'main')
        git('config', 'user.name', 'Test User')
        git('config', 'user.email', 'test@example.com')
        const rel = 'shaders/tests/fixtures/w25/waves.json'
        const full = path.join(tmp, rel)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, JSON.stringify({ through: null, awaiting: [], expectedFailures: {}, waves: {} }, null, 2))
        git('add', rel)
        git('commit', '-m', 'seed boundary')

        const badProblems = await validateW25Ratchet(tmp, {
            skipScopeCheck: true,
            waveFile: { through: null, awaiting: ['../escape', Symbol('bad')], expectedFailures: {}, waves: {} },
        })
        assert.ok(badProblems.some(p => p.includes('awaiting contains invalid effect ID ../escape')), badProblems.join('\n'))
        assert.ok(badProblems.some(p => p.includes('awaiting contains invalid effect ID Symbol(bad)')), badProblems.join('\n'))
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('computeW25ScopeAndWaves reads the requested repoRoot effects directory instead of falling back to the repository catalog', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-waves-effects-root-'))
    try {
        fs.mkdirSync(path.join(tmp, 'shaders', 'effects'), { recursive: true })
        fs.writeFileSync(path.join(tmp, 'shaders', 'effects', 'manifest.json'), '{}\n')
        await assert.rejects(
            () => computeW25ScopeAndWaves(tmp),
            /Missing camera renderer\(s\) in catalog/,
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
