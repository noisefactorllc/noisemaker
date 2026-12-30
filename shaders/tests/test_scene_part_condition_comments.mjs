import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

for (const branch of ['if', 'elif']) {
    test(`a part keeps its ${branch} signal comment and scene through two saves`, () => {
        const first = branch === 'if' ? '' : 'if (false) { read(o2).write(o1) } '
        const comment = branch === 'if' ? '/* kept */' : '// kept'
        const original = compile(`search synth
part layer {
    ${first}${branch} (sin(${comment}
    time)) { scene(mesh("box")).write(o0) }
}
use(layer)
render(o0)`)
        assert.deepEqual(original.diagnostics, [])
        const text = unparse(original)
        assert.equal(text.split(comment).length, 2)
        assert.ok(text.includes(`${branch} (sin(\n      ${comment}\n      time\n    )) {\n        scene(`))
        if (first) assert.ok(text.includes('    if (false) {\n        read(o2)'))
        const reopened = compile(text)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(compileScene(reopened), compileScene(original))
        assert.equal(unparse(reopened), text)
    })
}
