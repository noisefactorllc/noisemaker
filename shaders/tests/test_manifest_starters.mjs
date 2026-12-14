#!/usr/bin/env node
// The manifest is the only source of starter flags here. Loading the full
// effect also infers starters from passes, which can mask a missing flag.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { CanvasRenderer, isStarterEffect } from '../src/renderer/canvas.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { compile as compileDsl } from '../src/lang/index.js'
import { unparse } from '../src/lang/unparser.js'

globalThis.fetch = async url => {
    const file = fileURLToPath(url)
    if (!fs.existsSync(file)) return { ok: false, status: 404 }
    const text = fs.readFileSync(file, 'utf8')
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) }
}

const renderer = new CanvasRenderer({ basePath: new URL('..', import.meta.url).href })
const manifest = await renderer.loadManifest()
const effects = new Map()
for (const id of Object.keys(manifest)) {
    const effect = await renderer.loadEffectDefinition(...id.split('/'))
    const choices = renderer.registerEffectWithRuntime(effect)
    if (choices) await mergeIntoEnums(choices)
    effects.set(id, effect)
}

test('manifest starters agree with the renderer for every effect', () => {
    const mismatches = []
    for (const [id, effect] of effects) {
        if (Boolean(manifest[id].starter) !== isStarterEffect(effect)) mismatches.push(id)
    }
    assert.deepEqual(mismatches, [])
})

function compile(program) {
    try {
        return compileGraph(program)
    } catch (error) {
        if (!error.diagnostics) throw error
        throw new Error(error.diagnostics.map(({ code, message, location }) =>
            `${code} at ${location.line}:${location.column} ${message}`).join('\n'))
    }
}

assert.ok(effects.get('mixer/channelCombine').instance.defaultProgram?.trim(), 'channelCombine must have a default program')
for (const [id, { instance }] of effects) {
    if (!instance.defaultProgram) continue
    test(`${id} default program compiles with manifest starters`, () => {
        assert.ok(compile(instance.defaultProgram).passes.length > 0)
    })
}

// A starter can bind the upstream image to the first omitted surface.
// Compare every pass input because one missing argument can move another map.
for (const [id, { instance, namespace }] of effects) {
    for (const [key, spec] of Object.entries(instance.globals || {})) {
        if (spec.type !== 'surface' || spec.default !== 'none') continue
        test(`${id} round-trips explicit and omitted ${key} after an upstream image`, () => {
            const search = namespace === 'synth' ? 'synth' : `synth, ${namespace}`
            const program = arg => `search ${search}\nnoise(seed: 3).${instance.func}(${arg}).write(o0)\nrender(o0)`
            const bindings = source => {
                const { passes } = compile(source)
                assert.ok(passes.some(pass => pass.effectFunc === instance.func), id)
                return passes.map(pass => pass.inputs)
            }
            const explicit = program(`${key}: none`)
            const omitted = program('')
            const saved = unparse(compileDsl(explicit))
            const inherited = unparse(compileDsl(omitted))
            assert.deepEqual(bindings(saved), bindings(explicit))
            assert.deepEqual(bindings(inherited), bindings(omitted))
            assert.ok(!inherited.includes(`${key}: none`))
        })
    }
}

test('consecutive explicit none bindings leave the chain image for the next surface', () => {
    const source = 'search synth, mixer\nnoise().channelCombine(rTex: none, gTex: none).write(o0)\nrender(o0)'
    const saved = unparse(compileDsl(source))
    assert.match(saved, /rTex: none/)
    assert.match(saved, /gTex: none/)
    const pass = compile(saved).passes.find(p => p.effectFunc === 'channelCombine')
    assert.deepEqual([pass.inputs.rTex, pass.inputs.gTex, pass.inputs.bTex], ['none', 'none', 'node_0_out'])
})

test('a part keeps a surface cleared by an edit when its starter follows an image', () => {
    const source = `search synth, mixer
part combine {
    .channelCombine(rTex: read(o1))
}
noise(seed: 1).write(o1)
noise(seed: 3).use(combine).write(o0)
render(o0)`
    const compiled = compileDsl(source)
    const index = compiled.plans.flatMap(plan => plan.chain).findIndex(step => step.op === 'mixer.channelCombine')
    assert.ok(index >= 0)
    const saved = unparse(compiled, { [index]: { rTex: 'none' } })
    assert.match(saved, /rTex: none/)
    const pass = compile(saved).passes.find(p => p.effectFunc === 'channelCombine')
    assert.equal(pass.inputs.rTex, 'none')
    assert.equal(pass.inputs.gTex, 'node_2_out')
})

// Reuse written surfaces when a starter accepts more layers than there are
// output buffers. The upstream image must never replace an authored binding.
const setup = `search synth, mixer, filter
noise().write(o1)
perlin().write(o2)
gradient().write(o3)`

for (const id of ['synth/subdivide', 'mixer/mashup', 'mixer/channelCombine']) {
    const { instance } = effects.get(id)
    const surfaces = Object.keys(instance.globals).filter(name => instance.globals[name].type === 'surface')
    const samplers = new Map(Object.entries(instance.passes[0].inputs).map(([sampler, name]) => [name, sampler]))
    const bindings = surfaces.map((name, index) => [name, `o${1 + index % 3}`])

    function check(position, prefix, authored = [], suffix = '') {
        test(`${id} ${position}`, () => {
            const args = authored.map(([name, surface]) => `${name}: read(${surface})`).join(', ')
            const chain = `${prefix}${instance.func}(${args})${suffix}`
            const { passes } = compile(`${setup}\n${chain}.write(o0)\nrender(o0)`)
            const index = passes.findIndex(pass => pass.effectKey === id.replace('/', '.'))
            assert.ok(index >= 0, `missing ${id} pass`)
            const target = passes[index]
            const expected = new Map(authored.map(([name, surface]) => [name, `global_${surface}`]))
            const unset = surfaces.find(name => !expected.has(name))
            if (prefix && unset) {
                const upstream = passes[index - 1]
                const output = `node_${upstream.stepIndex}_out`
                assert.ok(Object.values(upstream.outputs).includes(output))
                expected.set(unset, output)
            }
            for (const name of surfaces) {
                assert.ok(samplers.has(name), `missing sampler for ${name}`)
                assert.equal(target.inputs[samplers.get(name)], expected.get(name) ?? 'none', name)
            }
            if (suffix) {
                const downstream = passes[index + 1]
                assert.equal(downstream.effectKey, 'filter.blur')
                assert.equal(downstream.inputs.inputTex, `node_${target.stepIndex}_out`)
            }
        })
    }

    check('first in a chain', '')
    check('second in a chain', 'gradient().')
    check('after a filter', 'gradient().blur().')
    check('before a filter', 'gradient().', [], '.blur()')
    if (surfaces.length > 1) check('with the first surface authored', 'gradient().', bindings.slice(0, 1))
    check('with every surface authored', 'gradient().', bindings)
}
