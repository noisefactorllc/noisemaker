import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, mergeIntoEnums, stdEnums } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)
await registerCatalogEffect(root, 'filter/celShading')
await registerCatalogEffect(root, 'classicNoisedeck/fractal', true)

function compileBinding(body) {
    return compile('search synth\nseed 7\n' + body + '.write(o0)\nrender(o0)')
}

test('a first bare self-alias reports a cycle even when the output is independent', () => {
    const result = compileBinding('let a = a\nnoise()')
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.severity, d.message]), [
        ['S001', 'error', 'Automation cycle detected: a -> a']
    ])
})

test('an automation cycle points to the repeated identifier with or without a scene', () => {
    for (const output of ['noise()', 'scene(mesh("box"))']) {
        for (const [expr, column] of [['amp', 11], ['osc(speed: amp)', 22]]) {
            const result = compileBinding(`let amp = ${expr}\n${output}`)
            const cycle = result.diagnostics.find(d => d.code === 'S001' && d.identifier === 'amp')
            assert.deepEqual(cycle?.location, { line: 3, column }, `${expr} in ${output}`)
        }
    }
})

test('an unknown saved self-call is diagnosed when used as a starter', () => {
    const result = compileBinding('let a = a()\na()')
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.severity]), [['S001', 'error'], ['S005', 'error']])
    assert.equal(result.diagnostics[0].message, "Unknown effect: 'a'")
    assert.match(result.diagnostics[1].message, /write\(\) requires an input/)
})

for (const [body, seed] of [
    ['let a = a()\nnoise()', 8],
    ['let noise = noise()\nnoise()', 21],
    ['let a = noise\nlet a = a\na()', 8],
    ['let a = noise\nlet a = a()\na()', 96]
]) {
    test('noise binding and seed for ' + body.replaceAll('\n', ' then '), () => {
        const result = compileBinding(body)
        assert.deepEqual(result.diagnostics, [])
        const steps = result.plans.flatMap(plan => plan.chain)
        assert.deepEqual(steps.map(step => step.op), ['synth.noise', '_write'])
        assert.equal(steps[0].args.seed, seed)
    })
}

function checkVector(program, op, key, expected, messages) {
    const result = compile(program + '.write(o0)\nrender(o0)')
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.severity, d.message]),
        messages.map(message => ['S002', 'warning', message]), program)
    const step = result.plans.flatMap(plan => plan.chain).find(s => s.op === op)
    assert.ok(step, program)
    assert.deepEqual(step.args[key], expected, program)
}

for (const [expression, badValue] of [
    ['vec3(1 / 0, 0, 0)', 'Infinity'],
    ['vec3(0, -1 / 0, 0)', '-Infinity'],
    ['vec3(0, 0, 0 / 0)', 'NaN'],
    ['vec3(0.1, 0.2, 0.3)', null]
]) {
    test('celShading lightDirection from ' + expression, () => {
        const program = 'search synth, filter\nnoise().celShading(lightDirection: ' + expression + ')'
        const warnings = badValue === null ? [] : [
            `Argument out of range for 'lightDirection' in celShading() (got ${badValue}, requires a finite number)`
        ]
        checkVector(program, 'filter.celShading', 'lightDirection',
            badValue === null ? [0.1, 0.2, 0.3] : [0.5, 0.5, 1], warnings)
    })
}

const neutral = [0.5, 0.5, 0.5]
const rangeError = "Argument out of range for 'paletteOffset' in fractal()"
for (const saved of [false, true]) {
    for (const [expression, expected, warnings] of [
        ['vec3(-5, 0, 100)', [-5, 0, 100], []],
        ['vec3(v, 2, 3)', [-0, 2, 3], []],
        ['vec3(1 / 0, 2, 3)', neutral,
            [rangeError + (saved ? ' (got null, requires a finite number)' : ' (got Infinity, requires a finite number)')]],
        ['vec2(1, 2)', neutral, [rangeError]],
        ['vec4(1, 2, 3, 4)', neutral, [rangeError]]
    ]) {
        test('fractal paletteOffset from ' + (saved ? 'saved ' : 'inline ') + expression, () => {
            const program = 'search classicNoisedeck\nlet v = -0\n' +
                (saved ? 'let components = ' + expression + '\n' : '') +
                'fractal(paletteOffset: ' + (saved ? 'components' : expression) + ')'
            checkVector(program, 'classicNoisedeck.fractal', 'paletteOffset', expected, warnings)
        })
    }
}
