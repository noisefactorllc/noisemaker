import assert from 'node:assert/strict'
import test from 'node:test'
import { compile } from '../src/lang/index.js'
import { getParamAliases, registerParamAliases, resolveParamAliases, withParamAliasRegistry } from '../src/lang/paramAliases.js'
import { withStarterOps } from '../src/lang/validator.js'
import { ops, registerOp, withOpsMap } from '../src/lang/ops.js'
import { predictReplacement, replaceEffect, getCompatibleReplacements } from '../src/lang/transform.js'

function unexpected() { throw new Error('unexpected array access') }

function without(key, run, descriptor = { value: unexpected }) {
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    try {
        Object.defineProperty(Array.prototype, key, { configurable: true, ...descriptor })
        return run()
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
    }
}

function predict() {
    const spec = { args: [{ name: 'x', type: 'vec2', choices: { a: 1, b: 2 } }] }
    return predictReplacement('test.op', spec, { x: 3, extra: 1, another: 2 })
}

test('prediction preserves unknown, type and choice diagnostics without inherited array methods', () => {
    const expected = predict()
    assert.match(expected.issues[0].message, /extra, another/)
    for (const key of ['join', 'includes', Symbol.iterator]) {
        assert.deepEqual(without(key, predict), expected)
    }
})

function fixture(run) {
    return withOpsMap({}, () => {
        registerOp('filter.blur', { args: [] })
        registerOp('filter.invert', { args: [{ name: 'color', type: 'color' }] })
        const call = { type: 'Call', name: 'blur', args: [], kwargs: {} }
        const step = { op: 'filter.blur', temp: 1, sourceCall: call, args: {} }
        const chain = [{ op: 'synth.solid', temp: 0 }, step]
        const program = { plans: [{ chain, source: [call] }], searchNamespaces: ['synth'] }
        return run(program)
    })
}

test('color replacements preserve their source call without iterator or map', () => {
    fixture(program => {
        const replace = () => replaceEffect(program, 1, 'filter.invert', { color: [0.1, 0.2, 0.3] })
        const expected = replace()
        assert.equal(expected.success, true, expected.error)
        for (const key of ['map', Symbol.iterator]) {
            const result = without(key, replace)
            assert.deepEqual(result, expected)
            assert.equal(result.program.plans[0].source[0].kwargs.color.name, 'vec3')
        }
        assert.equal(program.plans[0].source[0].name, 'blur')
    })
})

test('compatible replacement order does not depend on array iteration', () => {
    fixture(program => {
        const classify = () => getCompatibleReplacements(program, 1, { preflight: true })
        const expected = classify()
        assert.equal(expected.success, true)
        assert.deepEqual(without(Symbol.iterator, classify), expected)
    })
})

test('inherited numeric accessors cannot redirect prediction output', () => {
    const expected = predict()
    assert.deepEqual(without('1', predict, { get: unexpected, set: unexpected }), expected)
})

test('positional let uses keep their binding and arguments across replacement', () => {
    const starters = new Set(['synth.source', 'synth.next'])
    withStarterOps(starters, () => withOpsMap({}, () => {
        for (const name of ['source', 'next']) {
            registerOp('synth.' + name, { name, args: [{ name: 'amount', type: 'float', default: 1 }] })
        }
        const program = compile('search synth\nlet base = source()\nbase(5).write(o0)')
        assert.deepEqual(program.diagnostics, [])
        const replace = () => replaceEffect(program, 0, 'synth.next')
        const expected = replace()
        assert.equal(expected.success, true, expected.error)
        assert.deepEqual(withoutCollectionIterator(Set, replace), expected)
        for (const key of ['every', 'slice', 'reverse', 'filter']) {
            const result = without(key, replace)
            assert.deepEqual(result, expected)
            assert.equal(result.program.plans[0].chain[0].args.amount, 5)
        }
    }))
})

function withInheritedDescriptorGet(run) {
    const old = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    try {
        Object.defineProperty(Object.prototype, 'get', { __proto__: null, configurable: true, value: unexpected })
        return run()
    } finally {
        if (old) Object.defineProperty(Object.prototype, 'get', { __proto__: null, ...old })
        else delete Object.prototype.get
    }
}


test('replacement retains data and accessor descriptors despite an inherited get', () => {
    fixture(program => {
        const step = program.plans[0].chain[1]
        const tag = Symbol('tag')
        Object.defineProperty(step, tag, { value: 'kept' })
        const meta = new Map()
        const labels = new Set()
        Object.defineProperty(meta, 'tag', { value: labels })
        Object.defineProperty(labels, 'name', { get: unexpected })
        program.meta = meta
        const result = withInheritedDescriptorGet(() =>
            replaceEffect(program, 1, 'filter.invert', { color: [0.1, 0.2, 0.3] }))
        assert.equal(result.success, true, result.error)
        assert.deepEqual(Object.getOwnPropertyDescriptor(result.program.plans[0].chain[1], tag),
            Object.getOwnPropertyDescriptor(step, tag))
        assert.notEqual(result.program.meta, meta)
        assert.notEqual(result.program.meta.tag, labels)
        assert.equal(Object.getOwnPropertyDescriptor(result.program.meta.tag, 'name').get, unexpected)
    })
})

test('alias edits and warnings ignore inherited descriptor fields', () => {
    withParamAliasRegistry(Object.create(null), () => {
        const args = { old: 2 }
        const result = withInheritedDescriptorGet(() => {
            registerParamAliases('synth.example', { old: 'amount' })
            return { aliases: getParamAliases('synth.example'), warnings: resolveParamAliases('synth.example', args) }
        })
        assert.deepEqual(result.aliases, { old: 'amount' })
        assert.deepEqual(args, { amount: 2 })
        assert.match(result.warnings[0], /'old'.*'amount'/)
    })
})

test('registry writes and descriptor lookups preserve attributes with an inherited get', () => {
    withOpsMap({}, () => {
        const spec = { args: [] }
        const descriptor = withInheritedDescriptorGet(() => {
            registerOp('synth.example', spec)
            return Object.getOwnPropertyDescriptor(ops, 'synth.example')
        })
        assert.deepEqual(descriptor, { value: spec, writable: true, configurable: true, enumerable: true })
    })
})

test('explicit registry descriptors keep their own flags when forwarded', () => {
    withOpsMap({}, () => {
        withInheritedDescriptorGet(() => {
            Object.defineProperty(ops, 'synth.original', {
                __proto__: null, configurable: true, value: { args: [] }
            })
        })
        assert.equal(Object.getOwnPropertyDescriptor(ops, 'synth.original').enumerable, false)
    })
})

function withoutCollectionIterator(type, run) {
    const prototype = type.prototype
    const old = Object.getOwnPropertyDescriptor(prototype, Symbol.iterator)
    try {
        Object.defineProperty(prototype, Symbol.iterator, {
            configurable: true,
            value() { throw new Error('unexpected ' + type.name + ' iterator') }
        })
        return run()
    } finally {
        Object.defineProperty(prototype, Symbol.iterator, old)
    }
}

test('scene let substitution retains the outer binder without iterating sets', () => {
    const source = 'search synth\nlet x = i.pos\nscene(iterate(i: 3, mesh("box", pos: [x, 0, 0]))).write(o0)\nrender(o0)'
    const result = withoutCollectionIterator(Set, () => compile(source))
    assert.deepEqual(result.diagnostics, [])
    const iterate = result.plans[0].chain[0].args._ast.args[0]
    const member = iterate.args[0].kwargs.pos.elements[0]
    assert.deepEqual(member._outerBinderNames, new Set(['i']))
})

test('let scope snapshots keep their bindings without iterating maps', () => {
    const source = 'search synth\nlet x = 2\nlet y = x\nscene(mesh("box", pos: [x, y, 0])).write(o0)\nrender(o0)'
    const result = withoutCollectionIterator(Map, () => compile(source))
    assert.deepEqual(result.diagnostics, [])
    const mesh = result.plans[0].chain[0].args._ast.args[0]
    assert.deepEqual(mesh.kwargs.pos.elements.map(arg => arg.value), [2, 2, 0])
})

test('replacement preserves authored arguments without the Set iterator', () => {
    withStarterOps(new Set(['synth.source', 'synth.next']), () => withOpsMap({}, () => {
        for (const name of ['source', 'next']) {
            registerOp('synth.' + name, { name, args: [{ name: 'amount', type: 'float', default: 1 }] })
        }
        const program = compile('search synth\nlet base = source()\nbase().write(o0)')
        const replace = () => replaceEffect(program, 0, 'synth.next', { amount: 2 })
        const expected = replace()
        assert.equal(expected.success, true, expected.error)
        assert.deepEqual(withoutCollectionIterator(Set, replace), expected)
    }))
})

test('part expansion copies scope and authored arguments without collection iterators', () => {
    withStarterOps(new Set(['synth.source']), () => withOpsMap({}, () => {
        registerOp('synth.source', { name: 'source', args: [] })
        for (const name of ['blur', 'next']) {
            registerOp('filter.' + name, { name, args: [{ name: 'amount', type: 'float', default: 1 }] })
        }
        const source = 'search synth, filter\npart layer { .blur() }\nsource().use(layer).write(o0)'
        const program = withoutCollectionIterator(Map, () => compile(source))
        assert.deepEqual(program.diagnostics, [])
        const replace = () => replaceEffect(program, 1, 'filter.next', { amount: 2 })
        const expected = replace()
        assert.equal(expected.success, true, expected.error)
        assert.deepEqual(withoutCollectionIterator(Set, replace), expected)
    }))
})

test('starter categories load without using the Array iterator', async () => {
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator)
    let constants
    try {
        Object.defineProperty(Array.prototype, Symbol.iterator, { configurable: true, value: unexpected })
        constants = await import('../src/lang/constants.js?category-iterator')
    } finally {
        Object.defineProperty(Array.prototype, Symbol.iterator, previous)
    }
    assert.equal(constants.isStarterBlockCategory('Synths'), true)
    assert.equal(constants.isStarterBlockCategory('Generators'), true)
    assert.equal(constants.isStarterBlockCategory('Surfaces'), true)
    assert.equal(constants.isStarterBlockCategory('Mixers'), false)
})
