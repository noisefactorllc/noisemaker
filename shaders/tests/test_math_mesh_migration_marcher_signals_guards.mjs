import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import {
    drawKeyEffectName,
    drawKeyParamName,
    drawKeySplitParamName,
    isMergeOrRenameOrigin,
    isValidSplitOrigin,
    revisionOf,
} from '../src/lang/migration-entries.js'
import { marcherBodyGLSL, marcherBodyWGSL } from '../src/rendering/marcher-fragments.js'
import {
    binderSignal,
    bindSignal,
    evaluateSignal,
    hasBinderSignal,
    hasTimeSignal,
} from '../src/scene/signals.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('scene/math.js keeps perspectiveMatrix JSDoc attached directly above the exported function', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'shaders/src/scene/math.js'), 'utf8')
    assert.match(
        source,
        /@returns \{Float32Array\} out\n \*\/\nexport function perspectiveMatrix\(/
    )
})

test('MeshRenderer._geometryKey rejects Array meshParams while accepting class-instance loaded meshes', () => {
    const renderer = new MeshRenderer(null)

    const arrayPrimitiveParams = Object.assign([], { segments: 8 })
    const keyEmpty = renderer._geometryKey('sphere', null)
    const keyArray = renderer._geometryKey('sphere', arrayPrimitiveParams)
    assert.equal(keyArray.key, keyEmpty.key)

    const arrayLoaded = Object.assign([], {
        meshId: 'mesh-1',
        generation: 1,
        vertexCount: 12,
        toPackedTextures() { return {} },
    })
    assert.throws(
        () => renderer._geometryKey('loaded', arrayLoaded),
        /Loaded mesh requires a resolved generation/
    )

    class ClassLoadedMesh {
        constructor() {
            this.meshId = 'mesh-class'
            this.generation = 2
            this.vertexCount = 36
        }
        toPackedTextures() {
            return {}
        }
    }
    const classResolved = renderer._geometryKey('loaded', new ClassLoadedMesh())
    assert.equal(classResolved.key, 'loaded\x00mesh-class\x002')
})

test('migration-entries helpers ignore sparse holes under Array.prototype pollution, Array entries, and inherited entry fields', () => {
    const sparse = new Array(1)
    withArrayPrototypePollution({
        0: { revision: 99, kind: 'renameEffect', from: 'old.a', to: 'new.a' },
    }, () => {
        assert.equal(revisionOf(sparse), 0)
        assert.equal(drawKeyEffectName('new.a', sparse), 'new.a')
        assert.equal(isMergeOrRenameOrigin('old.a', 'new.a', sparse), false)
    })

    const arrayEntry = Object.assign([], {
        revision: 42,
        kind: 'renameEffect',
        from: 'old.b',
        to: 'new.b',
    })
    assert.equal(revisionOf([arrayEntry]), 0)
    assert.equal(drawKeyEffectName('new.b', [arrayEntry]), 'new.b')

    const inheritedRename = Object.create({
        revision: 7,
        kind: 'renameParam',
        op: 'fx.demo',
        from: 'oldParam',
        to: 'newParam',
    })
    assert.equal(revisionOf([inheritedRename]), 0)
    assert.equal(drawKeyParamName('fx.demo', 'newParam', [inheritedRename]), 'newParam')

    const inheritedSplit = Object.create({
        revision: 8,
        kind: 'splitParam',
        fromOp: 'fx.src',
        fromParam: 'oldP',
        toOp: 'fx.dst',
        toParam: 'newP',
    })
    assert.equal(isValidSplitOrigin('fx.src', 'fx.dst', [inheritedSplit]), false)
    assert.equal(drawKeySplitParamName('fx.src', 'fx.dst', 'newP', [inheritedSplit]), 'newP')
})

test('marcher fragment selection keeps the original key count across getter changes', () => {
    for (const body of [marcherBodyGLSL, marcherBodyWGSL]) {
        const shorter = ['atlasIndex', 'sampleVoxel']
        Object.defineProperty(shorter, 0, { get() { shorter.length = 1; return 'atlasIndex' } })
        assert.throws(() => body(shorter), /Unknown marcher fragment: undefined/)
        const longer = ['atlasIndex']
        Object.defineProperty(longer, 0, { get() { longer.push('sampleVoxel'); return 'atlasIndex' } })
        assert.equal(body(longer), body(['atlasIndex']))
    }
})

test('marcher fragment diagnostics survive throwing type tags', () => {
    const bad = Object.create(null, { [Symbol.toStringTag]: { get() { throw new Error('tag read') } } })
    for (const body of [marcherBodyGLSL, marcherBodyWGSL]) {
        assert.throws(() => body([bad]), /Unknown marcher fragment/)
    }
})

test('marcherBodyGLSL and marcherBodyWGSL reject sparse key holes including under Array.prototype pollution', () => {
    const sparseKeys = new Array(2)
    sparseKeys[0] = 'atlasIndex'
    assert.throws(
        () => marcherBodyGLSL(sparseKeys),
        /Unknown marcher fragment: undefined/
    )
    assert.throws(
        () => marcherBodyWGSL(sparseKeys),
        /Unknown marcher fragment: undefined/
    )

    withArrayPrototypePollution({ 1: 'sampleVoxel' }, () => {
        assert.throws(
            () => marcherBodyGLSL(sparseKeys),
            /Unknown marcher fragment: undefined/
        )
        assert.throws(
            () => marcherBodyWGSL(sparseKeys),
            /Unknown marcher fragment: undefined/
        )
    })
})

test('scene signals reject cycles without poisoning the shared expression cache', () => {
    const loop = { type: 'SceneSignal', op: 'negate', args: [], loc: { line: 8, col: 2 } }
    loop.args.push(loop)
    const cache = new Map()
    const cycle = err => err.code === 'ERR_SCENE_SIGNAL_RANGE' && /cycle.*line 8 col 2/.test(err.message)
    assert.throws(() => hasTimeSignal(loop), cycle)
    assert.throws(() => hasBinderSignal(loop), cycle)
    assert.throws(() => bindSignal(loop, {}, cache), cycle)
    assert.throws(() => evaluateSignal(loop, 0, cache), cycle)
    assert.equal(cache.has(loop), false)
    loop.args[0] = 4
    const sum = { type: 'SceneSignal', op: '+', args: [loop, loop] }
    assert.equal(hasTimeSignal(sum), false)
    assert.equal(evaluateSignal(sum, 0, cache), -8)
})

test('scene signals reject non-finite time and binder leaves before caching', () => {
    const cache = new Map()
    const time = { type: 'SceneSignal', op: 'time', args: [] }
    const item = binderSignal('item', 'index')
    for (const value of [NaN, Infinity, -Infinity]) {
        assert.throws(() => evaluateSignal(time, value, cache), /non-finite/)
        assert.throws(() => bindSignal(item, { item: { index: value } }, cache), /non-finite/)
        assert.throws(() => evaluateSignal(item, 0, cache, { item: { index: value } }), /non-finite/)
    }
    assert.equal(cache.size, 0)
    assert.equal(evaluateSignal(time, 0, cache), 0)
    assert.equal(bindSignal(item, { item: { index: 0 } }, cache), 0)
})

test('scene/signals ignores Array.prototype entries on sparse arrays in hasBinderSignal, hasTimeSignal, bindSignal, and evaluateSignal', () => {
    const binder = binderSignal('i', 't', { line: 1, col: 1 })
    const timeSig = Object.freeze({ type: 'SceneSignal', op: 'time', args: Object.freeze([]) })
    const sparseArr = new Array(1)

    withArrayPrototypePollution({ 0: binder }, () => {
        assert.equal(hasBinderSignal(sparseArr), false)
    })
    withArrayPrototypePollution({ 0: timeSig }, () => {
        assert.equal(hasTimeSignal(sparseArr), false)
    })

    const sparseNested = new Array(1)
    const sigWithSparseArg = Object.freeze({
        type: 'SceneSignal',
        op: 'component',
        args: Object.freeze([sparseNested, 0]),
    })
    withArrayPrototypePollution({ 0: 123 }, () => {
        assert.throws(
            () => bindSignal(sigWithSparseArg, {}),
            (err) => err instanceof RangeError && /non-finite result/.test(err.message)
        )
        assert.throws(
            () => evaluateSignal(sigWithSparseArg, 0),
            (err) => err instanceof RangeError && /non-finite result/.test(err.message)
        )
    })
})
