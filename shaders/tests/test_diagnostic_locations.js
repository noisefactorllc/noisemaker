import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, lex, parse, validate } from '../src/lang/index.js'
import { formatDslError, isDslSyntaxError } from '../src/lang/error-formatter.js'
import { copySourceLocation, diagnosticLocation, rememberSourceLocation } from '../src/lang/diagnostics.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'

// Independent oracle: the source-derived span of the token whose one-based
// coordinates are (line, column), per the documented convention (LF-only line
// breaks; CR and tabs each occupy one column; UTF-16 code-unit columns).
const sourcePosition = (source, line, column) => {
    const matches = lex(source).filter(token => token.position.line === line && token.position.column === column)
    assert.equal(matches.length, 1)
    return { start: matches[0].position.start, end: matches[0].position.end }
}

test('formatting uses source locations after multiline functions and without a message suffix', () => {
    for (const [source, line, column] of [
        ['search synth\nlet speed = () => (1\n + 2); @', 3, 8],
        ['search synth\nlet x = () => (1\n + 2); render o0', 3, 15],
        ['search synth\nlet x = () => (1\n + 2); read(o0).audio(wrong:1).write(o1)', 3, 17],
        ['search synth\nrender(1)', 2, 8]
    ]) {
        assert.throws(() => compile(source), error => {
            assert.ok(isDslSyntaxError(error))
            const formatted = formatDslError(source, error, { contextLines: 0 }).split('\n')
            assert.doesNotMatch(formatted[0], /at line \d+ col/)
            assert.equal(formatted[1], '  --> line ' + line + ', column ' + column)
            assert.equal(formatted[3], '  ' + line + ' | ' + source.split('\n')[line - 1])
            assert.equal(formatted[4].indexOf('^'), 6 + column - 1)
            return true
        })
    }
})

test('formatting keeps tabs aligned before a rejected token and at end of input', () => {
    for (const [line, column, padding] of [
        ['\t\trender(1)', 10, '\t\t       '],
        [' \trender(\t1)', 11, ' \t       \t'],
        ['\trender(o0', 11, '\t         ']
    ]) {
        const source = 'search synth\r\n' + line
        assert.throws(() => compile(source), error => {
            assert.deepEqual(error.diagnostic.location, { line: 2, column })
            const lines = formatDslError(source, error, { contextLines: 0 }).split('\n')
            assert.equal(lines[3], '  2 | ' + line)
            assert.equal(lines[4], '      ' + padding + '^-- error here')
            return true
        })
    }
})

test('incomplete diagnostic metadata falls back to a legacy syntax error location', () => {
    const error = new SyntaxError('Expected expression at line 1 col 4')
    error.diagnostic = { location: { line: 2 } }
    assert.ok(isDslSyntaxError(error))
    assert.match(formatDslError('abc', error), /--> line 1, column 4/)
    assert.equal(isDslSyntaxError(new Error(error.message)), false)
})

registerOp('synth.diagProbe', { name: 'diagProbe', args: [] })
registerStarterOps(['synth.diagProbe'])
registerOp('synth.diagFilter', { name: 'diagFilter', args: [] })

test('AST locations and diagnostics agree after multiline functions', () => {
    const prefix = 'search synth\nlet x = () => (1\n + 2); '
    const program = parse(lex(prefix + 'read(123).write(o0)'))
    assert.deepEqual(program.plans[0].chain[0].loc, { line: 3, col: 8 })
    assert.deepEqual(validate(program).diagnostics.map(d => d.location), [
        { line: 3, column: 8 }, { line: 3, column: 18 }
    ])
    for (const [suffix, column] of [['use().write(o0)', 8], ['let y = "one" + 1', 16]]) {
        assert.throws(() => compile(prefix + suffix), error => {
            assert.deepEqual(error.diagnostic.location, { line: 3, column })
            assert.equal(error.diagnostic.span, null)
            return true
        })
    }
    const source = 'search synth\nlet x = () => (1\r\n + 2);\r\n\t/*😀*/ read(123).write(o0)'
    assert.deepEqual(compile(source).diagnostics.map(d => d.location), [
        { line: 4, column: 9 }, { line: 4, column: 19 }
    ])
})

test('edited AST coordinates and manual token locations take precedence over stale data', () => {
    const source = 'search synth\nlet x = () => (1\n + 2); missing().write(o0)'
    const program = parse(lex(source))
    const loc = program.plans[0].chain[0].loc
    Object.assign(loc, { line: 9, col: 19 })
    assert.deepEqual(validate(program).diagnostics[0].location, { line: 9, column: 19 })

    const tokens = lex('search synth\nmissing().write(o0)').map(token => ({ ...token }))
    tokens.find(t => t.lexeme === 'missing').position = { line: 99, column: 101, start: -1, end: -4 }
    assert.deepEqual(validate(parse(tokens)).diagnostics[0].location, { line: 2, column: 1 })
})

test('qualified enum spans require valid source positions at both ends', () => {
    const source = 'search synth\nlet wave = osc(type: oscKind.sine)'
    const tokens = lex(source)
    const member = input => parse(input).vars[0].expr.oscType
    const original = member(tokens)
    assert.deepEqual(original, { type: 'Member', path: ['oscKind', 'sine'] })
    assert.equal(source.slice(original.position.start, original.position.end), 'oscKind.sine')

    const stale = tokens.map(t => t.lexeme === 'sine' ? { ...t, position: tokens[0].position } : t)
    assert.equal(member(stale).position, undefined)
    for (const segment of ['sine', 'oscKind']) {
        for (const position of [undefined, { line: 1, column: 1, start: -1, end: -1 }]) {
            const mixed = tokens.map(t => t.lexeme === segment ? { ...t, position } : t)
            const parsed = member(mixed)
            assert.deepEqual(parsed, original)
            assert.equal(parsed.position, undefined)
        }
    }
})

test('malformed structured locations cannot break legacy error formatting', () => {
    const error = new SyntaxError('bad token at line 1 col 2')
    const expected = formatDslError('abc', error)
    error.diagnostic = { location: { line: 1, column: Number.MAX_SAFE_INTEGER } }
    assert.equal(formatDslError('abc', error), expected)
    Object.defineProperty(error, 'diagnostic', { get() { throw new Error('unavailable') } })
    assert.equal(formatDslError('abc', error), expected)
    assert.ok(isDslSyntaxError(error))
})

test('compile preserves exact read and write diagnostic columns through JSON', () => {
    const result = compile('search synth\n  read(123).write(o0)')
    assert.deepEqual(result.diagnostics.map(({ code, location }) => ({ code, location })), [
        { code: 'S001', location: { line: 2, column: 3 } },
        { code: 'S005', location: { line: 2, column: 13 } }
    ])
    assert.deepEqual(JSON.parse(JSON.stringify(result)).diagnostics.map(d => d.location), [
        { line: 2, column: 3 },
        { line: 2, column: 13 }
    ])
})

test('compile locates an inline read after blank lines and indentation', () => {
    const result = compile('search synth\n\n    diagProbe().read(o0).write(o1)')
    assert.equal(result.diagnostics.length, 1)
    assert.deepEqual(result.diagnostics[0], {
        code: 'S001',
        message: "read() is a starter node and cannot be chained inline. Use standalone read() to start a new chain.: '[Read]'",
        severity: 'error',
        nodeId: undefined,
        location: { line: 3, column: 17 },
        identifier: '[Read]'
    })
})

test('validate preserves an explicit column on caller-supplied AST locations', () => {
    const ast = parse(lex('search synth\n  read(123).write(o0)'))
    ast.plans[0].chain[0].loc.column = 9
    const result = validate(ast)
    assert.deepEqual(result.diagnostics[0].location, { line: 2, column: 9 })
})

test('compile reports the location of an unknown call', () => {
    const result = compile('search synth\n  missing().write(o0)')
    const diagnostic = result.diagnostics.find(d => d.identifier === 'missing')
    assert.equal(diagnostic.code, 'S001')
    assert.deepEqual(diagnostic.location, { line: 2, column: 3 })
})

test('valid source retains its compiled effect and builtin indexes', () => {
    const result = compile('search synth\n  diagProbe().write(o0)')
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(result.plans[0].chain, [
        { op: 'synth.diagProbe', args: {}, from: null, temp: 0, occurrence: 'diagProbe_1', keyName: 'diagProbe_1' },
        { op: '_write', args: { tex: { kind: 'output', name: 'o0' } }, from: 0, temp: 1, builtin: true }
    ])
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'plans', 'render', 'searchNamespaces', 'vars'])
})

test('carriage returns end line comments without changing diagnostic coordinates', () => {
    for (const end of ['\r', '\r\n', '\n']) {
        const [comment, call] = lex('// hello' + end + 'noise()')
        assert.equal(comment.lexeme, '// hello')
        assert.equal(call.lexeme, 'noise')
        assert.equal(call.position.line, end === '\r' ? 1 : 2)
        assert.equal(call.position.column, end === '\r' ? 10 : 1)
    }
})

test('arrow lexing keeps regex delimiters and nested template text inside the expression', () => {
    for (const expr of ['/[")]/.test(x)', '`a ${`b ), ${n}`} c`', 'x / y / 2', '(a ? /[)]/ : /[(]/)']) {
        const [arrow, comma] = lex('() => ' + expr + ', next')
        assert.equal(arrow.lexeme, expr)
        assert.equal(comma.lexeme, ',')
    }
})

test('hex colors require a token boundary and member dots tolerate comments', () => {
    assert.throws(() => lex('#fffxyz'), SyntaxError)
    assert.equal(lex('#fff,')[0].type, 'HEX')
    assert.equal(lex('foo./*c*/o8')[3].type, lex('foo.o8')[2].type)
    assert.throws(() => lex('/*c*/o8'), /out of range/)
})

test('carriage returns end arrow comments and ungrouped expressions', () => {
    const [arrow, next] = lex('() => (1 // x\r + 2)\rnoise()')
    assert.equal(arrow.lexeme, '(1 // x\r + 2)')
    assert.equal(next.lexeme, 'noise')
})

test('quoted strings preserve escaped CRLF and the following token position', () => {
    for (const quote of ['"', "'"]) {
        const text = 'one\\\r\ntwo'
        const literal = quote + text + quote
        const [string, next] = lex(literal + ' x')
        assert.equal(string.lexeme, text)
        assert.deepEqual(next.position, { line: 2, column: 6, start: literal.length + 1, end: literal.length + 2 })
        assert.equal(next.line, 2)
        assert.equal(next.col, 6)
        for (const separator of ['\r\n', '\\\\\r\n']) {
            assert.throws(() => lex(quote + 'one' + separator + 'two' + quote), error => error.diagnostic?.code === 'L002')
        }
    }
})

test('arrow strings keep escaped CRLF and locate the next mismatched delimiter', () => {
    for (const quote of ["'", '"']) {
        const prefix = 'search synth\r\nlet x = () => ('
        const body = quote + 'one\\\r\ntwo' + quote + '.length'
        const source = prefix + body
        assert.equal(compile(source + ')').vars[0].expr.src, '(' + body + ')')
        assert.throws(() => compile(source + ']'), error => {
            assert.equal(error.diagnostic.code, 'L001')
            assert.match(error.message, /Mismatched ']' in arrow function at line 3 col 12/)
            assert.deepEqual(error.diagnostic.location, { line: 3, column: 12 })
            assert.deepEqual(error.diagnostic.span, { start: source.length, end: source.length + 1 })
            return true
        })
        for (const suffix of ['\r\n', '\\\\\r\n']) {
            assert.throws(() => lex(prefix + quote + 'one' + suffix + 'two' + quote + ')'),
                error => error.diagnostic?.code === 'L002')
        }
    }
})

const lexerFailures = [
    {
        name: 'unexpected supplementary character spans both UTF-16 code units',
        source: '// 😀\r\n\t💡', code: 'L001',
        message: "Unexpected character '💡' at line 2 col 2",
        location: { line: 2, column: 2 }, span: { start: 8, end: 10 }
    },
    {
        name: 'unexpected lone high surrogate spans only itself',
        source: 'a\ud834b', code: 'L001',
        message: "Unexpected character '\ud834' at line 1 col 2",
        location: { line: 1, column: 2 }, span: { start: 1, end: 2 }
    },
    {
        name: 'unexpected character after CRLF, tab, and UTF-16 text',
        source: '// 😀\r\n\t@', code: 'L001',
        message: "Unexpected character '@' at line 2 col 2",
        location: { line: 2, column: 2 }, span: { start: 8, end: 9 }
    },
    {
        name: 'unterminated double-quoted string at EOF',
        source: '"abc', code: 'L002',
        message: 'Unterminated string literal at line 1 col 1',
        location: { line: 1, column: 1 }, span: { start: 0, end: 4 }
    },
    {
        name: 'unterminated single-quoted string at LF',
        source: " 'abc\nnext", code: 'L002',
        message: 'Unterminated string literal at line 1 col 2',
        location: { line: 1, column: 2 }, span: { start: 1, end: 5 }
    },
    {
        name: 'unterminated triple-quoted string across lines',
        source: '\n  """a\nb', code: 'L002',
        message: 'Unterminated triple-quoted string at line 2 col 3',
        location: { line: 2, column: 3 }, span: { start: 3, end: 9 }
    },
    {
        name: 'unterminated block comment across lines',
        source: '\n /* a\nb', code: 'L003',
        message: 'Unterminated comment at line 2 col 2',
        location: { line: 2, column: 2 }, span: { start: 2, end: 8 }
    },
    {
        name: 'out-of-range output reference',
        source: 'search synth\nrender(o99)', code: 'L004',
        message: "Output surface reference 'o99' is out of range; expected o0-o7 at line 2 col 8",
        location: { line: 2, column: 8 }, span: { start: 20, end: 23 }
    },
    {
        name: 'UTF-16 columns after a string',
        source: '"😀" @', code: 'L001',
        message: "Unexpected character '@' at line 1 col 6",
        location: { line: 1, column: 6 }, span: { start: 5, end: 6 }
    },
    {
        name: 'source coordinates after a multiline function token',
        source: '() => (1\n + 2), @', code: 'L001',
        message: "Unexpected character '@' at line 2 col 8",
        location: { line: 2, column: 8 }, span: { start: 16, end: 17 }
    },
    {
        name: 'source coordinates after an escaped LF in a string',
        source: '"a\\\nb" @', code: 'L001',
        message: "Unexpected character '@' at line 2 col 4",
        location: { line: 2, column: 4 }, span: { start: 7, end: 8 }
    }
]

for (const { name, source, code, message, location, span } of lexerFailures) {
    test(`lexer diagnostic: ${name}`, () => {
        for (const entryPoint of [lex, compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.name, 'SyntaxError')
                assert.equal(error.message, message)
                assert.equal(String(error), `SyntaxError: ${message}`)
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                const expected = { code, stage: 'lexer', severity: 'error', message, location, span }
                assert.deepEqual(error.diagnostic, expected)
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), expected)
                return true
            })
        }
    })
}

test('structured lexer failures leave successful tokens unchanged', () => {
    assert.deepEqual(lex('/*x*/\nfoo.o99 "😀"'), [
        { type: 'COMMENT', lexeme: '/*x*/', line: 1, col: 1 },
        { type: 'IDENT', lexeme: 'foo', line: 2, col: 1 },
        { type: 'DOT', lexeme: '.', line: 2, col: 4 },
        { type: 'OUTPUT_REF', lexeme: 'o99', line: 2, col: 5 },
        { type: 'STRING', lexeme: '😀', line: 2, col: 9 },
        { type: 'EOF', lexeme: '', line: 2, col: 13 }
    ])
})


const parserExpectFailures = [
    ['opening parenthesis', 'search synth\nrender o0', 'P001', "Expect '(' at line 2 col 8", 2, 8],
    ['closing parenthesis at EOF', 'search synth\nrender(o0', 'P002', "Expect ')' at line 2 col 10", 2, 10],
    ['identifier', 'search synth\nlet = 1', 'P001', 'Expected identifier at line 2 col 5', 2, 5],
    ['assignment sign', 'search synth\nlet x 1', 'P001', "Expect '=' at line 2 col 7", 2, 7],
    ['block opening', 'search synth\nif(true) return 1', 'P001', "Expect '{' at line 2 col 10", 2, 10],
    ['end of input', 'search synth\nrender(o0) xyz', 'P001', 'Expected end of input at line 2 col 12', 2, 12],
    ['call closing parenthesis', 'search synth\nfoo(1', 'P002', "Expect ')' at line 2 col 6", 2, 6],
    ['write3d separator', 'search synth\nfoo().write3d(tex3d0 geo0)', 'P001', "Expect ',' between tex3d and geo in write3d() at line 2 col 22", 2, 22],
    ['CRLF and tab', '// 😀\r\nsearch synth\r\n\trender(o0', 'P002', "Expect ')' at line 3 col 11", 3, 11],
    ['UTF-16 column', 'search synth\nlet x = "😀"; render o0', 'P001', "Expect '(' at line 2 col 22", 2, 22]
]

for (const [name, source, code, message, line, column] of parserExpectFailures) {
    test(`parser expectation diagnostic: ${name}`, () => {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, message)
                assert.equal(String(error), `SyntaxError: ${message}`)
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                const expected = {
                    code, stage: 'parser', severity: 'error', message,
                    location: { line, column }, span: sourcePosition(source, line, column)
                }
                assert.deepEqual(error.diagnostic, expected)
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), expected)
                return true
            })
        }
    })
}

test('parser expectation diagnostics represent unavailable caller-token coordinates explicitly', () => {
    for (const coordinates of [{}, { line: 1 }, { line: 0, col: 1 }, { line: 1, col: NaN }]) {
        const tokens = lex('search synth\nrender o0').map(token => {
            if (token.type !== 'OUTPUT_REF') return token
            return { type: token.type, lexeme: token.lexeme, ...coordinates }
        })
        assert.throws(() => parse(tokens), error => {
            assert.equal(error.message, `Expect '(' at line ${coordinates.line} col ${coordinates.col}`)
            assert.deepEqual(error.diagnostic, {
                code: 'P001', stage: 'parser', severity: 'error', message: error.message,
                location: null, span: null
            })
            assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), error.diagnostic)
            return true
        })
    }
})

const automationFailures = [
    ['osc(type: oscKind.sine, bogus: 1)', "osc() unknown parameter 'bogus'", '. Valid: type, min, max, speed, offset, seed'],
    ['midi(1, 2, 3, 4, 5, 6)', 'midi() name, id, cc, nrpn, zone and members are keyword-only'],
    ['midi(bogus: 1)', "midi() unknown parameter 'bogus'", '. Valid: channel, mode, min, max, sensitivity, name, id, cc, nrpn, zone, members'],
    ['midi(1, 2, 3, 4, 5, channel: 1)', 'midi() has an excess positional argument'],
    ['midi()', "midi() requires 'channel' or 'zone' argument"],
    ['midi(1, zone: 1)', "midi() 'channel' and 'zone' are mutually exclusive"],
    ['midi(1, members: 2)', "midi() 'members' requires 'zone'"],
    ['midi(1, id: "port")', "midi() 'id' requires readable 'name'"],
    ['midi(1, name: 1)', "midi() 'name' requires a quoted string"],
    ['midi(1, name: "")', "midi() 'name' must not be empty"],
    ['midi(1, name: "port", id: 1)', "midi() 'id' requires a quoted string"],
    ['midi(1, name: "port", id: "")', "midi() 'id' must not be empty"],
    ['audio(1, 2, 3, 4)', 'audio() channel, name and id are keyword-only'],
    ['audio(bogus: 1)', "audio() unknown parameter 'bogus'", '. Valid: band, min, max, channel, name, id'],
    ['audio(1, 2, 3, band: 1)', 'audio() has an excess positional argument'],
    ['audio()', "audio() requires 'band' argument"],
    ['audio(1, id: "device")', "audio() 'id' requires readable 'name'"],
    ['audio(1, name: "device")', "audio() selected device requires both 'name' and 'channel'"],
    ['audio(1, channel: 1, name: 1)', "audio() 'name' requires a quoted string"],
    ['audio(1, channel: 1, name: "")', "audio() 'name' must not be empty"],
    ['audio(1, channel: 1, name: "device", id: 1)', "audio() 'id' requires a quoted string"],
    ['audio(1, channel: 1, name: "device", id: "")', "audio() 'id' must not be empty"]
]

for (const [invocation, prefix, suffix = ''] of automationFailures) {
    test(`parser automation diagnostic: ${invocation}`, () => {
        const source = `search synth\nlet x = ${invocation}`
        const message = `${prefix} at line 2 col 9${suffix}`
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, message)
                assert.equal(String(error), `SyntaxError: ${message}`)
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                const expected = {
                    code: 'P003', stage: 'parser', severity: 'error', message,
                    location: { line: 2, column: 9 }, span: sourcePosition(source, 2, 9)
                }
                assert.deepEqual(error.diagnostic, expected)
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), expected)
                return true
            })
        }
    })
}

test('parser automation diagnostics locate invocation names after CRLF, tabs, and UTF-16 text', () => {
    const source = 'search synth\r\n\tlet x = "😀"; let y = midi()'
    for (const entryPoint of [source => parse(lex(source)), compile]) {
        assert.throws(() => entryPoint(source), error => {
            assert.equal(error.message, "midi() requires 'channel' or 'zone' argument at line 2 col 24")
            assert.deepEqual(error.diagnostic, {
                code: 'P003', stage: 'parser', severity: 'error', message: error.message,
                location: { line: 2, column: 24 }, span: sourcePosition(source, 2, 24)
            })
            return true
        })
    }
})

test('parser automation diagnostics preserve unavailable caller-token coordinates', () => {
    for (const invocation of ['osc(type: 1, bogus: 1)', 'midi()', 'audio()']) {
        for (const coordinates of [{}, { line: 1 }, { line: 0, col: 1 }, { line: 1, col: NaN }]) {
            const tokens = lex(`search synth\nlet x = ${invocation}`).map(token => {
                if (!['osc', 'midi', 'audio'].includes(token.lexeme)) return token
                return { type: token.type, lexeme: token.lexeme, ...coordinates }
            })
            assert.throws(() => parse(tokens), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.ok(error.message.includes(`at line ${coordinates.line} col ${coordinates.col}`))
                assert.deepEqual(error.diagnostic, {
                    code: 'P003', stage: 'parser', severity: 'error', message: error.message,
                    location: null, span: null
                })
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), error.diagnostic)
                return true
            })
        }
    }
})

test('valid automation invocations retain AST defaults and keys', () => {
    const source = 'search synth\nlet a = osc(); let b = midi(1); let c = audio(audioBand.low)'
    assert.deepEqual(parse(lex(source)).vars.map(variable => variable.expr), [
        {
            type: 'Oscillator', oscType: { type: 'Ident', name: 'sine' },
            min: { type: 'Number', value: 0 }, max: { type: 'Number', value: 1 },
            speed: { type: 'Number', value: 1 }, offset: { type: 'Number', value: 0 },
            seed: { type: 'Number', value: 1 }, loc: { line: 2, col: 9 }
        },
        {
            type: 'Midi', channel: { type: 'Number', value: 1, loc: { line: 2, col: 29 } },
            mode: { type: 'Ident', name: 'velocity' },
            min: { type: 'Number', value: 0 }, max: { type: 'Number', value: 1 },
            sensitivity: { type: 'Number', value: 1 }, cc: undefined, nrpn: undefined,
            zone: undefined, members: undefined, name: undefined, id: undefined,
            loc: { line: 2, col: 24 }
        },
        {
            type: 'Audio', band: { type: 'Member', path: ['audioBand', 'low'] },
            min: { type: 'Number', value: 0 }, max: { type: 'Number', value: 1 },
            channel: undefined, name: undefined, id: undefined, loc: { line: 2, col: 41 }
        }
    ])
})

const missingSearchMessage = "Missing required 'search' directive. Every program must start with 'search <namespace>, ...' to specify namespace search order."
const searchFailures = [
    ['empty program', '', missingSearchMessage, 1, 1],
    ['missing directive after statements', 'let x = 1', missingSearchMessage, 1, 10],
    ['duplicate directive', 'search synth search filter', 'Only one search directive is allowed per program at line 1 col 14', 1, 14],
    ['invalid namespace', 'search bogus', "Invalid namespace 'bogus' at line 1 col 8. Valid namespaces: io, classicNoisedeck, synth, mixer, filter, render, points, synth3d, filter3d, vj, tiles, nano, materials, flows, clouds, fractals, abstract, retro, scenery, wacky, user", 1, 8],
    ['missing first namespace', 'search', 'Expected namespace identifier after search at line 1 col 7', 1, 7],
    ['missing additional namespace', 'search synth,', 'Expected namespace identifier after comma at line 1 col 14', 1, 14],
    ['misplaced directive', 'let x = 1; search synth', "'search' directive must appear before other statements at line 1 col 12", 1, 12],
    ['nested directive', 'search synth\nif(true) { search filter }', "'search' directive is only allowed at the start of the program at line 2 col 12", 2, 12],
    ['CRLF and tab', '// 😀\r\n\tsearch 1', 'Expected namespace identifier after search at line 2 col 9', 2, 9],
    ['UTF-16 column', 'search synth\nlet x = "😀"; search filter', "'search' directive must appear before other statements at line 2 col 15", 2, 15]
]

for (const [name, source, message, line, column] of searchFailures) {
    test(`parser search diagnostic: ${name}`, () => {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, message)
                assert.equal(String(error), `SyntaxError: ${message}`)
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                const expected = {
                    code: 'P004', stage: 'parser', severity: 'error', message,
                    location: { line, column }, span: sourcePosition(source, line, column)
                }
                assert.deepEqual(error.diagnostic, expected)
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), expected)
                return true
            })
        }
    })
}

test('parser search diagnostics preserve unavailable caller-token coordinates', () => {
    for (const [, source] of searchFailures) {
        for (const coordinates of [{}, { line: 1 }, { line: 0, col: 1 }, { line: 1, col: NaN }]) {
            const tokens = lex(source).map(({ type, lexeme }) => ({ type, lexeme, ...coordinates }))
            assert.throws(() => parse(tokens), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.deepEqual(error.diagnostic, {
                    code: 'P004', stage: 'parser', severity: 'error', message: error.message,
                    location: null, span: null
                })
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), error.diagnostic)
                return true
            })
        }
    }
})

test('valid search directives retain namespace order, keyword namespaces, and compiled indexes', () => {
    const source = '/* leading */ search render, synth, synth; diagProbe().write(o0)'
    const ast = parse(lex(source))
    assert.deepEqual(ast.namespace.searchOrder, ['render', 'synth', 'synth'])
    const result = compile(source)
    assert.deepEqual(result.searchNamespaces, ['render', 'synth', 'synth'])
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(result.plans[0].chain, [
        { op: 'synth.diagProbe', args: {}, from: null, temp: 0, occurrence: 'diagProbe_1', keyName: 'diagProbe_1' },
        { op: '_write', args: { tex: { kind: 'output', name: 'o0' } }, from: 0, temp: 1, builtin: true }
    ])
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'plans', 'render', 'searchNamespaces', 'vars'])
})

const outputFailures = [
    ['invalid render target', 'search synth\nrender(1)', 'Expected output reference in render()', 2, 8],
    ['render target at EOF', 'search synth\nrender(', 'Expected output reference in render()', 2, 8],
    ['write in expression', 'search synth\nlet x = diagProbe().write(o0)', "'.write()' is only allowed in statement context at line 2 col 21", 2, 21],
    ['write3d in expression', 'search synth\nlet x = diagProbe().write3d(vol0, geo0)', "'.write()' is only allowed in statement context at line 2 col 21", 2, 21],
    ['missing write surface', 'search synth\ndiagProbe().write()', 'write() requires an explicit surface reference (e.g., o0, o1, xyz0, vel0, rgba0, mesh0, none) at line 2 col 19', 2, 19],
    ['write surface at EOF', 'search synth\ndiagProbe().write(', 'write() requires an explicit surface reference (e.g., o0, o1, xyz0, vel0, rgba0, mesh0, none) at line 2 col 19', 2, 19],
    ['invalid write surface', 'search synth\ndiagProbe().write(1)', 'write() requires an explicit surface reference (e.g., o0, o1, xyz0, vel0, rgba0, mesh0, none) at line 2 col 19', 2, 19],
    ['invalid write3d texture', 'search synth\ndiagProbe().write3d(1, geo0)', 'Expected tex3d reference in write3d() at line 2 col 21', 2, 21],
    ['write3d texture at EOF', 'search synth\ndiagProbe().write3d(', 'Expected tex3d reference in write3d() at line 2 col 21', 2, 21],
    ['invalid write3d geometry', 'search synth\ndiagProbe().write3d(vol0, 1)', 'Expected geo reference in write3d() at line 2 col 27', 2, 27],
    ['write3d geometry at EOF', 'search synth\ndiagProbe().write3d(vol0,', 'Expected geo reference in write3d() at line 2 col 26', 2, 26],
    ['CRLF and tab render target', '// 😀\r\nsearch synth\r\n\trender("😀")', 'Expected output reference in render()', 3, 9],
    ['UTF-16 render target column', 'search synth\nlet x = "😀"; render(none)', 'Expected output reference in render()', 2, 22]
]

for (const [name, source, message, line, column] of outputFailures) {
    test(`parser output diagnostic: ${name}`, () => {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, message)
                assert.equal(String(error), `SyntaxError: ${message}`)
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                const expected = {
                    code: 'P005', stage: 'parser', severity: 'error', message,
                    location: { line, column }, span: sourcePosition(source, line, column)
                }
                assert.deepEqual(error.diagnostic, expected)
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), expected)
                return true
            })
        }
    })
}

test('parser output diagnostics represent unavailable caller-token coordinates', () => {
    for (const [, source] of outputFailures) {
        for (const coordinates of [{}, { line: 1 }, { line: 0, col: 1 }, { line: 1, col: NaN }]) {
            const tokens = lex(source).map(({ type, lexeme }) => ({ type, lexeme, ...coordinates }))
            assert.throws(() => parse(tokens), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.deepEqual(error.diagnostic, {
                    code: 'P005', stage: 'parser', severity: 'error', message: error.message,
                    location: null, span: null
                })
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), error.diagnostic)
                return true
            })
        }
    }
})

test('output syntax preserves shared expectation diagnostic precedence', () => {
    const cases = [
        ['search synth\nrender o0', 'P001', "Expect '(' at line 2 col 8"],
        ['search synth\nrender(o0', 'P002', "Expect ')' at line 2 col 10"],
        ['search synth\nrender(o0) render(o1)', 'P001', 'Expected end of input at line 2 col 12'],
        ['search synth\ndiagProbe().write(o0', 'P002', "Expect ')' at line 2 col 21"],
        ['search synth\ndiagProbe().write3d(vol0 geo0)', 'P001', "Expect ',' between tex3d and geo in write3d() at line 2 col 26"]
    ]
    for (const [source, code, message] of cases) {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(error.message, message)
                assert.equal(error.diagnostic.code, code)
                return true
            })
        }
    }
})

test('valid output operations retain surface forms, render selection, and compiled indexes', () => {
    for (const [name, type] of [
        ['o0', 'OutputRef'], ['xyz0', 'XyzRef'], ['vel0', 'VelRef'],
        ['rgba0', 'RgbaRef'], ['mesh0', 'MeshRef'], ['none', 'OutputRef']
    ]) {
        const ast = parse(lex(`search synth\ndiagProbe().write(${name})`))
        assert.deepEqual(ast.plans[0].chain[1], {
            type: 'Write', surface: { type, name }, loc: { line: 2, col: 13 }
        })
        assert.deepEqual(ast.plans[0].write, { type, name })
        assert.equal(ast.render, null)
    }
    for (const [tex, texType, geo, geoType] of [
        ['vol0', 'VolRef', 'geo0', 'GeoRef'], ['o0', 'OutputRef', 'o1', 'OutputRef'],
        ['volume', 'Ident', 'geometry', 'Ident']
    ]) {
        const ast = parse(lex(`search synth\ndiagProbe().write3d(${tex}, ${geo})`))
        assert.deepEqual(ast.plans[0].chain[1], {
            type: 'Write3D', tex3d: { type: texType, name: tex },
            geo: { type: geoType, name: geo }, loc: { line: 2, col: 13 }
        })
    }
    const result = compile('search synth\ndiagProbe().write(o1) render(o1)')
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.render, 'o1')
    assert.deepEqual(result.plans[0].chain, [
        { op: 'synth.diagProbe', args: {}, from: null, temp: 0, occurrence: 'diagProbe_1', keyName: 'diagProbe_1' },
        { op: '_write', args: { tex: { kind: 'output', name: 'o1' } }, from: 0, temp: 1, builtin: true }
    ])
    assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'plans', 'render', 'searchNamespaces', 'vars'])
})

const subchainFailures = [
    ['non-string argument', 'search synth\nread(o0).subchain(name: 1) { .diagProbe() }', 'Expected string value for subchain name at line 2 col 25', 2, 25],
    ['argument at EOF', 'search synth\nread(o0).subchain(name:', 'Expected string value for subchain name at line 2 col 24', 2, 24],
    ['missing body dot', 'search synth\nread(o0).subchain() { diagProbe() }', "Expected '.' before chain element in subchain body at line 2 col 23", 2, 23],
    ['body at EOF', 'search synth\nread(o0).subchain() {', "Expected '.' before chain element in subchain body at line 2 col 22", 2, 22],
    ['empty body', 'search synth\nread(o0).subchain() {}', 'Subchain body cannot be empty at line 2 col 10', 2, 10],
    ['comment-only body', 'search synth\nread(o0).subchain() { /* empty */ }', 'Subchain body cannot be empty at line 2 col 10', 2, 10],
    ['CRLF tab and UTF-16 argument', '// 😀\r\nsearch synth\r\n\tread(o0).subchain(name: "😀", id: 1) { .diagProbe() }', 'Expected string value for subchain id at line 3 col 36', 3, 36],
    ['missing dot after comment', 'search synth\nread(o0).subchain() { /* 😀 */ missing() }', "Expected '.' before chain element in subchain body at line 2 col 32", 2, 32],
    ['unclosed nonempty body', 'search synth\nread(o0).subchain() { .diagProbe()', "Expected '.' before chain element in subchain body at line 2 col 35", 2, 35]
]

for (const [name, source, message, line, column] of subchainFailures) {
    test(`parser subchain diagnostic: ${name}`, () => {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, message)
                assert.equal(String(error), `SyntaxError: ${message}`)
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                const expected = {
                    code: 'P006', stage: 'parser', severity: 'error', message,
                    location: { line, column }, span: sourcePosition(source, line, column)
                }
                assert.deepEqual(error.diagnostic, expected)
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), expected)
                assert.deepEqual(Object.getOwnPropertyDescriptor(error, 'diagnostic'), {
                    value: expected, writable: false, enumerable: false, configurable: false
                })
                return true
            })
        }
    })
}

test('subchain diagnostics preserve unavailable caller-token coordinates', () => {
    for (const [, source] of subchainFailures) {
        for (const coordinates of [{}, { line: 1 }, { line: 0, col: 1 }, { line: 1, col: NaN }]) {
            const tokens = lex(source).map(({ type, lexeme }) => ({ type, lexeme, ...coordinates }))
            assert.throws(() => parse(tokens), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.deepEqual(error.diagnostic, {
                    code: 'P006', stage: 'parser', severity: 'error', message: error.message,
                    location: null, span: null
                })
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), error.diagnostic)
                return true
            })
        }
    }
})

test('subchain syntax preserves shared expectation diagnostic precedence', () => {
    for (const [source, code, message] of [
        ['search synth\nread(o0).subchain(1) {}', 'P002', "Expect ')' after subchain arguments at line 2 col 19"],
        ['search synth\nread(o0).subchain() { . }', 'P001', 'Expected identifier at line 2 col 25']
    ]) {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(error.message, message)
                assert.equal(error.diagnostic.code, code)
                return true
            })
        }
    }
})

test('valid subchains preserve permissive arguments, defaults, body and compiled indexes', () => {
    for (const [args, name, id] of [
        ['', null, null], ['"positional"', 'positional', null],
        ['name: "named", id: "s"', 'named', 's']
    ]) {
        const source = `search synth\nread(o0).subchain(${args}) { .diagFilter() }.write(o1)`
        const ast = parse(lex(source))
        assert.deepEqual(ast.plans[0].chain[1], {
            type: 'Subchain', name, id, body: [{ type: 'Call', name: 'diagFilter', args: [], loc: { line: 2, col: source.split('\n')[1].indexOf('diagFilter') + 1 } }],
            loc: { line: 2, col: 10 }
        })
        const result = compile(source)
        assert.deepEqual(result.diagnostics, [])
        assert.deepEqual(result.plans[0].chain, [
            { op: '_read', args: { tex: { kind: 'output', name: 'o0' } }, from: null, temp: 0, builtin: true },
            { op: '_subchain_begin', args: { name, id }, from: 0, temp: 1, builtin: true },
            { op: 'synth.diagFilter', args: {}, from: 1, temp: 2, occurrence: 'diagFilter_1', keyName: 'diagFilter_1' },
            { op: '_subchain_end', args: { name, id }, from: 2, temp: 3, builtin: true },
            { op: '_write', args: { tex: { kind: 'output', name: 'o1' } }, from: 3, temp: 4, builtin: true }
        ])
        assert.equal(result.render, null)
        assert.deepEqual(Object.keys(result).sort(), ['diagnostics', 'plans', 'render', 'searchNamespaces', 'vars'])
    }
})

// Permissive subchain arguments keep their accepted parse and
// compiled shape and now carry stable machine-readable reports (P008 unknown
// key, P009 duplicate key, P010 missing separator). The unknown key is still
// discarded and the last duplicate value still wins.
test('permissive subchain arguments keep their compiled shape and gain stable reports', () => {
    const source = 'search synth\nread(o0).subchain(foo: "x" name: "a" name: "b" id: "s") { .diagFilter() }.write(o1)'
    const ast = parse(lex(source))
    assert.deepEqual(ast.plans[0].chain[1].name, 'b')
    assert.deepEqual(ast.plans[0].chain[1].id, 's')
    assert.deepEqual(JSON.parse(JSON.stringify(ast.plans[0].chain[1])).name, 'b')
    const result = compile(source)
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.severity, d.location]), [
        ['P008', 'warning', { line: 2, column: 19 }],
        ['P010', 'warning', { line: 2, column: 28 }],
        ['P010', 'warning', { line: 2, column: 38 }],
        ['P009', 'warning', { line: 2, column: 38 }],
        ['P010', 'warning', { line: 2, column: 48 }]
    ])
    assert.match(result.diagnostics[0].message, /foo/)
    assert.deepEqual(result.plans[0].chain, [
        { op: '_read', args: { tex: { kind: 'output', name: 'o0' } }, from: null, temp: 0, builtin: true },
        { op: '_subchain_begin', args: { name: 'b', id: 's' }, from: 0, temp: 1, builtin: true },
        { op: 'synth.diagFilter', args: {}, from: 1, temp: 2, occurrence: 'diagFilter_1', keyName: 'diagFilter_1' },
        { op: '_subchain_end', args: { name: 'b', id: 's' }, from: 2, temp: 3, builtin: true },
        { op: '_write', args: { tex: { kind: 'output', name: 'o1' } }, from: 3, temp: 4, builtin: true }
    ])
})

for (const [name, source, line, column] of [
    ['positional then keyword', 'search synth\ndiagProbe(1, x: 2)', 2, 1],
    ['keyword then positional', 'search synth\ndiagProbe(x: 1, 2)', 2, 1],
    ['CRLF tab and UTF-16', '// 😀\r\nsearch synth\r\n\tdiagProbe(1, x: 2)', 3, 2]
]) {
    test(`mixed call retains arguments and source location: ${name}`, () => {
        const call = parse(lex(source)).plans[0].chain[0]
        assert.equal(call.args[0].value, 1 === call.kwargs.x.value ? 2 : 1)
        assert.equal(call.kwargs.x.value, source.includes('x: 1') ? 1 : 2)
        assert.deepEqual(call.loc, { line, col: column })
    })
}

const callFormFailures = [
    ['from named arguments', 'search synth\nlet x = from(a: 1, b: 2)', "'from' does not support named arguments at line 2 col 9", 2, 9],
    ['from missing second argument', 'search synth\nlet x = from(synth)', "'from' requires exactly two arguments (namespace, call) at line 2 col 9", 2, 9],
    ['from namespace not an identifier', 'search synth\nlet x = from(1, probe())', "'from' namespace argument must be an identifier at line 2 col 9", 2, 9],
    ['from second argument not a call', 'search synth\nlet x = from(synth, 1)', "'from' second argument must be a call expression at line 2 col 9", 2, 9],
    ['inline namespace', 'search synth\nnd.noise()', "Inline namespace syntax 'nd.noise()' is not allowed. Use 'search nd' at the start of the program instead, at line 2 col 1", 2, 1],
    ['UTF-16 inline namespace column', 'search synth\nlet x = "😀"; nd.noise()', "Inline namespace syntax 'nd.noise()' is not allowed. Use 'search nd' at the start of the program instead, at line 2 col 15", 2, 15]
]

for (const [name, source, message, line, column] of callFormFailures) {
    test(`parser call form diagnostic: ${name}`, () => {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, message)
                assert.equal(String(error), `SyntaxError: ${message}`)
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                const expected = {
                    code: 'P007', stage: 'parser', severity: 'error', message,
                    location: { line, column }, span: sourcePosition(source, line, column)
                }
                assert.deepEqual(error.diagnostic, expected)
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), expected)
                assert.deepEqual(Object.getOwnPropertyDescriptor(error, 'diagnostic'), {
                    value: expected, writable: false, enumerable: false, configurable: false
                })
                return true
            })
        }
    })
}

const remainingExpectFailures = [
    ['expected expression in assignment', 'search synth\nlet x = ;', "Expected expression after '=' at line 2 col 9", 2, 9],
    ['expected expression in keyword argument', 'search synth\ndiagProbe(a: )', "Expected expression after '=' at line 2 col 14", 2, 14],
    ['expected closing bracket', 'search synth\nlet x = [1 2]', "Expected ']' at line 2 col 12", 2, 12],
    ['expected identifier after dot', 'search synth\nlet x = foo.+', "Expected identifier after '.' at line 2 col 13", 2, 13],
    ['unexpected primary token', 'search synth\ndiagProbe(; 1)', 'Unexpected token SEMICOLON at line 2 col 11', 2, 11],
    ['UTF-16 column', 'search synth\nlet x = "😀"; let y = [1 2]', "Expected ']' at line 2 col 26", 2, 26]
]

for (const [name, source, message, line, column] of remainingExpectFailures) {
    test(`parser remaining expectation diagnostic: ${name}`, () => {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, message)
                assert.equal(String(error), `SyntaxError: ${message}`)
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                const expected = {
                    code: 'P001', stage: 'parser', severity: 'error', message,
                    location: { line, column }, span: sourcePosition(source, line, column)
                }
                assert.deepEqual(error.diagnostic, expected)
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), expected)
                return true
            })
        }
    })
}

test('number coercion diagnostics represent unavailable locations explicitly', () => {
    for (const source of ['search synth\nlet x = 1 + o0', 'search synth\nlet x = diagProbe() + 1']) {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, 'Expected number')
                assert.equal(String(error), 'SyntaxError: Expected number')
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                assert.deepEqual(error.diagnostic, {
                    code: 'P001', stage: 'parser', severity: 'error',
                    message: 'Expected number', location: source.includes('diagProbe') ? { line: 2, column: 9 } : null, span: null
                })
                return true
            })
        }
    }
})

const coercionFailures = [
    ['array addition without drift', 'search synth\nlet y = [1] + 1', 2, 9],
    ['array multiplication without drift', 'search synth\nlet y = 1 * [1]', 2, 13],
    ['array unary minus without drift', 'search synth\nlet y = -[1]', 2, 10],
    ['array addition after multiline function', 'search synth\nlet f = () => (1\n + 2); let y = [1] + 1', 3, 16],
    ['array multiplication after multiline function', 'search synth\nlet f = () => (1\n + 2); let y = 1 * [1]', 3, 20],
    ['array unary minus after multiline function', 'search synth\nlet f = () => (1\n + 2); let y = -[1]', 3, 17]
]

for (const [name, source, line, column] of coercionFailures) {
    test(`number coercion diagnostic: ${name}`, () => {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, 'Expected number')
                assert.equal(String(error), 'SyntaxError: Expected number')
                assert.deepEqual(Object.keys(error), [])
                assert.equal(JSON.stringify(error), '{}')
                assert.deepEqual(error.diagnostic, {
                    code: 'P001', stage: 'parser', severity: 'error',
                    message: 'Expected number',
                    location: { line, column },
                    span: sourcePosition(source, line, column)
                })
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), error.diagnostic)
                return true
            })
        }
    })
}

test('array literal ASTs keep their public shape with private source provenance', () => {
    const source = 'search synth\nlet y = [1, 2]'
    const array = parse(lex(source)).vars[0].expr
    assert.deepEqual(array, {
        type: 'ArrayLiteral',
        elements: [{ type: 'Number', value: 1, loc: { line: 2, col: 10 } }, { type: 'Number', value: 2, loc: { line: 2, col: 13 } }],
        loc: { line: 2, col: 9 }
    })
    assert.deepEqual(JSON.parse(JSON.stringify(array)), {
        type: 'ArrayLiteral',
        elements: [{ type: 'Number', value: 1, loc: { line: 2, col: 10 } }, { type: 'Number', value: 2, loc: { line: 2, col: 13 } }],
        loc: { line: 2, col: 9 }
    })
    assert.deepEqual(Object.getOwnPropertyDescriptor(array, 'position'), {
        value: { line: 2, column: 9, start: 21, end: 22 },
        writable: false, enumerable: false, configurable: false
    })
})

test('call form diagnostics preserve unavailable caller-token coordinates', () => {
    for (const [, source] of callFormFailures) {
        for (const coordinates of [{}, { line: 1 }, { line: 0, col: 1 }, { line: 1, col: NaN }]) {
            const tokens = lex(source).map(({ type, lexeme }) => ({ type, lexeme, ...coordinates }))
            assert.throws(() => parse(tokens), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.deepEqual(error.diagnostic, {
                    code: 'P007', stage: 'parser', severity: 'error', message: error.message,
                    location: null, span: null
                })
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), error.diagnostic)
                return true
            })
        }
    }
})

test('remaining expectation diagnostics preserve unavailable caller-token coordinates', () => {
    for (const [, source] of remainingExpectFailures) {
        for (const coordinates of [{}, { line: 1 }, { line: 0, col: 1 }, { line: 1, col: NaN }]) {
            const tokens = lex(source).map(({ type, lexeme }) => ({ type, lexeme, ...coordinates }))
            assert.throws(() => parse(tokens), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.deepEqual(error.diagnostic, {
                    code: 'P001', stage: 'parser', severity: 'error', message: error.message,
                    location: null, span: null
                })
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)), error.diagnostic)
                return true
            })
        }
    }
})

test('valid call forms retain from-override namespaces and mixed automation arguments', () => {
    const ast = parse(lex('search synth\nlet x = from(synth, probe())'))
    assert.deepEqual(ast.vars[0].expr, {
        type: 'Call', name: 'probe', args: [], loc: { line: 2, col: 21 },
        namespace: {
            name: 'synth', path: ['synth'], explicit: true, source: 'from',
            resolved: 'synth', searchOrder: ['synth'], fromOverride: true
        }
    })
    const mixed = parse(lex('search synth\nlet a = midi(1, channel: 2)'))
    assert.equal(mixed.vars[0].expr.channel.value, 2)
})

const parserMultilineFailures = [
    {
        name: 'multiline function token',
        source: 'search synth\nlet x = () => (1\n + 2); render o0',
        code: 'P001', message: "Expect '(' at line 3 col 15",
        location: { line: 3, column: 15 }, span: { start: 44, end: 46 }
    },
    {
        name: 'escaped LF string',
        source: 'search synth\nlet x = "a\\\nb"; render o0',
        code: 'P001', message: "Expect '(' at line 3 col 12",
        location: { line: 3, column: 12 }, span: { start: 36, end: 38 }
    }
]

for (const { name, source, code, message, location, span } of parserMultilineFailures) {
    test(`parser diagnostics agree with source coordinates: ${name}`, () => {
        for (const entryPoint of [source => parse(lex(source)), compile]) {
            assert.throws(() => entryPoint(source), error => {
                assert.equal(Object.getPrototypeOf(error), SyntaxError.prototype)
                assert.equal(error.message, message)
                assert.deepEqual(error.diagnostic, {
                    code, stage: 'parser', severity: 'error', message, location, span
                })
                assert.deepEqual(JSON.parse(JSON.stringify(error.diagnostic)),
                    { code, stage: 'parser', severity: 'error', message, location, span })
                return true
            })
        }
    })
}

test('token positions match an independent source-walk oracle across scanner constructs', () => {
    const sources = [
        'search synth\nrender o0',
        '// 😀\r\nsearch synth\r\n\tlet x = "a\\\nb"; render o0',
        'search synth\nlet x = () => (1\n + 2); render o0',
        '() => (1\n + 2), "a\\\nb"; /*😀*/\t() => [0,\n 1]',
        '/* a\nb */ search synth\n"""\nmulti\nline\n""" render(o0)',
        'search synth\nlet x = [1 2]; let y = "😀"; let z = o0',
        'search synth\nread(o0).subchain(name: "s") { .diagFilter() }.write(o1)'
    ]
    for (const source of sources) {
        for (const token of lex(source)) {
            const { line, column, start, end } = token.position
            assert.ok(Number.isInteger(start) && start >= 0, `start for ${token.type}`)
            assert.ok(Number.isInteger(end) && end >= start && end <= source.length, `end for ${token.type}`)
            assert.equal(source.slice(start, end).length > 0 || token.type === 'EOF', true)
            // Independent one-based line/column computation from the start offset
            let oracleLine = 1
            let oracleColumn = 1
            for (let offset = 0; offset < start; offset++) {
                if (source[offset] === '\n') { oracleLine++; oracleColumn = 1 }
                else { oracleColumn++ }
            }
            assert.deepEqual([token.line, token.col], [oracleLine, oracleColumn])
            assert.deepEqual({ line, column }, { line: oracleLine, column: oracleColumn },
                `${token.type} at ${JSON.stringify(source.slice(start, start + 12))}`)
        }
    }
})

test('successful tokens retain their public shape with non-enumerable positions', () => {
    const tokens = lex('/*x*/\nfoo.o99 "😀"')
    assert.deepEqual(tokens, [
        { type: 'COMMENT', lexeme: '/*x*/', line: 1, col: 1 },
        { type: 'IDENT', lexeme: 'foo', line: 2, col: 1 },
        { type: 'DOT', lexeme: '.', line: 2, col: 4 },
        { type: 'OUTPUT_REF', lexeme: 'o99', line: 2, col: 5 },
        { type: 'STRING', lexeme: '😀', line: 2, col: 9 },
        { type: 'EOF', lexeme: '', line: 2, col: 13 }
    ])
    assert.deepEqual(JSON.parse(JSON.stringify(tokens)), tokens.map(({ type, lexeme, line, col }) => ({ type, lexeme, line, col })))
    const descriptor = Object.getOwnPropertyDescriptor(tokens[1], 'position')
    assert.equal(descriptor.enumerable, false)
    assert.deepEqual(descriptor.value, { line: 2, column: 1, start: 6, end: 9 })
})

test('caller-supplied tokens without source positions retain token coordinates and null spans', () => {
    const tokens = lex('search synth\nrender o0').map(({ type, lexeme }) => ({ type, lexeme, line: 2, col: 8 }))
    assert.throws(() => parse(tokens), error => {
        assert.equal(error.message, "Expect '(' at line 2 col 8")
        assert.deepEqual(error.diagnostic, {
            code: 'P001', stage: 'parser', severity: 'error', message: error.message,
            location: { line: 2, column: 8 }, span: null
        })
        return true
    })
})

test('formatDslError handles null options, non-string source, and null-prototype or unformattable error values', async () => {
    const { formatDslError } = await import('../src/lang/error-formatter.js')
    const syntaxErr = new SyntaxError('Unexpected token at line 1 col 3')

    const normal = formatDslError('abc', syntaxErr)
    assert.ok(normal.includes('SyntaxError: Unexpected token'))
    assert.ok(normal.includes('line 1, column 3'))
    assert.equal(formatDslError('abc', syntaxErr, null), normal)
    assert.equal(formatDslError('abc', syntaxErr, 42), normal)

    assert.equal(formatDslError(123, syntaxErr), 'SyntaxError: Unexpected token')
    assert.equal(formatDslError(null, syntaxErr), 'SyntaxError: Unexpected token')
    assert.equal(formatDslError({}, syntaxErr), 'SyntaxError: Unexpected token')

    const np = Object.create(null)
    const toxic = {
        toString() { throw new Error('toxic toString') },
        get [Symbol.toStringTag]() { throw new Error('toxic tag') },
    }
    for (const badErr of [np, Symbol('err'), toxic]) {
        const formatted = formatDslError('abc', badErr)
        assert.equal(typeof formatted, 'string')
        assert.ok(formatted.length > 0)
    }
    assert.equal(formatDslError('abc', null), 'Unknown error')
})

test('formatDslError aligns the marker to the reported column, shows the program end for a line past it, and never prints undefined lines (GAP-237)', () => {
    // The marker's caret sits under the reported column of the source line:
    // the "  N | " prefix is the line-number width plus five characters.
    const caretUnder = (formatted, lineText, marker) => {
        const rows = formatted.split('\n')
        const sourceRow = rows.find((row) => row.endsWith(`| ${lineText}`))
        const markerRow = rows.find((row) => row.includes(marker))
        assert.ok(sourceRow && markerRow, `rows for ${lineText}`)
        return { column: markerRow.indexOf('^') - (sourceRow.indexOf('| ') + 2) + 1, rows }
    }
    for (const col of [1, 2, 3]) {
        const formatted = formatDslError('abc\ndef', new SyntaxError(`bad token at line 1 col ${col}`))
        assert.equal(caretUnder(formatted, 'abc', '^-- error here').column, col, `column ${col}`)
    }
    assert.equal(
        formatDslError('abc\ndef', new SyntaxError('bad token at line 1 col 2')),
        'SyntaxError: bad token\n  --> line 1, column 2\n\n  1 | abc\n       ^-- error here\n  2 | def'
    )
    // A two-digit gutter keeps the caret under the column.
    const twelve = Array.from({ length: 12 }, (_, i) => `row${i + 1}`).join('\n')
    assert.equal(caretUnder(formatDslError(twelve, new SyntaxError('bad at line 10 col 4')), 'row10', '^-- error here').column, 4)

    // An error line past the end shows the header, the program's last
    // contextLines lines, and an end-of-program marker on its own line after
    // the final line, at the reported column with the in-range padding.
    assert.equal(
        formatDslError('search synth\nnoise(scale: 2)\n  .out(o0)', new SyntaxError('Unexpected end at line 9 col 1')),
        [
            'SyntaxError: Unexpected end',
            '  --> line 9, column 1',
            '',
            '  2 | noise(scale: 2)',
            '  3 |   .out(o0)',
            '      ^-- end of program',
        ].join('\n')
    )
    assert.equal(
        formatDslError('a\nb\nc', new SyntaxError('bad at line 9 col 2')),
        'SyntaxError: bad\n  --> line 9, column 2\n\n  2 | b\n  3 | c\n       ^-- end of program'
    )
    assert.equal(
        formatDslError('a\nb\nc', new SyntaxError('bad at line 9 col 2'), { contextLines: 5 }),
        'SyntaxError: bad\n  --> line 9, column 2\n\n  1 | a\n  2 | b\n  3 | c\n       ^-- end of program'
    )
    assert.equal(
        formatDslError('a\nb\nc', new SyntaxError('bad at line 9 col 2'), { contextLines: 0 }),
        'SyntaxError: bad\n  --> line 9, column 2\n\n  3 | c\n       ^-- end of program'
    )
    const pastTwelve = formatDslError(twelve, new SyntaxError('bad at line 40 col 3'))
    assert.equal(pastTwelve, 'SyntaxError: bad\n  --> line 40, column 3\n\n  11 | row11\n  12 | row12\n         ^-- end of program')
    assert.equal(caretUnder(pastTwelve, 'row12', '^-- end of program').column, 3)

    // A line before the start prints only the header.
    assert.equal(formatDslError('line1\nline2', new SyntaxError('bad at line 0 col 1')), 'SyntaxError: bad\n  --> line 0, column 1')

    // contextLines: NaN and Infinity use the default of 2, a negative count
    // is 0, and a fraction rounds down.
    const four = 'line1\nline2\nline3\nline4\nline5'
    const at3 = (contextLines) => formatDslError(four, new SyntaxError('bad at line 3 col 1'), { contextLines })
    assert.equal(at3(Number.NaN), at3(2))
    assert.equal(at3(Number.POSITIVE_INFINITY), at3(2))
    assert.equal(at3(-5), 'SyntaxError: bad\n  --> line 3, column 1\n\n  3 | line3\n      ^-- error here')
    assert.equal(at3(1.7), at3(1))

    for (const [source, message] of [
        ['a\nb', 'bad at line 10 col 2'], ['a\nb\n', 'bad at line 7 col 1'], ['x', 'bad at line 0 col 1'], ['x', 'bad at line 1 col 99']
    ]) {
        assert.doesNotMatch(formatDslError(source, new SyntaxError(message)), /undefined/, message)
    }
})

test('formatDslError and isDslSyntaxError handle throwing error.message getters without throwing', () => {
    const throwingPlain = {}
    Object.defineProperty(throwingPlain, 'message', {
        get() { throw new Error('message getter failed') }
    })
    assert.equal(typeof formatDslError('a\nb', throwingPlain), 'string')
    assert.equal(isDslSyntaxError(throwingPlain), false)

    const throwingSyntax = new SyntaxError('initial')
    Object.defineProperty(throwingSyntax, 'message', {
        get() { throw new Error('syntax message getter failed') }
    })
    assert.equal(typeof formatDslError('a\nb', throwingSyntax), 'string')
    assert.equal(isDslSyntaxError(throwingSyntax), false)
})

test('formatDslError uses the message it validated even when the getter changes', () => {
    const messages = ['bad at line 1 col 2', undefined]
    const error = new SyntaxError()
    Object.defineProperty(error, 'message', { get() { return messages.shift() } })
    const expected = 'SyntaxError: bad\n  --> line 1, column 2\n\n  1 | abc\n       ^-- error here'
    assert.equal(formatDslError('abc', error), expected)
})

test('formatDslError keeps the validated diagnostic location when getters change', () => {
    const lines = [1, 2]
    const columns = [2, 3]
    const error = new SyntaxError('bad')
    error.diagnostic = {
        location: {
            get line() { return lines.shift() },
            get column() { return columns.shift() }
        }
    }
    assert.equal(formatDslError('abc', error), 'SyntaxError: bad\n  --> line 1, column 2\n\n  1 | abc\n       ^-- error here')
})

test('GAP-633: formatDslError and isDslSyntaxError tolerate throwing message and contextLines getters', () => {
    const throwingMsg = new SyntaxError('ok')
    Object.defineProperty(throwingMsg, 'message', {
        get() { throw new Error('message getter boom') }
    })
    assert.equal(typeof formatDslError('noise()', throwingMsg), 'string')
    assert.equal(isDslSyntaxError(throwingMsg), false)

    const throwingOpts = {}
    Object.defineProperty(throwingOpts, 'contextLines', {
        get() { throw new Error('opts getter boom') }
    })
    const formatted = formatDslError('noise()', new SyntaxError('bad at line 1 col 1'), throwingOpts)
    assert.match(formatted, /SyntaxError: bad/)
    assert.match(formatted, /line 1, column 1/)
})

test('rememberSourceLocation and copySourceLocation ignore non-object inputs safely', () => {
    const loc = { line: 1, col: 2 }
    assert.doesNotThrow(() => rememberSourceLocation(null, null))
    assert.doesNotThrow(() => rememberSourceLocation(loc, null))
    assert.doesNotThrow(() => rememberSourceLocation('bad', { line: 1, column: 2 }))
    rememberSourceLocation(loc, { line: 3, column: 4 })
    assert.deepEqual(diagnosticLocation(loc), { line: 3, col: 4 })
    assert.doesNotThrow(() => copySourceLocation(loc, null))
    assert.doesNotThrow(() => copySourceLocation(null, loc))
    const target = { line: 1, col: 2 }
    copySourceLocation(loc, target)
    assert.deepEqual(diagnosticLocation(target), { line: 3, col: 4 })
})

test('formatDslError and isDslSyntaxError reject unsafe and overflowing location integers (GAP-698)', () => {
    const overflowErr = new SyntaxError(`boom at line ${'9'.repeat(400)} col 1`)
    assert.equal(isDslSyntaxError(overflowErr), false)
    assert.doesNotMatch(formatDslError('abc', overflowErr), /Infinity/)

    const unsafeErr = new SyntaxError('boom at line 9007199254740993 col 9007199254740993')
    assert.equal(isDslSyntaxError(unsafeErr), false)
    assert.doesNotMatch(formatDslError('abc', unsafeErr), /9007199254740992/)

    // Zero line header formatting remains supported.
    assert.equal(formatDslError('line1\nline2', new SyntaxError('bad at line 0 col 1')), 'SyntaxError: bad\n  --> line 0, column 1')
})

test('GAP-812: formatDslError requires own contextLines option property', () => {
    const src = 'l1\nl2\nl3\nl4\nl5\nl6\n'
    const err = new SyntaxError('bad at line 3 col 1')
    const plain = formatDslError(src, err, {})
    assert.equal(formatDslError(src, err, Object.create({ contextLines: 0 })), plain)
    assert.equal(
        formatDslError(src, err, Object.assign(Object.create({ contextLines: 0 }), { contextLines: undefined })),
        plain
    )
    assert.notEqual(formatDslError(src, err, { contextLines: 0 }), plain)
})
