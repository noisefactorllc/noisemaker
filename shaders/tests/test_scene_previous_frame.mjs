/**
 * S015 names a surface that a scene reads from the previous frame: one that no
 * chain before the scene writes, and the scene's own chain or a later one
 * does. These checks compile programs on the CPU and compare the diagnostic
 * with where the runtime renders each chain:
 * - a part's use and a branch stand at their place in the program;
 * - a surface that a chain reads before the program writes it is simulation
 *   state, which every render steps before the scene, so S015 does not name it.
 *
 * Run: node shaders/tests/test_scene_previous_frame.mjs
 */

import assert from 'node:assert/strict'
import { compile } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { registerEffect } from '../src/runtime/registry.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'

// The real synth/solid and filter/tint, as the demo registers them.
for (const [namespace, name] of [['synth', 'solid'], ['filter', 'tint']]) {
    const exported = (await import(`../effects/${namespace}/${name}/definition.js`)).default
    const instance = typeof exported === 'function' ? new exported() : exported
    for (const key of [instance.func, `${namespace}.${instance.func}`, `${namespace}/${name}`]) registerEffect(key, instance)
    registerOp(`${namespace}.${instance.func}`, {
        name: instance.func,
        args: Object.entries(instance.globals || {}).map(([arg, spec]) => ({ name: arg, ...spec }))
    })
    if (namespace === 'synth') registerStarterOps([`${namespace}.${instance.func}`])
}

const HEAD = 'search synth, filter\n'
const scene = read => `scene(mesh("box").material(${read})).write(o0)`
const named = program => {
    const result = compile(HEAD + program)
    const errors = result.diagnostics.filter(d => d.severity === 'error')
    assert.deepEqual(errors, [], 'the program compiles')
    return result.diagnostics.filter(d => d.code === 'S015').map(d => [d.severity, d.identifier])
}
// Where the runtime renders each pass: before the scene (a step pass, or a
// pass before the scene's chain) or after it.
const schedule = program => {
    const graph = compileGraph(HEAD + program)
    const pipeline = new Pipeline(graph, null)
    const simulation = pipeline.analyzeSimulation()
    const sceneStart = pipeline.sceneStartIndex()
    return graph.passes.map((pass, i) => ({
        id: pass.id,
        outputs: Object.values(pass.outputs || {}),
        beforeScene: simulation.stepPasses.has(i) || (!simulation.sceneDrawPasses.has(i) && i < sceneStart)
    }))
}
const writersOf = (passes, surface) => passes.filter(pass => pass.outputs.includes(`global_${surface}`))

const tests = []
const test = (name, fn) => tests.push({ name, fn })

test('a later chain\'s surface is named, and the runtime writes it after the scene', () => {
    const program = `${scene('surface(o2)')}\nsolid(color: #ff8000).write(o2)\nrender(o0)`
    assert.deepEqual(named(program), [['info', 'o2']])
    const writers = writersOf(schedule(program), 'o2')
    assert.ok(writers.length > 0 && writers.every(pass => !pass.beforeScene), JSON.stringify(writers))
})

test('an earlier chain\'s surface is not named, and the runtime writes it before the scene', () => {
    const program = `solid(color: #ff8000).write(o2)\n${scene('surface(o2)')}\nrender(o0)`
    assert.deepEqual(named(program), [])
    const writers = writersOf(schedule(program), 'o2')
    assert.ok(writers.length > 0 && writers.every(pass => pass.beforeScene), JSON.stringify(writers))
})

test('a later feedback chain\'s surface is simulation state: not named, and stepped before the scene', () => {
    const program = `${scene('surface(o2)')}\nread(o2).tint().write(o2)\nrender(o0)`
    assert.deepEqual(named(program), [])
    const writers = writersOf(schedule(program), 'o2')
    assert.ok(writers.length > 0 && writers.every(pass => pass.beforeScene), JSON.stringify(writers))
})

test('environment() follows the same rule', () => {
    const lit = 'scene(environment(o3), mesh("box").material(surface(o2))).write(o0)'
    assert.deepEqual(named(`${lit}\nsolid().write(o2)\nsolid().write(o3)\nrender(o0)`), [['info', 'o3'], ['info', 'o2']])
    assert.deepEqual(named(`solid().write(o3)\n${lit}\nsolid().write(o2)\nrender(o0)`), [['info', 'o2']])
})

test('a part\'s use stands at its place in the program', () => {
    const part = 'part w { solid(color: #ff8000).write(o2) }\n'
    assert.deepEqual(named(`${part}use(w)\n${scene('surface(o2)')}\nsolid(color: #00ff00).write(o2)\nrender(o0)`), [],
        'a use before the scene writes o2 before it')
    assert.deepEqual(named(`${part}${scene('surface(o2)')}\nuse(w)\nrender(o0)`), [['info', 'o2']],
        'a use after the scene writes o2 after it')
    assert.deepEqual(named(`part s { ${scene('surface(o2)')} }\nuse(s)\nsolid().write(o2)\nrender(o0)`), [['info', 'o2']],
        'a scene inside a part is found at its use')
})

let failed = 0
for (const { name, fn } of tests) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
    } catch (err) {
        failed++
        console.error(`FAIL: ${name}`)
        console.error(err)
    }
}
console.log(`\nScene previous-frame reads: ${tests.length - failed} passed, ${failed} failed`)
if (failed) process.exit(1)
