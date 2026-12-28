import assert from 'node:assert/strict'
import test from 'node:test'

import { compile, lex, parse, unparse } from '../shaders/src/lang/index.js'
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

test('unary plus validates numbers and zero divisors retain a diagnosable expression', () => {
    const read = expr => parse(lex('search synth\nlet x = ' + expr)).vars[0].expr
    assert.equal(read('+2').value, 2)
    assert.throws(() => read('+true'), /Expected number/)
    for (const expr of ['1 / 0', '0 % 0', '1 / (2 - 2)']) {
        assert.equal(read(expr).type, 'Binary')
        const result = compile('search synth\nmaybe(' + expr + ') { read(o0).write(o1) }\nrender(o0)')
        assert.ok(result.diagnostics.some(d => d.code === 'S012'), expr)
    }
})

function roundTrip(body) {
    const ops = {
        'synth.sourceProbe': { name: 'sourceProbe', args: [{ name: 'v', type: 'float', default: 1 }] },
        'filter.pipeProbe': { name: 'pipeProbe', args: [] }
    }
    return withOpsMap(ops, () => withStarterOps(new Set(['synth.sourceProbe']), () => {
        const result = compile('search synth, filter\nseed 10\n' + body + '\nrender(o0)')
        assert.deepEqual(result.diagnostics, [])
        const saved = unparse(result)
        assert.deepEqual(compile(saved).diagnostics, [], saved)
        return saved
    }))
}

test('condition headers retain comments across branch boundaries', () => {
    const saved = roundTrip('if /*a*/ (/*b*/ true /*c*/) /*d*/ { sourceProbe().write(o0) } ' +
        '/*e*/ elif /*f*/ (false) /*g*/ { sourceProbe().write(o1) } /*h*/ else /*i*/ { sourceProbe().write(o2) }')
    assert.deepEqual(saved.match(/\/\*[a-i]\*\//g), Array.from('abcdefghi', c => '/*' + c + '*/'))
})

test('subchain metadata keeps empty strings and header comments', () => {
    const saved = roundTrip('sourceProbe().subchain /*a*/ (/*b*/ name /*c*/ : "", id: /*d*/ "" /*e*/) /*f*/ { .pipeProbe() }.write(o0)')
    assert.match(saved, /subchain\(name: "", id: ""\)/)
    assert.deepEqual(saved.match(/\/\*[a-f]\*\//g), Array.from('abcdef', c => '/*' + c + '*/'))
})

test('keyword comments survive a default-valued argument', () => {
    const saved = roundTrip('sourceProbe(v // key\n: 1).write(o0)')
    assert.equal(saved.split('// key').length, 2, saved)
})

test('random arguments retain comments at the name, keyword colon and closing parenthesis', () => {
    const saved = roundTrip('sourceProbe(v /*key*/ : rand /*name*/ (rand(0, 1), 2 /*end*/)).write(o0)')
    for (const tag of ['key', 'name', 'end']) assert.equal(saved.split('/*' + tag + '*/').length, 2, saved)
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
