import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

for (const use of [
    'use(layer, _id: "first")',
    `use(
  // layer
  layer,
  // instance
  _id: "first"
  // end
)`
]) {
    test(`a scene part keeps the authored use arguments ${use.includes('//') ? 'with comments' : 'in compact form'}`, () => {
        const program = compile(`search synth
part layer { scene(mesh("box")).write(o0) }
${use}
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse(program)
        assert.ok(saved.includes(use), saved)
        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(compileScene(reopened), compileScene(program))
        assert.equal(unparse(reopened), saved)
    })
}

test('a saved scene part keeps render annotations in order around the selected output', () => {
    const source = `search synth
part layer { scene(mesh("box")).write(o2) }
use(layer)
// before
render /* select */ (// output
o2 /* end */)
// after`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    const saved = unparse(program)
    assert.ok(saved.endsWith('// before\n/* select */\n// output\n/* end */\nrender(o2)\n// after'), saved)
    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(reopened.render, 'o2')
    assert.deepEqual(compileScene(reopened), compileScene(program))
    assert.equal(unparse(reopened), saved)
    assert.throws(() => compile(source.replace('o2 /* end */', 'who')), error => {
        assert.equal(error.diagnostic.code, 'P005')
        assert.deepEqual(error.diagnostic.location, { line: 6, column: 1 })
        return true
    })
})

for (const write of [
    'write(o0, _id: "main")',
    `write(
        // output
        o0
        // end
      )`,
    `write(
        o0,
        // identity
        _id: "main"
        // end
      )`
]) {
    test(`a scene part keeps its output declaration ${write}`, () => {
        const program = compile(`search synth
part layer { scene(mesh("box")).${write} }
use(layer)
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse(program)
        assert.ok(saved.includes(write), saved)
        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(compileScene(reopened), compileScene(program))
        assert.equal(unparse(reopened), saved)
    })
}

for (const write of [
    'write3d(vol1, geo1, _id: "both")',
    `write3d(
        // volume
        vol1,
        // geometry
        geo1,
        // identity
        _id: "both"
        // end
      )`,
    `write3d(
        vol1,
        geo1
        // end
      )`
]) {
    test(`a scene part keeps paired outputs in ${write}`, () => {
        const program = compile(`search synth
part layer {
    scene(mesh("box")).write(o1)
    read3d(vol0, geo0).${write}
}
use(layer)
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse(program)
        assert.ok(saved.includes(write), saved)
        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(reopened.plans[0].then[1], program.plans[0].then[1])
        assert.deepEqual(compileScene(reopened), compileScene(program))
        assert.equal(unparse(reopened), saved)
    })
}

for (const read of [
    'read(o1)',
    'read3d(vol0, geo0)',
    `read(
      // history
      o1
      // end
    )`,
    `read3d(
      // identity
      _id: "model",
      // volume
      tex3d: vol0,
      // geometry
      geo: geo0
      // end
    )`
]) {
    test(`a scene part keeps its input declaration ${read}`, () => {
        const program = compile(`search synth
part layer {
    scene(mesh("box")).write(o1)
    ${read}.write(o0)
}
use(layer)
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse(program)
        assert.ok(saved.includes(read), saved)
        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(compileScene(reopened), compileScene(program))
        assert.equal(unparse(reopened), saved)
    })
}

for (const comment of ['/* kept */', '// kept', '']) {
    test(`a local scene binding in a part round-trips with ${comment || 'no comment'}`, () => {
        const value = comment ? `sin(${comment}\ntime)` : 'sin(time)'
        const program = compile(`search synth
part layer {
    let speed = ${value}
    scene(mesh("box", pos: [speed, 0, 0])).write(o0)
}
use(layer)
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        const text = unparse(program)
        if (comment) {
            assert.equal(text.split(comment).length, 2)
            assert.ok(text.includes(`    let speed = sin(\n      ${comment}\n      time\n    )`))
        } else {
            assert.ok(text.includes('    let speed = sin(time)'))
        }
        assert.ok(text.includes('mesh("box", pos: [speed, 0, 0])'))
        const saved = compile(text)
        assert.deepEqual(saved.diagnostics, [])
        assert.deepEqual(compileScene(saved), compileScene(program))
        assert.equal(unparse(saved), text)
    })
}
