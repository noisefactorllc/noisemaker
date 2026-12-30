import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

test('grouped return expressions in scene branches and parts preserve arithmetic comments in source order', () => {
    const clean = compile(`search synth
if (false) {
    return 1
}
part layer {
    if (false) {
        return 0
    }
    scene(mesh("box")).write(o0)
}
use(layer)
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])

    const source = `search synth
if (false) {
    return (/* lead */ 1 /* left */ + /* right */ 0 /* trail */)
}
part layer {
    if (false) {
        return ((1 /* inner */ * /* factor */ 2) /* outer */ - /* sub */ 2)
    }
    scene(mesh("box")).write(o0)
}
use(layer)
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    assert.equal(program.plans[0].source.then[0].value.value, 1)
    assert.deepEqual(compileScene(program), compileScene(clean))

    const saved = unparse(program)
    assert.ok(saved.includes(`if (false) {
/* lead */
/* left */
/* right */
/* trail */
return 1
}`), saved)
    assert.ok(saved.includes(`    if (false) {
        /* inner */
        /* factor */
        /* outer */
        /* sub */
        return 0
    }`), saved)

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(reopened.plans[0].source.then[0].value.value, 1)
    assert.deepEqual(compileScene(reopened), compileScene(clean))
    assert.equal(unparse(reopened), saved)
})

test('grouped maybe probabilities preserve arithmetic comments across statement, part layer, and chain tail', () => {
    const clean = compile(`search synth
maybe(1) {
    scene(mesh("box")).write(o0)
}
maybe(0) {
    scene(mesh("sphere")).write(o1)
}
part layer {
    maybe(1) {
        scene(mesh("box"))
          maybe(1) {
            .write(o2)
          }
          maybe(0) {
            .write(o3)
          }
          .write(o0)
    }
}
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])

    const source = `search synth
maybe((/* lead */ 1 /* left */ + /* right */ 0 /* trail */)) {
    scene(mesh("box")).write(o0)
}
maybe(((0 /* a */ + /* b */ 0) /* c */ * /* d */ 1)) {
    scene(mesh("sphere")).write(o1)
}
part layer {
    maybe((1 /* part-left */ + /* part-right */ 0)) {
        scene(mesh("box"))
          maybe((1 /* tail-left */ + /* tail-right */ 0)) {
            .write(o2)
          }
          maybe((0 /* skip-left */ * /* skip-right */ 1)) {
            .write(o3)
          }
          .write(o0)
    }
}
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    assert.equal(program.plans[0].source.probability.value, 1)
    assert.equal(program.plans[0].cond, true)
    assert.equal(program.plans[1].source.probability.value, 0)
    assert.equal(program.plans[1].cond, false)
    assert.deepEqual(compileScene(program), compileScene(clean))

    const saved = unparse(program)
    assert.ok(saved.includes(`maybe(1) {
    /* lead */
    /* left */
    /* right */
    /* trail */
    scene(`), saved)
    assert.ok(saved.includes(`maybe(0) {
    /* a */
    /* b */
    /* c */
    /* d */
    scene(`), saved)
    assert.ok(saved.includes(`    maybe(1) {
        /* part-left */
        /* part-right */
        scene(`), saved)
    assert.ok(saved.includes(`          maybe(1) {
              /* tail-left */
              /* tail-right */
              .write(o2)
          }`), saved)
    assert.ok(saved.includes(`          maybe(0) {
              /* skip-left */
              /* skip-right */
              .write(o3)
          }`), saved)

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(reopened.plans[0].source.probability.value, 1)
    assert.equal(reopened.plans[0].cond, true)
    assert.equal(reopened.plans[1].source.probability.value, 0)
    assert.equal(reopened.plans[1].cond, false)
    assert.deepEqual(compileScene(reopened), compileScene(clean))
    assert.equal(unparse(reopened), saved)
})

test('grouped expressions keep normal-call syntax rejection and scene assignment guard unchanged', () => {
    assert.throws(
        () => compile('search synth\nnoise((1 /* left */ + 2)).write(o0)\nrender(o0)'),
        (error) => error?.diagnostic?.code === 'P002'
    )

    assert.throws(
        () => compile('search synth\nscene(mesh("box", pos: [(x = 1), 0, 0])).write(o0)\nrender(o0)'),
        (error) => error?.diagnostic?.code === 'P001' && error.message.includes("Cannot assign to 'x' inside scene()")
    )

    const sceneGrouped = compile('search synth\nscene(mesh("box", pos: [(1 /* left */ + /* right */ 2), 0, 0])).write(o0)\nrender(o0)')
    assert.deepEqual(sceneGrouped.diagnostics, [])
    const saved = unparse(sceneGrouped)
    assert.ok(saved.includes('/* left */'), saved)
    assert.ok(saved.includes('/* right */'), saved)
    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.deepEqual(compileScene(reopened), compileScene(sceneGrouped))
    assert.equal(unparse(reopened), saved)
})
