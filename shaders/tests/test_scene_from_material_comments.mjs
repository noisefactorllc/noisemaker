import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

for (const [scope, open, close] of [
    ['program', '', ''],
    ['part', 'part layer {\n', '\n}\nuse(layer)'],
]) {
    test(`from(synth, solid(...)) in a scene material preserves inner, outer, and preceding comments in ${scope} scope`, () => {
        const clean = compile(`search filter
${open}scene(mesh("box").material(from(synth, solid(color: [1, 0, 0])))).write(o0)
${close}
render(o0)`)
        assert.deepEqual(clean.diagnostics, [])
        const cleanScene = compileScene(clean)
        assert.deepEqual(cleanScene.materials.mat_0.baseColor, [1, 0, 0])
        assert.ok(unparse(clean).includes('.material(from(synth, solid(color: [1, 0, 0])))'), unparse(clean))

        const source = `search filter
${open}scene(mesh("box").material(
    // before material
    from /* outer */ (/* ns */ synth, /* call */ solid(/* col */ color: [1, 0, 0] /* end-inner */) /* end-outer */)
)).write(o0)
${close}
render(o0)`
        const program = compile(source)
        assert.deepEqual(program.diagnostics, [])
        assert.deepEqual(compileScene(program), cleanScene)

        const saved = unparse(program)
        const markers = [
            '// before material',
            '/* outer */',
            '/* ns */',
            '/* call */',
            'from(synth, solid(',
            '/* col */',
            'color: [1, 0, 0]',
            '/* end-inner */',
            '/* end-outer */',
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
}

test('from(synth, solid()) with trailing-only inner and outer comments preserves annotations and material semantics', () => {
    const clean = compile(`search filter
scene(mesh("box").material(from(synth, solid()))).write(o0)
render(o0)`)
    assert.deepEqual(clean.diagnostics, [])
    const cleanScene = compileScene(clean)
    assert.ok(unparse(clean).includes('.material(from(synth, solid()))'), unparse(clean))

    const source = `search filter
scene(mesh("box").material(from(synth, solid(/* inner-only */) /* outer-only */))).write(o0)
render(o0)`
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [])
    assert.deepEqual(compileScene(program), cleanScene)

    const saved = unparse(program)
    assert.ok(saved.includes(`from(synth, solid(
      /* inner-only */
      /* outer-only */
    ))`), saved)

    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.deepEqual(compileScene(reopened), cleanScene)
    assert.equal(unparse(reopened), saved)
})
