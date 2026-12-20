import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    applyLegacy1xReferenceStateSize,
    validateLegacy1xReferenceStateSize,
    auditInheritedParticleStateSize,
} from '../../scripts/lib/legacy-statesize-ref.mjs'
import {
    computeW25ScopeAndWaves,
    effectSharedShaderFiles,
    evaluateCheckResults,
    readW25Waves,
    readW25AwaitingSet,
    findLastBoundaryCommit,
    validateNoiseRangeTolerances,
    validateW25Ratchet,
    verifyAwaitingReplacement,
    verifyDependentAwaitingReplacement,
} from '../../scripts/lib/w25-waves.mjs'
import {
    parseCliArgs as parseAttestCatalogArgs,
} from '../../scripts/attest-portable-catalog.mjs'

const MINIMAL_DSL = 'search synth\nsolid().write(o0)\nrender(o0)\n'

test('legacy-statesize-ref rejects null/array options, non-iterable emitterLines, and array audit options', () => {
    assert.throws(() => applyLegacy1xReferenceStateSize(MINIMAL_DSL, null), /plain object|options/)
    assert.throws(() => applyLegacy1xReferenceStateSize(MINIMAL_DSL, []), /plain object|options/)
    assert.throws(() => applyLegacy1xReferenceStateSize(MINIMAL_DSL, { emitterLines: 123 }), /emitterLines|iterable/)

    assert.throws(() => validateLegacy1xReferenceStateSize(MINIMAL_DSL, MINIMAL_DSL, null), /plain object|options/)
    assert.throws(() => validateLegacy1xReferenceStateSize(MINIMAL_DSL, MINIMAL_DSL, []), /plain object|options/)

    const arrAudit = []
    arrAudit.passes = [{ id: 'p0', nodeId: 'n0', effectKey: 'render/pointsEmit', effectFunc: 'pointsEmit', uniforms: { stateSize: 64 } }]
    arrAudit.expectedEmitters = [{ stateSize: 64 }]
    const arrResult = auditInheritedParticleStateSize(arrAudit)
    assert.equal(arrResult.ok, false)
    assert.ok(arrResult.problems.some(p => /options must be a plain object/i.test(p)), arrResult.problems.join('\n'))
})

test('w25-waves validates repoRoot, relativePath, git ref, and plain-object options', async () => {
    await assert.rejects(() => computeW25ScopeAndWaves(null), TypeError)
    await assert.rejects(() => computeW25ScopeAndWaves('   '), TypeError)

    assert.throws(() => readW25Waves(null), TypeError)
    assert.throws(() => readW25Waves('   '), TypeError)
    assert.throws(() => readW25Waves('.', null), TypeError)
    assert.throws(() => readW25Waves('.', '   '), TypeError)

    assert.throws(() => readW25AwaitingSet(null), TypeError)
    assert.throws(() => readW25AwaitingSet('.', '   '), TypeError)

    assert.throws(() => findLastBoundaryCommit(null), TypeError)
    assert.throws(() => findLastBoundaryCommit('.', '   '), TypeError)
    assert.throws(() => findLastBoundaryCommit('.', 'waves.json', '   '), TypeError)
    assert.throws(() => findLastBoundaryCommit('.', 'waves.json', '--all'), /ref|flag/)

    assert.throws(() => validateNoiseRangeTolerances({}, {}, 'boundary', null), /plain object|options/)
    assert.throws(() => validateNoiseRangeTolerances({}, {}, 'boundary', []), /plain object|options/)

    await assert.rejects(() => validateW25Ratchet(null, { skipScopeCheck: true, skipGitCheck: true }), TypeError)
    await assert.rejects(() => validateW25Ratchet('   ', { skipScopeCheck: true, skipGitCheck: true }), TypeError)
    await assert.rejects(() => validateW25Ratchet('.', null), /plain object|options/)
    await assert.rejects(() => validateW25Ratchet('.', []), /plain object|options/)
})

test('attest-portable-catalog parseCliArgs rejects non-string argv entries with TypeError', () => {
    assert.throws(() => parseAttestCatalogArgs([123]), TypeError)
    assert.throws(() => parseAttestCatalogArgs(['--help', 123]), TypeError)
    assert.throws(() => parseAttestCatalogArgs(['--write', null]), TypeError)
})

function makeThrowingTagObject() {
    const obj = Object.create(null)
    Object.defineProperty(obj, Symbol.toStringTag, {
        get() {
            throw new Error('tag boom')
        },
    })
    return obj
}

test('w25-waves formats BigInt, cyclic, null-prototype, and throwing-toStringTag values safely', async () => {
    const badTag = makeThrowingTagObject()
    const cyclic = {}
    cyclic.self = cyclic

    const tolProblems = validateNoiseRangeTolerances(
        {},
        { 'synth/noise': { webgl2: { r: { p005Spread: 0.01, p995Spread: 0.01 } } } },
        badTag,
    )
    assert.ok(tolProblems.some((p) => p.includes('noiseRangeTolerances.synth/noise was removed')))

    const checkProblems = evaluateCheckResults({ expectedFailures: { looping: [] } }, { looping: [badTag] })
    assert.ok(checkProblems.some((p) => p.includes('failed and is not in expectedFailures.looping')))

    for (const badThrough of [1n, cyclic, badTag]) {
        const problems = await validateW25Ratchet('.', {
            skipScopeCheck: true,
            skipGitCheck: true,
            waveFile: { through: badThrough, awaiting: [], expectedFailures: {} },
        })
        assert.ok(problems.some((p) => p.includes('through must be one of')))
    }
})

test('w25-waves effectSharedShaderFiles skips non-directory glsl/wgsl entries and verifyDependentAwaitingReplacement ignores Symbol effects', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-waves-file-'))
    try {
        const effDir = path.join(tmpRoot, 'shaders', 'effects', 'synth', 'demo')
        fs.mkdirSync(effDir, { recursive: true })
        fs.writeFileSync(path.join(effDir, 'glsl'), 'not a dir')
        fs.writeFileSync(path.join(effDir, 'wgsl'), 'not a dir')
        assert.deepEqual(effectSharedShaderFiles(tmpRoot, 'synth/demo'), [])
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }

    const res = await verifyDependentAwaitingReplacement(
        '.',
        'synth/noise',
        { effects: [Symbol('dep'), null, ''] },
        { waveFile: { through: null, awaiting: [], expectedFailures: {} } },
    )
    assert.equal(res.ok, false)
    assert.deepEqual(res.awaitingDeps, [])
})

test('w25-waves validates waveRelativePath and baselineRelativePath upfront across ratchet and replacement helpers', async () => {
    const stubWave = { through: null, awaiting: [], expectedFailures: {} }
    for (const badPath of ['', '   ', 'waves\0.json', 123]) {
        await assert.rejects(
            () => validateW25Ratchet('.', {
                skipScopeCheck: true,
                skipGitCheck: true,
                waveFile: stubWave,
                waveRelativePath: badPath,
            }),
            (err) => err instanceof TypeError && /waveRelativePath/.test(err.message),
        )
        await assert.rejects(
            () => verifyAwaitingReplacement('.', 'synth/noise', {
                waveFile: stubWave,
                waveRelativePath: badPath,
            }),
            (err) => err instanceof TypeError && /waveRelativePath/.test(err.message),
        )
        await assert.rejects(
            () => verifyDependentAwaitingReplacement('.', 'synth/noise', { effects: [] }, {
                waveFile: stubWave,
                waveRelativePath: badPath,
            }),
            (err) => err instanceof TypeError && /waveRelativePath/.test(err.message),
        )
        await assert.rejects(
            () => verifyDependentAwaitingReplacement('.', 'synth/noise', { effects: [] }, {
                waveFile: stubWave,
                baselineRelativePath: badPath,
            }),
            (err) => err instanceof TypeError && /baselineRelativePath/.test(err.message),
        )
    }
})

test('w25-waves rejects non-plain checkFailures/cache and non-boolean skip/allow flags across ratchet and awaiting helpers', async () => {
    const stubWave = { through: null, awaiting: [], expectedFailures: {} }
    for (const badFailures of [[], null, 'bad', 123]) {
        await assert.rejects(
            () => validateW25Ratchet('.', {
                skipScopeCheck: true,
                skipGitCheck: true,
                waveFile: stubWave,
                checkFailures: badFailures,
            }),
            (err) => err instanceof TypeError && /checkFailures must be a plain object/.test(err.message),
        )
        await assert.rejects(
            () => verifyAwaitingReplacement('.', 'synth/noise', {
                waveFile: stubWave,
                checkFailures: badFailures,
            }),
            (err) => err instanceof TypeError && /checkFailures must be a plain object/.test(err.message),
        )
        await assert.rejects(
            () => verifyDependentAwaitingReplacement('.', 'synth/noise', { effects: [] }, {
                waveFile: stubWave,
                checkFailures: badFailures,
            }),
            (err) => err instanceof TypeError && /checkFailures must be a plain object/.test(err.message),
        )
    }

    for (const badBool of ['false', 1, 0, null, {}]) {
        await assert.rejects(
            () => validateW25Ratchet('.', {
                skipScopeCheck: badBool,
                skipGitCheck: true,
                waveFile: stubWave,
            }),
            (err) => err instanceof TypeError && /skipScopeCheck must be a boolean/.test(err.message),
        )
        await assert.rejects(
            () => validateW25Ratchet('.', {
                skipScopeCheck: true,
                skipGitCheck: badBool,
                waveFile: stubWave,
            }),
            (err) => err instanceof TypeError && /skipGitCheck must be a boolean/.test(err.message),
        )
        await assert.rejects(
            () => verifyAwaitingReplacement('.', 'synth/noise', {
                waveFile: stubWave,
                allowFinishedWave: badBool,
            }),
            (err) => err instanceof TypeError && /allowFinishedWave must be a boolean/.test(err.message),
        )
    }

    for (const badCache of [[], 'bad', 123, true]) {
        await assert.rejects(
            () => verifyDependentAwaitingReplacement('.', 'synth/noise', { effects: [] }, {
                waveFile: stubWave,
                cache: badCache,
            }),
            (err) => err instanceof TypeError && /cache must be a plain object or null/.test(err.message),
        )
    }
})
