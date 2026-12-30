import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

for (const [scope, open, close] of [
    ['program', '', ''],
    ['part', 'part layer {\n', '\n}\nuse(layer)'],
]) {
    test(`if and elif conditions preserve operator comments inside call arguments in ${scope} scope`, () => {
        const cleanIf = compile(`search synth
${open}if (sin(3)) {
    scene(mesh("box")).write(o0)
} elif (cos(3)) {
    read(o2).write(o1)
}
${close}
render(o0)`)
        assert.deepEqual(cleanIf.diagnostics, [])

        const beforeOpIf = compile(`search synth
${open}if (sin(1 /* phase */ + 2)) {
    scene(mesh("box")).write(o0)
} elif (cos(1 /* alt */ + 2)) {
    read(o2).write(o1)
}
${close}
render(o0)`)
        assert.deepEqual(beforeOpIf.diagnostics, [])
        const savedBefore = unparse(beforeOpIf)
        assert.match(savedBefore, /if \(sin\(\n\s*\/\* phase \*\/\n\s*3\n\s*\)\)/, savedBefore)
        assert.match(savedBefore, /elif \(cos\(\n\s*\/\* alt \*\/\n\s*3\n\s*\)\)/, savedBefore)
        const reopenedBefore = compile(savedBefore)
        assert.deepEqual(reopenedBefore.diagnostics, [])
        assert.deepEqual(compileScene(reopenedBefore), compileScene(cleanIf))
        assert.equal(unparse(reopenedBefore), savedBefore)

        const cleanElif = compile(`search synth
${open}if (false) {
    read(o2).write(o1)
} elif (smooth(time, tau: 0.1, _id: "cond")) {
    scene(mesh("box")).write(o0)
}
${close}
render(o0)`)
        assert.deepEqual(cleanElif.diagnostics, [])

        const afterOp = compile(`search synth
${open}if (sin(1 + /* phase */ 2)) {
    read(o2).write(o1)
} elif (smooth(time, tau: 1 / // settle
10, _id: "cond")) {
    scene(mesh("box")).write(o0)
}
${close}
render(o0)`)
        assert.deepEqual(afterOp.diagnostics, [])
        const savedAfter = unparse(afterOp)
        assert.match(savedAfter, /if \(sin\(\n\s*\/\* phase \*\/\n\s*3\n\s*\)\)/, savedAfter)
        assert.match(savedAfter, /\/\/ settle\n\s*tau: 0\.1,/, savedAfter)
        const reopenedAfter = compile(savedAfter)
        assert.deepEqual(reopenedAfter.diagnostics, [])
        assert.deepEqual(compileScene(reopenedAfter), compileScene(afterOp))
        assert.equal(unparse(reopenedAfter), savedAfter)
    })
}

test('scene condition call argument comments do not enable scene-only signal arithmetic or alter ordinary calls', () => {
    assert.throws(
        () => compile(`search synth
if (sin(time /* phase */ + 1)) {
    scene(mesh("box")).write(o0)
}
render(o0)`),
        /Expected number/
    )

    assert.throws(
        () => compile('search synth\nnoise(1 /* scale */ + 2).write(o0)\nrender(o0)'),
        (error) => error?.diagnostic?.code === 'P002'
    )
})
