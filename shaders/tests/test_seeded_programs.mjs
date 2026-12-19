// Whole programs in the golden-vector file: parts, use, maybe, if branches and
// id clashes, each with every draw it makes (seed, key and uint32) and the
// values that its random calls and inherited seeds set. The keys carry the
// occurrence names, so the file fixes the naming rules for every port.
//
// `node shaders/tests/test_seeded_programs.mjs --record` rewrites the
// `programs` section from the current compiler. Record only when the draw
// rules change on purpose.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./seeded-draw-log-hooks.mjs', import.meta.url))

const { CanvasRenderer, compile, registerStarterOps } = await import('../src/index.js')
const { mergeIntoEnums } = await import('../src/lang/enums.js')
const { drawU32 } = await import('../src/lang/draws.js')
const { bindingOf, pinParameter, unpinParameter, compiledRecompileKey } = await import('../src/lang/seeding.js')

const fixtureUrl = new URL('./fixtures/seeded-draws.json', import.meta.url)
const vectors = JSON.parse(readFileSync(fixtureUrl, 'utf8'))

const renderer = new CanvasRenderer()
for (const id of ['filter/tint', 'mixer/blendMode', 'synth/noise', 'synth/solid']) {
    const { default: exported } = await import(`../effects/${id}/definition.js`)
    const instance = typeof exported === 'function' ? new exported() : exported
    const namespace = id.slice(0, id.indexOf('/'))
    const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
    if (namespace === 'synth') registerStarterOps([`${namespace}.${instance.func}`])
}

// The programs, in the order the file holds them.
const PROGRAMS = [
    ['ids-and-clashes', 'search synth, filter\nmigration 12\nseed 5\nnoise(scaleX: rand(1, 9), _id: "pond").tint(alpha: rand(), _id: "noise_2").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)\nnoise(_id: "pond").write(o2)\nrender(o0)'],
    ['part-uses', 'search synth, filter\nmigration 12\nseed 5\npart edge {\n  let a = rand(0, 1)\n  .tint(alpha: a)\n}\nnoise().use(edge).write(o0)\nnoise().use(edge).write(o1)\nrender(o0)'],
    ['part-use-pick', 'search synth, filter\nmigration 12\nseed 5\npart a1 {\n  .tint(alpha: rand())\n}\npart a2 {\n  .tint(alpha: 0.5)\n}\nnoise().use(pick(a1, a2)).write(o0)\nrender(o0)'],
    ['part-use-seed-and-id', 'search synth, filter\nmigration 12\nseed 5\npart gen {\n  noise(scaleX: rand(1, 9)).write(o0)\n}\nuse(gen, _seed: 9)\nuse(gen, _id: "g")\nuse(gen)\nrender(o0)'],
    ['part-with-maybe', 'search synth, filter\nmigration 12\nseed 8\npart scene {\n  let s = rand(1, 9)\n  noise(scaleX: s).write(o0)\n  maybe(0.5) {\n    noise(scaleY: s).write(o1)\n  }\n}\nuse(scene)\nuse(scene)\nrender(o0)'],
    ['nested-use-with-id', 'search synth, filter\nmigration 12\nseed 5\npart inner {\n  .tint(alpha: rand(0, 1))\n}\npart outer {\n  .use(inner, _id: "x")\n}\nnoise().use(outer).write(o0)\nrender(o0)'],
    ['maybe-in-chain', 'search synth, filter\nmigration 12\nseed 3\nnoise(scaleX: rand(1, 9)).maybe(0.5) {\n  .tint(alpha: rand())\n}.write(o0)\nmaybe(rand(0.2, 0.8)) {\n  noise(scaleY: rand(1, 9)).write(o1)\n}\nrender(o0)'],
    ['if-branches', 'search synth, filter\nmigration 12\nseed 5\nif (chance(0.5)) {\n  noise(scaleX: rand(1, 9)).write(o0)\n} elif (chance(rand())) {\n  noise(scaleY: rand(1, 9)).write(o0)\n} else {\n  noise().tint(alpha: rand()).write(o0)\n}\nnoise().write(o1)\nrender(o1)'],
    ['if-nested-in-maybe', 'search synth\nmigration 12\nseed 5\nmaybe(0.5) {\n  if (chance(0.3)) {\n    if (true) {\n      noise(scaleX: rand(1, 9)).write(o0)\n    }\n  }\n}\nif (randInt(0, 1)) {\n  noise().write(o1)\n}\nrender(o1)'],
    ['if-in-part-instances', 'search synth\nmigration 12\nseed 5\npart scene {\n  if (chance(0.5)) {\n    noise(scaleX: rand(1, 9)).write(o0)\n  }\n}\nuse(scene)\nuse(scene)\nif (true) {\n  noise().write(o1)\n}\nrender(o1)'],
    ['duplicate-id', 'search synth\nmigration 12\nseed 2\nnoise(scaleX: rand(1, 9), _id: "a").write(o0)\nnoise(scaleX: rand(1, 9), _id: "a").write(o1)\nrender(o0)'],
    ['inherited-seeds-and-scopes', 'search synth\nmigration 12\nseed 4\nnoise().write(o0)\nnoise(_seed: 9).write(o1)\nnoise(seed: 3).write(o2)\nnoise(scaleX: rand(1, 9, seed: 12)).write(o3)\nrender(o0)']
]

// A drawn value as plain data: a let's value, a number, a boolean, a color or
// a vector.
function plain(value) {
    if (value && typeof value === 'object' && '_varRef' in value) return plain(value.value)
    return value
}

// Every step in plan order, through the plans that a maybe, a use or an if holds.
function stepsOf(plans) {
    return plans.flatMap(plan => [
        ...(plan.chain || []),
        ...stepsOf([...(plan.then || []), ...(plan.elif || []).flatMap(branch => branch.then || []), ...(plan.else || [])])
    ])
}

function record(dsl) {
    globalThis.__seededDrawLog = []
    const compiled = compile(dsl)
    const draws = globalThis.__seededDrawLog
    globalThis.__seededDrawLog = undefined
    const errors = compiled.diagnostics.filter(entry => entry.severity === 'error')
    const elements = stepsOf(compiled.plans).filter(step => !step.op.startsWith('_')).map(step => {
        const drawn = [...Object.keys(step.randomSources ?? {}), ...Object.keys(step.inheritedSeeds ?? {})]
        return { op: step.op, values: Object.fromEntries([...new Set(drawn)].sort().map(name => [name, plain(step.args[name])])) }
    })
    return { errors, warnings: compiled.diagnostics.filter(entry => entry.severity === 'warning').map(entry => entry.code), draws, elements }
}

if (process.argv.includes('--record')) {
    vectors.programs = PROGRAMS.map(([name, dsl]) => {
        const { errors, warnings, draws, elements } = record(dsl)
        if (errors.length) throw new Error(`${name}: ${errors.map(entry => `${entry.code} ${entry.message}`).join('; ')}`)
        return { name, dsl, warnings, draws, elements }
    })
    writeFileSync(fixtureUrl, JSON.stringify(vectors, null, 2) + '\n')
    console.log(`recorded ${vectors.programs.length} programs`)
} else {
    test('the file holds every program, in order', () => {
        assert.deepEqual((vectors.programs || []).map(program => [program.name, program.dsl]), PROGRAMS)
    })

    test('the programs cover parts, use, maybe, if branches and id clashes', () => {
        const keys = vectors.programs.flatMap(program => program.draws.map(draw => draw.key))
        for (const pattern of [/use@use_\d+\//, /\/part$/, /^part:gen\//, /use@g\//, /use@x\//, /maybe_\d+\/decide$/, /if_\d+\/cond\d+/, /if_\d+\/b\d+\//, /@noise_2'\//, /@pond\//, /\/seed\/inherit$/, /^pin$/]) {
            assert.ok(keys.some(key => pattern.test(key)), `a key matches ${pattern}`)
        }
        assert.ok(vectors.programs.some(program => program.warnings.includes('S014')), 'a clash warning')
        assert.ok(vectors.programs.some(program => program.warnings.includes('S010')), 'a duplicate id')
    })

    for (const program of vectors.programs || []) {
        test(`${program.name}: every draw, warning and drawn value matches the file`, () => {
            const { errors, warnings, draws, elements } = record(program.dsl)
            assert.deepEqual(errors, [])
            assert.deepEqual(warnings, program.warnings)
            assert.deepEqual(draws, program.draws)
            assert.deepEqual(elements, program.elements)
            for (const { seed, key, u } of program.draws) assert.equal(drawU32(seed, key), u, key)
        })
    }

    test('bindingOf, pinParameter, and unpinParameter ignore Object.prototype keys', () => {
        const protoKeys = ['toString', 'constructor', 'valueOf', '__proto__']
        for (const key of protoKeys) {
            const withRandomSources = {
                plans: [{
                    chain: [{
                        op: 'noise',
                        args: {},
                        randomSources: {},
                        inheritedSeeds: {},
                        sourceCall: { kwargs: {} },
                    }],
                }],
            }
            const stepWith = withRandomSources.plans[0].chain[0]
            assert.equal(bindingOf(withRandomSources, 0, key), null, `bindingOf with randomSources (${key})`)
            assert.equal(pinParameter(withRandomSources, 0, key), false, `pinParameter with randomSources (${key})`)
            assert.equal(unpinParameter(withRandomSources, 0, key), false, `unpinParameter with randomSources (${key})`)
            assert.equal(unpinParameter(withRandomSources, 0, key, [[0, key]]), false, `unpinParameter keep with randomSources (${key})`)
            assert.equal(stepWith.authoredSeeds, undefined, `authoredSeeds unmutated with randomSources (${key})`)
            assert.equal(stepWith.pinnedSeeds, undefined, `pinnedSeeds unmutated with randomSources (${key})`)
            assert.deepEqual(Object.keys(stepWith.sourceCall.kwargs), [], `sourceCall.kwargs unmutated with randomSources (${key})`)

            const withoutRandomSources = {
                plans: [{
                    chain: [{
                        op: 'noise',
                        args: {},
                        inheritedSeeds: {},
                        sourceCall: { kwargs: {} },
                    }],
                }],
            }
            const stepWithout = withoutRandomSources.plans[0].chain[0]
            assert.equal(bindingOf(withoutRandomSources, 0, key), null, `bindingOf without randomSources (${key})`)
            assert.equal(pinParameter(withoutRandomSources, 0, key), false, `pinParameter without randomSources (${key})`)
            assert.equal(unpinParameter(withoutRandomSources, 0, key), false, `unpinParameter without randomSources (${key})`)
            assert.equal(unpinParameter(withoutRandomSources, 0, key, [[0, key]]), false, `unpinParameter keep without randomSources (${key})`)
            assert.equal(stepWithout.authoredSeeds, undefined, `authoredSeeds unmutated without randomSources (${key})`)
            assert.equal(stepWithout.pinnedSeeds, undefined, `pinnedSeeds unmutated without randomSources (${key})`)
            assert.deepEqual(Object.keys(stepWithout.sourceCall.kwargs), [], `sourceCall.kwargs unmutated without randomSources (${key})`)
        }
    })

    test('own args varRef matching Object.prototype key is resolved and tracked across shared part uses', () => {
        const makeSharedCompiled = (twoUses) => {
            const randNode = { type: 'Random', _draw: 7 }
            const binding = { written: randNode, drawn: randNode, useKey: null, scope: null }
            const makeStep = (partUseKey) => ({
                op: 'noise',
                partUseKey,
                args: { toString: { _varRef: 'r' } },
                randomSources: {},
                letBindings: new Map([['r', binding]]),
            })
            return {
                randNode,
                compiled: {
                    parts: [{ type: 'PartDecl', name: 'p', body: [randNode] }],
                    plans: [{
                        chain: twoUses ? [makeStep('u1'), makeStep('u2')] : [makeStep('u1')],
                    }],
                },
            }
        }

        const shared = makeSharedCompiled(true)
        assert.deepEqual(bindingOf(shared.compiled, 0, 'toString'), { kind: 'random', let: 'r' })
        assert.throws(() => pinParameter(shared.compiled, 0, 'toString'), /used more than once/)

        const single = makeSharedCompiled(false)
        assert.deepEqual(bindingOf(single.compiled, 0, 'toString'), { kind: 'random', let: 'r' })
        assert.equal(pinParameter(single.compiled, 0, 'toString'), true)
        assert.equal(single.randNode.kwargs?.seed?.type, 'Number')
        assert.equal(unpinParameter(single.compiled, 0, 'toString'), true)
        assert.equal(single.randNode.kwargs, undefined)
    })

    test('GAP-633: pinParameter stays atomic when a later dependent random call has not drawn, and compiledRecompileKey guards recursive toJSON and throwing getters', () => {
        const r1 = { type: 'Random', _draw: 123 }
        const r2 = { type: 'Random' }
        const compiled = {
            plans: [{
                chain: [{
                    op: 'noise',
                    args: {},
                    randomSources: { x: { type: 'ArrayLiteral', elements: [r1, r2] } },
                }],
            }],
        }
        assert.throws(() => pinParameter(compiled, 0, 'x'), /has not drawn/)
        assert.equal(r1.kwargs, undefined, 'failed pinParameter must leave earlier random calls untouched')

        const stepWithBadSeeds = {
            op: 'noise',
            args: { seed: 7 },
            inheritedSeeds: { seed: true },
            authoredSeeds: 'not-an-array',
            pinnedSeeds: 42,
        }
        assert.equal(pinParameter({ plans: [{ chain: [stepWithBadSeeds] }] }, 0, 'seed'), true)
        assert.deepEqual(stepWithBadSeeds.authoredSeeds, ['seed'])
        assert.deepEqual(stepWithBadSeeds.pinnedSeeds, ['seed'])

        const infToJson = { toJSON() { return { toJSON: infToJson.toJSON } } }
        const keyFromInf = compiledRecompileKey({ compileDecisions: [infToJson] })
        assert.equal(typeof keyFromInf, 'string')
        assert.ok(keyFromInf.includes('[Circular]'))

        const throwingProp = {}
        Object.defineProperty(throwingProp, 'x', {
            enumerable: true,
            get() { throw new Error('getter boom') }
        })
        const keyFromThrow = compiledRecompileKey({ compileDecisions: [throwingProp] })
        assert.equal(typeof keyFromThrow, 'string')
        assert.ok(keyFromThrow.includes('[Unserializable]'))
    })

    test('GAP-727: compiledRecompileKey preserves own __proto__ properties in decisions, AST, and automation objects', () => {
        const withOwnProto = (protoVal) => {
            const obj = {}
            Object.defineProperty(obj, '__proto__', {
                value: protoVal,
                enumerable: true,
                configurable: true,
                writable: true,
            })
            return obj
        }

        const keyWithProto = compiledRecompileKey({ compileDecisions: [withOwnProto({ a: 1 })] })
        const keyEmpty = compiledRecompileKey({ compileDecisions: [{}] })
        assert.notEqual(keyWithProto, keyEmpty)
        assert.ok(keyWithProto.includes('"__proto__":{"a":1}'))

        const keyThrowingProto = compiledRecompileKey({
            compileDecisions: [Object.defineProperty({}, '__proto__', {
                enumerable: true,
                get() { throw new Error('proto getter boom') }
            })]
        })
        assert.ok(keyThrowingProto.includes('"__proto__":"[Unserializable]"'))

        const sceneProtoKey = compiledRecompileKey({
            plans: [{
                chain: [{
                    op: '_scene.scene',
                    builtin: false,
                    args: { _ast: withOwnProto({ tag: 'sceneProto' }) },
                }]
            }]
        })
        const sceneEmptyKey = compiledRecompileKey({
            plans: [{
                chain: [{
                    op: '_scene.scene',
                    builtin: false,
                    args: { _ast: {} },
                }]
            }]
        })
        assert.notEqual(sceneProtoKey, sceneEmptyKey)
        assert.ok(sceneProtoKey.includes('"__proto__":{"tag":"sceneProto"}'))

        const autoProto = withOwnProto({ tag: 'autoProto' })
        autoProto.type = 'Oscillator'
        const autoKey = compiledRecompileKey({
            plans: [{
                chain: [{
                    op: 'filter.blur',
                    builtin: false,
                    args: { x: autoProto },
                }]
            }]
        })
        assert.ok(autoKey.includes('"__proto__":{"tag":"autoProto"}'))
    })

    test('GAP-753: compiledRecompileKey ignores prototype-inherited automation and subchain properties', () => {
        const keyFor = (argVal) => compiledRecompileKey({
            plans: [{ chain: [{ op: 'blur', args: { x: argVal } }] }],
        })
        const emptyKey = keyFor({})

        for (const kind of ['Oscillator', 'Midi', 'Audio']) {
            assert.equal(keyFor(Object.create({ type: kind })), emptyKey)
            assert.notEqual(keyFor({ type: kind }), emptyKey)
        }
        assert.equal(keyFor(Object.create({ type: 'subchain', steps: [{ op: 'foo', args: {} }] })), emptyKey)
        assert.equal(keyFor(Object.assign(Object.create({ steps: [{ op: 'foo', args: {} }] }), { type: 'subchain' })), emptyKey)
        assert.notEqual(keyFor({ type: 'subchain', steps: [{ op: 'foo', args: {} }] }), emptyKey)
    })

    test('GAP-808: compiledRecompileKey requires own getEffect option', () => {
        let inheritedCalled = false
        compiledRecompileKey(
            { plans: [{ chain: [{ op: 'blur', args: {} }] }] },
            Object.create({ getEffect: () => { inheritedCalled = true; return null } })
        )
        assert.equal(inheritedCalled, false)

        let ownCalled = false
        compiledRecompileKey(
            { plans: [{ chain: [{ op: 'blur', args: {} }] }] },
            { getEffect: () => { ownCalled = true; return null } }
        )
        assert.equal(ownCalled, true)

        let ownUndefCalled = false
        compiledRecompileKey(
            { plans: [{ chain: [{ op: 'blur', args: {} }] }] },
            Object.assign(Object.create({ getEffect: () => { ownUndefCalled = true; return null } }), { getEffect: undefined })
        )
        assert.equal(ownUndefCalled, false)
    })
}
