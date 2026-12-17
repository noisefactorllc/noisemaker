import assert from 'node:assert/strict'
import test from 'node:test'
import { lex, parse, replaceEffect } from '../src/lang/index.js'
import { CanvasRenderer, compile, registerStarterOps, unparse } from '../src/index.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { chanceFrom, drawU32, pickIndex, randFrom, randIntFrom } from '../src/lang/draws.js'

test('part let member access takes linear token reads and keeps the next chain tail', () => {
    function readsFor(size) {
        const source = 'search synth, filter\npart p {\nlet a = [' +
            'oscKind\n.sine,'.repeat(size) + ']\n// next\n.edge()\n}\nnoise().use(p).write(o0)'
        let reads = 0
        const tokens = new Proxy(lex(source), {
            get(target, key) {
                if (typeof key === 'string' && /^\d+$/.test(key)) reads++
                return target[key]
            }
        })
        const [binding, tail] = parse(tokens).parts[0].body
        assert.equal(binding.expr.elements.length, size)
        assert.deepEqual(binding.expr.elements.at(-1).path, ['oscKind', 'sine'])
        assert.equal(tail.chain[0].name, 'edge')
        assert.deepEqual(tail.leadingComments, ['// next'])
        return reads
    }
    // Count reads instead of timing a particular machine.
    assert.ok(readsFor(128) < 3 * readsFor(64))
})

const renderer = new CanvasRenderer()
for (const [namespace, name, path] of [['synth', 'Noise', 'synth/noise'], ['synth', 'Cell', 'synth/cell'], ['filter', 'Posterize', 'filter/posterize'], ['filter', 'Edge', 'filter/edge'], ['synth', 'ReactionDiffusion', 'synth/reactionDiffusion'], ['mixer', 'BlendMode', 'mixer/blendMode'], ['render', 'Render3d', 'render/render3d']]) {
    const instance = (await import(`../effects/${path}/definition.js`)).default
    const choices = renderer.registerEffectWithRuntime({ namespace, name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
}
registerStarterOps(['synth.noise', 'synth.cell', 'synth.reactionDiffusion'])

const errors = c => c.diagnostics.filter(d => d.severity === 'error')
const codes = c => c.diagnostics.map(d => d.code)
const steps = (c, plan = 0) => c.plans[plan].chain
const opsOf = (c, plan = 0) => steps(c, plan).map(s => s.op)
const HEAD = 'search synth, filter\nseed 3\n'
const EDGE = 'part edgePass {\n    .edge(amount: rand(1, 3))\n}\n'

test('each use of a part draws separately, keyed by its use site', () => {
    const c = compile(`${HEAD}${EDGE}noise().use(edgePass).use(edgePass).write(o0)`)
    assert.deepEqual(errors(c), [])
    const [, first, second] = steps(c)
    assert.equal(first.args.amount, randFrom(drawU32(3, 'use@use_1/filter.edge@edge_1/amount'), 1, 3))
    assert.equal(second.args.amount, randFrom(drawU32(3, 'use@use_2/filter.edge@edge_1/amount'), 1, 3))
    assert.notEqual(first.args.amount, second.args.amount)
})

test('a part draws the same wherever it is declared', () => {
    const a = compile(`${HEAD}${EDGE}noise().use(edgePass).write(o0)`)
    const b = compile(`${HEAD}part other {\n    .edge(amount: 2)\n}\n${EDGE}noise().edge().use(edgePass).write(o0)`)
    assert.deepEqual(errors(b), [])
    assert.equal(steps(b).at(-2).args.amount, steps(a).at(-2).args.amount)
})

test('_seed on a use names one portable variation of the part', () => {
    const a = compile(`search synth, filter\n${EDGE}noise().use(edgePass, _seed: 12).write(o0)`)
    const b = compile(`${HEAD}${EDGE}cell().use(edgePass).use(edgePass, _seed: 12).write(o1)`)
    assert.deepEqual(errors(a), [])
    const expected = randFrom(drawU32(12, 'part:edgePass/filter.edge@edge_1/amount'), 1, 3)
    assert.equal(steps(a).at(-2).args.amount, expected)
    assert.equal(steps(b).at(-2).args.amount, expected)
})

test('use arguments replace a part let, and draw where the use is written', () => {
    const part = 'part cellBase {\n    let scale = randInt(40, 90)\n    cell(scale: scale)\n}\n'
    const fixed = compile(`${HEAD}${part}use(cellBase, scale: 70).write(o0)`)
    assert.deepEqual(errors(fixed), [])
    assert.equal(steps(fixed)[0].args.scale.value ?? steps(fixed)[0].args.scale, 70)
    const drawn = compile(`${HEAD}${part}use(cellBase, scale: randInt(1, 9)).write(o0)`)
    const value = steps(drawn)[0].args.scale
    assert.equal(value.value ?? value, randIntFrom(drawU32(3, 'use@use_1/arg:scale'), 1, 9))
    const own = compile(`${HEAD}${part}use(cellBase).write(o0)`)
    const ownValue = steps(own)[0].args.scale
    assert.equal(ownValue.value ?? ownValue, randIntFrom(drawU32(3, 'use@use_1/let:scale'), 40, 90))
})

test('a replaced default is still validated', () => {
    const c = compile(`${HEAD}part p {\n    let n = randInt(1.5, 3)\n    cell(scale: n)\n}\nuse(p, n: 4).write(o0)`)
    assert.ok(codes(c).includes('S012'))
})

test('use() errors: unknown part, unknown argument, late declaration, a cycle, a _ let', () => {
    for (const src of [
        `${HEAD}noise().use(missing).write(o0)`,
        `${HEAD}${EDGE}noise().use(edgePass, nope: 1).write(o0)`,
        `${HEAD}noise().use(edgePass).write(o0)\n${EDGE}`,
        `${HEAD}part a {\n    .use(b)\n}\npart b {\n    .use(a)\n}\nnoise().use(a).write(o0)`,
        `${HEAD}part p {\n    let _x = 1\n    .edge()\n}\nnoise().use(p).write(o0)`
    ]) {
        assert.ok(codes(compile(src)).includes('S012'), src)
    }
})

test('use(pick(...)) draws the part at the use key, and checks every candidate', () => {
    const parts = 'part a {\n    .edge(amount: 1)\n}\npart b {\n    .posterize()\n}\n'
    const c = compile(`${HEAD}${parts}noise().use(pick(a, b)).write(o0)`)
    assert.deepEqual(errors(c), [])
    const chosen = ['filter.edge', 'filter.posterize'][pickIndex(drawU32(3, 'use@use_1/part'), 2)]
    assert.equal(opsOf(c)[1], chosen)
    assert.ok(codes(compile(`${HEAD}${parts}noise().use(pick(a, b), amount: 2).write(o0)`)).includes('S012'))
})

test('maybe() includes its block by a keyed draw, and validates an untaken block', () => {
    const src = p => `${HEAD}noise()\nmaybe(${p}) {\n    .posterize(levels: randInt(3, 10))\n}\n.write(o0)`
    assert.deepEqual(opsOf(compile(src(1))), ['synth.noise', 'filter.posterize', '_write'])
    assert.deepEqual(opsOf(compile(src(0))), ['synth.noise', '_write'])
    const half = compile(src(0.5))
    const taken = chanceFrom(drawU32(3, 'maybe_1/decide'), 0.5)
    assert.equal(opsOf(half).includes('filter.posterize'), taken)
    if (taken) assert.equal(steps(half)[1].args.levels, randIntFrom(drawU32(3, 'maybe_1/filter.posterize@posterize_1/levels'), 3, 10))
    assert.ok(codes(compile(`${HEAD}noise()\nmaybe(0) {\n    .posterize(levels: randInt(1.5, 3))\n}\n.write(o0)`)).includes('S012'))
    assert.ok(codes(compile(`${HEAD}noise()\nmaybe(2) {\n    .posterize()\n}\n.write(o0)`)).includes('S012'))
})

test('a skipped maybe changes no later draw', () => {
    const tailDraw = p => steps(compile(`${HEAD}noise()\nmaybe(${p}) {\n    .posterize(levels: randInt(3, 10))\n}\n.edge(amount: rand(1, 3))\n.write(o0)`)).at(-2).args.amount
    assert.equal(tailDraw(0), tailDraw(1))
})

test('statement-level maybe and use of a part holding whole chains', () => {
    const c = compile(`${HEAD}part layer {\n    noise(scaleY: rand(1, 10)).write(o1)\n}\nuse(layer)\nmaybe(1) {\n    cell().write(o2)\n}`)
    assert.deepEqual(errors(c), [])
    assert.equal(c.plans[0].then[0].chain[0].args.scaleY, randFrom(drawU32(3, 'use@use_1/synth.noise@noise_1/scaleY'), 1, 10))
    assert.equal(c.plans[1].then[0].chain[0].op, 'synth.cell')
    assert.deepEqual(compile(`${HEAD}maybe(0) {\n    cell().write(o2)\n}`).plans[0].then, [])
})

test('parts, uses and maybes are written back as authored, and the round trip is stable', () => {
    const src = `${HEAD}${EDGE}part cellBase {\n    let scale = randInt(40, 90)\n    cell(scale: scale)\n}\nuse(cellBase, scale: 70)\nmaybe(0.5) {\n    .posterize(levels: randInt(3, 10))\n}\n.use(edgePass)\n.write(o0)\nmaybe(0.9) {\n    noise().write(o2)\n}`
    const c = compile(src)
    assert.deepEqual(errors(c), [])
    const once = unparse(c)
    for (const text of ['part edgePass {', 'part cellBase {', 'use(cellBase, scale: 70)', 'maybe(0.5) {', '.use(edgePass)', 'maybe(0.9) {']) {
        assert.ok(once.includes(text), `${text}\n${once}`)
    }
    assert.doesNotMatch(once, /\.edge\(amount: \d/)
    const again = compile(once)
    assert.deepEqual(errors(again), [])
    assert.deepEqual(again.plans.map(p => (p.chain || []).map(s => s.args)), c.plans.map(p => (p.chain || []).map(s => s.args)))
    assert.equal(unparse(again), once)
})

test('an effect passed as a value in an authored statement is written as authored', () => {
    const src = 'search synth, mixer, filter\nseed 3\n\nnoise()\n  maybe(0.5) {\n      .edge()\n  }\n  .blendMode(blendTex: reactionDiffusion(_id: "pond", zoom: x4, feed: rand(20, 40)))\n  .write(o0)'
    const c = compile(src)
    assert.deepEqual(errors(c), [])
    const once = unparse(c)
    assert.match(once, /\.blendMode\(blendTex: reactionDiffusion\(_id: "pond", zoom: x4, feed: rand\(20, 40\)\)\)/)
    assert.equal(unparse(compile(once)), once)
    for (const value of ['noise(scaleX: 40).edge()', 'read(o1)']) {
        const text = unparse(compile(src.replace(/reactionDiffusion\(.*\)\)\)/, `${value})`)))
        assert.ok(text.includes(`.blendMode(blendTex: ${value})`), text)
        assert.equal(unparse(compile(text)), text)
    }
})

test('from() and import get no new meaning: from() picks a namespace in a part as outside it, and reaches no part', () => {
    const allSteps = plans => plans.flatMap(p => [...(p.chain || []), ...allSteps([...(p.then || []), ...(p.else || [])])])
    const scaleX = c => allSteps(c.plans).find(s => s.op === 'synth.noise').args.scaleX
    const outside = compile('search filter, synth\nseed 3\nfrom(synth, noise(scaleX: rand(1, 9))).write(o0)')
    assert.deepEqual(errors(outside), [])
    assert.equal(scaleX(outside), randFrom(drawU32(3, 'synth.noise@noise_1/scaleX'), 1, 9))
    const inPart = compile('search filter, synth\nseed 3\npart p {\n    from(synth, noise(scaleX: rand(1, 9))).write(o0)\n}\nuse(p)')
    assert.deepEqual(errors(inPart), [])
    assert.equal(scaleX(inPart), randFrom(drawU32(3, 'use@use_1/synth.noise@noise_1/scaleX'), 1, 9))
    assert.throws(() => compile(`${HEAD}${EDGE}noise().use(from(synth, edgePass)).write(o0)`), /'from' second argument must be a call expression/)
    assert.throws(() => compile(`${HEAD}${EDGE}import edgePass\nnoise().write(o0)`), /Expect '\('/)
    const named = compile(`${HEAD}let import = 2\nnoise(scaleX: import).write(o0)`)
    assert.deepEqual(errors(named), [])
})

test('unparse() advances globalStepIndex past structured use() and maybe() plans', () => {
    for (const [label, src] of [
        ['use', `${HEAD}${EDGE}noise().use(edgePass).write(o0)\nnoise(scaleX: 10).write(o1)\nrender(o1)`],
        ['maybe', `${HEAD}noise()\nmaybe(1) {\n    .edge()\n}\n.write(o0)\nnoise(scaleX: 10).write(o1)\nrender(o1)`],
    ]) {
        const compiled = compile(src)
        assert.deepEqual(errors(compiled), [], label)
        assert.equal(compiled.plans[0].chain.length, 3, label)
        assert.equal(compiled.plans[1].chain[0].op, 'synth.noise', label)
        const edited = unparse(compiled, { 3: { scaleX: 42 } })
        const recompiled = compile(edited)
        assert.deepEqual(errors(recompiled), [], `${label}:\n${edited}`)
        assert.equal(recompiled.plans[1].chain[0].args.scaleX, 42, `${label}:\n${edited}`)
    }
})

test('formatSourceStatement preserves from() wrappers, read3d(), and read/write _id and _skip', () => {
    const allSteps = plans => plans.flatMap(p => [...(p.chain || []), ...allSteps([...(p.then || []), ...(p.else || [])])])
    const stripLoc = v => JSON.parse(JSON.stringify(v, (k, val) => (k === 'loc' ? undefined : val)))

    // 1. from(synth, ...) inside use(), part, and maybe() under search filter
    for (const [label, src] of [
        ['use-from', `search filter\nseed 3\n${EDGE}from(synth, noise(scaleX: rand(1, 9))).use(edgePass).write(o0)`],
        ['part-from', 'search filter\nseed 3\npart p {\n    from(synth, noise(scaleX: rand(1, 9))).write(o0)\n}\nuse(p)'],
        ['maybe-from', 'search filter\nseed 3\nmaybe(1) {\n    from(synth, noise(scaleX: rand(1, 9))).write(o0)\n}'],
    ]) {
        const first = compile(src)
        assert.deepEqual(errors(first), [], label)
        const text = unparse(first)
        assert.ok(text.includes('from(synth, noise(scaleX: rand(1, 9)))'), `${label}:\n${text}`)
        const second = compile(text)
        assert.deepEqual(errors(second), [], `${label}:\n${text}`)
        assert.deepEqual(
            allSteps(second.plans).map(s => stripLoc(s.args)),
            allSteps(first.plans).map(s => stripLoc(s.args)),
            label,
        )
        assert.equal(unparse(second), text, label)
    }

    // 2. read3d(vol0, geo0) inside a structured chain
    {
        const src = `search synth3d, render, filter\nseed 3\n${EDGE}read3d(vol0, geo0).render3d().use(edgePass).write(o0)`
        const first = compile(src)
        assert.deepEqual(errors(first), [])
        const text = unparse(first)
        assert.ok(text.includes('read3d(vol0, geo0)'), text)
        assert.doesNotMatch(text, /undefined\(/, text)
        const second = compile(text)
        assert.deepEqual(errors(second), [], text)
        assert.equal(unparse(second), text)
    }

    // 3. _id and _skip on read(), read3d(), write(), and write3d() inside structured chains
    {
        const src = `search synth, filter\nseed 3\n${EDGE}read(_id: "r1", surface: o0, _skip: true).use(edgePass).write(o1, _id: "w1")`
        const first = compile(src)
        assert.deepEqual(errors(first), [])
        const text = unparse(first)
        assert.ok(text.includes('read(_id: "r1", surface: o0, _skip: true)'), text)
        assert.ok(text.includes('write(o1, _id: "w1")'), text)
        const second = compile(text)
        assert.deepEqual(errors(second), [], text)
        assert.equal(second.plans[0].chain[0].args._id, 'r1')
        assert.equal(second.plans[0].chain[0].args._skip, true)
        assert.equal(second.plans[0].chain.at(-1).args._id, 'w1')
        assert.equal(unparse(second), text)
    }
    {
        const src = `search synth3d, render, filter\nseed 3\n${EDGE}read3d(_id: "r3", tex3d: vol0, geo: geo0, _skip: true).write3d(vol1, geo1, _id: "w3").render3d().use(edgePass).write(o0)`
        const first = compile(src)
        assert.deepEqual(errors(first), [])
        const text = unparse(first)
        assert.ok(text.includes('read3d(_id: "r3", tex3d: vol0, geo: geo0, _skip: true)'), text)
        assert.ok(text.includes('write3d(vol1, geo1, _id: "w3")'), text)
        const second = compile(text)
        assert.deepEqual(errors(second), [], text)
        assert.equal(second.plans[0].chain[0].args._id, 'r3')
        assert.equal(second.plans[0].chain[0].args._skip, true)
        assert.equal(second.plans[0].chain[1].args._id, 'w3')
        assert.equal(unparse(second), text)
    }
    // 4. Nested from() call value inside a part body
    {
        const src = 'search filter, mixer, synth\nseed 3\npart p {\n    .blendMode(blendTex: from(synth, noise(scaleX: rand(1, 9))))\n}\nfrom(synth, cell()).use(p).write(o0)'
        const first = compile(src)
        assert.deepEqual(errors(first), [])
        const text = unparse(first)
        assert.ok(text.includes('from(synth, noise(scaleX: rand(1, 9)))'), text)
        assert.ok(text.includes('from(synth, cell())'), text)
        const second = compile(text)
        assert.deepEqual(errors(second), [], text)
        assert.deepEqual(
            allSteps(second.plans).map(s => stripLoc(s.args)),
            allSteps(first.plans).map(s => stripLoc(s.args)),
        )
        assert.equal(unparse(second), text)
    }
})

test('replaceEffect updates a part declaration across single and multiple uses and refuses incompatible use arguments', () => {
    const single = compile(`${HEAD}part p {\n    .edge()\n}\nnoise(scaleY: rand(1, 10)).use(p).write(o0)`)
    assert.deepEqual(errors(single), [])
    const singleScaleY = steps(single)[0].args.scaleY
    const swapped = replaceEffect(single, 1, 'filter.posterize', { levels: 5 })
    assert.ok(swapped.success, swapped.error)
    const saved = unparse(swapped.program)
    assert.ok(saved.includes('.posterize(levels: 5)'), saved)
    const recompiled = compile(saved)
    assert.deepEqual(errors(recompiled), [], saved)
    assert.equal(steps(recompiled)[1].op, 'filter.posterize')
    assert.equal(steps(recompiled)[1].args.levels, 5)
    assert.equal(steps(recompiled)[0].args.scaleY, singleScaleY)

    const multi = compile(`${HEAD}part p {\n    .edge()\n}\nnoise().use(p).use(p).write(o0)`)
    const multiSwapped = replaceEffect(multi, 1, 'filter.posterize')
    assert.ok(multiSwapped.success, multiSwapped.error)
    const multiRecompiled = compile(unparse(multiSwapped.program))
    assert.deepEqual(errors(multiRecompiled), [])
    assert.equal(steps(multiRecompiled)[1].op, 'filter.posterize')
    assert.equal(steps(multiRecompiled)[2].op, 'filter.posterize')

    const incompatible = compile(`${HEAD}part p {\n    let a = 2\n    .edge(amount: a)\n}\nnoise().use(p).use(p, a: 4).write(o0)`)
    const before = unparse(incompatible)
    const refused = replaceEffect(incompatible, 1, 'filter.posterize')
    assert.equal(refused.success, false)
    assert.match(refused.error, /use\(p, a:/)
    assert.equal(unparse(incompatible), before)
})

test('nested maybe tails, comments before braces, and trailing comments in maybe tails parse and round-trip (GAP-429)', () => {
    const dotlessNested = `${HEAD}noise()\n  maybe(0.5) {\n    maybe(0.5) {\n      .edge()\n    }\n  }\n  .write(o0)`
    const compiledDotless = compile(dotlessNested)
    assert.deepEqual(errors(compiledDotless), [])
    const unparsedDotless = unparse(compiledDotless)
    const recompiledDotless = compile(unparsedDotless)
    assert.deepEqual(errors(recompiledDotless), [], unparsedDotless)
    assert.equal(unparse(recompiledDotless), unparsedDotless)

    const dottedNested = `${HEAD}noise().maybe(0.5) {\n  .maybe(0.5) {\n    .edge()\n  }\n}.write(o0)`
    const compiledDotted = compile(dottedNested)
    assert.deepEqual(errors(compiledDotted), [])
    const unparsedDotted = unparse(compiledDotted)
    const recompiledDotted = compile(unparsedDotted)
    assert.deepEqual(errors(recompiledDotted), [], unparsedDotted)
    assert.equal(unparse(recompiledDotted), unparsedDotted)

    const commentBeforeBrace = `${HEAD}noise().maybe(0.5) /* half */ {\n  .edge()\n}.write(o0)`
    assert.deepEqual(errors(compile(commentBeforeBrace)), [])

    const dotlessCommentBeforeBrace = `${HEAD}noise()\n  maybe(0.5) /* half */ {\n    .edge()\n  }\n  .write(o0)`
    assert.deepEqual(errors(compile(dotlessCommentBeforeBrace)), [])

    const trailingComment = `${HEAD}noise().maybe(0.5) {\n  .edge()\n  // trailing comment\n}.write(o0)`
    assert.deepEqual(errors(compile(trailingComment)), [])
})

test('write and write3d inside maybe tails are rejected with P005 in expression context and allowed in statement context (GAP-430)', () => {
    const badCases = [
        `${HEAD}let a = noise().maybe(0.5) { .write(o0) }\nnoise().write(o1)`,
        `${HEAD}let a = noise().maybe(0.5) { .maybe(0.5) { .write(o0) } }\nnoise().write(o1)`,
        `search synth3d, render\nseed 3\nlet a = noise3d().maybe(0.5) { .write3d(vol0, geo0) }\nnoise3d().render3d().write(o0)`,
        `${HEAD}noise().blendMode(blendTex: noise().maybe(0.5) { .write(o1) }).write(o0)`,
    ]
    for (const src of badCases) {
        assert.throws(
            () => compile(src),
            (err) => err instanceof SyntaxError && err.diagnostic?.code === 'P005',
            `Expected SyntaxError(P005) for:\n${src}`,
        )
    }

    const okStmt = `${HEAD}noise().maybe(0.5) { .write(o0) }.write(o1)`
    assert.deepEqual(errors(compile(okStmt)), [])
})

test('use() inside a subchain block parses as a Use node, compiles cleanly, and round-trips (GAP-434)', () => {
    const src = `${HEAD}part p {\n  .edge()\n}\nnoise().subchain(name: "s") {\n  .use(p)\n}.write(o0)`
    const ast = parse(lex(src))
    const subchainNode = ast.plans[0].chain[1]
    assert.equal(subchainNode.type, 'Subchain')
    assert.equal(subchainNode.body[0].type, 'Use')
    assert.equal(subchainNode.body[0].target?.name, 'p')

    const compiled = compile(src)
    assert.deepEqual(errors(compiled), [])
    const saved = unparse(compiled)
    assert.ok(saved.includes('.use(p)'), saved)
    const recompiled = compile(saved)
    assert.deepEqual(errors(recompiled), [], saved)
    assert.equal(unparse(recompiled), saved)
})
