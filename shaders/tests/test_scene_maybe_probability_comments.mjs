import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

test('statement maybe preserves arithmetic annotations in source order and keeps branch decisions', () => {
    const clean = compile(`search synth
maybe(1) {
    scene(mesh("box")).write(o0)
}
maybe(0) {
    scene(mesh("sphere")).write(o1)
}
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])

    const source = `search synth
maybe(/* lead */ 1 /* before */ + /* after */ 0 /* trail */) {
    // body
    scene(mesh("box")).write(o0)
}
maybe(0 /* skip-before */ * /* skip-after */ 1) {
    scene(mesh("sphere")).write(o1)
}
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    assert.equal(program.plans[0].source.probability.value, 1)
    assert.equal(program.plans[1].source.probability.value, 0)
    assert.equal(program.plans[0].cond, true)
    assert.equal(program.plans[1].cond, false)
    assert.equal(program.plans[0].then.length, 1)
    assert.equal(program.plans[1].then.length, 0)
    assert.deepEqual(compileScene(program), compileScene(clean))

    const saved = unparse(program)
    assert.ok(saved.includes(`maybe(1) {
    /* lead */
    /* before */
    /* after */
    /* trail */
    // body
    scene(`), saved)
    assert.ok(saved.includes(`maybe(0) {
    /* skip-before */
    /* skip-after */
    scene(`), saved)

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(reopened.plans[0].source.probability.value, 1)
    assert.equal(reopened.plans[1].source.probability.value, 0)
    assert.equal(reopened.plans[0].cond, true)
    assert.equal(reopened.plans[1].cond, false)
    assert.equal(reopened.plans[0].then.length, 1)
    assert.equal(reopened.plans[1].then.length, 0)
    assert.deepEqual(compileScene(reopened), compileScene(clean))
    assert.equal(unparse(reopened), saved)
})

test('part layer maybe preserves arithmetic annotations in source order and keeps branch decisions', () => {
    const clean = compile(`search synth
part layer {
    maybe(1) {
        scene(mesh("box")).write(o0)
    }
    maybe(0) {
        scene(mesh("sphere")).write(o1)
    }
}
use(layer)
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])

    const source = `search synth
part layer {
    maybe(1 /* before */ + 0) {
        scene(mesh("box")).write(o0)
    }
    maybe(0 + /* after */ 0) {
        scene(mesh("sphere")).write(o1)
    }
}
use(layer)
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    assert.equal(program.plans[0].then[0].source.probability.value, 1)
    assert.equal(program.plans[0].then[1].source.probability.value, 0)
    assert.equal(program.plans[0].then[0].cond, true)
    assert.equal(program.plans[0].then[1].cond, false)
    assert.deepEqual(compileScene(program), compileScene(clean))

    const saved = unparse(program)
    assert.ok(saved.includes(`    maybe(1) {
        /* before */
        scene(`), saved)
    assert.ok(saved.includes(`    maybe(0) {
        /* after */
        scene(`), saved)

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(reopened.plans[0].then[0].source.probability.value, 1)
    assert.equal(reopened.plans[0].then[1].source.probability.value, 0)
    assert.equal(reopened.plans[0].then[0].cond, true)
    assert.equal(reopened.plans[0].then[1].cond, false)
    assert.deepEqual(compileScene(reopened), compileScene(clean))
    assert.equal(unparse(reopened), saved)
})

test('chain tail maybe preserves arithmetic annotations in source order and keeps branch decisions', () => {
    const clean = compile(`search synth
scene(mesh("box"))
  maybe(1) {
    .write(o1)
  }
  maybe(0) {
    .write(o2)
  }
  .write(o0)
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])

    const source = `search synth
scene(mesh("box"))
  maybe(/* lead */ 1 /* before */ + /* after */ 0 /* trail */) {
    // body
    .write(o1)
  }
  maybe(0 /* skip-before */ * /* skip-after */ 1) {
    .write(o2)
  }
  .write(o0)
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    assert.deepEqual(
        program.plans[0].chain.map(step => step.op === '_write' ? step.args.tex.name : step.op),
        ['_scene.scene', 'o1', 'o0']
    )
    assert.equal(program.plans[0].source.chain[1].probability.value, 1)
    assert.equal(program.plans[0].source.chain[2].probability.value, 0)
    assert.deepEqual(compileScene(program), compileScene(clean))

    const saved = unparse(program)
    assert.ok(saved.includes(`  maybe(1) {
      /* lead */
      /* before */
      /* after */
      /* trail */
      // body
      .write(o1)
  }`), saved)
    assert.ok(saved.includes(`  maybe(0) {
      /* skip-before */
      /* skip-after */
      .write(o2)
  }`), saved)

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.deepEqual(
        reopened.plans[0].chain.map(step => step.op === '_write' ? step.args.tex.name : step.op),
        ['_scene.scene', 'o1', 'o0']
    )
    assert.equal(reopened.plans[0].source.chain[1].probability.value, 1)
    assert.equal(reopened.plans[0].source.chain[2].probability.value, 0)
    assert.deepEqual(compileScene(reopened), compileScene(clean))
    assert.equal(unparse(reopened), saved)
})
