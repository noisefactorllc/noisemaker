import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import {
    drawKeyEffectName,
    drawKeyParamName,
    drawKeySplitParamName,
    isMergeOrRenameOrigin,
    isValidDrawOrigin,
    isValidSplitOrigin,
    revisionOf,
} from '../src/lang/migration-entries.js'
import {
    writeBoundVectorComponents,
    writeUniformAliases,
} from '../src/runtime/uniform-aliases.js'

test('migration revisions ignore foreign typed arrays before reading their fields', () => {
    const view = runInNewContext('new Uint8Array(1)')
    Object.defineProperty(view, 'revision', { get() { assert.fail('read view revision') } })
    assert.equal(revisionOf([view, { revision: 4 }]), 4)
})

test('migration graph ignores foreign views as rename and split entries', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(4))')
    Object.defineProperty(view, 'kind', { get() { assert.fail('read view kind') } })
    const entries = [view, { kind: 'renameEffect', from: 'a', to: 'b' }]
    assert.equal(drawKeyEffectName('b', entries), 'a')
    assert.equal(isValidSplitOrigin('a', 'b', entries), false)
    assert.equal(drawKeySplitParamName('a', 'b', 'p', entries), 'p')
})

test('migration snapshots, rename chains and graph queues own their array slots', () => {
    const entries = [
        { kind: 'renameEffect', from: 'a', to: 'b' },
        { kind: 'mergeEffect', from: 'b', to: 'c' },
        { kind: 'splitParam', fromOp: 'c', toOp: 'd', fromParam: 'p', toParam: 'q' },
    ]
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, '1')
    let first, reachable, param
    try {
        Object.defineProperty(Array.prototype, '1', { configurable: true, get() { throw new Error('read inherited slot') } })
        first = drawKeyEffectName('c', entries)
        reachable = isMergeOrRenameOrigin('a', 'c', entries)
        param = drawKeySplitParamName('a', 'd', 'q', entries)
    } finally {
        if (previous) Object.defineProperty(Array.prototype, '1', previous)
        else delete Array.prototype[1]
    }
    assert.equal(first, 'a')
    assert.equal(reachable, true)
    assert.equal(param, 'p')
})

function countedRecord(obj) {
    const counts = Object.create(null)
    const out = {}
    for (const [key, value] of Object.entries(obj)) {
        counts[key] = 0
        Object.defineProperty(out, key, {
            enumerable: true,
            configurable: true,
            get() {
                counts[key] += 1
                return counts[key] === 1 ? value : '__MUTATED__'
            },
        })
    }
    return { record: out, counts }
}

test('migration-entries reads each entry field at most once across multi-step traversals', () => {
    const makeSuite = () => {
        const items = [
            countedRecord({ revision: 12, kind: 'renameEffect', from: 'synth.a', to: 'synth.b' }),
            countedRecord({ revision: 12, kind: 'renameEffect', from: 'synth.b', to: 'synth.c' }),
            countedRecord({ revision: 12, kind: 'renameParam', op: 'synth.b', from: 'oldP', to: 'midP' }),
            countedRecord({ revision: 12, kind: 'renameParam', op: 'synth.c', from: 'midP', to: 'newP' }),
            countedRecord({ revision: 12, kind: 'splitParam', fromOp: 'synth.a', toOp: 'synth.d', fromParam: 'oldP', toParam: 'splitP' }),
            countedRecord({ revision: 12, kind: 'rule', name: 'collectionInputs' }),
        ]
        return {
            entries: items.map(x => x.record),
            assertAtMostOnce() {
                for (const { counts } of items) {
                    for (const [k, n] of Object.entries(counts)) {
                        assert.ok(n <= 1, `field "${k}" was read ${n} times`)
                    }
                }
            },
        }
    }

    {
        const s = makeSuite()
        assert.equal(drawKeyEffectName('synth.c', s.entries), 'synth.a')
        s.assertAtMostOnce()
    }
    {
        const s = makeSuite()
        assert.equal(drawKeyParamName('synth.c', 'newP', s.entries), 'oldP')
        s.assertAtMostOnce()
    }
    {
        const s = makeSuite()
        assert.equal(isMergeOrRenameOrigin('synth.a', 'synth.c', s.entries), true)
        s.assertAtMostOnce()
    }
    {
        const s = makeSuite()
        assert.equal(isValidSplitOrigin('synth.a', 'synth.d', s.entries), true)
        s.assertAtMostOnce()
    }
    {
        const s = makeSuite()
        assert.equal(isValidDrawOrigin('synth.a', 'synth.d', s.entries), true)
        s.assertAtMostOnce()
    }
    {
        const s = makeSuite()
        assert.equal(drawKeySplitParamName('synth.a', 'synth.d', 'splitP', s.entries), 'oldP')
        s.assertAtMostOnce()
    }
})

test('migration-entries guards Proxy lengths, empty split ops, and avoids unrelated entry getters', () => {
    for (const badLen of [NaN, -1, 1.5, Infinity]) {
        const proxyEntries = new Proxy([], {
            get(target, prop, receiver) {
                if (prop === 'length') return badLen
                return Reflect.get(target, prop, receiver)
            },
        })
        assert.equal(revisionOf(proxyEntries), 0)
        assert.equal(drawKeyEffectName('synth.x', proxyEntries), 'synth.x')
        assert.equal(isValidDrawOrigin('synth.a', 'synth.b', proxyEntries), false)
    }

    // Empty or non-string split op names must never match splitParam entries.
    assert.equal(
        drawKeySplitParamName('', '', 'p', [{ kind: 'splitParam', fromOp: '', toOp: '', toParam: 'p', fromParam: 'old' }]),
        'p'
    )
    assert.equal(
        drawKeySplitParamName(undefined, undefined, 'p', [{ kind: 'splitParam', toParam: 'p', fromParam: 'old' }]),
        'p'
    )

    // revisionOf does not touch kind; drawKeyEffectName does not touch revision.
    assert.equal(revisionOf([{ revision: 5, get kind() { throw new Error('unused kind') } }]), 5)
    assert.equal(
        drawKeyEffectName('synth.b', [{ kind: 'renameEffect', from: 'synth.a', to: 'synth.b', get revision() { throw new Error('unused rev') } }]),
        'synth.a'
    )
})

test('writeUniformAliases snapshots array values once across multiple aliases and guards Proxy lengths', () => {
    let elemReads = 0
    let lenReads = 0
    const raw = [1, 2]
    Object.defineProperty(raw, 0, {
        enumerable: true,
        configurable: true,
        get() {
            elemReads += 1
            raw.push(99)
            return elemReads === 1 ? 1 : 999
        },
    })
    const value = new Proxy(raw, {
        get(target, prop, receiver) {
            if (prop === 'length') {
                lenReads += 1
                return lenReads === 1 ? 2 : 999
            }
            return Reflect.get(target, prop, receiver)
        },
    })
    const pass = { uniforms: {}, uniformAliases: { a: 'p', b: 'p' } }
    assert.equal(writeUniformAliases(pass, 'p', 'p', value), true)
    assert.equal(elemReads, 1)
    assert.equal(lenReads, 1)
    assert.deepEqual(pass.uniforms.a, [1, 2])
    assert.deepEqual(pass.uniforms.b, [1, 2])
    assert.notEqual(pass.uniforms.a, pass.uniforms.b)

    // Skipped or non-matching aliases do not evaluate array value getters.
    let skippedReads = 0
    const lazyVal = Object.defineProperty([1], 0, {
        enumerable: true,
        configurable: true,
        get() {
            skippedReads += 1
            return 1
        },
    })
    assert.equal(writeUniformAliases({ uniforms: {}, uniformAliases: { a: 'other' } }, 'p', 'p', lazyVal), false)
    assert.equal(writeUniformAliases({ uniforms: { a: 0 }, uniformAliases: { a: 'p' } }, 'p', 'p', lazyVal, { shouldSkip: () => true }), false)
    assert.equal(skippedReads, 0)

    for (const badLen of [NaN, -1, Infinity]) {
        const badArr = new Proxy([], {
            get(target, prop, receiver) {
                if (prop === 'length') return badLen
                return Reflect.get(target, prop, receiver)
            },
        })
        const p2 = { uniforms: {}, uniformAliases: { a: 'p' } }
        assert.equal(writeUniformAliases(p2, 'p', 'p', badArr), false)
        assert.equal(Object.hasOwn(p2.uniforms, 'a'), false)
    }
})

test('writeBoundVectorComponents snapshots current and value lengths/slots once and avoids inherited setters', () => {
    // 1. current[i] read once even when next array is materialized; growing current does not extend loop.
    let c0Reads = 0
    let c1Reads = 0
    const current = [0, 0]
    Object.defineProperty(current, 0, {
        enumerable: true,
        configurable: true,
        get() {
            c0Reads += 1
            current.push(0)
            return c0Reads === 1 ? 0 : 'bound'
        },
    })
    Object.defineProperty(current, 1, {
        enumerable: true,
        configurable: true,
        get() {
            c1Reads += 1
            return c1Reads === 1 ? 0 : 'bound'
        },
    })
    const pass = { uniforms: { light: current }, uniformAliases: {} }
    writeBoundVectorComponents(pass, 'tint', 'light', [0.5, 0.75])
    assert.equal(c0Reads, 1)
    assert.equal(c1Reads, 1)
    assert.deepEqual(pass.uniforms.light, [0.5, 0.75])

    // 2. value.length read once across direct uniform and sibling aliases.
    let vLenReads = 0
    const edit = new Proxy([0.25, 0.5], {
        get(target, prop, receiver) {
            if (prop === 'length') {
                vLenReads += 1
                return vLenReads === 1 ? 2 : 99
            }
            return Reflect.get(target, prop, receiver)
        },
    })
    const pass2 = {
        uniforms: { light: [0, 'bound'], rim: [0, 'bound'] },
        uniformAliases: { rim: 'tint' },
    }
    writeBoundVectorComponents(pass2, 'tint', 'light', edit)
    assert.equal(vLenReads, 1)
    assert.deepEqual(pass2.uniforms.light, [0.25, 'bound'])
    assert.deepEqual(pass2.uniforms.rim, [0.25, 'bound'])

    // 3. Deleting uniforms[name] inside a value getter must not invoke an inherited prototype setter.
    let protoSetterHits = 0
    const uniforms = Object.create({
        set light(_) {
            protoSetterHits += 1
        },
    })
    Object.defineProperty(uniforms, 'light', {
        value: [0, 'bound'],
        writable: true,
        enumerable: true,
        configurable: true,
    })
    const deletingEdit = Object.defineProperties([], {
        length: { value: 2 },
        0: {
            enumerable: true,
            configurable: true,
            get() {
                delete uniforms.light
                return 0.5
            },
        },
        1: {
            enumerable: true,
            configurable: true,
            get() {
                assert.fail('bound slot must not be read')
            },
        },
    })
    writeBoundVectorComponents({ uniforms, uniformAliases: {} }, 'tint', 'light', deletingEdit)
    assert.equal(protoSetterHits, 0)
    assert.equal(Object.hasOwn(uniforms, 'light'), true)
    assert.deepEqual(uniforms.light, [0.5, 'bound'])

    // 4. Sparse hole in current stays dense own undefined and does not read value at that slot.
    const sparseCurrent = new Array(3)
    sparseCurrent[0] = 0
    sparseCurrent[2] = 'bound'
    const sparseEdit = Object.defineProperties([0.5, 1, 2], {
        1: { enumerable: true, configurable: true, get() { assert.fail('hole slot must not be read') } },
        2: { enumerable: true, configurable: true, get() { assert.fail('bound slot must not be read') } },
    })
    const pass3 = { uniforms: { light: sparseCurrent }, uniformAliases: {} }
    writeBoundVectorComponents(pass3, 'tint', 'light', sparseEdit)
    assert.equal(Object.hasOwn(pass3.uniforms.light, 1), true)
    assert.deepEqual(pass3.uniforms.light, [0.5, undefined, 'bound'])
})
