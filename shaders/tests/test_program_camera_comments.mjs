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

test('a standalone camera accepts the same annotated arithmetic as a scene camera', () => {
    const camera = `camera(pos: [2 * sin(time), -time, 5], fov: 45 /* lens */ + sin(time) * 10)`
    const reference = compileProgramCamera(compile(`search synth
scene(${camera}, mesh("box")).write(o0)
render(o0)`))
    const program = compile(`search synth
${camera}
read(o1).write(o0)
render(o0)`)
    assert.deepEqual(program.diagnostics, [])
    const expected = { ...reference, source: 'statement' }
    assert.deepEqual(expected.bound, ['pos', 'fov'])
    assert.deepEqual(compileProgramCamera(program), expected)
    const text = unparse(program)
    assert.match(text, /\/\* lens \*\/\s+fov: 45 \+ sin\(time\) \* 10/)
    const reopened = compile(text)
    assert.deepEqual(reopened.diagnostics, [])
    assert.deepEqual(compileProgramCamera(reopened), expected)
    assert.equal(unparse(reopened), text)
})

test('a camera followed by a chain link keeps ordinary argument rules', () => {
    for (const tail of ['.write(o0)', 'maybe(0.5) { .blur() }.write(o0)']) {
        assert.throws(() => compile(`search synth\ncamera(fov: 45 + sin(time)) /* link */ ${tail}\nrender(o0)`),
            /Expected number/)
    }
})

test('a camera without internal comments keeps its compact form', () => {
    const program = compile('search synth, filter\ncamera(fov: 45)\nread(o1).write(o0)\nrender(o0)')
    assert.deepEqual(program.diagnostics, [])
    assert.match(unparse(program), /^camera\(fov: 45\)$/m)
})
