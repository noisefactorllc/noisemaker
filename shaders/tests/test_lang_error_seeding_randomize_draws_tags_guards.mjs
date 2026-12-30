import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { formatDslError, isDslSyntaxError } from '../src/lang/error-formatter.js'
import { scanArrowSource } from '../src/lang/lexer.js'
import {
    compiledRecompileKey,
    owningPart,
    partInstanceCount,
    pinParameter,
    setProgramSeed,
    stepAt,
    visitPlanSteps,
} from '../src/lang/seeding.js'
import {
    RandomCallError,
    containsRandom,
    resolveRandom,
} from '../src/lang/randomize.js'
import { randColorFrom } from '../src/lang/draws.js'
import {
    getCompatibleReplacements,
    listSteps,
    predictReplacement,
    replaceEffect,
} from '../src/lang/transform.js'
import { registerEffect, unregisterEffect } from '../src/runtime/registry.js'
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

test('an inherited diagnostic cannot supply DSL coordinates', () => {
    class ParseError extends SyntaxError {}
    ParseError.prototype.diagnostic = { location: { line: 1, column: 1 } }
    const error = new ParseError('Invalid')
    assert.equal(isDslSyntaxError(error), false)
    assert.equal(formatDslError('source', error), 'SyntaxError: Invalid')
})

test('part counts retain the name read when validating a declaration', () => {
    let reads = 0
    const parts = [{ get name() { return ++reads === 1 ? 'a' : 'b' } }]
    const plans = [{ source: { type: 'Use', target: { type: 'Ident', name: 'a' } } }]
    assert.equal(partInstanceCount({ parts, plans }, 'a'), 1)
    assert.equal(reads, 1)
})

test('seeding visits only entries present within the initial plan and chain extents', () => {
    const chain = [{ op: 'first' }]
    const plans = [{ chain }]
    const visited = []
    visitPlanSteps(plans, null, step => {
        visited.push(step.op)
        if (step.op === 'first') {
            chain.push({ op: 'late' })
            plans.push({ chain: [{ op: 'appended' }] })
        }
    })
    assert.deepEqual(visited, ['first'])
})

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

test('randomize keeps the initial bounds of scene values, arguments and seed paths', () => {
    const ctx = { seed: 42, key: 'scene' }
    const literal = { type: 'Number', value: 4 }
    const growing = (value, extra) => {
        const list = []
        Object.defineProperty(list, 0, {
            get() {
                list.push(extra)
                return value
            },
        })
        return list
    }
    const random = { type: 'Random', fn: 'rand', args: [] }
    assert.equal(containsRandom(growing(literal, random)), false)
    const array = { type: 'ArrayLiteral', elements: growing(literal, random) }
    assert.deepEqual(resolveRandom(array, ctx).elements, [literal])
    const vector = { type: 'Call', name: 'vec2', args: growing(literal, random) }
    assert.deepEqual(resolveRandom(vector, ctx).args, [literal])
    assert.deepEqual(resolveRandom(random, ctx, growing('x', 'y')), resolveRandom(random, ctx, ['x']))
    assert.throws(() => resolveRandom({ ...random, args: growing(literal, literal) }, ctx), /both bounds/)
})

test('randomize ignores pick and choice entries added by earlier getters', () => {
    const names = []
    let extraReads = 0
    const append = list => Object.defineProperty(list, 1, {
        get() {
            extraReads++
            return undefined
        },
    })
    Object.defineProperty(names, 0, {
        get() {
            append(names)
            return 'sine'
        },
    })
    const args = []
    Object.defineProperty(args, 0, {
        get() {
            append(args)
            return { type: 'Random', fn: 'choices', args: [{ type: 'Ident', name: 'osc' }, { type: 'Ident', name: 'type' }] }
        },
    })
    const chosen = resolveRandom({ type: 'Random', fn: 'pick', args }, { seed: 7, key: 'k', choicesFor: () => names })
    assert.equal(chosen.name, 'sine')
    assert.equal(extraReads, 0)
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

test('randomize keeps absent bounds and seeds independent of inherited defaults', () => {
    const node = { type: 'Random', fn: 'rand', args: [] }
    const ctx = { seed: 7, key: 'scene' }
    const expected = resolveRandom(node, ctx)
    for (const [name, value] of [['min', { type: 'Number', value: 2 }], ['seed', 7]]) {
        const original = Object.getOwnPropertyDescriptor(Object.prototype, name)
        try {
            Object.defineProperty(Object.prototype, name, { configurable: true, value, writable: true })
            assert.deepEqual(resolveRandom(node, ctx), expected)
            assert.throws(() => resolveRandom(node, null), RandomCallError)
        } finally {
            if (original) Object.defineProperty(Object.prototype, name, original)
            else delete Object.prototype[name]
        }
    }
})

test('randomize ignores buffer views posing as expressions and draw contexts', () => {
    const node = { type: 'Random', fn: 'rand', args: [] }
    for (const view of [new Uint8Array(1), new DataView(new ArrayBuffer(1))]) {
        Object.assign(view, node, { seed: 7, key: 'scene' })
        assert.equal(containsRandom(view), false)
        assert.throws(() => resolveRandom(node, view), RandomCallError)
    }
})

test('draws ignore color getters on buffer views', () => {
    const expected = randColorFrom(42)
    for (const view of [new Uint8Array(1), new DataView(new ArrayBuffer(1))]) {
        Object.defineProperty(view, 'h', { get() { throw new Error('read h') } })
        assert.equal(randColorFrom(42, view), expected)
    }
})

test('draws randColorFrom ignores prototype-inherited h/s/v options', () => {
    const inherited = Object.create({ h: 0, s: 1, v: 1 })
    assert.equal(randColorFrom(42, inherited), randColorFrom(42, {}))
})

test('namespace registration stores the validated description', () => {
    let reads = 0
    const id = 'probeSnapshotNs'
    try {
        const record = registerNamespace(id, { get description() { return ++reads < 3 ? 'probe' : null } })
        assert.equal(record.description, 'probe')
        assert.equal(reads, 1)
    } finally {
        unregisterNamespace(id)
    }
})

test('tag validation stops at the original length even if a getter appends a tag', () => {
    const tags = ['color']
    Object.defineProperty(tags, 0, {
        get() { tags.push('late-invalid-tag'); return 'color' },
    })
    assert.deepEqual(validateTags(tags), { valid: true, invalidTags: [] })
})

test('tag diagnostics retain the rejected value after a single read', () => {
    let reads = 0
    const tags = Object.defineProperty([], 0, { get() { return reads++ ? 'color' : 'unknown' } })
    assert.deepEqual(validateTags(tags), { valid: false, invalidTags: ['unknown'] })
    assert.equal(reads, 1)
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

test('error-formatter accepts diagnostic.location { line, col } and ignores Array locations', () => {
    const src = 'search synth\nscene(foo()).write(o0)'
    const colErr = Object.assign(new SyntaxError('Unknown scene child'), {
        diagnostic: { location: { line: 2, col: 7 } },
    })
    assert.equal(isDslSyntaxError(colErr), true)
    const formatted = formatDslError(src, colErr, { contextLines: 0 })
    assert.match(formatted, /--> line 2, column 7/)
    assert.match(formatted, /\^-- error here/)

    const arrayLocErr = Object.assign(new SyntaxError('Bad loc'), {
        diagnostic: { location: Object.assign([], { line: 2, column: 7 }) },
    })
    assert.equal(isDslSyntaxError(arrayLocErr), false)
    assert.equal(formatDslError(src, arrayLocErr), 'SyntaxError: Bad loc')
})

test('seeding compiledRecompileKey skips sparse scene/automation array holes and skips getEffect for _scene.scene', () => {
    const getEffectCalls = []
    withArrayPrototypePollution('0', { type: 'Oscillator', oscType: 0 }, () => {
        const sparseArgs = []
        sparseArgs.length = 1
        const sparseAuto = []
        sparseAuto.length = 1
        const compiled = {
            plans: [{
                chain: [
                    { op: '_scene.scene', args: { _ast: { type: 'Call', name: 'scene', args: sparseArgs } } },
                    { op: 'filter.blur', args: { amount: { type: 'Oscillator', extra: sparseAuto }, weights: sparseAuto } },
                ],
            }],
        }
        const key = compiledRecompileKey(compiled, {
            getEffect(op) {
                getEffectCalls.push(op)
                return null
            },
        })
        assert.equal(typeof key, 'string')
        assert.ok(!key.includes('oscType'), `unexpected prototype leak in recompile key: ${key}`)
        assert.ok(!key.includes('"weights"'), `sparse arg array leaked as automation: ${key}`)
    })
    assert.deepEqual(getEffectCalls, ['filter.blur'])
})

test('randomize resolves random calls and modulo/division expressions inside Object literals deterministically', () => {
    const objNode = {
        type: 'Object',
        properties: {
            offset: {
                type: 'Binary',
                op: '+',
                left: {
                    type: 'Binary',
                    op: '%',
                    left: { type: 'Random', fn: 'randInt', args: [{ type: 'Number', value: 1 }, { type: 'Number', value: 10 }] },
                    right: { type: 'Number', value: 4 },
                },
                right: {
                    type: 'Binary',
                    op: '/',
                    left: { type: 'Number', value: 1 },
                    right: { type: 'Number', value: 4 },
                },
            },
            scale: { type: 'Random', fn: 'rand', args: [{ type: 'Number', value: 0 }, { type: 'Number', value: 1 }] },
        },
    }
    assert.equal(containsRandom(objNode), true)
    const a = resolveRandom(objNode, { seed: 42, key: 'cfg' })
    const b = resolveRandom(objNode, { seed: 42, key: 'cfg' })
    const c = resolveRandom(objNode, { seed: 99, key: 'cfg' })
    assert.equal(a.type, 'Object')
    assert.equal(a.properties.offset.type, 'Number')
    assert.equal(a.properties.scale.type, 'Number')
    assert.deepEqual(a, b)
    assert.notDeepEqual(a, c)
    assert.equal(containsRandom({ type: 'Object', properties: { x: { type: 'Number', value: 1 } } }), false)
})

test('arrow scan emits full supplementary characters and preserves UTF-16 delimiter offsets', () => {
    const tokens = []
    const result = scanArrowSource('x+💡, y', 0, assert.fail, value => tokens.push(value))
    assert.deepEqual(tokens, ['x', '+', '💡'])
    assert.deepEqual(result, { end: 4, hasContent: true })
})

test('lexer.js scanArrowSource guards non-string src, out-of-range start, and non-function callbacks', () => {
    assert.deepEqual(scanArrowSource(null, 0), { end: 0, hasContent: false })
    assert.deepEqual(scanArrowSource(undefined, 0), { end: 0, hasContent: false })
    assert.deepEqual(scanArrowSource('x + 1', NaN, 'bad-fail', 'bad-visit'), { end: 5, hasContent: true })
    assert.deepEqual(scanArrowSource('x + 1', -5, null, null), { end: 5, hasContent: true })
    assert.deepEqual(scanArrowSource('abc', 999, null, null), { end: 3, hasContent: false })
})

test('error-formatter.js ignores prototype-inherited diagnostic location fields and Array diagnostics', () => {
    const src = 'search synth\nscene(foo()).write(o0)'
    const inheritedLocErr = Object.assign(new SyntaxError('Bad inherited loc'), {
        diagnostic: { location: Object.create({ line: 2, column: 7 }) },
    })
    assert.equal(isDslSyntaxError(inheritedLocErr), false)
    assert.equal(formatDslError(src, inheritedLocErr), 'SyntaxError: Bad inherited loc')

    const shadowedColLoc = Object.create({ column: 99 })
    shadowedColLoc.line = 2
    shadowedColLoc.col = 7
    const shadowedColErr = Object.assign(new SyntaxError('Own col wins'), {
        diagnostic: { location: shadowedColLoc },
    })
    assert.equal(isDslSyntaxError(shadowedColErr), true)
    assert.match(formatDslError(src, shadowedColErr, { contextLines: 0 }), /--> line 2, column 7/)

    const arrayDiagErr = Object.assign(new SyntaxError('Array diag'), {
        diagnostic: Object.assign([], { location: { line: 2, column: 7 } }),
    })
    assert.equal(isDslSyntaxError(arrayDiagErr), false)
})

test('randomize.js guards sparse path holes, non-string choices entries, and null seed node error attribution', () => {
    const randNode = { type: 'Random', fn: 'rand', args: [] }
    const expected = resolveRandom(randNode, { seed: 42, key: 'k' }, [])
    withArrayPrototypePollution('0', 'polluted-path', () => {
        const sparsePath = []
        sparsePath.length = 1
        assert.deepEqual(resolveRandom(randNode, { seed: 42, key: 'k' }, sparsePath), expected)
    })

    const pickChoices = {
        type: 'Random',
        fn: 'pick',
        args: [{ type: 'Random', fn: 'choices', args: [{ type: 'Ident', name: 'osc' }, { type: 'Ident', name: 'type' }] }],
    }
    const chosen = resolveRandom(pickChoices, {
        seed: 7,
        key: 'k',
        choicesFor: () => [null, 123, '', 'sine'],
    })
    assert.equal(chosen.type, 'Ident')
    assert.equal(chosen.name, 'sine')

    const nullSeedNode = { type: 'Random', fn: 'rand', args: [], kwargs: { seed: null } }
    assert.throws(
        () => resolveRandom(nullSeedNode, { seed: 7, key: 'k' }),
        (err) => err instanceof RandomCallError && err.node === nullSeedNode
    )
})

test('seeding.js guards prototype-inherited recompile key fields and sparse seed arrays in pinParameter', () => {
    const emptyKey = compiledRecompileKey({ plans: [] })
    const inheritedCompiled = Object.create({
        render: 'o7',
        gamut: 'p3',
        shaders: '2.0',
        plans: [{ chain: [{ op: 'synth.noise', args: {} }] }],
    })
    assert.equal(compiledRecompileKey(inheritedCompiled), emptyKey)

    const arrayArgsKey = compiledRecompileKey({
        plans: [{ chain: [{ op: 'synth.noise', args: Object.assign([], { _skip: true }) }] }],
    })
    assert.equal(arrayArgsKey.includes('"skip":true'), false)

    withArrayPrototypePollution('0', 'pollutedSeedParam', () => {
        const sparseAuthored = []
        sparseAuthored.length = 1
        const sparsePinned = []
        sparsePinned.length = 1
        const step = {
            op: 'synth.noise',
            args: { seed: 123 },
            inheritedSeeds: { seed: true },
            authoredSeeds: sparseAuthored,
            pinnedSeeds: sparsePinned,
            sourceCall: { type: 'Call', name: 'noise', args: [], kwargs: {} },
        }
        const compiled = { plans: [{ chain: [step] }] }
        assert.equal(pinParameter(compiled, 0, 'seed'), true)
        assert.deepEqual(step.authoredSeeds, ['seed'])
        assert.deepEqual(step.pinnedSeeds, ['seed'])
    })
})

test('transform.js rejects Array/inherited compiled programs and guards Array manifest/globals and sparse passes', () => {
    const arrayCompiled = Object.assign([], {
        plans: [{ chain: [{ op: 'synth.noise', temp: 0, args: {} }] }],
    })
    assert.equal(getCompatibleReplacements(arrayCompiled, 0).success, false)

    const inheritedCompiled = Object.create({
        plans: [{ chain: [{ op: 'synth.noise', temp: 0, args: {} }] }],
    })
    assert.deepEqual(listSteps(inheritedCompiled), [])
    assert.equal(replaceEffect(inheritedCompiled, 0, 'synth.noise').success, false)
    assert.equal(getCompatibleReplacements(inheritedCompiled, 0).success, false)

    const effectId = 'test.sparseTransformGuardProbe'
    const sparsePasses = []
    sparsePasses.length = 1
    registerEffect(effectId, {
        namespace: 'test',
        name: 'sparseTransformGuardProbe',
        func: 'sparseTransformGuardProbe',
        globals: ['bad-array-global'],
        textures: ['bad-array-tex'],
        passes: sparsePasses,
    })
    try {
        withArrayPrototypePollution('0', { program: 'leakedProg', inputs: { u: 'leakedTex' } }, () => {
            const pred = predictReplacement(
                effectId,
                { name: 'sparseTransformGuardProbe', args: [] },
                {},
                null,
                { manifest: Object.assign([], { 'test/sparseTransformGuardProbe': { glsl: {}, wgsl: {} } }) }
            )
            assert.equal(pred.backendSupport, undefined)
            assert.deepEqual(pred.samplerTopology, { internalTextures: [], passInputs: [] })
            assert.deepEqual(pred.passes.passes, [])
            assert.deepEqual(pred.arguments.missing, [])
        })
    } finally {
        unregisterEffect(effectId)
    }
})

test('seeding skips impossible plan, branch, part and decision lengths', () => {
    for (const length of [Infinity, 2 ** 32, -1, 1.5, NaN]) {
        const invalid = new Proxy([], {
            get(target, key, receiver) {
                return key === 'length' ? length : Reflect.get(target, key, receiver)
            },
            getOwnPropertyDescriptor() { assert.fail('inspected invalid list') }
        })
        const plans = [{ chain: invalid, elif: invalid }, { chain: [{ op: 'kept' }] }]
        assert.equal(stepAt({ plans: invalid }, 0), null)
        assert.equal(stepAt({ plans }, 0).step.op, 'kept')
        const visits = []
        visitPlanSteps(plans, null, step => visits.push(step.op))
        assert.deepEqual(visits, ['kept'])
        assert.equal(partInstanceCount({ parts: invalid }, 'foo'), 0)
        const compiled = { plans: invalid, compileDecisions: invalid }
        assert.equal(compiledRecompileKey(compiled), compiledRecompileKey({ plans: [], compileDecisions: [] }))
    }
})

test('seeding ignores views posing as part definitions', () => {
    const target = { type: 'Call' }
    const view = Object.assign(new DataView(new ArrayBuffer(1)), { target })
    const part = { name: 'piece', target }
    assert.equal(owningPart({ parts: [view, part] }, target), part)
})

function withInheritedSlotSetter(fn) {
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') }
        })
        return fn()
    } finally {
        if (previous) Object.defineProperty(Array.prototype, '0', previous)
        else delete Array.prototype[0]
    }
}

test('seeding builds identical recompile keys with inherited array setters', () => {
    const compiled = { plans: [{ chain: [{ op: 'synth.noise', args: {} }] }], compileDecisions: [['maybe', true]] }
    const expected = compiledRecompileKey(compiled)
    assert.equal(withInheritedSlotSetter(() => compiledRecompileKey(compiled)), expected)
})

test('error-formatter preserves tab and end markers with inherited array setters', () => {
    const program = 'search synth\n\tnoise('
    for (const line of [2, 3]) {
        const error = new SyntaxError('Unexpected token at line ' + line + ' col 3')
        const expected = formatDslError(program, error)
        assert.match(expected, /-->/)
        assert.equal(withInheritedSlotSetter(() => formatDslError(program, error)), expected)
    }
})
