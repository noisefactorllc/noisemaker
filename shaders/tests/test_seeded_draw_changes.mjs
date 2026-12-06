// One test for each row of the design's table of edits that change a draw
// (docs/shaders/seeded-draws.rst states the rules). Each test compiles a
// program before and after one edit, and checks which draws and values change
// and which stay.
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./seeded-draw-log-hooks.mjs', import.meta.url))

const { CanvasRenderer, compile, registerStarterOps, unparse } = await import('../src/index.js')
const { mergeIntoEnums } = await import('../src/lang/enums.js')
const { randIntFrom } = await import('../src/lang/draws.js')

const renderer = new CanvasRenderer()
const definitions = {}
for (const id of ['filter/tint', 'mixer/blendMode', 'synth/noise', 'synth/solid']) {
    const { default: exported } = await import(`../effects/${id}/definition.js`)
    const instance = typeof exported === 'function' ? new exported() : exported
    definitions[id] = instance
    const namespace = id.slice(0, id.indexOf('/'))
    const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
    if (namespace === 'synth') registerStarterOps([`${namespace}.${instance.func}`])
}

function stepsOf(plans) {
    return plans.flatMap(plan => [
        ...(plan.chain || []),
        ...stepsOf([...(plan.then || []), ...(plan.elif || []).flatMap(branch => branch.then || []), ...(plan.else || [])])
    ])
}
const plain = v => (v && typeof v === 'object' && '_varRef' in v ? v.value : v)

// The draws of a compile, by key (a key drawn again gets `#2`, `#3`, …), and
// its elements in plan order.
function run(body, header = 'search synth, filter, mixer\n') {
    const dsl = header + body
    globalThis.__seededDrawLog = []
    const compiled = compile(dsl)
    const log = globalThis.__seededDrawLog
    globalThis.__seededDrawLog = undefined
    assert.deepEqual(compiled.diagnostics.filter(d => d.severity === 'error'), [], dsl)
    const draws = new Map()
    const seen = new Map()
    for (const { key, u } of log) {
        const n = (seen.get(key) ?? 0) + 1
        seen.set(key, n)
        draws.set(n > 1 ? `${key}#${n}` : key, u)
    }
    const elements = stepsOf(compiled.plans).filter(step => !step.op.startsWith('_'))
    return { dsl, compiled, draws, elements, arg: (index, name) => plain(elements[index].args[name]) }
}

// The keys whose draw differs, or exists on one side only.
function changed(before, after) {
    const keys = new Set([...before.draws.keys(), ...after.draws.keys()])
    return [...keys].filter(key => before.draws.get(key) !== after.draws.get(key)).sort()
}

test('changing the seed directive changes every draw outside _seed: and call-level seeds', () => {
    const body = s => `seed ${s}\nnoise(scaleX: rand(1, 9)).write(o0)\nnoise(_seed: 4, scaleY: rand(1, 9)).write(o1)\nnoise(scaleY: rand(1, 9, seed: 7)).write(o2)`
    assert.deepEqual(changed(run(body(1)), run(body(2))), [
        'synth.noise@noise_1/scaleX',
        'synth.noise@noise_1/seed/inherit',
        'synth.noise@noise_3/seed/inherit'
    ])
})

test('adding a seed directive of 0 adds only inherited seeds, and another value also changes the draws', () => {
    const body = 'noise(scaleX: rand(1, 9)).write(o0)'
    const none = run(body)
    assert.deepEqual(changed(none, run(`seed 0\n${body}`)), ['synth.noise@noise_1/seed/inherit'])
    assert.equal(none.arg(0, 'seed'), definitions['synth/noise'].globals.seed.default, 'without a directive the effect seed keeps its default')
    assert.deepEqual(changed(none, run(`seed 5\n${body}`)), ['synth.noise@noise_1/scaleX', 'synth.noise@noise_1/seed/inherit'])
})

test('changing a _seed: changes the draws in its scope only', () => {
    const body = s => `seed 3\nnoise(_seed: ${s}, scaleX: rand(1, 9)).write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)`
    assert.deepEqual(changed(run(body(4)), run(body(5))), ['synth.noise/scaleX', 'synth.noise/seed/inherit'])
})

test('adding a _seed: moves the draws of its scope, and its effect seeds inherit from the scope', () => {
    const without = run('noise(scaleX: rand(1, 9)).write(o0)\nnoise().write(o1)')
    const scoped = run('noise(_seed: 4, scaleX: rand(1, 9)).write(o0)\nnoise().write(o1)')
    assert.deepEqual(changed(without, scoped), ['synth.noise/scaleX', 'synth.noise/seed/inherit', 'synth.noise@noise_1/scaleX'])
    assert.equal(without.arg(0, 'seed'), definitions['synth/noise'].globals.seed.default)
    assert.notEqual(scoped.arg(0, 'seed'), undefined)
    assert.equal(scoped.arg(1, 'seed'), without.arg(1, 'seed'), 'an effect outside the scope keeps its default')
})

test('renaming a let, or declaring the name earlier, changes that let\'s draws', () => {
    const before = run('seed 3\nlet a = rand(1, 9)\nnoise(scaleX: a, scaleY: rand(1, 9)).write(o0)')
    assert.deepEqual(changed(before, run('seed 3\nlet b = rand(1, 9)\nnoise(scaleX: b, scaleY: rand(1, 9)).write(o0)')), ['let:a', 'let:b'])
    const earlier = run('seed 3\nlet a = rand(1, 2)\nlet a = rand(1, 9)\nnoise(scaleX: a, scaleY: rand(1, 9)).write(o0)')
    assert.deepEqual(changed(before, earlier), ['let:a#2'])
    assert.notEqual(earlier.arg(0, 'scaleX'), before.arg(0, 'scaleX'), 'the let the parameter reads now draws at its new key')
})

test('renaming a part used under _seed: changes the draws in that scope', () => {
    const body = name => `seed 3\npart ${name} {\n  .tint(alpha: rand())\n}\nnoise(scaleX: rand(1, 9)).use(${name}, _seed: 6).write(o0)`
    assert.deepEqual(changed(run(body('edge')), run(body('rim'))), ['part:edge/filter.tint@tint_1/alpha', 'part:rim/filter.tint@tint_1/alpha'])
})

test('changing a random call\'s arguments changes only that call\'s value', () => {
    const before = run('seed 3\nnoise(scaleX: rand(1, 9), scaleY: rand(1, 9)).write(o0)')
    const after = run('seed 3\nnoise(scaleX: rand(2, 9), scaleY: rand(1, 9)).write(o0)')
    assert.deepEqual(changed(before, after), [])
    assert.notEqual(after.arg(0, 'scaleX'), before.arg(0, 'scaleX'))
    assert.equal(after.arg(0, 'scaleY'), before.arg(0, 'scaleY'))
})

test('removing a random call from a pick() moves the calls after it among the same pick()\'s arguments', () => {
    const before = run('seed 3\nnoise(scaleX: pick(rand(1, 2), rand(3, 4), rand(5, 6)), scaleY: rand(1, 9)).write(o0)')
    const after = run('seed 3\nnoise(scaleX: pick(rand(3, 4), rand(5, 6)), scaleY: rand(1, 9)).write(o0)')
    const key = 'synth.noise@noise_1/scaleX'
    assert.equal(after.draws.get(key), before.draws.get(key), 'the pick itself keeps its draw')
    assert.notEqual(after.draws.get(`${key}/a0`), before.draws.get(`${key}/a1`), 'rand(3, 4) moved from a1 to a0')
    assert.notEqual(after.draws.get(`${key}/a1`), before.draws.get(`${key}/a2`), 'rand(5, 6) moved from a2 to a1')
    assert.equal(after.draws.get('synth.noise@noise_1/scaleY'), before.draws.get('synth.noise@noise_1/scaleY'))
})

test('wrapping a call in arithmetic changes that call\'s value', () => {
    const before = run('seed 3\nnoise(scaleX: rand(1, 9), scaleY: rand(1, 9)).write(o0)')
    const after = run('seed 3\nnoise(scaleX: rand(1, 9) * 2, scaleY: rand(1, 9)).write(o0)')
    assert.deepEqual(changed(before, after), ['synth.noise@noise_1/scaleX', 'synth.noise@noise_1/scaleX/o0'])
    assert.equal(after.arg(0, 'scaleY'), before.arg(0, 'scaleY'))
})

test('rewriting an argument between positional and named form changes no draw', () => {
    const named = run('seed 3\nnoise().tint(color: #ff0000, alpha: rand()).write(o0)')
    const positional = run('seed 3\nnoise().tint(#ff0000, rand()).write(o0)')
    assert.deepEqual(changed(named, positional), [])
    assert.equal(positional.arg(1, 'alpha'), named.arg(1, 'alpha'))
})

test('swapping the effect under a name changes that element\'s draws only', () => {
    const before = run('seed 3\nnoise().tint(alpha: rand()).write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
    const after = run('seed 3\nnoise().blendMode(blendTex: solid(), mix: rand(0, 100)).write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
    assert.ok(changed(before, after).every(key => key.startsWith('filter.tint@tint_1/') || key.startsWith('mixer.blendMode@blendMode_1/')), changed(before, after).join(' '))
    assert.equal(after.draws.get('synth.noise@noise_2/scaleX'), before.draws.get('synth.noise@noise_2/scaleX'))
})

test('inserting, deleting or moving an element of another effect name changes no draw', () => {
    const before = run('seed 3\nnoise(scaleX: rand(1, 9)).write(o0)\nnoise(scaleY: rand(1, 9)).write(o1)')
    const after = run('seed 3\nsolid(alpha: 0.5).write(o2)\nnoise(scaleX: rand(1, 9)).write(o0)\nnoise(scaleY: rand(1, 9)).write(o1)')
    assert.deepEqual(changed(before, after), [])
})

test('inserting an element whose _id: is another element\'s occurrence name changes that element\'s draws', () => {
    const before = run('seed 3\nnoise(scaleX: rand(1, 9)).write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
    const after = run('seed 3\nsolid(_id: "noise_2").write(o2)\nnoise(scaleX: rand(1, 9)).write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
    assert.deepEqual(changed(before, after), [
        'synth.noise@noise_2\'/scaleX',
        'synth.noise@noise_2\'/seed/inherit',
        'synth.noise@noise_2/scaleX',
        'synth.noise@noise_2/seed/inherit'
    ])
    assert.equal(after.draws.get('synth.noise@noise_1/scaleX'), before.draws.get('synth.noise@noise_1/scaleX'))
})

test('inserting an element of the same name before an unnamed one renames and redraws it, and leaves a named one', () => {
    const before = run('seed 3\nnoise(scaleX: rand(1, 9)).write(o0)\nnoise(scaleX: rand(1, 9), _id: "kept").write(o1)')
    const after = run('seed 3\nnoise(scaleY: 2).write(o2)\nnoise(scaleX: rand(1, 9)).write(o0)\nnoise(scaleX: rand(1, 9), _id: "kept").write(o1)')
    assert.notEqual(after.arg(1, 'scaleX'), before.arg(0, 'scaleX'), 'the unnamed noise is now noise_2')
    assert.equal(after.arg(2, 'scaleX'), before.arg(1, 'scaleX'), 'the named noise keeps its draws')
})

test('inserting a maybe, a use or an if moves the draws under later unnamed ones of its kind', () => {
    const body = extra => `seed 3\n${extra}maybe(0.5) {\n  noise(scaleX: rand(1, 9)).write(o0)\n}\nnoise(scaleY: rand(1, 9)).write(o1)`
    const before = run(body(''))
    const after = run(body('maybe(0.5) {\n  solid().write(o2)\n}\n'))
    assert.ok(before.draws.has('maybe_1/synth.noise@noise_1/scaleX'))
    assert.ok(after.draws.has('maybe_2/synth.noise@noise_1/scaleX'), [...after.draws.keys()].join(' '))
    assert.notEqual(after.draws.get('maybe_2/synth.noise@noise_1/scaleX'), before.draws.get('maybe_1/synth.noise@noise_1/scaleX'))
    assert.equal(after.draws.get('synth.noise@noise_1/scaleY'), before.draws.get('synth.noise@noise_1/scaleY'), 'a draw outside the maybe stays')

    const ifBody = extra => `seed 3\n${extra}if (chance(0.5)) {\n  noise(scaleX: rand(1, 9)).write(o0)\n}`
    const ifBefore = run(ifBody(''))
    const ifAfter = run(ifBody('if (true) {\n  solid().write(o2)\n}\n'))
    assert.ok(ifAfter.draws.has('if_2/cond0') && ifAfter.draws.has('if_2/b0/synth.noise@noise_1/scaleX'), [...ifAfter.draws.keys()].join(' '))
    assert.notEqual(ifAfter.draws.get('if_2/b0/synth.noise@noise_1/scaleX'), ifBefore.draws.get('if_1/b0/synth.noise@noise_1/scaleX'))

    const part = 'seed 3\npart edge {\n  .tint(alpha: rand())\n}\n'
    const useBefore = run(`${part}noise().use(edge).write(o0)`)
    const useAfter = run(`${part}solid().use(edge).write(o1)\nnoise().use(edge).write(o0)`)
    assert.ok(useAfter.draws.has('use@use_2/filter.tint@tint_1/alpha'), [...useAfter.draws.keys()].join(' '))
    assert.notEqual(useAfter.draws.get('use@use_2/filter.tint@tint_1/alpha'), useBefore.draws.get('use@use_1/filter.tint@tint_1/alpha'))
})

test('adding an elif changes the draws in the branches after it', () => {
    const before = run('seed 3\nif (chance(0.5)) {\n  noise(scaleX: rand(1, 9)).write(o0)\n} else {\n  noise(scaleY: rand(1, 9)).write(o0)\n}')
    const after = run('seed 3\nif (chance(0.5)) {\n  noise(scaleX: rand(1, 9)).write(o0)\n} elif (chance(0.5)) {\n  solid().write(o0)\n} else {\n  noise(scaleY: rand(1, 9)).write(o0)\n}')
    assert.equal(after.draws.get('if_1/cond0'), before.draws.get('if_1/cond0'))
    assert.equal(after.draws.get('if_1/b0/synth.noise@noise_1/scaleX'), before.draws.get('if_1/b0/synth.noise@noise_1/scaleX'))
    assert.ok(before.draws.has('if_1/b1/synth.noise@noise_2/scaleY'), [...before.draws.keys()].join(' '))
    assert.ok(after.draws.has('if_1/b2/synth.noise@noise_2/scaleY'), [...after.draws.keys()].join(' '))
    assert.notEqual(after.draws.get('if_1/b2/synth.noise@noise_2/scaleY'), before.draws.get('if_1/b1/synth.noise@noise_2/scaleY'))
})

test('moving an element into a maybe changes its draws', () => {
    const before = run('seed 3\nnoise(scaleX: rand(1, 9)).write(o0)')
    const after = run('seed 3\nmaybe(1) {\n  noise(scaleX: rand(1, 9)).write(o0)\n}')
    assert.notEqual(after.arg(0, 'scaleX'), before.arg(0, 'scaleX'))
    assert.ok(after.draws.has('maybe_1/synth.noise@noise_1/scaleX'))
})

test('moving a call between a parameter and a let changes that call\'s value', () => {
    const before = run('seed 3\nnoise(scaleX: rand(1, 9)).write(o0)')
    const after = run('seed 3\nlet s = rand(1, 9)\nnoise(scaleX: s).write(o0)')
    assert.deepEqual(changed(before, after), ['let:s', 'synth.noise@noise_1/scaleX'])
    assert.notEqual(after.arg(0, 'scaleX'), before.arg(0, 'scaleX'))
})

test('a use argument that replaces a part let moves that let\'s draws to the argument', () => {
    const part = 'seed 3\npart edge {\n  let a = rand()\n  .tint(alpha: a)\n}\n'
    const before = run(`${part}noise().use(edge).write(o0)`)
    const after = run(`${part}noise().use(edge, a: rand()).write(o0)`)
    assert.ok(before.draws.has('use@use_1/let:a'))
    assert.ok(after.draws.has('use@use_1/arg:a'), [...after.draws.keys()].join(' '))
    assert.notEqual(after.arg(1, 'alpha'), before.arg(1, 'alpha'))
})

test('removing a literal pick() argument before a random call changes that call\'s value', () => {
    const before = run('seed 3\nnoise(scaleX: pick(1, rand(2, 9))).write(o0)')
    const after = run('seed 3\nnoise(scaleX: pick(rand(2, 9))).write(o0)')
    const key = 'synth.noise@noise_1/scaleX'
    assert.ok(before.draws.has(`${key}/a1`) && after.draws.has(`${key}/a0`))
    assert.notEqual(after.draws.get(`${key}/a0`), before.draws.get(`${key}/a1`))
})

test('an engine change to a seed parameter\'s range changes its inherited seeds', () => {
    const noise = definitions['synth/noise']
    const { min, max } = noise.globals.seed
    const before = run('seed 3\nnoise().write(o0)')
    const u = before.draws.get('synth.noise@noise_1/seed/inherit')
    assert.equal(before.arg(0, 'seed'), randIntFrom(u, Math.ceil(min), Math.floor(max)))

    const widened = {
        ...noise,
        globals: {
            ...noise.globals,
            seed: { ...noise.globals.seed, max: max + 1 }
        }
    }
    renderer.registerEffectWithRuntime({ namespace: 'synth', name: noise.name, instance: widened })
    try {
        const after = run('seed 3\nnoise().write(o0)')
        assert.deepEqual(changed(before, after), [])
        assert.equal(after.draws.get('synth.noise@noise_1/seed/inherit'), u)
        assert.equal(after.arg(0, 'seed'), randIntFrom(u, Math.ceil(min), Math.floor(max) + 1))
        assert.notEqual(after.arg(0, 'seed'), before.arg(0, 'seed'), 'the same draw over a wider range gives another seed')
    } finally {
        renderer.registerEffectWithRuntime({ namespace: 'synth', name: noise.name, instance: noise })
    }
})

test('adding an _id: equal to the occurrence name changes no draw', () => {
    const before = run('seed 3\nnoise(scaleX: rand(1, 9)).write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
    const after = run('seed 3\nnoise(scaleX: rand(1, 9), _id: "noise_1").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
    assert.deepEqual(changed(before, after), [])
})

test('another _id: on an element changes its draws, and the draws of an element whose name it frees or takes', () => {
    const before = run('seed 3\nnoise(scaleX: rand(1, 9), _id: "pond").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
    const after = run('seed 3\nnoise(scaleX: rand(1, 9), _id: "lake").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
    assert.deepEqual(changed(before, after), [
        'synth.noise@lake/scaleX',
        'synth.noise@lake/seed/inherit',
        'synth.noise@pond/scaleX',
        'synth.noise@pond/seed/inherit'
    ])
    const takes = run('seed 3\nnoise(scaleX: rand(1, 9), _id: "noise_2").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
    assert.ok(takes.draws.has('synth.noise@noise_2\'/scaleX'), 'the other element is pushed to a suffixed name')
})

test('another _id: on a use changes every draw under that use', () => {
    const part = 'seed 3\npart edge {\n  .tint(alpha: rand())\n}\n'
    const before = run(`${part}noise().use(edge, _id: "a").write(o0)`)
    const after = run(`${part}noise().use(edge, _id: "b").write(o0)`)
    assert.deepEqual(changed(before, after), ['use@a/filter.tint@tint_1/alpha', 'use@b/filter.tint@tint_1/alpha'])
})

test('keys name the op and the parameter, so a renamed effect or parameter draws anew', () => {
    const tint = definitions['filter/tint']
    const before = run('seed 3\nnoise().tint(alpha: rand()).write(o0)')
    assert.ok(before.draws.has('filter.tint@tint_1/alpha'))
    assert.ok([...before.draws.keys()].every(key => key.includes('synth.noise@') || key.includes('filter.tint@')))

    const renamedParamGlobals = {}
    for (const [key, spec] of Object.entries(tint.globals)) {
        renamedParamGlobals[key === 'alpha' ? 'opacity' : key] = spec
    }
    const renamedParamTint = { ...tint, globals: renamedParamGlobals }
    renderer.registerEffectWithRuntime({ namespace: 'filter', name: tint.name, instance: renamedParamTint })
    try {
        const afterParam = run('seed 3\nnoise().tint(opacity: rand()).write(o0)')
        assert.deepEqual(changed(before, afterParam), [
            'filter.tint@tint_1/alpha',
            'filter.tint@tint_1/opacity'
        ])
        assert.ok(afterParam.draws.has('filter.tint@tint_1/opacity'))
        assert.ok(!afterParam.draws.has('filter.tint@tint_1/alpha'))
        assert.notEqual(afterParam.arg(1, 'opacity'), before.arg(1, 'alpha'), 'a renamed parameter draws a new value')
        assert.equal(afterParam.arg(0, 'seed'), before.arg(0, 'seed'), 'unrelated draws stay unchanged')
    } finally {
        renderer.registerEffectWithRuntime({ namespace: 'filter', name: tint.name, instance: tint })
    }

    const renamedEffect = { ...tint, name: 'Wash', func: 'wash' }
    renderer.registerEffectWithRuntime({ namespace: 'filter', name: renamedEffect.name, instance: renamedEffect })
    const afterEffect = run('seed 3\nnoise().wash(alpha: rand()).write(o0)')
    assert.deepEqual(changed(before, afterEffect), [
        'filter.tint@tint_1/alpha',
        'filter.wash@wash_1/alpha'
    ])
    assert.ok(afterEffect.draws.has('filter.wash@wash_1/alpha'))
    assert.notEqual(afterEffect.arg(1, 'alpha'), before.arg(1, 'alpha'), 'a renamed effect draws a new value')
    assert.equal(afterEffect.arg(0, 'seed'), before.arg(0, 'seed'), 'unrelated draws stay unchanged')
})

test('a save and a reopen change no draw', () => {
    const before = run('seed 3\npart edge {\n  .tint(alpha: rand())\n}\nlet s = rand(1, 9)\nnoise(scaleX: s).use(edge).write(o0)\nmaybe(0.5) {\n  noise(scaleY: rand(1, 9)).write(o1)\n}\nrender(o0)')
    const reopened = run(unparse(before.compiled), '')
    assert.deepEqual(changed(before, reopened), [])
})
