import test from 'node:test'
import assert from 'node:assert/strict'

import {
    applyLegacy1xReferenceStateSize,
    validateLegacy1xReferenceStateSize,
    auditInheritedParticleStateSize,
} from '../../scripts/lib/legacy-statesize-ref.mjs'
import {
    computeW25ScopeAndWaves,
    readW25Waves,
    readW25AwaitingSet,
    findLastBoundaryCommit,
    validateNoiseRangeTolerances,
    validateW25Ratchet,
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
