import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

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
