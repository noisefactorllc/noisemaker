import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

registerOp('synth.diagFilter', { name: 'diagFilter', args: [] })

for (const part of [false, true]) {
    for (const id of ['', ', id: "group"']) {
        const path = part ? 'in a part' : 'in a compiled chain'
        test(`a scene subchain keeps closing comments ${path} ${id ? 'with' : 'without'} an id`, () => {
            const header = `subchain(name: "test"${id})`
            const after = id ? '/*after*/ // end\n' : '/*after*/'
            const chain = `scene(mesh("box")).${header} { /* before */ .diagFilter() ${after} }.write(o0)`
            const body = part ? `part layer { ${chain} }\nuse(layer)` : chain
            const program = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(program.diagnostics, [])
            const saved = unparse(program)
            const lines = saved.split('\n').map(line => line.trim())
            const start = lines.indexOf(`.${header} {`)
            assert.ok(start >= 0, saved)
            assert.deepEqual(lines.slice(start + 1, lines.indexOf('}', start)), [
                '/* before */', '.diagFilter()', '/*after*/', ...(id ? ['// end'] : [])
            ])
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.equal(unparse(reopened), saved)
        })
    }
}
