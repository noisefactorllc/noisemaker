import assert from 'node:assert/strict'
import test from 'node:test'
import globalEnums, {
    createIsolatedEnumStore,
    mergeIntoIsolatedEnumStore,
    withEnumsStore
} from '../src/lang/enums.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'

function withPatchedProto(proto, key, value, run) {
    const prior = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, { ...prior, value })
    try {
        return run()
    } finally {
        Object.defineProperty(proto, key, prior)
    }
}

test('createIsolatedEnumStore and mergeIntoIsolatedEnumStore handle cyclic enums under WeakMap and WeakSet prototype replacement', () => {
    const cyclicObj = { mode: { type: 'enum', values: ['a', 'b'] } }
    cyclicObj.self = cyclicObj

    const cyclicArr = [{ type: 'enum', values: ['x'] }]
    cyclicArr.push(cyclicArr)

    const base = { palette: { mode: { type: 'enum', values: ['base'] } }, cycle: cyclicObj, arr: cyclicArr }

    const wmPatches = [
        [WeakMap.prototype, 'has', () => false],
        [WeakMap.prototype, 'get', () => undefined],
        [WeakMap.prototype, 'set', function () { return this }]
    ]

    for (const [proto, key, replacement] of wmPatches) {
        const isolated = withPatchedProto(proto, key, replacement, () => createIsolatedEnumStore(base))
        assert.equal(isolated.mutable.cycle.self, isolated.mutable.cycle, `mutable cycle broken under WeakMap.${key}`)
        assert.equal(isolated.frozen.cycle.self, isolated.frozen.cycle, `frozen cycle broken under WeakMap.${key}`)
        assert.equal(isolated.mutable.arr[1], isolated.mutable.arr, `mutable array cycle broken under WeakMap.${key}`)
        assert.equal(Object.isFrozen(isolated.frozen.cycle), true)
        assert.notEqual(isolated.mutable.cycle, cyclicObj)
    }

    const wsPatches = [
        [WeakSet.prototype, 'has', () => false],
        [WeakSet.prototype, 'add', function () { return this }],
        [WeakSet.prototype, 'delete', () => { throw new Error('tampered WeakSet.prototype.delete') }]
    ]

    for (const [proto, key, replacement] of wsPatches) {
        const store = createIsolatedEnumStore({ group: cyclicObj })
        const overlay = { group: { extra: { type: 'enum', values: ['c'] } } }
        overlay.group.self = overlay.group
        const merged = withPatchedProto(proto, key, replacement, () => mergeIntoIsolatedEnumStore(store, overlay))
        assert.ok(merged, `expected merged frozen enums under WeakSet.${key}`)
        assert.deepEqual(merged.group.mode, { type: 'enum', values: ['a', 'b'] })
        assert.deepEqual(merged.group.extra, { type: 'enum', values: ['c'] })
        assert.equal(merged.group.self, merged.group)
    }

    // Tampered WeakMap.has / WeakSet.has returning true must not drop distinct noncyclic enum branches.
    const noncyclic = {
        a: { choice: { type: 'enum', values: ['one'] } },
        b: { choice: { type: 'enum', values: ['two'] } }
    }
    const storeUnderTrue = withPatchedProto(WeakMap.prototype, 'has', () => true, () =>
        createIsolatedEnumStore(noncyclic)
    )
    assert.deepEqual(storeUnderTrue.frozen.a.choice.values, ['one'])
    assert.deepEqual(storeUnderTrue.frozen.b.choice.values, ['two'])

    const mergedUnderTrue = withPatchedProto(WeakSet.prototype, 'has', () => true, () =>
        mergeIntoIsolatedEnumStore(storeUnderTrue, { c: { choice: { type: 'enum', values: ['three'] } } })
    )
    assert.deepEqual(mergedUnderTrue.c.choice.values, ['three'])
})

test('CanvasRenderer composition enum layering survives WeakMap.has and WeakSet.has replacement and restores global enums', () => {
    const canvas = new CanvasRenderer()
    const baseStore = createIsolatedEnumStore({
        globalNs: { kind: { type: 'enum', values: ['base'] } }
    })

    withEnumsStore(baseStore, () => {
        const scope = canvas._createCompositionStore()
        const scopedCyclic = { style: { type: 'enum', values: ['scoped'] } }
        scopedCyclic.self = scopedCyclic
        mergeIntoIsolatedEnumStore(scope.enumStore, { scopedNs: scopedCyclic })

        for (const [proto, key] of [
            [WeakMap.prototype, 'has'],
            [WeakSet.prototype, 'has']
        ]) {
            scope._cachedEnumBase = null
            scope._cachedEnumStore = null
            const observed = withPatchedProto(proto, key, () => false, () =>
                canvas._withCompositionScope(scope, () => ({
                    hasGlobal: Object.hasOwn(globalEnums, 'globalNs'),
                    scopedValues: globalEnums.scopedNs?.style?.values,
                    isCyclic: globalEnums.scopedNs?.self === globalEnums.scopedNs
                }))
            )
            assert.deepEqual(observed, {
                hasGlobal: true,
                scopedValues: ['scoped'],
                isCyclic: true
            }, `composition enum scope failed under ${proto.constructor.name}.${key}`)

            // Global enum store is isolated and restored after normal return.
            assert.equal(Object.hasOwn(globalEnums, 'globalNs'), true)
            assert.equal(Object.hasOwn(globalEnums, 'scopedNs'), false)
        }

        // Global enum store is restored even if the scoped callback throws.
        scope._cachedEnumBase = null
        scope._cachedEnumStore = null
        assert.throws(() => withPatchedProto(WeakMap.prototype, 'has', () => false, () =>
            canvas._withCompositionScope(scope, () => {
                assert.equal(Object.hasOwn(globalEnums, 'scopedNs'), true)
                throw new Error('enum-scope-boom')
            })
        ), /enum-scope-boom/)
        assert.equal(Object.hasOwn(globalEnums, 'globalNs'), true)
        assert.equal(Object.hasOwn(globalEnums, 'scopedNs'), false)
    })
})
