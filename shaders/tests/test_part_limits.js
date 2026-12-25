import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile } from '../src/lang/index.js'

function program(depth, copies) {
    const lines = ['search synth', 'part layer0 { read(o0).write(o1) }']
    for (let i = 1; i < depth; i++) {
        const body = Array(copies).fill(`use(layer${i - 1})`).join('\n')
        lines.push(`part layer${i} {\n${body}\n}`)
    }
    return [...lines, `use(layer${depth - 1})`].join('\n')
}

function checkLimit(source, pattern) {
    const result = compile(source)
    const errors = result.diagnostics.filter(d => d.code === 'S012')
    assert.equal(errors.length, 1)
    assert.match(errors[0].message, pattern)
    const { line, column } = errors[0].location
    assert.ok(source.split('\n')[line - 1].slice(column - 1).startsWith('use('))
}

test('part depth is bounded independently of total expansions', () => {
    assert.deepEqual(compile(program(128, 1)).diagnostics, [])
    checkLimit(program(129, 1), /depth/)
    checkLimit(program(900, 1), /depth/)
})

test('part expansion budget is shared by sibling uses', () => {
    // Twelve levels consume 4095 uses. The next top-level use fits exactly.
    const full = program(12, 2) + '\nuse(layer0)'
    assert.deepEqual(compile(full).diagnostics, [])
    checkLimit(full + '\nuse(layer0)', /expansion/)
    checkLimit(program(13, 2), /expansion/)
})

test('twenty levels of doubling stop at the expansion budget', () => {
    const start = performance.now()
    checkLimit(program(21, 2), /expansion/)
    assert.ok(performance.now() - start < 1000)
})
