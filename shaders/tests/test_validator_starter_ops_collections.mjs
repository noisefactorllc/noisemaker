import assert from 'node:assert/strict'
import test from 'node:test'
import { getStarterOps, registerStarterOps, withStarterOps } from '../src/lang/validator.js'

function withPatchedProto(proto, key, value, run) {
    const prior = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, { ...prior, value })
    try {
        return run()
    } finally {
        Object.defineProperty(proto, key, prior)
    }
}

test('withStarterOps accepts genuine Sets and rejects non-Sets under late Set.prototype.has replacement', () => {
    const outer = new Set(['outerStarter'])
    withStarterOps(outer, () => {
        const scoped = new Set(['scene'])
        const inside = withPatchedProto(Set.prototype, 'has', () => {
            throw new Error('tampered Set.prototype.has')
        }, () => withStarterOps(scoped, () => getStarterOps()))

        assert.equal(inside.has('scene'), true)
        assert.equal(inside.has('outerStarter'), false)
        assert.equal(getStarterOps().has('outerStarter'), true)
        assert.equal(getStarterOps().has('scene'), false)

        // Non-Sets must still be rejected even when late Set.prototype.has returns without throwing.
        withPatchedProto(Set.prototype, 'has', () => false, () => {
            for (const invalid of [{}, null, undefined, [], new Map(), { has: () => true }]) {
                assert.throws(
                    () => withStarterOps(invalid, () => 'should-not-run'),
                    { name: 'TypeError', message: 'Starter ops must be a Set' }
                )
            }
        })

        // Outer starter ops remain intact after throw inside scoped callback.
        let sawEphemeral = null
        assert.throws(() => withPatchedProto(Set.prototype, 'has', () => {
            throw new Error('tampered Set.prototype.has')
        }, () => withStarterOps(new Set(['ephemeral']), () => {
            sawEphemeral = getStarterOps()
            throw new Error('scope-boom')
        })), /scope-boom/)

        assert.equal(sawEphemeral.has('ephemeral'), true)
        assert.equal(getStarterOps().has('outerStarter'), true)
        assert.equal(getStarterOps().has('ephemeral'), false)
    })
})

test('registerStarterOps retains scoped registrations under late Set.prototype.add replacement and isolates outer scope', () => {
    const outer = new Set(['outerStarter'])
    withStarterOps(outer, () => {
        const scoped = new Set()
        withStarterOps(scoped, () => {
            withPatchedProto(Set.prototype, 'add', function () { return this }, () => {
                const names = ['scene', '', null, 42, 'skipped', 'demo.spark']
                delete names[4]
                registerStarterOps(names)
            })
            const active = getStarterOps()
            assert.equal(active.has('scene'), true)
            assert.equal(active.has('demo.spark'), true)
            assert.equal(active.size, 2)
        })

        // Isolation on normal return.
        assert.equal(getStarterOps().has('outerStarter'), true)
        assert.equal(getStarterOps().has('scene'), false)
        assert.equal(getStarterOps().has('demo.spark'), false)

        // Isolation on throw after registering inside a nested scope.
        assert.throws(() => withStarterOps(new Set(), () => {
            withPatchedProto(Set.prototype, 'add', function () { return this }, () => {
                registerStarterOps(['thrownStarter'])
            })
            assert.equal(getStarterOps().has('thrownStarter'), true)
            throw new Error('register-boom')
        }), /register-boom/)

        assert.equal(getStarterOps().has('outerStarter'), true)
        assert.equal(getStarterOps().has('thrownStarter'), false)
    })
})
