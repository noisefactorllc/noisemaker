import assert from 'node:assert/strict'
import test from 'node:test'

import { argValueKey } from '../src/lang/argValues.js'
import { resolveDescriptorEnum } from '../src/lang/descriptorEnums.js'
import { diagnosticLocation, rememberSourceLocation } from '../src/lang/diagnostics.js'
import { compiledRecompileKey, unpinParameter } from '../src/lang/seeding.js'
import { analyzeSceneDependencies, resolveActivePlans, validate } from '../src/lang/validator.js'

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

test('argValues.js catches throwing Map entry getters and distinguishes detached typed arrays from empty objects', () => {
    const throwingPair = []
    Object.defineProperty(throwingPair, 0, {
        enumerable: true,
        get() { throw new Error('key getter boom') },
    })
    Object.defineProperty(throwingPair, 1, {
        enumerable: true,
        get() { throw new Error('val getter boom') },
    })
    const badMap = new Map()
    badMap[Symbol.iterator] = function* () { yield throwingPair }
    const keyText = argValueKey(badMap)
    assert.equal(typeof keyText, 'string')
    assert.match(keyText, /error:getter/)

    const ab = new ArrayBuffer(16)
    const detached = new Float32Array(ab)
    structuredClone(ab, { transfer: [ab] })
    assert.notEqual(argValueKey(detached), argValueKey({}))
})

test('descriptorEnums.js rejects sparse or non-string Member paths before calling custom resolvePath', () => {
    let calls = 0
    const spy = (path) => {
        calls++
        return path[0] === 'oscKind' && path[1] === 'sine' ? { type: 'Number', value: 0 } : undefined
    }

    withArrayPrototypePollution({ 0: 'oscKind', 1: 'sine' }, () => {
        const sparse = new Array(2)
        assert.equal(resolveDescriptorEnum({ type: 'Member', path: sparse }, 'oscKind', spy), undefined)
        const partial = new Array(2)
        partial[0] = 'oscKind'
        assert.equal(resolveDescriptorEnum({ type: 'Member', path: partial }, 'oscKind', spy), undefined)
    })
    assert.equal(resolveDescriptorEnum({ type: 'Member', path: ['oscKind', 123] }, 'oscKind', spy), undefined)
    assert.equal(resolveDescriptorEnum({ type: 'Member', path: ['oscKind', ''] }, 'oscKind', spy), undefined)
    const shrinkingPath = ['oscKind', 'sine']
    Object.defineProperty(shrinkingPath, 0, {
        configurable: true,
        enumerable: true,
        get() {
            shrinkingPath.length = 1
            return 'oscKind'
        },
    })
    assert.equal(resolveDescriptorEnum({ type: 'Member', path: shrinkingPath }, 'oscKind', spy), undefined)
    assert.equal(calls, 0)

    assert.equal(resolveDescriptorEnum({ type: 'Member', path: ['oscKind', 'sine'] }, 'oscKind', spy), 0)
    assert.equal(calls, 1)
})

test('diagnostics.js freezes remembered source location so callers cannot mutate cached positions', () => {
    const loc = { line: 1, col: 1 }
    rememberSourceLocation(loc, { line: 5, column: 12 })
    const resolved = diagnosticLocation(loc)
    assert.deepEqual(resolved, { line: 5, col: 12 })
    assert.equal(Object.isFrozen(resolved), true)
    assert.throws(() => { resolved.line = 99 }, TypeError)
    assert.deepEqual(diagnosticLocation(loc), { line: 5, col: 12 })
})

test('seeding.js guards sparse keep tuples in unpinParameter and throwing ownKeys proxies in compiledRecompileKey', () => {
    const randNode = { type: 'Random', fn: 'rand', args: [], kwargs: { seed: { type: 'Number', value: 42 } } }
    const step = { op: 'synth.noise', args: {}, randomSources: { freq: randNode } }
    const compiled = { plans: [{ chain: [step] }] }

    const sparseKeepEntry = new Array(2)
    sparseKeepEntry[1] = 'freq'
    withArrayPrototypePollution({ 0: 0 }, () => {
        assert.equal(unpinParameter(compiled, 0, 'freq', [sparseKeepEntry]), true)
    })
    assert.equal(Object.hasOwn(randNode, 'kwargs'), false)

    const throwingProxy = new Proxy({}, {
        ownKeys() { throw new Error('ownKeys boom') },
    })
    const recompileKey = compiledRecompileKey({
        compileDecisions: [throwingProxy],
        plans: [],
    })
    assert.equal(typeof recompileKey, 'string')
    assert.match(recompileKey, /\[Unserializable\]/)
})

test('validator.js enforces own plain objects in resolveActivePlans, analyzeSceneDependencies, and validate searchOrder', () => {
    const inheritedBranch = Object.create({
        type: 'Branch',
        cond: true,
        source: { type: 'MaybeStmt' },
        then: [{ chain: [{ op: 'synth.noise' }] }],
    })
    assert.deepEqual(resolveActivePlans([inheritedBranch]), [inheritedBranch])

    withArrayPrototypePollution({ 0: { type: 'Use' } }, () => {
        const sparseChain = new Array(1)
        const fakeUseBranch = {
            type: 'Branch',
            cond: true,
            source: { chain: sparseChain },
            then: [{ chain: [{ op: 'synth.noise' }] }],
        }
        assert.deepEqual(resolveActivePlans([fakeUseBranch]), [fakeUseBranch])
    })

    const inheritedScenePlans = [
        {
            chain: [
                Object.create({ op: '_scene.scene', args: { _ast: { type: 'Call', name: 'surface', args: [{ type: 'OutputRef', name: 'o0' }] } } }),
            ],
        },
        {
            chain: [{ op: '_scene.scene', args: { _ast: { type: 'Call', name: 'scene', args: [] } } }],
            write: Object.create({ name: 'o0' }),
        },
    ]
    const deps = analyzeSceneDependencies(inheritedScenePlans)
    assert.deepEqual(deps, { order: [0, 1], diagnostics: [] })

    for (const badAst of [
        Object.create({ namespace: { searchOrder: ['synth'] }, plans: [] }),
        { namespace: Object.assign([], { searchOrder: ['synth'] }), plans: [] },
        { namespace: { searchOrder: 'synth' }, plans: [] },
    ]) {
        assert.throws(() => validate(badAst), /Missing required 'search' directive/)
    }

    withArrayPrototypePollution({ 0: 'synth' }, () => {
        const sparseOrder = new Array(1)
        assert.throws(
            () => validate({ namespace: { searchOrder: sparseOrder }, plans: [] }),
            /Missing required 'search' directive/
        )
    })
})
