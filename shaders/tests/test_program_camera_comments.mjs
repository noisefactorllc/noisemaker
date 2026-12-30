import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileProgramCamera } from '../src/rendering/scene-compiler.js'

for (const [where, arg] of [
    ['keyword', '// kept\nfov: 60'],
    ['position element', 'pos: [// kept\n1, 0, 5]'],
    ['nested signal', 'pos: [sin(// kept\ntime), 0, 5]']
]) {
    test(`a program camera retains its ${where} comment through two saves`, () => {
        const source = `search synth, filter
let before = 1
// lens
camera(${arg})
let after = 2
read(o1).write(o0)
render(o0)`
        let program = compile(source)
        assert.deepEqual(program.diagnostics, [])
        const camera = compileProgramCamera(program)
        assert.equal(camera.source, 'statement')
        let saved
        for (let i = 0; i < 2; i++) {
            const text = unparse(program)
            assert.equal(text.match(/\/\/ kept/g)?.length, 1)
            assert.equal(text.match(/\/\/ lens/g)?.length, 1)
            assert.match(text, /let before = 1\s+\/\/ lens\s+camera\([\s\S]*\/\/ kept[\s\S]*\)\s+let after = 2\s+read\(o1\)/)
            if (saved) assert.equal(text, saved)
            saved = text
            program = compile(text)
            assert.deepEqual(program.diagnostics, [])
            assert.deepEqual(compileProgramCamera(program), camera)
        }
    })
}

test('a camera without internal comments keeps its compact form', () => {
    const program = compile('search synth, filter\ncamera(fov: 45)\nread(o1).write(o0)\nrender(o0)')
    assert.deepEqual(program.diagnostics, [])
    assert.match(unparse(program), /^camera\(fov: 45\)$/m)
})
