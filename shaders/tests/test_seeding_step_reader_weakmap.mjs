import assert from 'node:assert/strict'
import test from 'node:test'
import { compiledRecompileKey, pinParameter, unpinParameter } from '../src/lang/seeding.js'

function withPatchedProto(proto, key, value, run) {
    const prior = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, { ...prior, value })
    try {
        return run()
    } finally {
        Object.defineProperty(proto, key, prior)
    }
}

test('compiledRecompileKey preserves single-read semantics for scene step args and automations under WeakMap.get/set replacement', () => {
    const makeCompiled = () => {
        const counts = { ast: 0, id: 0, oscType: 0 }
        const osc = {}
        Object.defineProperty(osc, 'type', {
            enumerable: true,
            get() {
                counts.oscType += 1
                return counts.oscType === 1 ? 'Oscillator' : 'Mutated'
            }
        })
        osc.oscType = 0
        osc.min = 0
        osc.max = 1

        const args = {}
        Object.defineProperty(args, '_ast', {
            enumerable: true,
            get() {
                counts.ast += 1
                return counts.ast === 1 ? { type: 'Scene', name: 'first' } : { type: 'Scene', name: 'stale' }
            }
        })
        Object.defineProperty(args, '_id', {
            enumerable: true,
            get() {
                counts.id += 1
                return counts.id === 1 ? 'scene0' : 'scene1'
            }
        })
        args.drive = osc

        return {
            counts,
            compiled: {
                plans: [{
                    chain: [{ op: '_scene.scene', args }]
                }]
            }
        }
    }

    const baseline = makeCompiled()
    const cleanKey = compiledRecompileKey(baseline.compiled)
    assert.deepEqual(baseline.counts, { ast: 1, id: 1, oscType: 1 })
    assert.ok(cleanKey.includes('"name":"first"'))
    assert.ok(cleanKey.includes('"id":"scene0"'))

    for (const [key, replacement] of [
        ['get', () => undefined],
        ['set', function () { return this }]
    ]) {
        const run = makeCompiled()
        const keyUnderPatch = withPatchedProto(WeakMap.prototype, key, replacement, () =>
            compiledRecompileKey(run.compiled)
        )
        assert.deepEqual(run.counts, { ast: 1, id: 1, oscType: 1 }, `re-read occurred under WeakMap.prototype.${key}`)
        assert.equal(keyUnderPatch, cleanKey, `recompile key drifted under WeakMap.prototype.${key}`)
    }

    // Subsequent separate operations must read fresh values after edits.
    let dynamicId = 'v1'
    const editableArgs = {}
    Object.defineProperty(editableArgs, '_id', {
        enumerable: true,
        get() { return dynamicId }
    })
    const editable = { plans: [{ chain: [{ op: '_scene.scene', args: editableArgs }] }] }
    const firstKey = compiledRecompileKey(editable)
    dynamicId = 'v2'
    const secondKey = withPatchedProto(WeakMap.prototype, 'get', () => undefined, () =>
        compiledRecompileKey(editable)
    )
    assert.ok(firstKey.includes('"id":"v1"'))
    assert.ok(secondKey.includes('"id":"v2"'))
})

test('pinParameter and unpinParameter preserve single-read caching per operation under WeakMap.get/set replacement and see fresh subsequent edits', () => {
    const makePinTarget = () => {
        let kwargsReads = 0
        const callNode = { type: 'Random', fn: 'rand', args: [], _draw: 123456 }
        Object.defineProperty(callNode, 'kwargs', {
            enumerable: true,
            configurable: true,
            get() {
                kwargsReads += 1
                return kwargsReads === 1 ? { min: { type: 'Number', value: 0 } } : { min: { type: 'Number', value: 99 } }
            },
            set(next) {
                Object.defineProperty(callNode, 'kwargs', {
                    value: next,
                    enumerable: true,
                    writable: true,
                    configurable: true
                })
            }
        })
        const step = {
            op: 'noise',
            randomSources: { amount: callNode },
            argSources: { amount: callNode }
        }
        return {
            getReads: () => kwargsReads,
            callNode,
            compiled: { plans: [{ chain: [step] }] }
        }
    }

    const base = makePinTarget()
    assert.equal(pinParameter(base.compiled, 0, 'amount'), true)
    assert.equal(base.getReads(), 1)
    assert.equal(base.callNode.kwargs.min.value, 0)
    assert.equal(typeof base.callNode.kwargs.seed.value, 'number')

    for (const [key, replacement] of [
        ['get', () => undefined],
        ['set', function () { return this }]
    ]) {
        const target = makePinTarget()
        const pinned = withPatchedProto(WeakMap.prototype, key, replacement, () =>
            pinParameter(target.compiled, 0, 'amount')
        )
        assert.equal(pinned, true)
        assert.equal(target.getReads(), 1, `pinParameter re-read kwargs under WeakMap.prototype.${key}`)
        assert.equal(target.callNode.kwargs.min.value, 0, `pinParameter copied stale kwargs under WeakMap.prototype.${key}`)
        assert.equal(target.callNode.kwargs.seed.value, base.callNode.kwargs.seed.value)

        // Subsequent unpinParameter operation sees the freshly written seed and removes it cleanly.
        const unpinned = withPatchedProto(WeakMap.prototype, key, replacement, () =>
            unpinParameter(target.compiled, 0, 'amount')
        )
        assert.equal(unpinned, true)
        assert.equal(Object.hasOwn(target.callNode.kwargs, 'seed'), false)
        assert.equal(target.callNode.kwargs.min.value, 0)
    }
})
