import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { formatDslError } from '../src/lang/error-formatter.js'
import {
    compiledRecompileKey,
    partInstanceCount,
    setProgramSeed,
    stepAt,
} from '../src/lang/seeding.js'
import {
    RandomCallError,
    containsRandom,
    resolveRandom,
} from '../src/lang/randomize.js'
import { randColorFrom } from '../src/lang/draws.js'
import {
    registerNamespace,
    unregisterNamespace,
    validateTags,
} from '../src/runtime/tags.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('error-formatter keeps formatDslError JSDoc attached and ignores array options', () => {
    const source = fs.readFileSync(
        path.join(REPO_ROOT, 'shaders/src/lang/error-formatter.js'),
        'utf8'
    )
    assert.match(
        source,
        /@returns \{string\} Formatted error string\n \*\/\nexport function formatDslError\(/
    )

    const dsl = 'line1\nline2\nline3\nline4\nline5'
    const err = new SyntaxError('Unexpected token at line 3 col 2')
    const defaultFormatted = formatDslError(dsl, err)
    const arrayOpts = Object.assign([], { contextLines: 0 })
    assert.equal(formatDslError(dsl, err, arrayOpts), defaultFormatted)
})

test('seeding reattaches compiledRecompileKey JSDoc, rejects array compiled/options, and guards sparse arrays', () => {
    const source = fs.readFileSync(
        path.join(REPO_ROOT, 'shaders/src/lang/seeding.js'),
        'utf8'
    )
    assert.match(
        source,
        /scalar uniforms stay the same\.\n \*\/\nexport function compiledRecompileKey\(/
    )

    const arrCompiled = Object.assign([], { plans: [] })
    setProgramSeed(arrCompiled, 42)
    assert.equal(Object.hasOwn(arrCompiled, 'seed'), false)
    assert.equal(compiledRecompileKey(arrCompiled), null)

    let getEffectCalls = 0
    const compiled = {
        plans: [{ chain: [{ op: 'synth.noise', builtin: false, args: { octaves: 3 } }] }],
    }
    const arrayOpts = Object.assign([], {
        getEffect() {
            getEffectCalls++
            return { globals: { octaves: { define: true, default: 1 } } }
        },
    })
    compiledRecompileKey(compiled, arrayOpts)
    assert.equal(getEffectCalls, 0)

    withArrayPrototypePollution('0', { chain: [{ op: 'leaked' }] }, () => {
        const sparsePlans = []
        sparsePlans.length = 1
        assert.equal(stepAt({ plans: sparsePlans }, 0), null)
    })

    withArrayPrototypePollution('0', { name: 'leakedPart', body: [] }, () => {
        const sparseParts = []
        sparseParts.length = 1
        assert.equal(partInstanceCount({ parts: sparseParts, plans: [] }, 'leakedPart'), 0)
    })

    withArrayPrototypePollution('0', 'leaked-decision', () => {
        const sparseDecisions = []
        sparseDecisions.length = 1
        const key = compiledRecompileKey({ compileDecisions: sparseDecisions, plans: [] })
        assert.ok(typeof key === 'string')
        assert.ok(!key.includes('leaked-decision'), `unexpected prototype leak in key: ${key}`)
    })
})

test('randomize requires non-array own ctx properties and skips sparse array holes', () => {
    const randNode = { type: 'Random', fn: 'rand', args: [] }

    assert.throws(
        () => resolveRandom(randNode, Object.create({ seed: 7, key: 'k' })),
        RandomCallError
    )
    assert.throws(
        () => resolveRandom(randNode, Object.assign([], { seed: 7, key: 'k' })),
        RandomCallError
    )

    const ctxInheritedShadow = Object.assign(
        Object.create({ isShadowed: () => true }),
        { seed: 7, key: 'k' }
    )
    assert.equal(resolveRandom(randNode, ctxInheritedShadow).type, 'Number')

    withArrayPrototypePollution('0', { type: 'Random', fn: 'rand', args: [] }, () => {
        const sparseArr = []
        sparseArr.length = 1
        assert.equal(containsRandom(sparseArr), false)

        const sparsePick = { type: 'Random', fn: 'pick', args: sparseArr }
        assert.throws(
            () => resolveRandom(sparsePick, { seed: 7, key: 'k' }),
            /pick\(\) needs at least one value/
        )

        const sparseArrayLit = { type: 'ArrayLiteral', elements: sparseArr }
        const resolvedLit = resolveRandom(sparseArrayLit, { seed: 7, key: 'k' })
        assert.deepEqual(resolvedLit.elements, [])
    })
})

test('draws randColorFrom ignores prototype-inherited h/s/v options', () => {
    const inherited = Object.create({ h: 0, s: 1, v: 1 })
    assert.equal(randColorFrom(42, inherited), randColorFrom(42, {}))
})

test('tags registerNamespace requires own description and validateTags skips sparse holes', () => {
    const nsId = 'probeInheritedDescNs'
    try {
        assert.throws(
            () => registerNamespace(nsId, Object.create({ description: 'leaked from prototype' })),
            /description/
        )
    } finally {
        unregisterNamespace(nsId)
    }

    withArrayPrototypePollution('0', 'leaked-invalid-tag', () => {
        const sparseTags = []
        sparseTags.length = 1
        assert.deepEqual(validateTags(sparseTags), { valid: true, invalidTags: [] })
    })
})
