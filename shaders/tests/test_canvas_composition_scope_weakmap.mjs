import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer } from '../src/renderer/canvas.js'

const WEAK_MAP_GET = WeakMap.prototype.get

function withPatchedWeakMapGet(targetWeakMap, run) {
    const prior = Object.getOwnPropertyDescriptor(WeakMap.prototype, 'get')
    Object.defineProperty(WeakMap.prototype, 'get', {
        ...prior,
        value(key) {
            if (this === targetWeakMap) return undefined
            return WEAK_MAP_GET.call(this, key)
        }
    })
    try {
        return run()
    } finally {
        Object.defineProperty(WeakMap.prototype, 'get', prior)
    }
}

test('composition scope lookup and release preserve live handle resolution and refCount under WeakMap.prototype.get replacement', () => {
    const canvas = new CanvasRenderer()
    const handleA = { id: 'scope-a' }
    const storeA = canvas._createCompositionStore()
    const handleB = { id: 'scope-b' }
    const storeB = canvas._createCompositionStore()
    const disposedHandle = { id: 'scope-disposed' }
    const disposedStore = canvas._createCompositionStore()
    disposedStore.disposed = true
    const unknownHandle = { id: 'scope-unknown' }

    canvas._compositionScopes.set(handleA, storeA)
    canvas._compositionScopes.set(handleB, storeB)
    canvas._compositionScopes.set(disposedHandle, disposedStore)

    canvas._commitCurrentScope(handleA, storeA)
    assert.equal(canvas._currentScope, handleA)
    assert.equal(storeA.refCount, 1)

    withPatchedWeakMapGet(canvas._compositionScopes, () => {
        // Live handle resolves cleanly.
        assert.equal(canvas._resolveCompositionScope(handleA), storeA)

        // Unknown and disposed handles retain their exact error codes.
        assert.throws(
            () => canvas._resolveCompositionScope(unknownHandle),
            err => err instanceof Error && err.code === 'unknown-scope'
        )
        assert.throws(
            () => canvas._resolveCompositionScope(disposedHandle),
            err => err instanceof Error && err.code === 'scope-disposed'
        )

        // Switching from handleA to handleB releases storeA and acquires storeB.
        canvas._commitCurrentScope(handleB, storeB)
        assert.equal(canvas._currentScope, handleB)
        assert.equal(storeA.refCount, 0)
        assert.equal(storeB.refCount, 1)

        // Re-committing the same active store is a no-op on refCount.
        canvas._commitCurrentScope(handleB, storeB)
        assert.equal(storeB.refCount, 1)

        // Switching to null clears _currentScope and releases storeB so it can be disposed.
        canvas._commitCurrentScope(null, null)
        assert.equal(canvas._currentScope, null)
        assert.equal(storeB.refCount, 0)
    })
})

function minimalWorkspace(id) {
    return {
        format: 'noisefactor-workspace',
        version: 2,
        id,
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [],
        assets: {},
        composition: { dsl: 'search synth\nread(o1).write(o0)\nrender(o0)', effectIds: [] }
    }
}

test('composition scope handle release allows disposal after switching away under WeakMap.prototype.get/delete replacement', async () => {
    const canvas = new CanvasRenderer()
    const origSet = WeakMap.prototype.set
    const origDelete = WeakMap.prototype.delete
    const scope = await canvas.registerComposition(minimalWorkspace('test-scope'), { engineVersion: '2.0.0' })
    assert.equal(scope.id, 'test-scope')

    const store = WEAK_MAP_GET.call(canvas._compositionScopes, scope)
    assert.ok(store)
    canvas._commitCurrentScope(scope, store)
    assert.equal(store.refCount, 1)

    withPatchedWeakMapGet(canvas._compositionScopes, () => {
        // Cannot dispose while active.
        assert.throws(() => scope.dispose(), err => err instanceof Error && err.code === 'scope-in-use')

        // Switching to null decrements refCount to 0 so disposal succeeds.
        canvas._commitCurrentScope(null, null)
        assert.equal(store.refCount, 0)

        WeakMap.prototype.delete = function () { return false }
        try {
            scope.dispose()
        } finally {
            WeakMap.prototype.delete = origDelete
        }
        assert.equal(store.disposed, true)
        assert.equal(WEAK_MAP_GET.call(canvas._compositionScopes, scope), undefined)
        assert.throws(
            () => canvas._resolveCompositionScope(scope),
            err => err instanceof Error && err.code === 'unknown-scope'
        )
    })

    // Fresh scope registration also works under WeakMap.prototype.set tampering.
    WeakMap.prototype.set = function () { return this }
    let second
    try {
        second = await canvas.registerComposition(minimalWorkspace('test-scope-2'), { engineVersion: '2.0.0' })
    } finally {
        WeakMap.prototype.set = origSet
    }
    assert.ok(canvas._resolveCompositionScope(second))
    second.dispose()
})
