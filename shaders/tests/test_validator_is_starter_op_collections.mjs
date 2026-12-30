import assert from 'node:assert/strict'
import test from 'node:test'
import { isStarterOp, withStarterOps } from '../src/lang/validator.js'

function withPatchedProto(proto, key, value, run) {
    const prior = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, { ...prior, value })
    try {
        return run()
    } finally {
        Object.defineProperty(proto, key, prior)
    }
}

test('isStarterOp preserves exact match, bare fallback, namespace exclusion, and particles controls under Set.has and Set.values replacement', () => {
    const origHas = Set.prototype.has
    const names = ['scene', 'synth.scene', 'other.scene', 'particles', 'render.particles']
    const expected = [true, true, false, false, false]

    withStarterOps(new Set(['scene', 'synth.scene', 'particles', 'render.particles']), () => {
        assert.deepEqual(names.map(isStarterOp), expected)
        assert.equal(isStarterOp(null), false)
        assert.equal(isStarterOp(123), false)

        const underHas = withPatchedProto(Set.prototype, 'has', function (value) {
            if (value === 'scene' || value === 'synth.scene') return false
            return origHas.call(this, value)
        }, () => names.map(isStarterOp))
        assert.deepEqual(underHas, expected)

        const underValues = withPatchedProto(Set.prototype, 'values', function* () {}, () =>
            names.map(isStarterOp)
        )
        assert.deepEqual(underValues, expected)
    })

    // Bare-only starter applies to namespaced lookups when no namespaced variant is registered.
    withStarterOps(new Set(['bareOnly']), () => {
        const bareNames = ['bareOnly', 'synth.bareOnly', 'other.bareOnly', 'unknown', 'synth.unknown']
        const bareExpected = [true, true, true, false, false]
        assert.deepEqual(bareNames.map(isStarterOp), bareExpected)

        const underHas = withPatchedProto(Set.prototype, 'has', () => false, () =>
            bareNames.map(isStarterOp)
        )
        assert.deepEqual(underHas, bareExpected)

        const underValues = withPatchedProto(Set.prototype, 'values', function* () {}, () =>
            bareNames.map(isStarterOp)
        )
        assert.deepEqual(underValues, bareExpected)
    })
})
