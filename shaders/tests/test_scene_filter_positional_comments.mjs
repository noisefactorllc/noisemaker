import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { ops, registerOp } from '../src/lang/ops.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

const REGISTERED = [
    ['synth.diagFilter', {
        name: 'diagFilter',
        args: [{ name: 'amount', type: 'float', default: 0.5 }],
    }],
    ['synth.posPair', {
        name: 'posPair',
        args: [
            { name: 'amount', type: 'float', default: 0.5 },
            { name: 'bias', type: 'float', default: 0 },
        ],
    }],
    ['synth.posTint', {
        name: 'posTint',
        args: [
            { name: 'r', type: 'float', default: 0 },
            { name: 'g', type: 'float', default: 0 },
            { name: 'b', type: 'float', default: 0 },
        ],
    }],
]

const previousOps = new Map()
for (const [key, spec] of REGISTERED) {
    if (Object.hasOwn(ops, key)) previousOps.set(key, ops[key])
    registerOp(key, spec)
}

after(() => {
    for (const [key] of REGISTERED) {
        if (previousOps.has(key)) ops[key] = previousOps.get(key)
        else delete ops[key]
    }
})

test('compiled scene filter retains positional argument comment on save, edit, and default edit', () => {
    const program = compile(`search synth
scene(mesh("box")).diagFilter(/* keep */ 0.7).write(o0)
render(o0)`)
    assert.deepEqual(program.diagnostics, [])
    const baselineScene = compileScene(program)

    for (const [overrides, expectedAmount] of [
        [{}, 0.7],
        [{ 1: { amount: 0.8 } }, 0.8],
        [{ 1: { amount: 0.5 } }, 0.5],
    ]) {
        const saved = unparse(program, overrides)
        assert.equal(saved.split('/* keep */').length, 2, saved)
        const commentIdx = saved.indexOf('/* keep */')
        const argIdx = saved.indexOf(`amount: ${expectedAmount}`)
        assert.ok(commentIdx >= 0 && argIdx > commentIdx, saved)

        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.equal(reopened.plans[0].chain[1].args.amount, expectedAmount)
        assert.deepEqual(compileScene(reopened), baselineScene)
        assert.equal(unparse(reopened), saved)
    }

    const plain = compile(`search synth
scene(mesh("box")).diagFilter(0.7).write(o0)
render(o0)`)
    assert.deepEqual(plain.diagnostics, [])
    assert.ok(unparse(plain, { 1: { amount: 0.5 } }).includes('.diagFilter()'))
})

test('compiled scene filter retains multiple positional argument comments in source order', () => {
    const program = compile(`search synth
scene(mesh("box")).posPair(/* first */ 0.7, /* second */ 0.3).write(o0)
render(o0)`)
    assert.deepEqual(program.diagnostics, [])

    const saved = unparse(program, { 1: { amount: 0.8, bias: 0.2 } })
    const markers = ['/* first */', 'amount: 0.8', '/* second */', 'bias: 0.2']
    let last = -1
    for (const marker of markers) {
        assert.equal(saved.split(marker).length, 2, `expected ${marker} once in:\n${saved}`)
        const idx = saved.indexOf(marker)
        assert.ok(idx > last, `expected ${marker} in source order in:\n${saved}`)
        last = idx
    }

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(reopened.plans[0].chain[1].args.amount, 0.8)
    assert.equal(reopened.plans[0].chain[1].args.bias, 0.2)
    assert.equal(unparse(reopened), saved)
})

test('multi-key positional alias emits its annotation once without duplicating across splatted keys', () => {
    const program = compile(`search synth
scene(mesh("box")).posTint(/* tint */ #804020).write(o0)
render(o0)`)
    assert.deepEqual(program.diagnostics, [])
    assert.deepEqual(program.plans[0].chain[1].sourcePositionalParams.get(0), ['r', 'g', 'b'])

    for (const overrides of [{}, { 1: { r: 0.25 } }]) {
        const saved = unparse(program, overrides)
        assert.equal(saved.split('/* tint */').length, 2, `expected /* tint */ once in:\n${saved}`)
        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.equal(reopened.plans[0].chain[1].args.r, overrides[1]?.r ?? program.plans[0].chain[1].args.r)
        assert.equal(reopened.plans[0].chain[1].args.g, program.plans[0].chain[1].args.g)
        assert.equal(reopened.plans[0].chain[1].args.b, program.plans[0].chain[1].args.b)
        assert.equal(unparse(reopened), saved)
    }
})

test('raw kwargs retain priority over positional comment lookup on mixed and overlapping keys', () => {
    const mixed = compile(`search synth
scene(mesh("box")).posTint(/* tint */ #804020, r: /* kw-r */ 0.25).write(o0)
render(o0)`)
    assert.deepEqual(mixed.diagnostics, [])

    const savedMixed = unparse(mixed, { 1: { r: 0.4, g: 0.3 } })
    const mixedMarkers = ['/* kw-r */', 'r: 0.4', '/* tint */', 'g: 0.3']
    let last = -1
    for (const marker of mixedMarkers) {
        assert.equal(savedMixed.split(marker).length, 2, `expected ${marker} once in:\n${savedMixed}`)
        const idx = savedMixed.indexOf(marker)
        assert.ok(idx > last, `expected ${marker} in order in:\n${savedMixed}`)
        last = idx
    }
    const reopenedMixed = compile(savedMixed)
    assert.deepEqual(reopenedMixed.diagnostics, [])
    assert.equal(reopenedMixed.plans[0].chain[1].args.r, 0.4)
    assert.equal(reopenedMixed.plans[0].chain[1].args.g, 0.3)
    assert.equal(unparse(reopenedMixed), savedMixed)

    const plainKwarg = compile(`search synth
scene(mesh("box")).posTint(/* tint */ #804020, r: 0.25).write(o0)
render(o0)`)
    assert.deepEqual(plainKwarg.diagnostics, [])
    const savedPlainKw = unparse(plainKwarg, { 1: { r: 0.4 } })
    assert.equal(savedPlainKw.split('/* tint */').length, 2, savedPlainKw)
    assert.ok(savedPlainKw.indexOf('r: 0.4') < savedPlainKw.indexOf('/* tint */'), savedPlainKw)
    assert.ok(savedPlainKw.indexOf('/* tint */') < savedPlainKw.indexOf('g:'), savedPlainKw)
    assert.equal(unparse(compile(savedPlainKw)), savedPlainKw)
})
