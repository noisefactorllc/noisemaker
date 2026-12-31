import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile, unparse } from '../src/lang/index.js'

for (const signal of ['sin(v)', 'snoise(1,v)']) {
    for (const inline of [false, true]) {
        test('detaches whole colorMix endpoints: ' + signal + (inline ? ' inline' : ' direct'), () => {
            const expr = 'colorMix(a, b, x)'
            const compiled = compile([
                'search synth', 'let v = 0.4', 'let x = 0.8', 'let w = ' + signal,
                'let a = rgb(cos(w), 0, 0)', 'let b = rgb(0, snoise(w, x), 0)',
                'return ' + (inline ? '{c: ' + expr + '}' : expr), 'render(o0)'
            ].join('\n'))
            assert.deepEqual(compiled.diagnostics, [])
            const saved = unparse({ ...compiled, vars: [] })
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            const returned = reopened.plans.find(plan => plan.type === 'Return').value
            const mix = inline ? returned.properties.c : returned
            assert.deepEqual(mix.args.slice(0, 2).map(value => value.name), ['rgb', 'rgb'])
        })
    }
}
