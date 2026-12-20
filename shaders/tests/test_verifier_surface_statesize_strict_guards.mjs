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

test('check-scene-composition-surface.mjs guards out-of-bounds Array.prototype flag values and defaults omitted ports/kits scopes', () => {
    Object.defineProperty(Array.prototype, 1, { value: 'fog', configurable: true, writable: true })
    Object.defineProperty(Array.prototype, 3, { value: 'maintained', configurable: true, writable: true })
    try {
        assert.throws(() => parseSurfaceCheckArgs(['--feature']), /Unknown or incomplete argument: --feature/)
        assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog', '--ports']), /Unknown or incomplete argument: --ports/)
        assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog', '--kits']), /Unknown or incomplete argument: --kits/)
    } finally {
        delete Array.prototype[1]
        delete Array.prototype[3]
    }

    const prevPorts = Object.getOwnPropertyDescriptor(Object.prototype, 'ports')
    const prevKits = Object.getOwnPropertyDescriptor(Object.prototype, 'kits')
    Object.defineProperty(Object.prototype, 'ports', { value: 'forged-port', configurable: true, writable: true })
    Object.defineProperty(Object.prototype, 'kits', { value: 'forged-kit', configurable: true, writable: true })
    try {
        const defaults = runSceneCompositionSurfaceCheck({ feature: 'fog' })
        assert.deepEqual(defaults.errors, [])
        assert.equal(defaults.report.portsScope, 'maintained')
        assert.equal(defaults.report.kitsScope, 'universal')
        assert.ok(defaults.report.maintainedPorts.length > 1)
        assert.equal(defaults.report.maintainedPorts.includes(undefined), false)
        assert.ok(defaults.report.universalKits.length > 1)
        assert.equal(defaults.report.universalKits.includes(undefined), false)
    } finally {
        if (prevPorts) Object.defineProperty(Object.prototype, 'ports', prevPorts)
        else delete Object.prototype.ports
        if (prevKits) Object.defineProperty(Object.prototype, 'kits', prevKits)
        else delete Object.prototype.kits
    }

    const custom = runSceneCompositionSurfaceCheck({ feature: 'fog', ports: 'custom-port', kits: 'custom-kit' })
    assert.deepEqual(custom.errors, [])
    assert.equal(custom.report.portsScope, 'custom-port')
    assert.deepEqual(custom.report.maintainedPorts, ['custom-port'])
    assert.equal(custom.report.kitsScope, 'custom-kit')
    assert.deepEqual(custom.report.universalKits, ['custom-kit'])
})
