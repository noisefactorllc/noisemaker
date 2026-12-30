import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'

test('a scene retains comments on folded branch returns and a zero return across saves', () => {
    const program = compile(`search synth
scene(mesh("box")).write(o0)
if (false) {
    // branch
    return /* start */ 1 /* left */ + /* right */ 2
    // end
}
return // fallback
0
// display
render(o0)`)
    assert.deepEqual(program.diagnostics, [])
    const saved = unparse(program)
    const statements = saved.split('\n').map(line => line.trim()).filter(Boolean)
    assert.deepEqual(statements.slice(statements.indexOf('// branch')), [
        '// branch', '/* start */', '/* left */', '/* right */', 'return 3', '// end',
        '}', '// fallback', 'return 0', '// display', 'render(o0)'
    ])
    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(reopened.plans[1].then[0].value.value, 3)
    assert.equal(reopened.plans[2].value.value, 0)
    assert.equal(unparse(reopened), saved)
})

test('a bare return leaves the next directive comment in place', () => {
    const program = compile('search synth\nscene(mesh("box")).write(o0)\nreturn // display\nrender(o0)')
    assert.deepEqual(program.diagnostics, [])
    assert.equal(program.plans[1].value, undefined)
    assert.deepEqual(program.renderComments, ['// display'])
    assert.match(unparse(program), /return\s+\/\/ display\nrender\(o0\)$/)
})

test('folded conditions keep their arithmetic comments in the correct scene arm', () => {
    const original = compile(`search synth
if (0 /* left */ + /* right */ 0) {
    // empty
} elif (2 // divide
    / /* by */ 2) {
    // selected
    scene(mesh("box")).write(o0)
}
render(o0)`)
    assert.deepEqual(original.diagnostics, [])
    const saved = unparse(original)
    const lines = saved.split('\n').map(line => line.trim()).filter(Boolean)
    const start = lines.indexOf('if (0) {')
    assert.deepEqual(lines.slice(start, start + 9), [
        'if (0) {', '/* left */', '/* right */', '// empty',
        '} elif (1) {', '// divide', '/* by */', '// selected', 'scene('
    ])
    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(reopened.plans[0].cond, false)
    assert.equal(reopened.plans[0].elif[0].cond, true)
    assert.equal(unparse(reopened), saved)
})

for (const branch of ['if', 'elif']) {
    test(`a scene ${branch} condition retains its signal comment across saves`, () => {
        const first = branch === 'if' ? 'sin(/* kept */ time)' : 'sin(time)'
        const next = branch === 'elif' ? 'cos(// kept\ntime)' : 'cos(time)'
        const source = `search synth, filter
if (${first}) {
let note = "/* literal */"
scene(mesh("box")).write(o0)
} elif (${next}) {
scene(mesh("sphere")).write(o0)
}
render(o0)`
        const initial = compile(source)
        assert.deepEqual(initial.diagnostics, [])
        const text = unparse(initial)
        const comment = branch === 'if' ? '/* kept */' : '// kept'
        assert.equal(text.split(comment).length, 2)
        const marker = text.indexOf(comment)
        const call = branch === 'if' ? 'if (sin(' : 'elif (cos('
        assert.ok(text.includes(call))
        assert.ok(marker > text.indexOf(call))
        assert.ok(marker < text.indexOf('time', text.indexOf(call)))
        assert.match(text, /^let note = "\/\* literal \*\/"$/m)
        const round = compile(text)
        assert.deepEqual(round.diagnostics, [])
        assert.equal(round.plans[0].type, 'Branch')
        assert.equal(round.plans[0].source.condition.name, 'sin')
        assert.equal(round.plans[0].source.elif[0].condition.name, 'cos')
        assert.equal(round.plans[0].then[0].expr.value, '/* literal */')
        assert.equal(unparse(round), text)
    })
}

for (const [first, second] of [[true, false], [false, true], [false, false]]) {
    test(`compiled scene conditions preserve detached if ${first} and elif ${second}`, () => {
        const original = compile(`search synth
let f1 = ${first}
let f2 = ${second}
if (/* first */ f1) {
    read(o1).write(o0)
} elif (/* second */ f2) {
    scene(mesh("box")).write(o0)
} else {
    read(o2).write(o0)
}
render(o0)`)
        assert.deepEqual(original.diagnostics, [])
        const live = unparse(original)
        for (const missing of ['f1', 'f2', 'both']) {
            const vars = original.vars.filter(v => missing !== 'both' && v.name !== missing)
            const saved = unparse({ ...original, vars })
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.equal(reopened.plans[0].cond, first)
            assert.equal(reopened.plans[0].elif[0].cond, second)
            assert.equal(unparse(reopened), saved)
            for (const label of ['first', 'second']) assert.equal(saved.split(`/* ${label} */`).length, 2)
            const edited = compile(saved.replace(`let f1 = ${first}`, `let f1 = ${!first}`)
                .replace(`let f2 = ${second}`, `let f2 = ${!second}`))
            assert.deepEqual(edited.diagnostics, [])
            assert.equal(edited.plans[0].cond, missing === 'f2' ? !first : first)
            assert.equal(edited.plans[0].elif[0].cond, missing === 'f1' ? !second : second)
        }
        assert.equal(unparse(original), live)
    })
}
