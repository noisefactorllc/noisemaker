import assert from 'node:assert/strict'
import { compile, lex, migrate, parse, unparse, validate } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

const parseSource = source => parse(lex(source))
const stages = [parseSource, source => validate(parseSource(source)), compile,
    source => unparse(compile(source)), migrate]

function check(makeSource, limit, deep, checks = stages) {
    for (const run of checks) {
        for (const depth of [64, limit]) {
            assert.doesNotThrow(() => run(makeSource(depth)))
        }
        for (const depth of [limit + 1, deep]) {
            assert.throws(() => run(makeSource(depth)), error =>
                error instanceof SyntaxError && error.diagnostic?.location?.line === 2 &&
                error.diagnostic.location.column > 0 && /line 2 col/.test(error.message))
        }
    }
}

// A unary operator and a parenthesized expression share the same budget.
check(n => 'search synth\nlet a = -' + '('.repeat(n) + '1' + ')'.repeat(n), 511, 1329)

// The outer scene and innermost mesh each use one delimiter pair.
check(n => 'search synth\nscene(' + 'group('.repeat(n) + 'mesh("box")' + ')'.repeat(n + 1),
    510, 700, [...stages, source => compileScene(compile(source))])
for (const [open, close] of [['(', ')'], ['[', ']'], ['-', ''], ['+', '']]) {
    check(n => 'search synth\nlet a = ' + open.repeat(n) + '1' + close.repeat(n),
        512, close ? 1329 : 20000)
}
