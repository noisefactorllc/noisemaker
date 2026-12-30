import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'

function saveReturn(statement) {
    const program = compile('search synth\nscene(mesh("box")).write(o0)\n' + statement + '\nrender(o0)')
    assert.deepEqual(program.diagnostics, [])
    const text = unparse(program)
    const reopened = compile(text)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(unparse(reopened), text)
    return text
}

for (const block of [false, true]) {
    const context = block ? 'inside maybe' : 'at top level'
    const save = value => saveReturn(block ? 'maybe(1) {\nreturn ' + value + '\n}' : 'return ' + value)

    test('a scene return keeps its argument comment ' + context, () => {
        const saved = save('sin(/* cycle */ time)')
        assert.match(saved, /return sin\(\s*\/\* cycle \*\/\s+time\s*\)/)
    })

    test('a scene return keeps its element comment and array shape ' + context, () => {
        assert.match(save('[1, /* y */ 2, 3]'), /return \[\s*1,\s*\/\* y \*\/\s+2,\s*3\s*\]/)
        assert.match(save('[[1, /* y */ 2], [3, 4]]'), /return \[\s*\[\s*1,\s*\/\* y \*\/\s+2\s*\],\s*\[\s*3,\s*4\s*\]\s*\]/)
    })

    test('plain scene return values stay compact ' + context, () => {
        assert.match(save('sin(time)'), /return sin\(time\)\n/)
        assert.match(save('[1, 2, 3]'), /return \[1, 2, 3\]\n/)
        assert.match(save('1 + 2'), /return 3\n/)
        assert.match(save(''), /return\n/)
    })
}
