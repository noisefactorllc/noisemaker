import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile } from '../src/lang/index.js'
import { unparse } from '../src/lang/unparser.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

function validated(source) {
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    return program
}

function roundTrip(source) {
    const original = validated(source)
    const text = unparse(original)
    const reopened = validated(text)
    assert.equal(unparse(reopened), text)
    const scene = compileScene(reopened)
    assert.deepEqual(scene, compileScene(original))
    return { original, reopened, scene, text }
}

test('scene let call preserves argument comment, reference layout, and compiled scene across saves', () => {
    const { text } = roundTrip(`search synth
let amount = sin(
  // kept
  time
)
scene(mesh("box", pos: [amount, 0, 0])).write(o0)
render(o0)`)

    assert.equal(text.split('// kept').length, 2)
    assert.match(text, /let amount = sin\(\n  \/\/ kept\n  time\n\)/)
    assert.ok(text.includes('mesh("box", pos: [amount, 0, 0])'), `expected exact scene reference layout, got:\n${text}`)
})

test('scene let binding without comments keeps normal single-line text', () => {
    const { text } = roundTrip(`search synth
let amount = sin(time)
scene(mesh("box", pos: [amount, 0, 0])).write(o0)
render(o0)`)

    assert.ok(text.includes('let amount = sin(time)'), `expected single-line let binding, got:\n${text}`)
    assert.ok(text.includes('mesh("box", pos: [amount, 0, 0])'), `expected single-line mesh reference, got:\n${text}`)
})

test('folded scene let arguments retain operator comments on the bound value', () => {
    const { text } = roundTrip(`search synth
let offset = [2 + /* horizontal */ 3, sin(1 /* phase */ + 2), smooth(time, tau: 1 / // settle
10, _id: "slide")]
scene(mesh("box", pos: offset)).write(o0)
render(o0)`)

    assert.match(text, /\/\* horizontal \*\/\s+5,/)
    assert.match(text, /\/\* phase \*\/\s+3\s*\)/)
    assert.match(text, /\/\/ settle\s+tau: 0\.1,/)
    assert.match(text, /mesh\("box", pos: offset\)/)
})

test('folded vector annotations do not enable scene signals in ordinary let arithmetic', () => {
    assert.throws(() => compile(`search synth
let offset = [time /* phase */ + 1, 0, 0]
scene(mesh("box", pos: offset)).write(o0)
render(o0)`), /Expected number/)
})

for (const [scope, open, close] of [
    ['program', '', ''],
    ['part', 'part layer {', '}\nuse(layer)'],
    ['branch', 'if (true) {', '}']
]) {
    test(`a scalar scene let in a ${scope} retains its declaration and arithmetic comments`, () => {
        const { text } = roundTrip(`search synth
${open}
// anchor
let /* name */ amount /* equals */ = // value
    (1 /* left */ + /* right */ 2)
// mesh
scene(mesh("box", pos: [amount, 0, 0])).write(o0)
${close}
render(o0)`)
        const lines = text.split('\n').map(line => line.trim()).filter(Boolean)
        const start = lines.indexOf('// anchor')
        assert.deepEqual(lines.slice(start, start + 8), [
            '// anchor', '/* name */', '/* equals */', '// value',
            '/* left */', '/* right */', 'let amount = 3', '// mesh'
        ])
        assert.match(text, /mesh\("box", pos: \[amount, 0, 0\]\)/)
    })
}

test('scene let preserves positional, keyword, trailing, and nested comments once across bound calls and arrays', () => {
    const stateful = roundTrip(`search synth
let amount = smooth(
  // track time
  time,
  // settle
  tau: 0.1,
  _id: "slide"
  // end smooth
)
scene(mesh("box", pos: [amount, 0, 0])).write(o0)
render(o0)`)

    for (const comment of ['// track time', '// settle', '// end smooth']) {
        assert.equal(stateful.text.split(comment).length, 2, comment)
    }
    assert.ok(stateful.text.includes('mesh("box", pos: [amount, 0, 0])'), stateful.text)

    const arrayLet = roundTrip(`search synth
let offset = [
  // x axis
  sin(/* phase */ time),
  0,
  0
]
scene(mesh("box", pos: offset)).write(o0)
render(o0)`)

    for (const comment of ['// x axis', '/* phase */']) {
        assert.equal(arrayLet.text.split(comment).length, 2, comment)
    }
    assert.ok(arrayLet.text.includes('mesh("box", pos: offset)'), arrayLet.text)

    const chained = roundTrip(`search synth
let amount = sin(
  // kept
  time
)
let pos = [amount, 0, 0]
scene(mesh("box", pos: pos)).write(o0)
render(o0)`)

    assert.equal(chained.text.split('// kept').length, 2)
    assert.ok(chained.text.includes('let pos = [amount, 0, 0]'), chained.text)
    assert.ok(chained.text.includes('mesh("box", pos: pos)'), chained.text)
})

test('expanded saved scene keeps captured mesh size when its let is rebound', () => {
    const { scene, text } = roundTrip(`search synth
let sz = [2, 2, 2]
let s = scene(mesh("box", size: sz))
let sz = [9, 9, 9]
s().write(o0)
render(o0)`)

    assert.deepEqual(scene.nodes[0].meshParams.size, [2, 2, 2])
    assert.ok(text.includes('let s = scene(mesh("box", size: sz))'))
    assert.ok(text.includes('mesh("box", size: [2, 2, 2])'))
})

test('expanded saved scene keeps an unshadowed mesh size editable', () => {
    const { text } = roundTrip(`search synth
let sz = [2, 2, 2]
let s = scene(mesh("box", size: sz))
let other = [9, 9, 9]
s().write(o0)
render(o0)`)

    const edited = validated(text.replace('let sz = [2, 2, 2]', 'let sz = [4, 4, 4]'))
    assert.deepEqual(compileScene(edited).nodes[0].meshParams.size, [4, 4, 4])
})

for (const [scope, open, close] of [
    ['part', 'part layer {', '}\nuse(layer)'],
    ['maybe', 'maybe(1) {', '}'],
    ['branch', 'if (true) {', '}']
]) {
    test(`detached scene alias in a ${scope} expands without changing mesh arguments`, () => {
        const original = validated(`search synth
let sz = [2, 2, 2]
let s = scene(mesh("box", size: sz))
${open}
s().write(o0)
${close}
render(o0)`)
        const before = unparse(original)
        const detached = { ...original, vars: original.vars.filter(v => v.name !== 's') }
        const text = unparse(detached)
        const reopened = validated(text)
        assert.equal(unparse(reopened), text)
        assert.deepEqual(compileScene(reopened), compileScene(original))
        assert.equal(unparse(original), before)
        if (scope !== 'branch') assert.match(before, /\bs\(\)/)
        const edited = validated(text.replace('let sz = [2, 2, 2]', 'let sz = [4, 4, 4]'))
        assert.deepEqual(compileScene(edited).nodes[0].meshParams.size, [4, 4, 4])
    })
}

for (const [scope, open, close] of [
    ['part', 'part layer {', '}\nuse(layer)'],
    ['maybe', 'maybe(1) {', '}']
]) {
    test(`structured ${scope} keeps mesh dimensions when size lets are detached`, () => {
        const original = validated(`search synth
let n = 2
let h = 3
${open}
scene(mesh("box", size: [n, /* height */ h, n])).write(o0)
${close}
render(o0)`)
        const live = unparse(original)
        for (const missing of ['n', 'h', 'both']) {
            const vars = original.vars.filter(v => missing !== 'both' && v.name !== missing)
            const text = unparse({ ...original, vars })
            const reopened = validated(text)
            assert.deepEqual(compileScene(reopened), compileScene(original))
            assert.equal(text.split('/* height */').length, 2)
            assert.equal(unparse(reopened), text)
            const edited = validated(text.replace('let n = 2', 'let n = 4').replace('let h = 3', 'let h = 5'))
            const width = missing === 'h' ? 4 : 2
            assert.deepEqual(compileScene(edited).nodes[0].meshParams.size, [width, missing === 'n' ? 5 : 3, width])
        }
        assert.equal(unparse(original), live)
    })
}

test('a skipped scene keeps its detached size when re-enabled', () => {
    const compiled = validated(`search synth
let n = 2
maybe(0) {
    scene(mesh("box", size: [n, n, n])).write(o0)
}
render(o0)`)
    const live = unparse(compiled)
    const saved = unparse({ ...compiled, vars: [] })
    const reopened = validated(saved)
    assert.deepEqual(reopened.plans[0].then, [])
    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
    assert.equal(unparse(reopened), saved)
    const enabled = validated(saved.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(compileScene(enabled).nodes[0].meshParams.size, [2, 2, 2])
    const edited = validated(live.replace('let n = 2', 'let n = 5').replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(compileScene(edited).nodes[0].meshParams.size, [5, 5, 5])
    assert.equal(unparse(compiled), live)
})
