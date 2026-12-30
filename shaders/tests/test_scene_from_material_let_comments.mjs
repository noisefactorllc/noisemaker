import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

test('program-scope let binding of from(synth, solid(...)) keeps annotations once on the declaration without leaking to uses', () => {
    const clean = compile(`search filter
let m = from(synth, solid(color: [1, 0, 0]))
scene(mesh("box").material(m), mesh("sphere").material(m)).write(o0)
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])
    const cleanScene = compileScene(clean)
    assert.deepEqual(cleanScene.materials.mat_0.baseColor, [1, 0, 0])
    assert.ok(unparse(clean).includes('let m = from(synth, solid(color: [1, 0, 0]))'), unparse(clean))

    const source = `search filter
// before let
let m = from /* outer */ (/* ns */ synth, /* call */ solid(/* col */ color: [1, 0, 0] /* ei */) /* eo */)
scene(mesh("box").material(m), mesh("sphere").material(m)).write(o0)
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    assert.deepEqual(compileScene(program), cleanScene)

    const saved = unparse(program)
    const markers = [
        '// before let',
        '/* outer */',
        '/* ns */',
        '/* call */',
        'let m = from(synth, solid(',
        '/* col */',
        'color: [1, 0, 0]',
        '/* ei */',
        '/* eo */',
        'mesh("box").material(m)',
        'mesh("sphere").material(m)',
    ]
    let lastPos = -1
    for (const marker of markers) {
        assert.equal(saved.split(marker).length, 2, `expected ${marker} once in:\n${saved}`)
        const pos = saved.indexOf(marker)
        assert.ok(pos > lastPos, `expected ${marker} in source order in:\n${saved}`)
        lastPos = pos
    }

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.deepEqual(compileScene(reopened), cleanScene)
    assert.equal(unparse(reopened), saved)
})

test('part-scope let binding of from(synth, solid(...)) keeps all annotations once in order on the binding', () => {
    const clean = compile(`search filter
part layer {
  let m = from(synth, solid(color: [1, 0, 0]))
  scene(mesh("box").material(m), mesh("sphere").material(m)).write(o0)
}
use(layer)
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])
    const cleanScene = compileScene(clean)
    assert.deepEqual(cleanScene.materials.mat_0.baseColor, [1, 0, 0])
    assert.ok(unparse(clean).includes('let m = from(synth, solid(color: [1, 0, 0]))'), unparse(clean))

    const source = `search filter
part layer {
  // before part let
  let m = from /* outer */ (/* ns */ synth, /* call */ solid(/* col */ color: [1, 0, 0] /* ei */) /* eo */)
  scene(mesh("box").material(m), mesh("sphere").material(m)).write(o0)
}
use(layer)
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    assert.deepEqual(compileScene(program), cleanScene)

    const saved = unparse(program)
    const markers = [
        '// before part let',
        '/* outer */',
        '/* ns */',
        '/* call */',
        'let m = from(synth, solid(',
        '/* col */',
        'color: [1, 0, 0]',
        '/* ei */',
        '/* eo */',
        'mesh("box").material(m)',
        'mesh("sphere").material(m)',
    ]
    let lastPos = -1
    for (const marker of markers) {
        assert.equal(saved.split(marker).length, 2, `expected ${marker} once in:\n${saved}`)
        const pos = saved.indexOf(marker)
        assert.ok(pos > lastPos, `expected ${marker} in source order in:\n${saved}`)
        lastPos = pos
    }

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.deepEqual(compileScene(reopened), cleanScene)
    assert.equal(unparse(reopened), saved)
})

test('nested scene use(part) let binding of from(synth, solid(...)) preserves all annotations once on the binding', () => {
    const source = `search filter
part layer {
  // before nested part let
  let m = from /* outer */ (/* ns */ synth, /* call */ solid(/* col */ color: [1, 0, 0] /* ei */) /* eo */)
  mesh("box").material(m)
}
scene(use(layer)).write(o0)
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])

    const saved = unparse(program)
    const markers = [
        '// before nested part let',
        '/* outer */',
        '/* ns */',
        '/* call */',
        'let m = from(synth, solid(',
        '/* col */',
        'color: [1, 0, 0]',
        '/* ei */',
        '/* eo */',
        '.material(m)',
    ]
    let lastPos = -1
    for (const marker of markers) {
        assert.equal(saved.split(marker).length, 2, `expected ${marker} once in:\n${saved}`)
        const pos = saved.indexOf(marker)
        assert.ok(pos > lastPos, `expected ${marker} in source order in:\n${saved}`)
        lastPos = pos
    }

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(unparse(reopened), saved)
})

test('if-block let binding of from(synth, solid(...)) keeps annotations once on the declaration', () => {
    const clean = compile(`search filter
if (1) {
  let m = from(synth, solid(color: [1, 0, 0]))
  scene(mesh("box").material(m)).write(o0)
}
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])
    const cleanScene = compileScene(clean)

    const source = `search filter
if (1) {
  let m = from /* outer */ (/* ns */ synth, /* call */ solid(/* col */ color: [1, 0, 0] /* ei */) /* eo */)
  scene(mesh("box").material(m)).write(o0)
}
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    assert.deepEqual(compileScene(program), cleanScene)

    const saved = unparse(program)
    const markers = [
        '/* outer */',
        '/* ns */',
        '/* call */',
        'let m = from(synth, solid(',
        '/* col */',
        'color: [1, 0, 0]',
        '/* ei */',
        '/* eo */',
        'mesh("box").material(m)',
    ]
    let lastPos = -1
    for (const marker of markers) {
        assert.equal(saved.split(marker).length, 2, `expected ${marker} once in:\n${saved}`)
        const pos = saved.indexOf(marker)
        assert.ok(pos > lastPos, `expected ${marker} in source order in:\n${saved}`)
        lastPos = pos
    }

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.deepEqual(compileScene(reopened), cleanScene)
    assert.equal(unparse(reopened), saved)
})
