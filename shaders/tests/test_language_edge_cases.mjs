import assert from 'node:assert/strict'
import test from 'node:test'

import enums, { createIsolatedEnumStore, mergeIntoEnums, withEnumsStore } from '../src/lang/enums.js'
import { joinKey } from '../src/lang/draws.js'
import { formatDslError, isDslSyntaxError } from '../src/lang/error-formatter.js'
import { compile } from '../src/lang/index.js'
import { lex, scanArrowSource } from '../src/lang/lexer.js'
import { migrate, migrateMeshAndLitCamera } from '../src/lang/migration.js'
import { MIGRATION_REVISION } from '../src/lang/migration-entries.js'
import { withOpsMap } from '../src/lang/ops.js'
import { parse } from '../src/lang/parser.js'
import { RandomCallError, resolveRandom } from '../src/lang/randomize.js'
import { getCompatibleReplacements, predictReplacement, replaceEffect } from '../src/lang/transform.js'
import { unparse } from '../src/lang/unparser.js'
import { withStarterOps } from '../src/lang/validator.js'

test('a parameter named type coexists with other enum tables', () => {
    const colorMode = { rgb: { type: 'Number', value: 1 } }
    const store = createIsolatedEnumStore({ synth: { noise: { colorMode } } })
    withEnumsStore(store, () => {
        mergeIntoEnums({ synth: { noise: { type: { simplex: { type: 'Number', value: 10 } } } } })
        assert.deepEqual(enums.synth.noise.colorMode, colorMode)
        assert.equal(enums.synth.noise.type.simplex.value, 10)
    })
})

test('isolated enum snapshots survive nested scopes and callback errors', () => {
    const original = enums
    const outer = createIsolatedEnumStore()
    const inner = createIsolatedEnumStore()
    assert.throws(() => withEnumsStore(outer, () => {
        mergeIntoEnums({ first: { type: 'Number', value: 3 } })
        assert.equal(outer.frozen, enums)
        withEnumsStore(inner, () => {
            mergeIntoEnums({ second: { type: 'Number', value: 4 } })
            assert.equal(inner.frozen, enums)
            assert.equal(enums.first, undefined)
        })
        assert.equal(enums, outer.frozen)
        throw new Error('return from callback')
    }), /return from callback/)
    assert.equal(enums, original)
    assert.ok(Object.isFrozen(inner.frozen.second))
    withEnumsStore(inner, () => assert.equal(enums.second.value, 4))
})

test('texture migration removes adjacent aliases together and preserves named inputs', () => {
    const examples = [
        ['mashup', 'baseTex: read(o0), layer0Tex: read(o1)', 'source: read(o2), layer0_tex: read(o3)'],
        ['blendMode', 'blendTex: read(o0)', 'tex: read(o1), tex: read(o2)'],
    ]
    for (const [name, kept, dropped] of examples) {
        for (const args of [kept + ', ' + dropped, dropped + ', ' + kept]) {
            const source = 'search mixer\nmigration 3\n' + name + '(' + args + ').write(o4)\nrender(o4)'
            const result = migrate(source)
            assert.ok(result.source.includes(name + '(' + kept + ')'), result.source)
            assert.equal(result.revision.to, MIGRATION_REVISION)
            assert.equal(migrate(result.source).changed, false)
        }
    }
})

test('a parse failure preserves the original program and its saved migration revision', () => {
    const broken = 'noise(.write(o0)'
    assert.throws(() => migrate('search synth\n' + broken), SyntaxError)
    for (let from = 1; from < MIGRATION_REVISION; from++) {
        const source = 'search synth\nmigration ' + from + '\n' + broken
        const result = migrate(source)
        assert.equal(result.source, source)
        assert.equal(result.changed, false)
        assert.deepEqual(result.revision, { from, to: from })
        assert.ok(result.report.some(entry => entry.kind === 'failed'))
    }
})

test('the mesh camera migration validates its program argument', () => {
    assert.throws(() => migrateMeshAndLitCamera(null), TypeError)
    assert.equal(migrateMeshAndLitCamera('search synth\nmigration 4\nnoise(').failed, true)
})

test('maybe lookahead distinguishes statements and tails within the parser nesting limit', () => {
    const block = body => 'maybe(0.5) { /* nested */ ' + body + ' }'
    const read = body => parse(lex('search synth\n' + body + '\nrender(o0)')).plans[0]
    assert.equal(read(block(block('foo().write(o0)'))).body[0].type, 'MaybeStmt')
    assert.equal(read('foo() ' + block(block('.bar()')) + '.write(o0)').chain[1].body[0].type, 'MaybeTail')
    assert.throws(() => read('maybe(0.5) {'.repeat(513) + '.bar()' + '}'.repeat(513)),
        error => error instanceof SyntaxError && /Maximum nesting/.test(error.message))
})

test('arrow delimiters ignore inherited template and control flags', () => {
    for (const [key, first] of [['template', '(x + y)'], ['control', '`value=${x}`']]) {
        const original = Object.getOwnPropertyDescriptor(Object.prototype, key)
        try {
            Object.defineProperty(Object.prototype, key, {
                configurable: true,
                get() { throw new Error(`read inherited ${key}`) }
            })
            assert.equal(scanArrowSource(first + ', next', 0, assert.fail).end, first.length)
        } finally {
            if (original) Object.defineProperty(Object.prototype, key, original)
            else delete Object.prototype[key]
        }
    }
})

test('arrow division after a keyword property preserves the next DSL argument', () => {
    for (const property of ['obj.return', 'a?.in', 'obj. new', 'a?. /* c */ typeof', 'obj.delete', 'a?.return',
        '1..return', '1.5.in', 'obj2.new']) {
        const expr = property + ' / 2'
        const [arrow, comma, next] = lex('() => ' + expr + ', seed: 1 / 2')
        assert.equal(arrow.type, 'FUNC')
        assert.equal(arrow.lexeme, expr)
        assert.equal(comma.lexeme, ',')
        assert.equal(next.lexeme, 'seed')
    }

    const visits = []
    scanArrowSource('obj?. /* c */ in / 2', 0, null, (value, operand) => visits.push([value, operand]))
    assert.deepEqual(visits, [['obj', true], ['?.', false], ['in', false], ['/', false], ['2', true]])
})

test('arrow scanning distinguishes a control statement from a keyword method call', () => {
    for (const expr of [
        '{ if (ok) /[)]/.test(s) }', '{ while (f(x)) /[)]/.test(s) }',
        '{ for (const s of items) /[)]/.test(s) }', 'obj.if(ok) / 2', 'obj?.while(ok) / 2'
    ]) {
        const [arrow, comma, next] = lex('() => ' + expr + ', seed: 1 / 2')
        assert.equal(arrow.lexeme, expr)
        assert.equal(comma.lexeme, ',')
        assert.equal(next.lexeme, 'seed')
    }
})

test('arrow keywords outside member access still allow regular expression operands', () => {
    for (const expr of [
        '{ return /a,/ }', 'typeof /a)/', 'a in /b,/', 'void /a,/', 'obj.x in /a,/',
        '[...await /a]/]', 'foo(...void /a)/)', '(1. in /a)/)', '[.../a]/]'
    ]) {
        const [arrow, comma] = lex('() => ' + expr + ', seed: 1')
        assert.equal(arrow.lexeme, expr)
        assert.equal(comma.lexeme, ',')
    }
})

test('an unfinished regular expression cannot consume the next DSL line', () => {
    for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
        const first = '/abc\\'
        const text = first + newline + 'xyz/;'
        assert.equal(scanArrowSource(text, 0, assert.fail).end, first.length)
    }
    const complete = '/a\\/b/.test(s)'
    assert.equal(scanArrowSource(complete, 0, assert.fail).end, complete.length)
})

test('deferred unary plus checks numeric values and preserves their sign', () => {
    const expr = arg => parse(lex('search synth\nfoo(' + arg + ').write(o0)')).plans[0].chain[0].args[0]
    assert.equal(expr('+pick(1, 2)').op, '+')
    assert.throws(() => resolveRandom(expr('+pick("a", "b")'), { seed: 1 }), RandomCallError)
    assert.equal(resolveRandom(expr('+pick(3, 3)'), { seed: 1 }).value, 3)
    assert.equal(resolveRandom(expr('-pick(3, 3)'), { seed: 1 }).value, -3)
})

test('unary plus keeps the seeded draw path of a numeric expression', () => {
    const draw = sign => {
        const program = parse(lex('search synth\nnoise(' + sign + 'rand(1, 10)).write(o0)'))
        return resolveRandom(program.plans[0].chain[0].args[0], { seed: 3, key: 'scale' }).value
    }
    assert.equal(draw('+'), draw(''))
})

test('the random resolver checks the unary operator', () => {
    const unary = op => resolveRandom({ type: 'Unary', op, arg: { type: 'Number', value: 5 } })
    assert.equal(unary('+').value, 5)
    assert.equal(unary('-').value, -5)
    assert.throws(() => unary('~'), RandomCallError)
})

test('replacement ranges exclude enum section dividers and retain zero', () => {
    const spec = { args: [{ name: 'kind', type: 'int', choices: { group: null, a: 0, b: 1 } }] }
    const prediction = predictReplacement('synth.noise', spec, { kind: 5 }, null)
    assert.deepEqual(prediction.ranges[0].choices, [0, 1])
})

test('unescaped carriage returns terminate single-line strings in DSL and arrow expressions', () => {
    for (const prefix of ['', '() => ']) {
        for (const quote of ['"', "'"]) {
            const start = prefix + quote + 'one'
            for (const end of ['\r', '\r\n', '\n']) {
                assert.throws(() => lex(start + end + 'two' + quote), error => {
                    assert.equal(error.diagnostic.code, 'L002')
                    assert.deepEqual(error.diagnostic.location, { line: 1, column: prefix.length + 1 })
                    assert.deepEqual(error.diagnostic.span, { start: prefix.length, end: start.length })
                    return true
                })
            }
            const continued = quote + 'one\\\rtwo' + quote
            assert.equal(lex(prefix + continued)[0].lexeme, prefix ? continued : continued.slice(1, -1))
        }
    }
})

test('bare CR counts as one column and CRLF advances one line around multiline tokens', () => {
    for (const prefix of ['x\ry', '/*x\ry*/', '"""x\ry"""', '() => `x\ry`']) {
        for (const source of [prefix, prefix.replace('\r', '\r\n')]) {
            const token = lex(source + ';').at(-2)
            const line = source.includes('\n') ? 2 : 1
            const column = source.length - source.lastIndexOf('\n')
            assert.equal(token.lexeme, ';')
            assert.deepEqual([token.line, token.col], [line, column])
            assert.deepEqual(token.position, { line, column, start: source.length, end: source.length + 1 })
        }
    }
})

test('bare carriage returns occupy one safe column in diagnostic source and context', () => {
    const source = 'x\ry\r\t"one\rtwo"\r\nz\rw'
    assert.throws(() => lex(source), error => {
        assert.equal(error.diagnostic.code, 'L002')
        const formatted = formatDslError(source, error)
        assert.doesNotMatch(formatted, /\r/)
        assert.deepEqual(formatted.split('\n').slice(1), [
            '  --> line 1, column 6',
            '',
            '  1 | x y \t"one two"',
            '          \t^-- error here',
            '  2 | z w'
        ])
        return true
    })
})

test('diagnostic coordinates start at one and Windows lines render without carriage returns', () => {
    for (const location of ['line 0 col 1', 'line 1 column 0']) {
        const error = new SyntaxError('bad at ' + location)
        assert.equal(isDslSyntaxError(error), false)
        assert.doesNotMatch(formatDslError('source', error), /source|\^/)
    }
    assert.equal(formatDslError('source', new SyntaxError('bad at line 1 column 0')), 'SyntaxError: bad')
    const error = new SyntaxError('bad at line 2 col 2')
    assert.equal(formatDslError('a\r\nbc\r\nd', error), formatDslError('a\nbc\nd', error))
})

test('unparse parenthesizes non-finite Number nodes inside Binary and Unary expressions', () => {
    const compiled = compile('search synth\nscene(mesh("box", pos: [0, 0, 0])).write(o0)\nrender(o0)')
    compiled.vars = [{
        name: 'expr',
        expr: { type: 'Binary', op: '/', left: { type: 'Number', value: 2 }, right: { type: 'Number', value: Infinity } }
    }]
    compiled.plans[0].chain[0].args._ast.args[0].kwargs.pos.elements = [
        { type: 'Binary', op: '%', left: { type: 'Number', value: 2 }, right: { type: 'Number', value: Infinity } },
        { type: 'Unary', op: '-', arg: { type: 'Number', value: Number.NaN } },
        { type: 'Unary', op: '-', arg: { type: 'Number', value: -Infinity } }
    ]
    const text = unparse(compiled)
    assert.ok(text.includes('let expr = 2 / (1 / 0)'), `expected parenthesized let expression, got:\n${text}`)
    assert.ok(text.includes('[2 % (1 / 0), -(0 / 0), -(-1 / 0)]'), `expected parenthesized non-finite operands, got:\n${text}`)
    assert.equal(unparse(compile(text)), text)
})

test('automation finite-number diagnostics report NaN for modulo-by-zero consistently with Infinity', () => {
    const ops = {
        'synth.noise': { name: 'noise', args: [{ name: 'scale', type: 'float', default: 1 }] }
    }
    const starters = new Set(['synth.noise'])
    withOpsMap(ops, () => withStarterOps(starters, () => {
        for (const [source, expectedPrefix] of [
            ['search synth\nnoise(scale: osc(speed: 1 % 0)).write(o0)\nrender(o0)', 'osc() speed must resolve to a finite number'],
            ['search synth\nnoise(scale: midi(channel: 1, min: 1 % 0)).write(o0)\nrender(o0)', 'midi() min must resolve to a finite number'],
            ['search synth\nnoise(scale: audio(band: audioBand.low, min: 1 % 0)).write(o0)\nrender(o0)', 'audio() min must resolve to a finite number']
        ]) {
            const result = compile(source)
            const diag = result.diagnostics.find(d => d.code === 'S002')
            assert.ok(diag, `expected S002 for ${source}`)
            assert.equal(diag.identifier, 'NaN')
            assert.equal(diag.message, `${expectedPrefix}: 'NaN'`)
        }
    }))
})

test('part declarations accept inline comments and preserve trailing comments before closing brace', () => {
    const withInline = compile(`search synth
part /* pre */ p /* brace */ {
    scene(mesh("box")).write(o0)
    // trailing in part
}
use(p)
render(o0)`)
    assert.deepEqual(withInline.diagnostics, [])
    const text = unparse(withInline)
    assert.ok(text.includes('/* pre */'), `expected /* pre */ in:\n${text}`)
    assert.ok(text.includes('/* brace */'), `expected /* brace */ in:\n${text}`)
    assert.ok(text.includes('// trailing in part'), `expected trailing part comment in:\n${text}`)
    assert.equal(unparse(compile(text)), text)

    const emptyPart = compile(`search synth
part empty {
    // only comment
}
scene(mesh("box")).write(o0)
render(o0)`)
    assert.deepEqual(emptyPart.diagnostics, [])
    const emptyText = unparse(emptyPart)
    assert.ok(emptyText.includes('// only comment'), `expected comment in empty part:\n${emptyText}`)
    assert.equal(unparse(compile(emptyText)), emptyText)
})

test('maybe statements and chain tails accept inline comments around probability and braces', () => {
    const stmt = compile(`search synth
maybe /* a */ (/* b */ 1 /* c */) /* d */ {
    scene(mesh("box")).write(o0)
}
render(o0)`)
    assert.deepEqual(stmt.diagnostics, [])
    const stmtText = unparse(stmt)
    for (const marker of ['/* a */', '/* b */', '/* c */', '/* d */']) {
        assert.ok(stmtText.includes(marker), `expected ${marker} in:\n${stmtText}`)
    }
    assert.equal(unparse(compile(stmtText)), stmtText)

    const ops = {
        'synth.noise': { name: 'noise', args: [{ name: 'scale', type: 'float', default: 1 }] },
        'filter.blur': { name: 'blur', args: [{ name: 'radius', type: 'float', default: 1 }] }
    }
    const starters = new Set(['synth.noise'])
    withOpsMap(ops, () => withStarterOps(starters, () => {
        const tail = compile(`search synth, filter
noise().maybe /* a */ (/* b */ 1 /* c */) /* d */ {
    .blur()
    // tail end
}.write(o0)
render(o0)`)
        assert.deepEqual(tail.diagnostics, [])
        const tailText = unparse(tail)
        for (const marker of ['/* a */', '/* b */', '/* c */', '/* d */', '// tail end']) {
            assert.ok(tailText.includes(marker), `expected ${marker} in:\n${tailText}`)
        }
        assert.equal(unparse(compile(tailText)), tailText)
    }))
})

test('let, grouped arithmetic, render, write, and write3d accept inline comments', () => {
    const src = `search synth
let /* name */ x /* eq */ = /* val */ (/* lp */ 1 + /* plus */ 2 /* rp */)
scene(mesh("box", pos: [- /* neg */ x, 0, 0])).write(/* target */ o0, /* id */ _id: "out" /* end */)
render(/* out */ o0 /* done */)`
    const compiled = compile(src)
    assert.deepEqual(compiled.diagnostics, [])
    const ast3d = parse(lex('search synth\nscene(mesh("box")).write3d(/* v */ vol0, /* g */ geo0, /* id */ _id: "v" /* end */)\nrender(o0)'))
    assert.equal(ast3d.plans[0].write3d.tex3d.name, 'vol0')
    assert.equal(ast3d.plans[0].write3d.geo.name, 'geo0')
    assert.equal(ast3d.plans[0].chain[1]._id.value, 'v')
})

test('subchain preserves trailing comments before closing brace through parse and unparse', () => {
    const ops = {
        'synth.noise': { name: 'noise', args: [{ name: 'scale', type: 'float', default: 1 }] },
        'filter.blur': { name: 'blur', args: [{ name: 'radius', type: 'float', default: 1 }] }
    }
    const starters = new Set(['synth.noise'])
    withOpsMap(ops, () => withStarterOps(starters, () => {
        const compiled = compile(`search synth, filter
part p {
    noise().subchain(name: "fx") {
        .blur()
        // subchain end
    }.write(o0)
}
use(p)
render(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        const text = unparse(compiled)
        assert.ok(text.includes('// subchain end'), `expected trailing subchain comment in:\n${text}`)
        assert.equal(unparse(compile(text)), text)
    }))
})

test('expression calls, object literals, return, write, and render accept inline comments', () => {
    const compiled = compile(`search synth
let p = vec3 /* pre */ (1, 2, 3)
scene(mesh /* call */ ("box", pos: p)).write /* w */ (o0)
render /* r */ (o0)`)
    assert.deepEqual(compiled.diagnostics, [])

    const objAst = parse(lex(`search synth
scene(mesh("box", data: { a /* c1 */ : 1, b /* c2 */ : 2 })).write3d /* w3 */ (vol0, geo0)
render(o0)`))
    const dataObj = objAst.plans[0].chain[0].args[0].kwargs.data
    assert.equal(dataObj.type, 'Object')
    assert.equal(dataObj.properties.a.value, 1)
    assert.equal(dataObj.properties.b.value, 2)

    const retAst = parse(lex(`search synth
if (1) {
    return /* val */ 1
}
if (1) {
    return
    // keep trailing
}
scene(mesh("box")).write(o0)
render(o0)`))
    assert.equal(retAst.plans[0].then[0].type, 'Return')
    assert.equal(retAst.plans[0].then[0].value.value, 1)
    assert.equal(retAst.plans[1].then[0].type, 'Return')
    assert.equal(retAst.plans[1].then[0].value, undefined)
    assert.deepEqual(retAst.plans[1].then.trailingComments, ['// keep trailing'])
})

test('scene assignment and inline namespace diagnostics still trigger through comments, objects, and groups', () => {
    assert.throws(
        () => parse(lex('search synth\nnd.noise /* c */ ().write(o0)\nrender(o0)')),
        (err) => err.diagnostic?.code === 'P007' && /Inline namespace syntax 'nd\.noise\(\)'/.test(err.message)
    )
    assert.throws(
        () => parse(lex('search synth\nscene(mesh("box", data: { a: x = 1 })).write(o0)\nrender(o0)')),
        (err) => err.diagnostic?.code === 'P001' && /Cannot assign to 'x' inside scene\(\)/.test(err.message)
    )
    assert.throws(
        () => parse(lex('search synth\nscene(mesh("box", pos: x /* c */ = 1)).write(o0)\nrender(o0)')),
        (err) => err.diagnostic?.code === 'P001' && /Cannot assign to 'x' inside scene\(\)/.test(err.message)
    )
    assert.throws(
        () => parse(lex('search synth\nscene(iterate(i: 2, mesh("box", pos: (i = 1)))).write(o0)\nrender(o0)')),
        (err) => err.diagnostic?.code === 'P001' && /Cannot assign to 'i'; iterate\(\) binders are immutable/.test(err.message)
    )
})

test('parser rejects buffer views posing as scene tokens before reading their fields', () => {
    const tokens = lex('search synth\nscene(mesh("box")).write(o0)\nrender(o0)')
    const index = tokens.findIndex(token => token.lexeme === 'scene')
    for (const view of [new Uint8Array(1), new DataView(new ArrayBuffer(1))]) {
        Object.defineProperty(view, 'type', { get() { throw new Error('read type') } })
        tokens[index] = view
        assert.throws(() => parse(tokens), err => err.diagnostic?.code === 'P001' &&
            err.message === `Invalid token at index ${index}`)
    }
})

test('parser ignores buffer views posing as options or token positions', () => {
    const view = new DataView(new ArrayBuffer(1))
    Object.defineProperties(view, {
        subchainArguments: { get() { throw new Error('read subchainArguments') } },
        line: { get() { throw new Error('read line') } }
    })
    const token = { type: 'RPAREN', lexeme: ')', line: 2, col: 3, position: view }
    assert.throws(() => parse([token], view), err => err.diagnostic?.code === 'P001' &&
        err.diagnostic.location?.line === 2 && err.diagnostic.location.column === 3 && err.diagnostic.span === null)
})

test('parser rejects prototype-inherited tokens and ignores inherited diagnostic locations', () => {
    assert.throws(
        () => parse([Object.create({ type: 'EOF', lexeme: '', line: 9, col: 9 })]),
        (err) => err.diagnostic?.code === 'P001' && /Invalid token at index 0/.test(err.message)
    )
    const spoofed = Object.assign(
        Object.create({ line: 99, col: 88, position: { line: 99, column: 88, start: 0, end: 1 } }),
        { type: 'RPAREN', lexeme: ')' }
    )
    assert.throws(
        () => parse([spoofed, { type: 'EOF', lexeme: '' }]),
        (err) => err.diagnostic?.code === 'P001' && err.diagnostic.location === null && err.diagnostic.span === null
    )
})

test('draws joinKey omits segments that format to empty strings', () => {
    assert.equal(joinKey('a', { toString: () => '' }, 'b'), 'a/b')
    assert.equal(joinKey('', null, undefined, 'x', 0), 'x/0')
})

function withInheritedArraySetter(fn) {
    const length = Array.prototype.length
    const original = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') },
        })
        return fn()
    } finally {
        if (original) Object.defineProperty(Array.prototype, '0', original)
        else delete Array.prototype[0]
        Array.prototype.length = length
    }
}

test('lexer keeps the first token and its position under inherited array setters', () => {
    const [first] = withInheritedArraySetter(() => lex('render(o0)'))
    assert.equal(first.type, 'RENDER')
    assert.deepEqual(first.position, { line: 1, column: 1, start: 0, end: 6 })
})

for (const source of ['(a + b)', '`value ${a + b}`']) {
    test('arrow delimiters own their stack slots in ' + source, () => {
        const result = withInheritedArraySetter(() => scanArrowSource(source + ', next', 0, assert.fail))
        assert.deepEqual(result, { end: source.length, hasContent: true })
    })
}

test('transform preserves compatible replacement order and preflight under inherited array setters', () => {
    const program = { plans: [{ chain: [{ op: 'synth.solid', temp: 0 }, { op: 'filter.blur', temp: 1 }] }] }
    withOpsMap({ 'filter.blur': { args: [] }, 'filter.invert': { args: [] } }, () => {
        const result = withInheritedArraySetter(() => getCompatibleReplacements(program, 1, { preflight: true }))
        assert.equal(result.success, true)
        assert.deepEqual(result.compatible, ['filter.blur', 'filter.invert'])
        assert.deepEqual(result.blocked, [])
    })
})

test('transform replaces a shared let without losing its individual uses to inherited slots', () => {
    const ops = { 'synth.noise': { name: 'noise', args: [] }, 'synth.solid': { name: 'solid', args: [] } }
    withOpsMap(ops, () => withStarterOps(new Set(Object.keys(ops)), () => {
        const source = 'search synth\nlet base = noise()\nbase().write(o0)\nbase().write(o1)\nrender(o1)'
        const original = compile(source)
        assert.deepEqual(original.diagnostics, [])
        const step = original.plans[0].chain[0].temp
        const result = withInheritedArraySetter(() => replaceEffect(original, step, 'synth.solid'))
        assert.equal(result.success, true, result.error)
        assert.deepEqual(result.program.plans.map(plan => plan.chain[0].op), ['synth.solid', 'synth.solid'])
        assert.equal(original.plans[0].chain[0].op, 'synth.noise')
    }))
})
