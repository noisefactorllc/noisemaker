import assert from 'node:assert/strict'
import test from 'node:test'

import { compile } from '../shaders/src/lang/index.js'
import { withOpsMap } from '../shaders/src/lang/ops.js'
import { withStarterOps } from '../shaders/src/lang/validator.js'
import { containsRandom, resolveRandom, sourceCallsRandom } from '../shaders/src/lang/randomize.js'

test('arrow random detection ignores comments, literals and members but checks calls across comments', () => {
    for (const source of ['"rand()"', "'pick(1, 2)'", '/* rand() */ 0', '// pick(1,2)\n0',
        'obj.rand()', 'obj . /* method */ rand()', '`rand()`', 'grand()', '$rand()', '"\\"rand()"',
        '`raw \\${rand()}`', 'rand /* empty */ + 1']) {
        assert.equal(sourceCallsRandom(source), false, source)
    }
    for (const source of ['rand/*c*/()', 'pick /*c*/ (1, 2)', 'chance // draw\n(0.1)',
        '`result: ${rand()}`', 'randInt(1, 2)', '`a ${{ x: `b ${rand()}` }.x}`']) {
        assert.equal(sourceCallsRandom(source), true, source)
    }
})

test('arrow draws report S013 for optional, grouped and tagged callees', () => {
    const op = { name: 'drawProbe', args: [{ name: 'v', type: 'float', default: 1 }] }
    const codes = expr => withOpsMap({ 'synth.drawProbe': op }, () =>
        withStarterOps(new Set(['synth.drawProbe']), () =>
            compile('search synth\ndrawProbe(v: () => ' + expr + ').write(o0)\nrender(o0)')
                .diagnostics.map(d => d.code)))
    for (const expr of ['rand?.()', '(rand)()', '((pick))?.(1, 2)', 'rand`tag`',
        '/["\']/.test(x) ? rand() : 0', 'n / rand()', '`outer ${`inner ${rand()}`}`']) {
        assert.ok(codes(expr).includes('S013'), expr)
    }
    for (const expr of ['obj?.rand()', '(obj.rand)()', 'obj.rand`tag`', 'fn(rand)()', '/rand()/.test(x)', 'a / b']) {
        assert.deepEqual(codes(expr), [], expr)
    }
})

function withObjectPrototypeProps(entries, fn) {
    const saved = entries.map(([key]) => ({
        key,
        hadOwn: Object.hasOwn(Object.prototype, key),
        descriptor: Object.getOwnPropertyDescriptor(Object.prototype, key),
    }))
    for (const [key, value] of entries) {
        Object.defineProperty(Object.prototype, key, {
            value,
            configurable: true,
            writable: true,
        })
    }
    try {
        return fn()
    } finally {
        for (const { key, hadOwn, descriptor } of saved) {
            if (hadOwn && descriptor) {
                Object.defineProperty(Object.prototype, key, descriptor)
            } else {
                delete Object.prototype[key]
            }
        }
    }
}

test('containsRandom ignores inherited Object.prototype type and operand fields', () => {
    assert.equal(withObjectPrototypeProps([['type', 'Random']], () => containsRandom({})), false)
    assert.equal(
        withObjectPrototypeProps(
            [['left', { type: 'Random', fn: 'rand' }]],
            () => containsRandom({ type: 'Binary', right: { type: 'Number', value: 1 } })
        ),
        false
    )
    assert.equal(
        withObjectPrototypeProps(
            [['name', 'vec2'], ['args', [{ type: 'Random', fn: 'rand' }]]],
            () => containsRandom({ type: 'Call' })
        ),
        false
    )
})

test('resolveRandom ignores inherited Object.prototype type, op, loc, and call fields', () => {
    const plain = {}
    assert.equal(
        withObjectPrototypeProps([['type', 'Random'], ['fn', 'rand']], () => resolveRandom(plain, { seed: 1, key: 'k' })),
        plain
    )

    const resolved = withObjectPrototypeProps(
        [['loc', { line: 99, col: 99 }], ['position', { start: 1 }]],
        () => resolveRandom({ type: 'Random', fn: 'rand' }, { seed: 1, key: 'k' })
    )
    assert.equal(Object.hasOwn(resolved, 'loc'), false)

    assert.throws(
        () => withObjectPrototypeProps(
            [['op', '+'], ['left', { type: 'Number', value: 1 }], ['right', { type: 'Number', value: 2 }]],
            () => resolveRandom({ type: 'Binary' }, { seed: 1, key: 'k' })
        ),
        /'undefined' requires a numeric argument/
    )
})

test('resolveRandom ignores inherited kwargs.seed, args, and nested choices fields', () => {
    const r = withObjectPrototypeProps(
        [['kwargs', { seed: { type: 'Number', value: 7 } }], ['args', [{ type: 'Number', value: 10 }, { type: 'Number', value: 20 }]]],
        () => resolveRandom({ type: 'Random', fn: 'rand' }, { seed: 1, key: 'k' })
    )
    const clean = resolveRandom({ type: 'Random', fn: 'rand' }, { seed: 1, key: 'k' })
    assert.equal(r.value, clean.value)

    assert.throws(
        () => withObjectPrototypeProps(
            [['fn', 'choices'], ['args', [{ type: 'Ident', name: 'a' }, { type: 'Ident', name: 'b' }]]],
            () => resolveRandom(
                { type: 'Random', fn: 'pick', args: [{ type: 'Random' }] },
                { seed: 1, key: 'k', choicesFor: () => ['alpha'] }
            )
        ),
        /unknown random function/
    )
})

test('resolveRandom ignores inherited ArrayLiteral elements and position', () => {
    const arr = withObjectPrototypeProps(
        [['elements', [{ type: 'Random', fn: 'rand' }]], ['position', { start: 4 }]],
        () => resolveRandom({ type: 'ArrayLiteral' }, { seed: 1, key: 'k' })
    )
    assert.deepEqual(arr.elements, [])
    assert.equal(Object.hasOwn(arr, 'position'), false)
})
