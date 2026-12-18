import test from 'node:test'
import assert from 'node:assert/strict'

import { parseVerifierArgs } from '../../scripts/verify-shader-parity-attestations.mjs'
import {
    parseSurfaceCheckArgs,
    runSceneCompositionSurfaceCheck,
} from '../../shaders/scripts/check-scene-composition-surface.mjs'
import {
    applyLegacy1xReferenceStateSize,
    auditInheritedParticleStateSize,
} from '../../scripts/lib/legacy-statesize-ref.mjs'

test('verify-shader-parity-attestations.mjs rejects NUL bytes and flag-prefixed entries in --files', () => {
    assert.throws(() => parseVerifierArgs(['--files', 'scripts/a\0b.mjs']), /without NUL bytes|NUL/i)
    assert.throws(() => parseVerifierArgs(['--files', 'scripts/a.mjs,--bogus']), /flag prefix|must not start with/i)
})

test('check-scene-composition-surface.mjs rejects NUL bytes in feature, ports, and kits arguments', () => {
    assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog\0']), /without NUL bytes|NUL/i)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog', '--ports', 'maintained\0']), /without NUL bytes|NUL/i)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog', '--kits', 'universal\0']), /without NUL bytes|NUL/i)
    assert.throws(() => runSceneCompositionSurfaceCheck({ feature: 'fog\0' }), /without NUL bytes|NUL/i)
    assert.throws(() => runSceneCompositionSurfaceCheck({ feature: 'fog', ports: 'maintained\0' }), /without NUL bytes|NUL/i)
    assert.throws(() => runSceneCompositionSurfaceCheck({ feature: 'fog', kits: 'universal\0' }), /without NUL bytes|NUL/i)
})

test('legacy-statesize-ref.mjs rejects non-object audit options and invalid emitterLines entries', () => {
    const nullResult = auditInheritedParticleStateSize(null)
    assert.equal(nullResult.ok, false)
    assert.deepEqual(nullResult.problems, ['options must be a plain object'])

    const stringResult = auditInheritedParticleStateSize('bad')
    assert.equal(stringResult.ok, false)
    assert.deepEqual(stringResult.problems, ['options must be a plain object'])

    assert.throws(
        () => applyLegacy1xReferenceStateSize('search synth\nsolid().write(o0)\nrender(o0)', { emitterLines: [0] }),
        RangeError,
    )
    assert.throws(
        () => applyLegacy1xReferenceStateSize('search synth\nsolid().write(o0)\nrender(o0)', { emitterLines: ['1'] }),
        TypeError,
    )
})
