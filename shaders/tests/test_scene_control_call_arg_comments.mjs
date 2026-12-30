import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

for (const [scope, open, close] of [
    ['program', '', ''],
    ['part', 'part layer {\n', '\n}\nuse(layer)'],
]) {
    test(`return preserves nested call-argument operator comments in ${scope} scope`, () => {
        const clean = compile(`search synth
${open}if (false) {
    return sin(3)
}
scene(mesh("box")).write(o0)
${close}
render(o0)`)
        assert.deepEqual(clean.diagnostics, [])

        for (const argExpr of ['1 /* phase */ + 2', '1 + /* phase */ 2']) {
            const program = compile(`search synth
${open}if (false) {
    return sin(${argExpr})
}
scene(mesh("box")).write(o0)
${close}
render(o0)`)
            assert.deepEqual(program.diagnostics, [], `${scope} ${argExpr}`)
            const saved = unparse(program)
            assert.match(saved, /return sin\(\n\s*\/\* phase \*\/\n\s*3\n\s*\)/, `${scope} ${argExpr}:\n${saved}`)
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(compileScene(reopened), compileScene(clean))
            assert.equal(unparse(reopened), saved)
        }
    })
}

for (const [scope, open, close] of [
    ['statement', '', ''],
    ['part', 'part layer {\n', '\n}\nuse(layer)'],
]) {
    test(`maybe preserves nested call-argument operator comments and deterministic outcomes in ${scope} scope`, () => {
        const clean = compile(`search synth
seed 7
${open}maybe(rand(0.25 + 0.25, 0.8)) {
    scene(mesh("box")).write(o0)
}
${close}
render(o0)`)
        assert.deepEqual(clean.diagnostics, [])

        for (const lowExpr of ['0.25 /* low */ + 0.25', '0.25 + /* low */ 0.25']) {
            const program = compile(`search synth
seed 7
${open}maybe(rand(${lowExpr}, 0.8)) {
    scene(mesh("box")).write(o0)
}
${close}
render(o0)`)
            assert.deepEqual(program.diagnostics, [], `${scope} ${lowExpr}`)
            const saved = unparse(program)
            assert.match(saved, /maybe\(rand\(\n\s*\/\* low \*\/\n\s*0\.5,\n\s*0\.8\n\s*\)\)/, `${scope} ${lowExpr}:\n${saved}`)
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(compileScene(reopened), compileScene(clean))
            assert.equal(unparse(reopened), saved)
            const cleanBranch = scope === 'part' ? clean.plans[0].then[0] : clean.plans[0]
            const branch = scope === 'part' ? program.plans[0].then[0] : program.plans[0]
            const reopenedBranch = scope === 'part' ? reopened.plans[0].then[0] : reopened.plans[0]
            assert.equal(branch.cond, cleanBranch.cond)
            assert.equal(reopenedBranch.cond, cleanBranch.cond)
        }
    })
}

test('chain tail maybe preserves nested call-argument operator comments and deterministic outcomes', () => {
    const clean = compile(`search synth
seed 7
scene(mesh("box"))
  maybe(rand(0.2 + 0.1, 0.8)) {
    .write(o1)
  }
  .write(o0)
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])
    const expectedOps = clean.plans[0].chain.map(step => step.op === '_write' ? step.args.tex.name : step.op)

    for (const lowExpr of ['0.2 /* low */ + 0.1', '0.2 + /* low */ 0.1']) {
        const program = compile(`search synth
seed 7
scene(mesh("box"))
  maybe(rand(${lowExpr}, 0.8)) {
    .write(o1)
  }
  .write(o0)
render(o0)`)
        assert.deepEqual(program.diagnostics, [], lowExpr)
        assert.deepEqual(
            program.plans[0].chain.map(step => step.op === '_write' ? step.args.tex.name : step.op),
            expectedOps
        )
        const saved = unparse(program)
        assert.match(saved, /maybe\(rand\(\n\s*\/\* low \*\/\n\s*0\.30000000000000004,\n\s*0\.8\n\s*\)\)/, `${lowExpr}:\n${saved}`)
        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(
            reopened.plans[0].chain.map(step => step.op === '_write' ? step.args.tex.name : step.op),
            expectedOps
        )
        assert.deepEqual(compileScene(reopened), compileScene(clean))
        assert.equal(unparse(reopened), saved)
    }
})

test('return and maybe call-argument comments do not enable scene-only arithmetic or alter ordinary calls', () => {
    assert.throws(
        () => compile(`search synth
if (false) {
    return sin(time /* phase */ + 1)
}
scene(mesh("box")).write(o0)
render(o0)`),
        /Expected number/
    )

    assert.throws(
        () => compile(`search synth
maybe(rand(time /* low */ + 0.1, 0.8)) {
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
