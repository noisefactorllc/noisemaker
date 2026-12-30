import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'

for (const branch of ['if', 'elif']) {
    test(`a scene ${branch} condition retains its signal comment across saves`, () => {
        const first = branch === 'if' ? 'sin(/* kept */ time)' : 'sin(time)'
        const next = branch === 'elif' ? 'cos(// kept\ntime)' : 'cos(time)'
        const source = `search synth, filter
if (${first}) {
let note = "/* literal */"
scene(mesh("box")).write(o0)
} elif (${next}) {
scene(mesh("sphere")).write(o0)
}
render(o0)`
        const initial = compile(source)
        assert.deepEqual(initial.diagnostics, [])
        const text = unparse(initial)
        const comment = branch === 'if' ? '/* kept */' : '// kept'
        assert.equal(text.split(comment).length, 2)
        const marker = text.indexOf(comment)
        const call = branch === 'if' ? 'if (sin(' : 'elif (cos('
        assert.ok(text.includes(call))
        assert.ok(marker > text.indexOf(call))
        assert.ok(marker < text.indexOf('time', text.indexOf(call)))
        assert.match(text, /^let note = "\/\* literal \*\/"$/m)
        const round = compile(text)
        assert.deepEqual(round.diagnostics, [])
        assert.equal(round.plans[0].type, 'Branch')
        assert.equal(round.plans[0].source.condition.name, 'sin')
        assert.equal(round.plans[0].source.elif[0].condition.name, 'cos')
        assert.equal(round.plans[0].then[0].expr.value, '/* literal */')
        assert.equal(unparse(round), text)
    })
}
