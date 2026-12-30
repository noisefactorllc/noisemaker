import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'

import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { unchargedBytes } from '../src/renderer/point-view.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { elementIdentity, expand } from '../src/runtime/expander.js'
import { ViewContext } from '../src/renderer/view-context.js'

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

test('parser rejects token counts outside the array range before touching any token', () => {
    const tokens = new Proxy([], {
        get(target, key, receiver) {
            return key === 'length' ? 0x100000000 : Reflect.get(target, key, receiver)
        },
        getOwnPropertyDescriptor() { assert.fail('visited an invalid token list') },
    })
    assert.throws(() => parse(tokens), error =>
        error instanceof SyntaxError && error.diagnostic.code === 'P001' && error.message === 'Expected token array')
})

test('parser ignores inherited keyword records for namespace overrides', () => {
    const tokens = lex('search synth\nfrom(render, meshLoader()).write(o0)\nrender(o0)')
    const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'kwargs')
    let result
    try {
        Object.defineProperty(Object.prototype, 'kwargs', {
            configurable: true,
            get() { throw new Error('read inherited keywords') },
        })
        result = parse(tokens)
    } finally {
        if (previous) Object.defineProperty(Object.prototype, 'kwargs', previous)
        else delete Object.prototype.kwargs
    }
    const call = result.plans[0].chain[0]
    assert.equal(call.namespace.name, 'render')
    assert.equal(call.name, 'meshLoader')
    assert.equal(Object.hasOwn(call, 'kwargs'), false)
})

test('scene parser owns token, comment, argument, vector and chain slots', () => {
    const source = 'search synth\nscene(// camera\n camera(pos: [0, 1, 3]), mesh("box")).write(o0)\nrender(o0)'
    const tokens = lex(source).slice(0, -1)
    const expected = parse(tokens)
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    let result
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited array slot') },
        })
        result = parse(tokens)
    } finally {
        if (previous) Object.defineProperty(Array.prototype, '0', previous)
        else delete Array.prototype[0]
    }
    assert.deepEqual(result, expected)
    assert.deepEqual(result.plans[0].chain[0].args[0].commentsBefore, ['// camera'])
})

test('foreign views cannot supply tokens or diagnostic positions', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(8))')
    for (const key of ['type', 'line', 'column', 'start', 'end']) {
        Object.defineProperty(view, key, { get() { assert.fail('read view ' + key) } })
    }
    assert.throws(() => parse([view]), /Invalid token at index 0/)
    const tokens = lex('search synth\nscene(')
    const last = tokens.at(-1)
    tokens[tokens.length - 1] = { ...last, position: view }
    assert.throws(() => parse(tokens), error => {
        assert.equal(error.diagnostic.code, 'P001')
        assert.deepEqual(error.diagnostic.location, { line: last.line, column: last.col })
        assert.equal(error.diagnostic.span, null)
        return true
    })
})

test('parser rejects sparse token holes under Array.prototype pollution and rejects Array tokens', () => {
    const eof = { type: 'EOF', lexeme: '', line: 1, col: 1 }
    const sparseTokens = new Array(2)
    sparseTokens[1] = eof
    withArrayPrototypePollution({ 0: { type: 'IDENT', lexeme: 'search', line: 1, col: 1 } }, () => {
        assert.throws(
            () => parse(sparseTokens),
            (err) => err instanceof SyntaxError && /Invalid token at index 0/.test(err.message)
        )
    })

    const arrayToken = Object.assign([], eof)
    assert.throws(
        () => parse([arrayToken]),
        (err) => err instanceof SyntaxError && /Invalid token at index 0/.test(err.message)
    )
})

test('parser consumes the validated scene tokens without rereading slots or invoking a custom iterator', () => {
    const source = 'search synth\nscene(mesh("box")).write(o0)\nrender(o0)'
    const tokens = lex(source).slice(0, -1)
    const first = tokens[0]
    let reads = 0
    Object.defineProperty(tokens, 0, {
        get() {
            reads++
            return first
        },
    })
    tokens[Symbol.iterator] = () => assert.fail('unexpected token iteration')
    assert.deepEqual(parse(tokens), parse(lex(source)))
    assert.equal(reads, 1)
})

test('parser snapshots token fields and source positions before parsing a scene expression', () => {
    const source = 'search synth\nscene(mesh("box")).write(o0)'
    const tokens = lex(source)
    const i = tokens.findIndex(t => t.lexeme === 'mesh')
    const original = tokens[i]
    function once(record) {
        const reads = new Set()
        return new Proxy(record, {
            get(target, key) {
                assert.ok(!reads.has(key), `duplicate read of ${String(key)}`)
                reads.add(key)
                return target[key]
            },
        })
    }
    tokens[i] = once({ ...original, position: once(original.position) })
    assert.deepEqual(parse(tokens), parse(lex(source)))
})

test('parser keeps the input length fixed when a token getter changes the array', () => {
    const source = 'search synth'
    for (const shrink of [false, true]) {
        const tokens = lex(source)
        const first = tokens[0]
        Object.defineProperty(tokens, 0, {
            get() {
                if (shrink) tokens.length = 1
                else if (tokens.length === 3) tokens.push(null)
                return first
            },
        })
        if (shrink) assert.throws(() => parse(tokens), /Invalid token at index 1/)
        else assert.deepEqual(parse(tokens), parse(lex(source)))
    }
})

test('point-view unchargedBytes skips sparse/null/Array entries under Array.prototype pollution', () => {
    const h0 = Symbol('handle0')
    const pipeline = {
        backend: {
            textures: new Map([
                ['tex0', { width: 4, height: 4, format: 'rgba8unorm', handle: h0 }],
            ]),
        },
    }

    const sparseBudget = {
        entries() {
            return new Array(1)
        },
    }
    withArrayPrototypePollution({ 0: { handle: h0 } }, () => {
        assert.equal(unchargedBytes(pipeline, sparseBudget), 64)
    })

    const nullRecordBudget = {
        entries() {
            return [null, Object.assign([], { handle: h0 })]
        },
    }
    assert.equal(unchargedBytes(pipeline, nullRecordBudget), 64)
})

test('scene-compiler reattaches compileScene JSDoc, rejects Array compilationResult, and skips sparse plans/args', () => {
    const source = fs.readFileSync(
        path.join(REPO_ROOT, 'shaders/src/rendering/scene-compiler.js'),
        'utf8'
    )
    assert.match(
        source,
        /Scene IR, or null when the program has no scene\(\)\n \*\/\nexport function compileScene\(/
    )

    const arrayResult = Object.assign([], {
        plans: [{ chain: [{ op: '_scene.scene', args: {} }] }],
    })
    assert.equal(compileScene(arrayResult), null)

    withArrayPrototypePollution({ 0: { chain: [{ op: '_scene.scene', args: {} }] } }, () => {
        const sparsePlans = new Array(1)
        assert.equal(compileScene({ plans: sparsePlans }), null)
    })

    const sparseSceneArgs = new Array(1)
    const compiled = {
        plans: [{
            chain: [{
                op: '_scene.scene',
                args: {
                    _ast: { type: 'Call', name: 'scene', args: sparseSceneArgs, kwargs: {} },
                },
            }],
        }],
    }
    withArrayPrototypePollution({ 0: { type: 'Number', value: 42 } }, () => {
        const ir = compileScene(compiled)
        assert.equal(ir !== null && typeof ir === 'object', true)
        assert.deepEqual(ir.nodes, [])
    })
})

test('a read is skipped only by its own explicit flag', () => {
    const read = args => expand({ plans: [{
        chain: [{ builtin: true, op: '_read', temp: 0, from: null, args }],
        write: 'o0',
    }] })
    const tex = { kind: 'output', name: 'o1' }
    const inherited = Object.assign(Object.create({ _skip: true }), { tex })
    assert.equal(read(inherited).passes[0]?.inputs.src, 'global_o1')
    assert.equal(read({ tex, _skip: true }).passes.length, 0)
})

test('expander snapshots the scoped identity from a single args read', () => {
    let reads = 0
    const step = {
        idScope: 'scene',
        get args() { return { _id: 'mesh' + ++reads } },
    }
    assert.equal(elementIdentity(step), 'scene/mesh1')
    assert.equal(reads, 1)
})

test('expander rejects buffer views as steps, arguments and compilation results', () => {
    for (const view of [new Uint8Array(1), new DataView(new ArrayBuffer(1))]) {
        Object.assign(view, { args: { _id: 'box' }, _id: 'box', plans: [] })
        assert.throws(() => elementIdentity(view), TypeError)
        assert.throws(() => elementIdentity({ args: view }), TypeError)
        assert.match(expand(view).errors[0].message, /Invalid compilation result/)
    }
})

test('expander elementIdentity and expand reject Array/inherited inputs and skip sparse plans under Array.prototype pollution', () => {
    assert.throws(
        () => elementIdentity(Object.assign([], { args: { _id: 'e1' } })),
        TypeError
    )
    assert.throws(
        () => elementIdentity(Object.create({ args: { _id: 'e1' } })),
        TypeError
    )
    assert.throws(
        () => elementIdentity({ args: Object.create({ _id: 'e1' }) }),
        TypeError
    )
    assert.equal(elementIdentity({ args: { _id: 'e1' }, idScope: 'p0' }), 'p0/e1')

    const arrayCompiled = Object.assign([], { plans: [] })
    const expandedArr = expand(arrayCompiled)
    assert.equal(expandedArr.errors.length, 1)
    assert.match(expandedArr.errors[0].message, /Invalid compilation result/)

    withArrayPrototypePollution({ 0: { type: 'Break' } }, () => {
        const sparsePlans = new Array(1)
        const expandedSparse = expand({ plans: sparsePlans, render: 'o0' })
        assert.deepEqual(expandedSparse.errors, [])
    })
})

test('ViewContext worldToView and viewToClip ignore Array.prototype entries on sparse point arrays', () => {
    const view = new ViewContext().latch(64, 64)
    const sparsePoint = new Array(3)
    sparsePoint[1] = 0
    sparsePoint[2] = 0

    withArrayPrototypePollution({ 0: 5 }, () => {
        const viewOut = view.worldToView([0, 0, 0], sparsePoint)
        assert.equal(Number.isNaN(viewOut[0]), true)

        const clipOut = view.viewToClip([0, 0, 0, 0], sparsePoint)
        assert.equal(Number.isNaN(clipOut[0]), true)
    })

    const denseView = view.worldToView([0, 0, 0], [1, 2, 3])
    assert.equal(Number.isFinite(denseView[0]), true)
    const typedView = view.worldToView([0, 0, 0], new Float32Array([1, 2, 3]))
    assert.equal(Number.isFinite(typedView[0]), true)
})
