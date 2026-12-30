import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

for (const branch of ['if', 'elif']) {
    test(`a part keeps its ${branch} signal comment and scene through two saves`, () => {
        const first = branch === 'if' ? '' : 'if (false) { read(o2).write(o1) } '
        const comment = branch === 'if' ? '/* kept */' : '// kept'
        const original = compile(`search synth
part layer {
    ${first}${branch} (sin(${comment}
    time)) { scene(mesh("box")).write(o0) }
}
use(layer)
render(o0)`)
        assert.deepEqual(original.diagnostics, [])
        const text = unparse(original)
        assert.equal(text.split(comment).length, 2)
        assert.ok(text.includes(`${branch} (sin(\n      ${comment}\n      time\n    )) {\n        scene(`))
        if (first) assert.ok(text.includes('    if (false) {\n        read(o2)'))
        const reopened = compile(text)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(compileScene(reopened), compileScene(original))
        assert.equal(unparse(reopened), text)
    })
}

function program(source) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    return result
}

for (const value of [true, false]) {
    for (const local of [false, true]) {
        test(`part if keeps a ${local ? 'local' : 'detached'} ${value} condition`, () => {
            const binding = `let flag = ${value}`
            const compiled = program(`search synth
${local ? '' : binding}
part layer {
    ${local ? binding : ''}
    if (flag) { scene(mesh("box")).write(o0) }
}
use(layer)
render(o0)`)
            const live = unparse(compiled)
            assert.match(live, /if \(flag\)/)
            const edited = program(live.replace(binding, `let flag = ${!value}`))
            const branch = result => result.plans[0].then.find(p => p.type === 'Branch')
            assert.equal(branch(edited).cond, !value)

            const detached = { ...compiled, vars: [] }
            const text = unparse(detached)
            assert.ok(text.includes(`if (${local ? 'flag' : value})`), text)
            const saved = program(text)
            assert.equal(branch(saved).cond, value)
            assert.deepEqual(compileScene(saved), compileScene(compiled))
            assert.equal(unparse(saved), text)
            assert.match(unparse(detached, {}, { visibleLets: ['flag'] }), /if \(flag\)/)
            assert.equal(unparse(compiled), live)
        })
    }
}

test('a shared part retains a common missing condition across uses', () => {
    const compiled = program(`search synth
let flag = false
part layer { if (flag) { scene(mesh("box")).write(o0) } }
use(layer, _id: "first")
use(layer, _id: "other")
render(o0)`)
    const detached = { ...compiled, vars: [] }
    const text = unparse(detached)
    assert.match(text, /if \(false\)/)
    assert.equal(unparse(program(text)), text)
    compiled.plans[1].then[0].cond = true
    assert.match(unparse(detached), /if \(flag\)/)
})

for (const arm of ['elif (true)', 'else']) {
    test(`a part recovers a missing condition nested in ${arm}`, () => {
        const compiled = program(`search synth
let flag = false
part layer {
    if (false) { read(o1).write(o2) } ${arm} {
        if (flag) { scene(mesh("box")).write(o0) }
    }
}
use(layer)
render(o0)`)
        const text = unparse({ ...compiled, vars: [] })
        assert.doesNotMatch(text, /\bflag\b/)
        const saved = program(text)
        assert.deepEqual(compileScene(saved), compileScene(compiled))
        assert.equal(unparse(saved), text)
    })
}

for (const value of [true, false]) {
    for (const local of [false, true]) {
        test(`part elif keeps a ${local ? 'local' : 'detached'} ${value} condition`, () => {
            const binding = `let flag = ${value}`
            const compiled = program(`search synth
${local ? '' : binding}
part layer {
    ${local ? binding : ''}
    if (false) { read(o1).write(o2) }
    elif (flag) { scene(mesh("box")).write(o0) }
}
use(layer)
render(o0)`)
            const live = unparse(compiled)
            assert.match(live, /elif \(flag\)/)
            const edited = program(live.replace(binding, `let flag = ${!value}`))
            const condition = result => result.plans[0].then.find(p => p.type === 'Branch').elif[0].cond
            assert.equal(condition(edited), !value)
            const detached = { ...compiled, vars: [] }
            const text = unparse(detached)
            const saved = program(text)
            assert.ok(text.includes(`elif (${local ? 'flag' : value})`), text)
            assert.equal(condition(saved), value)
            assert.deepEqual(compileScene(saved), compileScene(compiled))
            assert.equal(unparse(saved), text)
            assert.match(unparse(detached, {}, { visibleLets: ['flag'] }), /elif \(flag\)/)
            assert.equal(unparse(compiled), live)
        })
    }
}

test('shared part elif arms recover their own common conditions', () => {
    const compiled = program(`search synth
let a = false
let b = true
part layer {
    if (false) { read(o1).write(o2) }
    elif (a) { read(o2).write(o3) }
    elif (b) { scene(mesh("box")).write(o0) }
}
use(layer, _id: "first")
use(layer, _id: "other")
render(o0)`)
    const detached = { ...compiled, vars: [] }
    const text = unparse(detached)
    assert.match(text, /elif \(false\)[\s\S]*elif \(true\)/)
    assert.equal(unparse(program(text)), text)
    compiled.plans[1].then[0].elif[0].cond = true
    assert.match(unparse(detached), /elif \(a\)[\s\S]*elif \(true\)/)
})
