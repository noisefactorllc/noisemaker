import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, getEffect, mergeIntoEnums, stdEnums } from '../src/index.js'
import { expand, expandScenePlans } from '../src/runtime/expander.js'
import { registerEffect, withEffectsMap } from '../src/runtime/registry.js'

test('expander loads before the pipeline and shares its scene target with the compiler', () => {
    const entry = new URL('../src/runtime/expander.js', import.meta.url).href
    const compiler = new URL('../src/rendering/scene-compiler.js', import.meta.url).href
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `
        const { SCENE_COLOR_TEXTURE } = await import(${JSON.stringify(entry)})
        const scene = await import(${JSON.stringify(compiler)})
        if (SCENE_COLOR_TEXTURE !== 'scene_color' || scene.SCENE_COLOR_TEXTURE !== SCENE_COLOR_TEXTURE) process.exit(1)
    `], { encoding: 'utf8', timeout: 10000 })
    assert.equal(probe.status, 0, probe.stderr)
})

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth3d/noise3d', true)
await registerCatalogEffect(root, 'synth/gradient', true)
for (const id of [
    'filter/invert', 'filter3d/palette3d', 'filter3d/blendMode3d', 'render/render3d',
    'render/pointsEmit', 'flows/apertureInk', 'render/pointsBillboardRender'
]) {
    await registerCatalogEffect(root, id)
}

function expandProgram(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    const graph = expand(compiled)
    assert.deepEqual(graph.errors, [])
    return graph
}

test('scene draws bracket the filter passes in dependency order without changing source identity', () => {
    const producer = 'scene(mesh("box")).write(o1)'
    const filter = 'read(o1).invert().write(o2)'
    const consumer = 'scene(mesh("plane").material(surface(o2))).write(o0)'
    for (const order of [[0, 1, 2], [2, 1, 0]]) {
        const lines = order.map(index => [producer, filter, consumer][index])
        const source = ['search synth, filter', ...lines, 'render(o0)'].join('\n')
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics.filter(d => d.severity === 'error'), [])
        const steps = compiled.plans.map(plan => plan.chain[0])
        const { sceneDraws, passes, errors, renderSurface, textureSpecs } = expandScenePlans(compiled, order)
        assert.deepEqual(errors, [])
        assert.equal(renderSurface, 'o0')
        assert.deepEqual(sceneDraws.map(draw => [draw.planIndex, draw.passIndex]), [[order[0], 0], [order[2], 3]])
        assert.equal(sceneDraws[0].step, steps[order[0]])
        assert.equal(sceneDraws[1].step, steps[order[2]])
        assert.ok(compiled.plans.every((plan, i) => plan.chain[0] === steps[i]))
        assert.equal(passes.length, 4)
        assert.equal(passes[0].inputs.src, 'scene_color')
        assert.equal(passes[0].outputs.color, 'global_o1')
        assert.equal(passes[1].effectKey, 'filter.invert')
        assert.equal(passes[1].inputs.inputTex, passes[0].outputs.color)
        assert.equal(passes[2].inputs.src, passes[1].outputs.fragColor)
        assert.equal(passes[2].outputs.color, 'global_o2')
        assert.equal(passes[3].inputs.src, 'scene_color')
        assert.equal(passes[3].outputs.color, 'global_o0')
        assert.deepEqual(Object.keys(textureSpecs).filter(key => key.startsWith('scene_color')), ['scene_color'])
        const graph = compileGraph(source)
        assert.deepEqual(graph.sceneDraws.map(draw => [draw.planIndex, draw.passIndex]), [[order[0], 0], [order[2], 3]])
    }
})

test('an intervening read invalidates an earlier inline write to the same target', () => {
    const read = (name, temp) => ({ builtin: true, op: '_read', temp, from: null, args: { tex: { kind: 'output', name } } })
    const graph = expand({ plans: [{ chain: [
        read('o1', 0),
        { builtin: true, op: '_write', temp: 1, from: 0, args: { tex: { kind: 'output', name: 'o0' } } },
        read('o2', 2)
    ], write: 'o0' }] })
    assert.deepEqual(graph.errors, [])
    assert.deepEqual(graph.passes.map(p => [p.inputs.src, p.outputs.color]), [
        ['global_o1', 'global_o0'], ['global_o2', 'global_o0']
    ])
})

test('a missing final effect cannot publish its input or replace the implicit display', () => {
    const read = (name, temp) => ({ builtin: true, op: '_read', temp, from: null, args: { tex: { kind: 'output', name } } })
    const graph = expand({ plans: [
        { chain: [read('o1', 0)], write: 'o0' },
        { chain: [read('o2', 1), { op: 'filter.missing', temp: 2, from: 1 }], write: 'o3' }
    ] })
    assert.match(graph.errors[0].message, /filter\.missing.*not found/)
    assert.deepEqual(graph.passes.map(p => p.outputs.color), ['global_o0'])
    assert.equal(graph.renderSurface, 'o0')
})

test('the implicit display follows the last authored write and skipped scenes have no draw', () => {
    const compiled = compile(`search synth
scene(mesh("plane").material(surface(o1))).write(o0)
scene(mesh("box")).write(o1)
scene(mesh("sphere")).write(o2)`)
    compiled.plans[2].chain[0].args._skip = true
    const graph = expandScenePlans(compiled, [1, 0, 2])
    assert.deepEqual(graph.errors, [])
    assert.equal(graph.renderSurface, 'o1')
    assert.deepEqual(graph.sceneDraws.map(draw => draw.planIndex), [1, 0])
    assert.deepEqual(graph.passes.map(pass => pass.outputs.color), ['global_o1', 'global_o0'])
})

test('moving a volume producer ahead of both scenes preserves its source chain scope', () => {
    const compiled = compile(`search synth3d
scene(volume(vol0)).write(o1)
scene(mesh("plane").material(surface(o1))).write(o0)
noise3d(volumeSize: x64).write3d(vol0, none)
render(o0)`)
    const graph = expandScenePlans(compiled, [2, 0, 1])
    assert.deepEqual(graph.errors, [])
    assert.equal(graph.passes[0].scopedParams.volumeSize, 'volumeSize_chain_2')
    assert.equal(graph.passes[1].outputs.color, 'global_vol0')
    assert.deepEqual(graph.sceneDraws.map(draw => [draw.planIndex, draw.passIndex]), [[0, 2], [1, 3]])
})

test('expansion respects the original plan count and own render directive', () => {
    const plans = [{}]
    Object.defineProperty(plans, 0, { get() { plans.push(null); return { chain: [] } } })
    let reads = 0
    const result = expand({ plans, get render() { return ++reads === 1 ? 'o2' : 'o7' } })
    assert.deepEqual(result.errors, [])
    assert.equal(result.renderSurface, 'o2')
    assert.equal(reads, 1)
    assert.equal(expand(Object.create({ render: 'o7' })).renderSurface, null)
})

test('expansion ignores inherited steps and reads inline write targets once', () => {
    let reads = 0
    const read = { builtin: true, op: '_read', temp: 0, args: { tex: { kind: 'output', name: 'o1' } } }
    const tex = { name: 'o2', get kind() { return ++reads === 1 ? 'output' : 'feedback' } }
    const write = { builtin: true, op: '_write', temp: 1, from: 0, args: { tex } }
    const chain = [read, write]
    chain.length = 3
    Object.setPrototypeOf(chain, Object.assign(Object.create(Array.prototype), { 2: { op: 'missing' } }))
    const graph = expand({ plans: [{ chain, write: 'o2' }] })
    assert.deepEqual(graph.errors, [])
    assert.equal(reads, 1)
    assert.deepEqual(graph.passes.map(p => p.outputs.color), ['global_o2'])
})

test('storage pass lookahead shares the inline feedback target with the write', () => {
    withEffectsMap(new Map(), () => {
        const pass = { program: 'main', inputs: {}, storageTextures: { color: 'outputTex' } }
        registerEffect('synth.stable', {
            name: 'stable', namespace: 'synth', tiling: 'exact',
            passes: [pass], globals: {}, textures: {}, programs: { main: {} },
        })
        let reads = 0, names = 0, kinds = 0
        const tex = {
            get name() { names++; return 'o3' },
            get kind() { kinds++; return 'feedback' },
        }
        const step = { op: 'synth.stable', args: {}, temp: 0 }
        const write = { builtin: true, op: '_write', temp: 1, from: 0, args: { get tex() { reads++; return tex } } }
        const graph = expand({ plans: [{ chain: [step, write], write: { kind: 'feedback', name: 'o3' } }] })
        assert.deepEqual(graph.errors, [])
        assert.deepEqual(graph.passes.map(p => p.storageTextures.color), ['feedback_o3'])
        assert.equal(Object.hasOwn(graph.passes[0], 'outputs'), false)
        assert.deepEqual([reads, names, kinds], [1, 1, 1])
    })
})

test('expansion uses a single snapshot of pass conditions and attachments', () => {
    withEffectsMap(new Map(), () => {
        const pass = { program: 'main', inputs: {}, outputs: { color: 'outputTex' } }
        registerEffect('synth.stable', {
            name: 'stable', namespace: 'synth', tiling: 'exact',
            passes: [pass], globals: {}, textures: {}, programs: { main: {} },
        })
        let conditions = 0, outputs = 0
        Object.defineProperties(pass, {
            conditions: { get() { return ++conditions === 1 ? { runIf: [] } : undefined } },
            outputs: { get() { return ++outputs === 1 ? { color: 'outputTex' } : {} } },
        })
        const step = { op: 'synth.stable', args: {}, temp: 0 }
        const graph = expand({ plans: [{ chain: [step], write: 'o0' }] })
        assert.deepEqual(graph.errors, [])
        assert.deepEqual(graph.passes[0].conditions, { runIf: [] })
        assert.equal(graph.passes[0].outputs.color, 'global_o0')
        assert.deepEqual([conditions, outputs], [1, 1])
    })
})

test('expansion collects conditions and emits passes from the same original entries', () => {
    withEffectsMap(new Map(), () => {
        const first = { program: 'main', inputs: {}, outputs: { color: 'outputTex' } }
        const passes = [first]
        registerEffect('synth.stable', {
            name: 'stable', namespace: 'synth', tiling: 'exact',
            passes, globals: {}, textures: {}, programs: { main: {} },
        })
        let reads = 0
        Object.defineProperty(passes, 0, { get() {
            if (++reads === 1) passes.push({ ...first })
            return first
        } })
        const step = { op: 'synth.stable', args: {}, temp: 0 }
        const graph = expand({ plans: [{ chain: [step], write: 'o0' }], render: 'o0' })
        assert.deepEqual(graph.errors, [])
        assert.equal(graph.passes.length, 1)
        assert.equal(reads, 1)
    })
})

test('scene expansion executes the order that was validated', () => {
    const compiled = compile('search synth\nscene(mesh("box")).write(o1)\nscene(mesh("plane")).write(o0)')
    const order = [1, 0]
    let reads = 0
    Object.defineProperty(order, 0, { get() { return ++reads === 1 ? 1 : 0 } })
    const graph = expandScenePlans(compiled, order)
    assert.deepEqual(graph.errors, [])
    assert.deepEqual(graph.sceneDraws.map(draw => draw.planIndex), [1, 0])
    assert.equal(reads, 1)
})

test('scene expansion keeps the validated chain and its original steps', () => {
    const compiled = compile('search synth\nscene(mesh("box")).write(o0)')
    const plan = compiled.plans[0]
    const chain = plan.chain
    let chainReads = 0, stepReads = 0
    const first = chain[0]
    Object.defineProperty(chain, 0, { get() { stepReads++; return first } })
    Object.defineProperty(plan, 'chain', { get() { return ++chainReads === 1 ? chain : null } })
    const graph = expandScenePlans(compiled, [0])
    assert.deepEqual(graph.errors, [])
    assert.deepEqual(graph.sceneDraws.map(draw => draw.planIndex), [0])
    assert.deepEqual([chainReads, stepReads], [1, 1])
})

test('scene order must cover each active plan exactly once', () => {
    const compiled = compile('search synth\nscene(mesh("box")).write(o1)\nscene(mesh("plane")).write(o0)')
    for (const order of [[0], [0, 0], [0, 2], [-1, 0], [0, 0.5], [, 1]]) {
        assert.throws(() => expandScenePlans(compiled, order), /scene plan order/i)
    }
})

test('a scene preserves its volume producer through chained atlas copies', () => {
    const source = size => `search synth3d
noise3d(volumeSize: x${size}).write3d(vol0, geo0)
read3d(vol0, geo0).write3d(vol1, geo1)
read3d(vol1, geo1).write3d(vol2, geo2)
scene(volume(vol2)).write(o0)
render(o0)`
    assert.throws(() => compileGraph(source(32)), error =>
        error.code === 'ERR_VOLUME_ATLAS_SIZE' && error.errors[0].surface === 'vol2')
    const graph = compileGraph(source(64))
    const producer = graph.passes.find(pass => pass.effectKey === 'synth3d.noise3d')
    const scope = producer.scopedParams?.volumeSize ?? 'volumeSize'
    assert.deepEqual(graph.sceneVolumeAtlasScopes[scope], { surface: 'vol2', size: 64 })
})

test('the blendMode3d program copies the palette volume before sampling it', () => {
    const { passes, textureSpecs } = expandProgram(getEffect('filter3d.blendMode3d').defaultProgram)
    const writer = passes.find(pass => pass.effectKey === 'filter3d.palette3d')
    const copy = passes.find(pass => pass.outputs.color === 'global_vol1')
    const blend = passes.find(pass => pass.effectKey === 'filter3d.blendMode3d')
    assert.equal(copy.program, 'blit')
    assert.ok(passes.indexOf(writer) < passes.indexOf(copy))
    assert.ok(passes.indexOf(copy) < passes.indexOf(blend))
    assert.equal(copy.inputs.src, writer.outputs.fragColor)
    assert.equal(blend.inputs.tex, copy.outputs.color)
    assert.deepEqual(textureSpecs.global_vol1, textureSpecs[copy.inputs.src])
    assert.equal(writer.uniforms.volumeSize, 32)
    assert.equal(blend.uniforms.volumeSize, 16)
})

test('a read3d starter inherits the size and parameter of the written volume', () => {
    const { passes, textureSpecs } = expandProgram(`search synth3d, filter3d, render
noise3d(volumeSize: x32, seed: 7).palette3d().write3d(vol1, none)
read3d(vol1, none).render3d().write(o0)
render(o0)`)
    const writer = passes.find(pass => pass.effectKey === 'filter3d.palette3d')
    const reader = passes.find(pass => pass.effectKey === 'render.render3d')
    const size = writer.scopedParams.volumeSize
    assert.equal(reader.inputs.volumeCache, 'global_vol1')
    assert.equal(reader.uniforms.volumeSize, 32)
    assert.equal(reader.uniforms[size], 32)
    assert.equal(textureSpecs.global_vol1.width.param, size)
    assert.equal(textureSpecs.global_vol1.height.param, size)
    assert.equal(textureSpecs.global_vol1.height.power, 2)
})

test('a copied volume and geometry keep their producer when the source is overwritten', () => {
    const { passes, textureSpecs } = expandProgram(`search synth3d, render
noise3d(volumeSize: x32, _id: "first").write3d(vol0, geo0)
read3d(vol0, geo0).write3d(vol1, geo1)
noise3d(volumeSize: x16, _id: "second").write3d(vol0, geo0)
read3d(vol1, geo1).render3d().write(o0)
render(o0)`)
    const [first, second] = passes.filter(pass => pass.effectKey === 'synth3d.noise3d')
    const reader = passes.find(pass => pass.effectKey === 'render.render3d')
    assert.equal(reader.inputs.volumeCache, 'global_vol1')
    assert.equal(reader.uniforms.volumeSize, 32)
    assert.equal(reader.uniforms[first.scopedParams.volumeSize], 32)
    assert.notEqual(first.scopedParams.volumeSize, second.scopedParams.volumeSize)
    for (const [surface, output] of [['vol', 'color'], ['geo', 'geoOut']]) {
        const source = 'global_' + surface + '0'
        const copy = 'global_' + surface + '1'
        assert.equal(passes.find(pass => pass.outputs.color === copy).inputs.src, source)
        assert.deepEqual(textureSpecs[source], textureSpecs[second.outputs[output]])
        assert.deepEqual(textureSpecs[copy], textureSpecs[first.outputs[output]])
    }
})

test('a copy before the first volume writer still inherits its atlas dimensions', () => {
    const { passes, textureSpecs } = expandProgram(`search synth3d, render
read3d(vol0, geo0).write3d(vol1, geo1)
noise3d(volumeSize: x32).write3d(vol0, geo0)
read3d(vol1, geo1).render3d().write(o0)
render(o0)`)
    const writer = passes.find(pass => pass.effectKey === 'synth3d.noise3d')
    assert.deepEqual(textureSpecs.global_vol1, textureSpecs[writer.outputs.color])
    assert.deepEqual(textureSpecs.global_geo1, textureSpecs[writer.outputs.geoOut])
    assert.equal(passes.find(pass => pass.effectKey === 'render.render3d').uniforms.volumeSize, 32)
})

test('apertureInk and billboard passes share only their own emitter textures', () => {
    const { passes, stepStateKeys } = expandProgram(`search synth, render, points, flows
gradient().pointsEmit(stateSize: x128).apertureInk().pointsBillboardRender().write(o1)
gradient().pointsEmit(stateSize: x256).apertureInk().pointsBillboardRender().write(o0)
render(o0)`)
    const emitters = passes.filter(pass => pass.effectKey === 'render.pointsEmit' && pass.outputs.outXYZ)
    assert.equal(emitters.length, 2)
    const keys = new Set()
    for (const [index, emitter] of emitters.entries()) {
        const chain = passes.slice(passes.indexOf(emitter), index === 0 ? passes.indexOf(emitters[1]) : passes.length)
        const behavior = chain.find(pass => pass.effectKey === 'flows.apertureInk' && pass.inputs.xyzTex)
        const draws = chain.filter(pass => pass.effectKey === 'render.pointsBillboardRender' && pass.drawMode === 'billboards')
        assert.ok(draws.length > 0)
        const owner = stepStateKeys[emitter.stepIndex].state
        for (const [resource, input, output] of [
            ['global_xyz', 'xyzTex', 'outXYZ'],
            ['global_vel', 'velTex', 'outVel'],
            ['global_rgba', 'rgbaTex', 'outRGBA']
        ]) {
            const key = owner[resource]
            assert.ok(key && !keys.has(key))
            keys.add(key)
            assert.equal(emitter.outputs[output], key)
            assert.equal(behavior.outputs[output], key)
            // Billboard passes sample positions and colors only.
            const readers = input === 'velTex' ? [behavior] : [behavior, ...draws]
            for (const pass of readers) {
                assert.equal(pass.inputs[input], key)
                const binding = stepStateKeys[pass.stepIndex].shared[resource]
                assert.equal(binding.ownerStep, emitter.stepIndex)
                assert.equal(binding.key, key)
            }
        }
    }
})
