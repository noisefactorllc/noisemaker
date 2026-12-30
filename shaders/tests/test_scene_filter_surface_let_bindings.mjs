import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { ops, registerOp } from '../src/lang/ops.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

const OP_KEY = 'synth.diagFilter'
const hadPrevious = Object.hasOwn(ops, OP_KEY)
const previousOp = hadPrevious ? ops[OP_KEY] : undefined

registerOp(OP_KEY, {
    name: 'diagFilter',
    args: [
        { name: 'tex', type: 'surface', default: 'none' },
        { name: 'vol', type: 'volume', default: 'none' },
        { name: 'geo', type: 'geometry', default: 'none' },
        { name: 'amount', type: 'float', default: 0.5 },
    ],
})

after(() => {
    if (hadPrevious) ops[OP_KEY] = previousOp
    else delete ops[OP_KEY]
})

function findFilterStep(compiled) {
    const flat = []
    const walk = (plans) => {
        for (const plan of plans || []) {
            if (plan.chain) {
                for (const step of plan.chain) flat.push(step)
            }
            if (plan.then) walk(plan.then)
            if (plan.else) walk(plan.else)
        }
    }
    walk(compiled.plans)
    const index = flat.findIndex(step => step.op === OP_KEY)
    assert.ok(index >= 0, `expected ${OP_KEY} step`)
    return { index, step: flat[index] }
}

test('compiled named scene filter preserves live surface, volume, geometry, and scalar let bindings matching part control', () => {
    const compiledSrc = `search synth
let src = o1
let v = vol0
let g = geo0
let amt = 0.7
scene(mesh("box")).write(o1).write3d(vol0, geo0).diagFilter(tex: src, vol: v, geo: g, amount: amt).write(o0)
render(o0)`

    const partSrc = `search synth
let src = o1
let v = vol0
let g = geo0
let amt = 0.7
part layer {
  scene(mesh("box")).write(o1).write3d(vol0, geo0).diagFilter(tex: src, vol: v, geo: g, amount: amt).write(o0)
}
use(layer)
render(o0)`

    for (const [label, src] of [['compiled', compiledSrc], ['part', partSrc]]) {
        const program = compile(src)
        assert.deepEqual(program.diagnostics, [])
        const baselineScene = compileScene(program)

        const saved = unparse(program)
        assert.match(saved, /tex:\s*src/, `${label}:\n${saved}`)
        assert.match(saved, /vol:\s*v/, `${label}:\n${saved}`)
        assert.match(saved, /geo:\s*g/, `${label}:\n${saved}`)
        assert.match(saved, /amount:\s*amt/, `${label}:\n${saved}`)

        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(compileScene(reopened), baselineScene)
        assert.equal(unparse(reopened), saved)

        // Updating the let declarations on the saved source reaches the filter step
        const retargeted = compile(saved
            .replace('let src = o1', 'let src = o2')
            .replace('let v = vol0', 'let v = vol1')
            .replace('let g = geo0', 'let g = geo1'))
        assert.deepEqual(retargeted.diagnostics, [])
        const { step } = findFilterStep(retargeted)
        assert.equal(step.args.tex.name, 'o2')
        assert.equal(step.args.vol.name, 'vol1')
        assert.equal(step.args.geo.name, 'geo1')
        assert.equal(step.args.amount.value, 0.7)
    }
})

test('compiled positional scene filter preserves live surface, volume, geometry, and scalar let bindings with annotations', () => {
    const program = compile(`search synth
let src = o1
let v = vol0
let g = geo0
let amt = 0.7
scene(mesh("box")).write(o1).write3d(vol0, geo0).diagFilter(/* t */ src, /* v */ v, /* g */ g, amt).write(o0)
render(o0)`)
    assert.deepEqual(program.diagnostics, [])
    const baselineScene = compileScene(program)

    const saved = unparse(program)
    const markers = ['/* t */', 'tex: src', '/* v */', 'vol: v', '/* g */', 'geo: g', 'amount: amt']
    let last = -1
    for (const marker of markers) {
        assert.equal(saved.split(marker).length, 2, `expected ${marker} once in:\n${saved}`)
        const idx = saved.indexOf(marker)
        assert.ok(idx > last, `expected ${marker} in order in:\n${saved}`)
        last = idx
    }

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.deepEqual(compileScene(reopened), baselineScene)
    const { step } = findFilterStep(reopened)
    assert.equal(step.args.tex.name, 'o1')
    assert.equal(step.args.vol.name, 'vol0')
    assert.equal(step.args.geo.name, 'geo0')
    assert.equal(step.args.amount.value, 0.7)
    assert.equal(unparse(reopened), saved)
})

test('compiled .from() scene filter preserves live surface, volume, and geometry let bindings for named and positional calls', () => {
    for (const [label, call] of [
        ['named', '.from(synth, diagFilter(tex: src, vol: v, geo: g))'],
        ['positional', '.from(synth, diagFilter(src, v, g))'],
    ]) {
        const program = compile(`search filter
let src = o1
let v = vol0
let g = geo0
scene(mesh("box")).write(o1).write3d(vol0, geo0)${call}.write(o0)
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        const baselineScene = compileScene(program)

        const saved = unparse(program)
        assert.ok(saved.includes('.from(synth, diagFilter('), `${label}:\n${saved}`)
        assert.match(saved, /tex:\s*src/, `${label}:\n${saved}`)
        assert.match(saved, /vol:\s*v/, `${label}:\n${saved}`)
        assert.match(saved, /geo:\s*g/, `${label}:\n${saved}`)

        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(compileScene(reopened), baselineScene)
        const { step } = findFilterStep(reopened)
        assert.equal(step.op, OP_KEY)
        assert.equal(step.args.tex.name, 'o1')
        assert.equal(step.args.vol.name, 'vol0')
        assert.equal(step.args.geo.name, 'geo0')
        assert.equal(unparse(reopened), saved)
    }
})

test('explicit overrides replace live filter resource let bindings while unchanged echoes preserve them', () => {
    const program = compile(`search synth
let src = o1
let v = vol0
let g = geo0
let amt = 0.7
scene(mesh("box")).write(o1).write3d(vol0, geo0).diagFilter(tex: src, vol: v, geo: g, amount: amt).write(o0)
render(o0)`)
    assert.deepEqual(program.diagnostics, [])
    const { index } = findFilterStep(program)

    // Unchanged string echo keeps live resource bindings
    const stringEcho = unparse(program, { [index]: { tex: 'o1', vol: 'vol0', geo: 'geo0' } })
    assert.match(stringEcho, /tex:\s*src/, stringEcho)
    assert.match(stringEcho, /vol:\s*v/, stringEcho)
    assert.match(stringEcho, /geo:\s*g/, stringEcho)
    assert.match(stringEcho, /amount:\s*amt/, stringEcho)
    assert.equal(unparse(compile(stringEcho)), stringEcho)

    // Unchanged ref-object echo keeps live resource bindings
    const refEcho = unparse(program, {
        [index]: {
            tex: { kind: 'output', name: 'o1' },
            vol: { kind: 'vol', name: 'vol0' },
            geo: { kind: 'geo', name: 'geo0' },
        },
    })
    assert.match(refEcho, /tex:\s*src/, refEcho)
    assert.match(refEcho, /vol:\s*v/, refEcho)
    assert.match(refEcho, /geo:\s*g/, refEcho)

    // Explicit string overrides replace bindings with the new targets
    const stringEdit = unparse(program, { [index]: { tex: 'o2', vol: 'vol1', geo: 'geo1', amount: 0.8 } })
    assert.match(stringEdit, /tex:\s*o2/, stringEdit)
    assert.match(stringEdit, /vol:\s*vol1/, stringEdit)
    assert.match(stringEdit, /geo:\s*geo1/, stringEdit)
    assert.match(stringEdit, /amount:\s*0\.8/, stringEdit)
    const reopenedStringEdit = compile(stringEdit)
    assert.deepEqual(reopenedStringEdit.diagnostics, [])
    assert.equal(findFilterStep(reopenedStringEdit).step.args.tex.name, 'o2')
    assert.equal(findFilterStep(reopenedStringEdit).step.args.vol.name, 'vol1')
    assert.equal(findFilterStep(reopenedStringEdit).step.args.geo.name, 'geo1')
    assert.equal(findFilterStep(reopenedStringEdit).step.args.amount, 0.8)
    assert.equal(unparse(reopenedStringEdit), stringEdit)

    // Explicit ref-object overrides replace bindings with the new targets
    const refEdit = unparse(program, {
        [index]: {
            tex: { kind: 'output', name: 'o2' },
            vol: { kind: 'vol', name: 'vol1' },
            geo: { kind: 'geo', name: 'geo1' },
        },
    })
    assert.match(refEdit, /tex:\s*o2/, refEdit)
    assert.match(refEdit, /vol:\s*vol1/, refEdit)
    assert.match(refEdit, /geo:\s*geo1/, refEdit)
    assert.match(refEdit, /amount:\s*amt/, refEdit)
    assert.equal(unparse(compile(refEdit)), refEdit)

    // No mutation of original compiled program
    const afterEdits = unparse(program)
    assert.match(afterEdits, /tex:\s*src/, afterEdits)
    assert.match(afterEdits, /vol:\s*v/, afterEdits)
    assert.match(afterEdits, /geo:\s*g/, afterEdits)
})
