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

for (const [name, args, write] of [
    ['read', 'surface: o0', 'write(o1)'],
    ['read3d', 'tex3d: vol1, geo: geo1', 'write3d(vol2, geo2)']
]) {
    for (const skip of [true, false]) {
        test(`a scene part keeps normalized ${name} annotations when _skip is ${skip}`, () => {
            const id = skip ? '' : ', _id: "layered"'
            const program = compile(`search synth
part layer {
    ${name}(${args}, /* skip */ _skip: // flag
        ${skip}${id} /* end */).${write}
}
scene(mesh("box")).write(o0)
use(layer)
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            const saved = unparse(program)
            assert.deepEqual(saved.match(/\/\* skip \*\/|\/\/ flag|\/\* end \*\//g), ['/* skip */', '// flag', '/* end */'])
            assert.equal(saved.includes('_skip: true'), skip)
            assert.equal(saved.includes('_skip:'), skip)
            assert.equal(saved.includes('_id: "layered"'), !skip)
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(compileScene(reopened), compileScene(program))
            assert.equal(unparse(reopened), saved)
        })
    }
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

test('a scene part keeps comments between write or write3d and its opening parenthesis in source order', () => {
    const bareSource = `search synth
part layer {
    scene(mesh("box")).write /* select */ (o0)
    read3d(vol0, geo0).write3d /* select */ (vol1, geo1)
}
use(layer)
render(o0)`
    const bareProgram = compile(bareSource)
    assert.deepEqual(bareProgram.diagnostics, [])
    const bareSaved = unparse(bareProgram)
    assert.ok(bareSaved.includes(`write(
        /* select */
        o0
      )`), bareSaved)
    assert.ok(bareSaved.includes(`write3d(
        /* select */
        vol1,
        geo1
      )`), bareSaved)
    const bareReopened = compile(bareSaved)
    assert.deepEqual(bareReopened.diagnostics, [])
    assert.deepEqual(bareReopened.plans[0].then[0].write, bareProgram.plans[0].then[0].write)
    assert.deepEqual(bareReopened.plans[0].then[0].chain.at(-1), bareProgram.plans[0].then[0].chain.at(-1))
    assert.deepEqual(bareReopened.plans[0].then[1], bareProgram.plans[0].then[1])
    assert.deepEqual(compileScene(bareReopened), compileScene(bareProgram))
    assert.equal(unparse(bareReopened), bareSaved)

    const combinedSource = `search synth
part layer {
    scene(mesh("box")).write /* select */ (
        // output
        o0,
        _id: "main"
    )
    read3d(vol0, geo0).write3d /* select3d */ (
        // volume
        vol1,
        geo1,
        _id: "both"
    )
}
use(layer)
render(o0)`
    const combinedProgram = compile(combinedSource)
    assert.deepEqual(combinedProgram.diagnostics, [])
    const combinedSaved = unparse(combinedProgram)
    assert.ok(combinedSaved.includes(`write(
        /* select */
        // output
        o0,
        _id: "main"
      )`), combinedSaved)
    assert.ok(combinedSaved.includes(`write3d(
        /* select3d */
        // volume
        vol1,
        geo1,
        _id: "both"
      )`), combinedSaved)
    const combinedReopened = compile(combinedSaved)
    assert.deepEqual(combinedReopened.diagnostics, [])
    assert.deepEqual(combinedReopened.plans[0].then[0].write, combinedProgram.plans[0].then[0].write)
    assert.deepEqual(combinedReopened.plans[0].then[0].chain.at(-1), combinedProgram.plans[0].then[0].chain.at(-1))
    assert.deepEqual(combinedReopened.plans[0].then[1], combinedProgram.plans[0].then[1])
    assert.deepEqual(compileScene(combinedReopened), compileScene(combinedProgram))
    assert.equal(unparse(combinedReopened), combinedSaved)
})
