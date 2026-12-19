import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import test from 'node:test'
import { CanvasRenderer, compile, drawKeyEffectName, ProgramState, registerStarterOps, replaceEffect, unparse } from '../src/index.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { PIN_KEY, chanceFrom, drawU32, pickIndex, randColorFrom, randFrom, randIntFrom } from '../src/lang/draws.js'
import noise from '../effects/synth/noise/definition.js'
import sacredGeometry from '../effects/synth/sacredGeometry/definition.js'
import tint from '../effects/filter/tint/definition.js'
import palette from '../effects/filter/palette/definition.js'
import blendMode from '../effects/mixer/blendMode/definition.js'
import { Effect } from '../src/runtime/effect.js'
import { pinParameter, setProgramSeed } from '../src/lang/seeding.js'
import { argValueKey } from '../src/lang/argValues.js'
import { RandomCallError, containsRandom, resolveRandom, sourceCallsRandom } from '../src/lang/randomize.js'

const renderer = new CanvasRenderer()
for (const [namespace, name, instance] of [['synth', 'Noise', noise], ['synth', 'SacredGeometry', sacredGeometry], ['filter', 'Tint', tint], ['filter', 'Palette', palette], ['mixer', 'BlendMode', blendMode]]) {
    const choices = renderer.registerEffectWithRuntime({ namespace, name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
}
registerStarterOps(['synth.noise', 'synth.sacredGeometry'])

const errors = c => c.diagnostics.filter(d => d.severity === 'error')
const codes = c => c.diagnostics.map(d => d.code)
const args = (c, plan = 0, step = 0) => c.plans[plan].chain[step].args
const plain = v => (v && typeof v === 'object' && '_varRef' in v ? v.value : v)

function parseError(src) {
    try {
        compile(src)
    } catch (error) {
        return error
    }
    assert.fail(`expected a parse error for:\n${src}`)
}

test('the seed directive sets the program seed and is unparsed after search', () => {
    const c = compile('search synth\nseed 4294967295\nnoise().write(o0)\nrender(o0)')
    assert.deepEqual(errors(c), [])
    assert.equal(c.seed, 4294967295)
    assert.match(unparse(c), /^search synth\nseed 4294967295\n/)

    const zero = compile('search synth\nseed 0\nnoise().write(o0)')
    assert.equal(zero.seed, 0)
    assert.match(unparse(zero), /^search synth\nseed 0\n/)
})

test('the seed directive rejects a second directive, a bad value and a late position', () => {
    for (const src of [
        'search synth\nseed 1\nseed 2\nnoise().write(o0)',
        'search synth\nseed 4294967296\nnoise().write(o0)',
        'search synth\nseed 1.5\nnoise().write(o0)',
        'search synth\nseed -1\nnoise().write(o0)',
        'search synth\nseed\nnoise().write(o0)',
        'search synth\nnoise().write(o0)\nseed 3',
        'seed 3\nsearch synth\nnoise().write(o0)'
    ]) {
        assert.equal(parseError(src).diagnostic?.code, 'P011', src)
    }
})

test('seed stays an ordinary name everywhere else', () => {
    const c = compile('search synth\nsacredGeometry(geometry: seed).write(o0)')
    assert.deepEqual(errors(c), [])
    assert.equal(args(c).geometry, 4)
    assert.equal(compile('search synth\nlet seed = 3\nnoise(octaves: seed).write(o0)').seed, undefined)
})

test('a program without a seed directive draws from seed 0', () => {
    const c = compile('search synth\nnoise(scaleY: rand(1, 10)).write(o0)')
    assert.deepEqual(errors(c), [])
    assert.equal(c.seed, undefined)
    assert.equal(args(c).scaleY, randFrom(drawU32(0, 'synth.noise@noise_1/scaleY'), 1, 10))
})

test('each construct draws from its key with the draw library', () => {
    const c = compile(`search synth, filter
seed 7
noise(scaleY: rand(1, 10), octaves: randInt(1, 4), ridges: chance(0.5), colorMode: pick(mono, rgb))
  .tint(color: randColor(s: 1, v: 1))
  .write(o0)`)
    assert.deepEqual(errors(c), [])
    const n = args(c)
    assert.equal(n.scaleY, randFrom(drawU32(7, 'synth.noise@noise_1/scaleY'), 1, 10))
    assert.equal(n.octaves, randIntFrom(drawU32(7, 'synth.noise@noise_1/octaves'), 1, 4))
    assert.equal(n.ridges, chanceFrom(drawU32(7, 'synth.noise@noise_1/ridges'), 0.5))
    assert.equal(n.colorMode, ['mono', 'rgb'].map(k => ({ mono: 0, rgb: 1 })[k])[pickIndex(drawU32(7, 'synth.noise@noise_1/colorMode'), 2)])
    const hex = randColorFrom(drawU32(7, 'filter.tint@tint_1/color'), { s: 1, v: 1 })
    const expected = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    assert.deepEqual(args(c, 0, 1).color.slice(0, 3), expected)
})

test('choices() lists a parameter\'s choices for pick()', () => {
    const c = compile('search synth\nseed 3\nsacredGeometry(geometry: pick(choices(sacredGeometry, geometry))).write(o0)')
    assert.deepEqual(errors(c), [])
    const names = Object.keys(sacredGeometry.globals.geometry.choices)
    const chosen = names[pickIndex(drawU32(3, 'synth.sacredGeometry@sacredGeometry_1/geometry'), names.length)]
    assert.equal(args(c).geometry, sacredGeometry.globals.geometry.choices[chosen])
    assert.ok(codes(compile('search synth\nsacredGeometry(geometry: choices(sacredGeometry, geometry)).write(o0)')).includes('S012'))
})

test('a random let draws once, and every use shares its value', () => {
    const c = compile('search synth\nseed 11\nlet size = randInt(2, 6) * 10\nnoise(scaleX: size, scaleY: size).write(o0)')
    assert.deepEqual(errors(c), [])
    const expected = randIntFrom(drawU32(11, 'let:size/o0'), 2, 6) * 10
    assert.equal(plain(args(c).scaleX), expected)
    assert.equal(plain(args(c).scaleY), expected)
})

test('a redeclared let gets its own key', () => {
    const c = compile('search synth\nseed 5\nlet a = rand(1, 10)\nnoise(scaleX: a).write(o0)\nlet a = rand(1, 10)\nnoise(scaleX: a).write(o1)')
    assert.deepEqual(errors(c), [])
    assert.equal(plain(args(c, 0).scaleX), randFrom(drawU32(5, 'let:a'), 1, 10))
    assert.equal(plain(args(c, 1).scaleX), randFrom(drawU32(5, 'let:a#2'), 1, 10))
})

test('arithmetic and vectors locate their calls by structure', () => {
    const c = compile('search synth\nseed 9\nnoise(scaleX: rand(1, 2) + rand(1, 2), scaleY: 20 + -rand(1, 2)).write(o0)')
    assert.deepEqual(errors(c), [])
    const key = 'synth.noise@noise_1'
    assert.equal(args(c).scaleX, randFrom(drawU32(9, `${key}/scaleX/o0`), 1, 2) + randFrom(drawU32(9, `${key}/scaleX/o1`), 1, 2))
    assert.equal(args(c).scaleY, 20 + -randFrom(drawU32(9, `${key}/scaleY/o1/o0`), 1, 2))
})

test('elements are named by occurrence, and adding a draw changes no other draw', () => {
    const before = compile('search synth\nseed 2\nnoise().write(o0)\nnoise(scaleY: rand(1, 10)).write(o1)')
    assert.equal(args(before, 1).scaleY, randFrom(drawU32(2, 'synth.noise@noise_2/scaleY'), 1, 10))
    const after = compile('search synth\nseed 2\nnoise(octaves: randInt(1, 4)).write(o0)\nnoise(scaleY: rand(1, 10)).write(o1)')
    assert.equal(args(after, 1).scaleY, args(before, 1).scaleY)
})

// The occurrence name the last noise() of a program draws its scaleY under.
const lastNoiseKey = (body) => {
    const c = compile(`search synth, mixer\nseed 1\n${body}\nnoise(scaleY: rand(1, 10)).write(o3)`)
    assert.deepEqual(errors(c), [], body)
    const drawn = args(c, c.plans.length - 1).scaleY
    for (let n = 1; n <= 6; n++) {
        if (drawn === randFrom(drawU32(1, `synth.noise@noise_${n}/scaleY`), 1, 10)) return `noise_${n}`
    }
    assert.fail(`no occurrence name gives ${drawn} for:\n${body}`)
}

test('an element held by a let is counted once, at the let, however the let holds it', () => {
    assert.equal(lastNoiseKey('noise().write(o0)'), 'noise_2')
    // One call, read by calling the let's name or as a value.
    assert.equal(lastNoiseKey('let y = noise()\ny().write(o0)\ny().write(o1)'), 'noise_2')
    assert.equal(lastNoiseKey('let y = noise()\nnoise().blendMode(tex: y).write(o0)'), 'noise_3')
    // A chain of calls.
    assert.equal(lastNoiseKey('let y = noise().blendMode()\nnoise().blendMode(tex: y).write(o0)'), 'noise_3')
    // A let built from another let, and from a name that aliases an effect.
    assert.equal(lastNoiseKey('let y = noise()\nlet z = y().blendMode()\nnoise().blendMode(tex: z).write(o0)'), 'noise_3')
    assert.equal(lastNoiseKey('let y = noise()\nlet z = y\nnoise().blendMode(tex: z).write(o0)'), 'noise_3')
    assert.equal(lastNoiseKey('let f = noise\nlet z = f().blendMode()\nnoise().blendMode(tex: z).write(o0)'), 'noise_3')
})

test('an effect passed as a value inside a let is counted once, at the let', () => {
    assert.equal(lastNoiseKey('noise().blendMode(tex: noise()).write(o0)'), 'noise_3')
    assert.equal(lastNoiseKey('let c = noise().blendMode(tex: noise())\nnoise().blendMode(tex: c).write(o0)\nnoise().blendMode(tex: c).write(o1)'), 'noise_5')
    assert.equal(lastNoiseKey('let c = blendMode(tex: noise())\nnoise().c().write(o0)\nnoise().c().write(o1)'), 'noise_4')
    // An effect written where the let is called is counted there.
    assert.equal(lastNoiseKey('let b = blendMode()\nnoise().b(tex: noise()).write(o0)'), 'noise_3')
})

test('an element from a let draws under the let\'s key, or its _id:', () => {
    const noiseSteps = c => c.plans.map(plan => plan.chain.find(step => step.op === 'synth.noise').args)
    const scaleY = key => randFrom(drawU32(1, key), 1, 10)
    // Two lets draw apart, under let:<name>/<element>.
    const two = compile('search synth\nseed 1\nlet a = noise()\nlet b = noise(octaves: 2)\na(scaleY: rand(1, 10)).write(o0)\nb(scaleY: rand(1, 10)).write(o1)')
    assert.deepEqual(errors(two), [])
    assert.deepEqual(noiseSteps(two).map(a => a.scaleY), [scaleY('let:a/synth.noise@noise_1/scaleY'), scaleY('let:b/synth.noise@noise_2/scaleY')])
    assert.notEqual(noiseSteps(two)[0].seed, noiseSteps(two)[1].seed)
    // A redeclared let has its own key.
    const again = compile('search synth\nseed 1\nlet a = noise()\na(scaleY: rand(1, 10)).write(o0)\nlet a = noise()\na(scaleY: rand(1, 10)).write(o1)')
    assert.deepEqual(noiseSteps(again).map(a => a.scaleY), [scaleY('let:a/synth.noise@noise_1/scaleY'), scaleY('let:a#2/synth.noise@noise_2/scaleY')])
    // An _id: where the let is called names the element.
    const ids = compile('search synth\nseed 1\nlet a = noise()\na(_id: "left", scaleY: rand(1, 10)).write(o0)\na(_id: "right", scaleY: rand(1, 10)).write(o1)')
    assert.deepEqual(noiseSteps(ids).map(a => a.scaleY), [scaleY('let:a/synth.noise@left/scaleY'), scaleY('let:a/synth.noise@right/scaleY')])
    assert.notEqual(noiseSteps(ids)[0].seed, noiseSteps(ids)[1].seed)
})

test('a name that aliases itself through a use argument does not stop the compiler', () => {
    const c = compile('search synth, mixer\npart p {\n    let x = noise\n    let w = x().blendMode()\n    w()\n}\nuse(p, x: x).write(o0)')
    assert.deepEqual(codes(c), ['S001', 'S005'])
})

// The scaleY and seed of every noise step, in plan order, through if branches.
const allSteps = plans => plans.flatMap(plan => [...(plan.chain || []), ...allSteps([...(plan.then || []), ...(plan.else || []), ...(plan.elif || []).flatMap(e => e.then || [])])])
const noiseDraws = src => {
    const c = compile(src)
    assert.deepEqual(errors(c), [], src)
    return allSteps(c.plans).filter(step => step.op === 'synth.noise').map(step => [step.args.scaleY, step.args.seed])
}

test('the uses of a let draw alike in any scope, and a _seed: part repeats its draws', () => {
    const scoped = noiseDraws('search synth\nseed 1\nlet a = noise()\na(scaleY: rand(1, 10)).write(o0)\nif (true) {\n    a(scaleY: rand(1, 10)).write(o1)\n}')
    assert.equal(scoped.length, 2)
    assert.deepEqual(scoped[1], scoped[0])
    const parts = noiseDraws('search synth\npart p {\n    let x = noise()\n    x(scaleY: rand(1, 10)).write(o0)\n}\nuse(p, _seed: 5)\nuse(p, _seed: 5)')
    assert.equal(parts.length, 2)
    assert.deepEqual(parts[1], parts[0])
})

test('a let of effects does not move the key of a random let of the same name', () => {
    const c = compile('search synth\nseed 1\nlet a = noise()\na().write(o0)\nlet a = rand(1, 10)\nnoise(scaleY: a).write(o1)')
    assert.deepEqual(errors(c), [])
    assert.equal(plain(args(c, 1).scaleY), randFrom(drawU32(1, 'let:a'), 1, 10))
})

test('a repeated _id: where a let is called falls back to the let\'s name, and use arguments draw under their lets', () => {
    const repeated = noiseDraws('search synth\nseed 1\nlet a = noise()\na(_id: "left", scaleY: rand(1, 10)).write(o0)\na(_id: "left", scaleY: rand(1, 10)).write(o1)\na(scaleY: rand(1, 10)).write(o2)')
    assert.notDeepEqual(repeated[1], repeated[0])
    assert.deepEqual(repeated[2], repeated[1])
    // An _id: equal to the let's own name for the element draws apart from it.
    const own = compile('search synth\nseed 1\nlet a = noise()\na(_id: "noise_1", scaleY: rand(1, 10)).write(o0)\na(scaleY: rand(1, 10)).write(o1)')
    assert.ok(codes(own).includes('S014'))
    assert.notEqual(args(own, 0).scaleY, args(own, 1).scaleY)
    // A part's let that holds effects in one use and a value in the next.
    const stale = noiseDraws('search synth\nseed 1\nlet y = noise()\npart p {\n    let x = y\n    x(scaleY: rand(1, 10)).write(o0)\n}\nuse(p, x: noise())\nlet y = 5\nuse(p, x: noise())')
    assert.equal(stale.length, 2)
    assert.notDeepEqual(stale[1], stale[0])
    const overrides = noiseDraws('search synth\nseed 1\npart p {\n    let x = noise()\n    let z = noise()\n    x(scaleY: rand(1, 10)).write(o0)\n    z(scaleY: rand(1, 10)).write(o1)\n}\nuse(p, x: noise(), z: noise())')
    assert.equal(overrides.length, 2)
    assert.notDeepEqual(overrides[1], overrides[0])
})

test('a let used in a part draws apart in each instance, and the names a let gives stay apart', () => {
    const instances = noiseDraws('search synth\nseed 1\nlet a = noise()\npart p {\n    a(scaleY: rand(1, 10)).write(o0)\n}\nuse(p)\nuse(p)')
    assert.equal(instances.length, 2)
    assert.notDeepEqual(instances[1], instances[0])
    // The last two noise steps are the two effect values that must draw apart.
    const distinctSeeds = draws => assert.notEqual(draws.at(-1)[1], draws.at(-2)[1], JSON.stringify(draws))
    // An _id: in the let equal to another element's occurrence name.
    distinctSeeds(noiseDraws('search synth, mixer\nseed 1\nlet y = noise().blendMode(_id: "blendMode_2", tex: noise()).blendMode(tex: noise())\nnoise().blendMode(tex: y).write(o0)'))
    // An _id: where the let is called equal to the _id: in the let.
    const same = noiseDraws('search synth\nseed 1\nlet a = noise(_id: "x")\na(scaleY: rand(1, 10)).write(o0)\na(_id: "x", scaleY: rand(1, 10)).write(o1)')
    assert.notDeepEqual(same[1], same[0])
    // A use argument with the same effect twice.
    distinctSeeds(noiseDraws('search synth, mixer\nseed 1\npart p {\n    let x = noise()\n    noise().blendMode(tex: x).write(o0)\n}\nuse(p, x: noise().blendMode(tex: noise()).blendMode(tex: noise()))'))
})

test('an outer let and a use argument stay apart from the part\'s own names', () => {
    const shadowed = noiseDraws('search synth\nseed 1\nlet a = noise()\npart p {\n    a(scaleY: rand(1, 10)).write(o0)\n    let a = noise()\n    a(scaleY: rand(1, 10)).write(o1)\n}\nuse(p)')
    assert.equal(shadowed.length, 2)
    assert.notDeepEqual(shadowed[1], shadowed[0])
    const callId = noiseDraws('search synth\nseed 1\npart p {\n    let x = sacredGeometry()\n    x(_id: "noise_1", scaleY: rand(1, 10)).write(o0)\n    x(scaleY: rand(1, 10)).write(o1)\n}\nuse(p, _id: "u", x: noise())')
    assert.equal(callId.length, 2)
    assert.notDeepEqual(callId[1], callId[0])
    const argIds = noiseDraws('search synth, mixer\nseed 2\npart p {\n    let x = noise()\n    noise().blendMode(tex: x).write(o0)\n}\nuse(p, _id: "u", x: noise().blendMode(_id: "blendMode_2", tex: noise(scaleY: rand(1, 10))).blendMode(tex: noise(scaleY: rand(1, 10))))')
    assert.notDeepEqual(argIds.at(-1), argIds.at(-2))
})

test('use arguments with ids or for a redeclared let, and values written where a let is called', () => {
    const ownId = compile('search synth\nseed 1\npart p {\n    let x = noise()\n    x(scaleY: rand(1, 10)).write(o0)\n    x(scaleY: rand(1, 10)).write(o1)\n}\nuse(p, _id: "u", x: noise(_id: "foo"))')
    // As for an _id: written in the let itself: S011, and no S014.
    assert.deepEqual(codes(ownId), ['S011'])
    const shared = allSteps(ownId.plans).filter(step => step.op === 'synth.noise').map(step => [step.args.scaleY, step.args.seed])
    assert.deepEqual(shared[1], shared[0])
    const redeclared = noiseDraws('search synth\nseed 1\npart p {\n    let x = noise()\n    x(scaleY: rand(1, 10)).write(o0)\n    let x = noise()\n    x(scaleY: rand(1, 10)).write(o1)\n}\nuse(p, x: noise())')
    assert.notDeepEqual(redeclared[1], redeclared[0])
    const branches = noiseDraws('search synth, mixer\nseed 1\nlet b = blendMode()\nif (true) {\n    noise().b(tex: noise(scaleY: rand(1, 10))).write(o0)\n} else {\n    noise().b(tex: noise(scaleY: rand(1, 10))).write(o1)\n}')
    assert.equal(branches.length, 4)
    assert.notDeepEqual(branches[3], branches[1])
    const twice = compile('search synth\nseed 1\npart p {\n    let x = noise()\n    x(_id: "noise_1", scaleY: rand(1, 10)).write(o0)\n}\nuse(p, _id: "u")\nuse(p, _id: "v")')
    assert.equal(codes(twice).filter(code => code === 'S014').length, 1)
})

test('a value written where a let is called, and an _id: on an outer let in a use argument, draw under their keys', () => {
    const inPart = compile('search synth, mixer\nseed 1\npart p {\n    let b = blendMode()\n    noise().b(tex: noise(scaleY: rand(1, 10))).write(o0)\n}\nuse(p)')
    assert.deepEqual(errors(inPart), [])
    const value = allSteps(inPart.plans).filter(step => step.op === 'synth.noise').at(-1)
    assert.equal(value.args.scaleY, randFrom(drawU32(1, 'use@use_1/let:b/mixer.blendMode@blendMode_1/tex/e:synth.noise/scaleY'), 1, 10))
    const outerId = compile('search synth\nseed 1\nlet a = noise()\npart p {\n    let x = noise()\n    x(scaleY: rand(1, 10)).write(o0)\n}\nuse(p, _id: "u", x: a(_id: "left"))')
    const step = allSteps(outerId.plans).find(s => s.op === 'synth.noise')
    assert.equal(step.args.scaleY, randFrom(drawU32(1, 'use@u/outer/let:a/synth.noise@left/scaleY'), 1, 10))
})

test('a let that holds a read, use, subchain or maybe chain reports a diagnostic, not a crash', () => {
    for (const body of [
        'let a = read(o1).tint()\nnoise().blendMode(tex: a).write(o0)',
        'part q {\n    .tint()\n}\nlet a = noise().use(q)\nnoise().blendMode(tex: a).write(o0)',
        'let a = noise().subchain(name: "s") {\n    .tint()\n}\nnoise().blendMode(tex: a).write(o0)',
        'let a = noise().maybe(0.5) {\n    .tint()\n}\nnoise().blendMode(tex: a).write(o0)',
        'let a = noise().maybe(0.5) {\n    .tint()\n}\na().write(o0)'
    ]) {
        const c = compile(`search synth, mixer, filter\nseed 1\n${body}`)
        assert.ok(codes(c).includes('S001'), `${body}: ${codes(c).join(',')}`)
    }
})

test('a save keeps the draws of every element from a let', () => {
    for (const body of [
        'let a = noise()\na(scaleY: rand(1, 10)).write(o0)\nnoise(scaleY: rand(1, 10)).write(o1)',
        'let a = noise()\na().write(o0)\na().write(o1)',
        'let a = noise(octaves: 2)\na(scaleY: rand(1, 10)).write(o0)\na(octaves: 3).write(o1)',
        'let a = noise(_id: "x")\na(scaleY: rand(1, 10)).write(o0)',
        'let a = noise()\na(_id: "left", scaleY: rand(1, 10)).write(o0)\na(scaleY: rand(1, 10)).write(o1)',
        'let y = noise().blendMode()\nnoise().blendMode(tex: y).write(o0)\nnoise(scaleY: rand(1, 10)).write(o1)',
        'let b = blendMode()\nnoise().b(tex: noise(scaleY: rand(1, 10))).write(o0)',
        'let a = noise()\nlet b = a(octaves: 2)\na(scaleY: rand(1, 10)).write(o0)\nb(scaleY: rand(1, 10)).write(o1)',
        'let a = noise(octaves: 5)\na(octaves: 2).write(o0)\na(scaleY: rand(1, 10)).write(o1)',
        'let t = tint(alpha: 0.2)\nnoise().t(alpha: 0.5).write(o0)\nnoise(scaleY: rand(1, 10)).write(o1)',
        'let b = blendMode(tex: noise())\nnoise().b().write(o0)\nnoise().b().write(o1)\nnoise(scaleY: rand(1, 10)).write(o2)',
        'let t = tint(#804020)\nnoise().t().write(o0)\nnoise(scaleY: rand(1, 10)).write(o1)',
        'part p {\n    let x = noise\n    x(scaleY: rand(1, 10)).write(o0)\n}\nuse(p, x: noise())',
        'part p {\n    let x = noise()\n    x(scaleY: rand(1, 10)).write(o0)\n}\nuse(p)\nuse(p)'
    ]) {
        const src = `search synth, mixer, filter\nseed 1\n${body}`
        const first = compile(src)
        assert.deepEqual(errors(first), [], body)
        const text = unparse(first)
        const second = compile(text)
        assert.deepEqual(errors(second), [], text)
        assert.deepEqual(allSteps(second.plans).map(step => step.args), allSteps(first.plans).map(step => step.args), text)
        assert.equal(unparse(second), text, 'unparse is stable')
    }
})

test('an effect passed as a value inherits a seed only with a seed directive or inside a _seed:', () => {
    const valueSeeds = src => allSteps(compile(src).plans).filter(step => step.op === 'synth.noise').map(step => [step.args.seed, !!step.inheritedSeeds])
    const DEFAULT = noise.globals.seed.default
    assert.deepEqual(valueSeeds('search synth, mixer\nnoise().blendMode(tex: noise()).write(o0)'), [[DEFAULT, false], [DEFAULT, false]])
    assert.ok(valueSeeds('search synth, mixer\nseed 1\nnoise().blendMode(tex: noise()).write(o0)').every(([, inherited]) => inherited))
    assert.deepEqual(valueSeeds('search synth, mixer\nnoise().blendMode(_seed: 3, tex: noise()).write(o0)').map(([, inherited]) => inherited), [false, true])
    assert.deepEqual(valueSeeds('search synth, mixer\npart p {\n    noise().blendMode(tex: noise()).write(o0)\n}\nuse(p, _seed: 3)').map(([, inherited]) => inherited), [true, true])
})

test('a save of a program that does not draw writes its lets as before', () => {
    const c = compile('search synth, mixer\nlet a = noise()\na().write(o0)\nlet y = noise().blendMode()\nnoise().blendMode(blendTex: y).write(o1)')
    const text = unparse(c)
    assert.match(text, /\n\nnoise\(\)\n  \.write\(o0\)/)
    assert.match(text, /\.blendMode\(blendTex: noise\(\)\n  \.blendMode\(\)\)/)
})

test('use arguments for alias and value lets, and a let built from a let call, draw under their own lets', () => {
    for (const lets of ['let x = noise\n    let z = noise', 'let x = rand(1, 2)\n    let z = rand(1, 2)']) {
        const draws = noiseDraws(`search synth\nseed 1\npart p {\n    ${lets}\n    x(scaleY: rand(1, 10)).write(o0)\n    z(scaleY: rand(1, 10)).write(o1)\n}\nuse(p, x: noise(), z: noise())`)
        assert.equal(draws.length, 2, lets)
        assert.notDeepEqual(draws[1], draws[0], lets)
    }
    const derived = compile('search synth\nseed 1\nlet a = noise()\nlet b = a(octaves: 2)\na(scaleY: rand(1, 10)).write(o0)\nb(scaleY: rand(1, 10)).write(o1)')
    assert.deepEqual(errors(derived), [])
    assert.equal(args(derived, 0).scaleY, randFrom(drawU32(1, 'let:a/synth.noise@noise_1/scaleY'), 1, 10))
    assert.equal(args(derived, 1).scaleY, randFrom(drawU32(1, 'let:b/synth.noise@noise_1/scaleY'), 1, 10))
})

test('a _seed: element and a _seed: part repeat their draws in any scope', () => {
    const element = 'noise().blendMode(_seed: 5, tex: noise(scaleY: rand(1, 10))).write(o0)'
    const top = noiseDraws(`search synth, mixer\nseed 1\n${element}`)
    const branch = noiseDraws(`search synth, mixer\nseed 1\nif (true) {\n    ${element}\n}`)
    assert.deepEqual(branch.at(-1), top.at(-1))
    assert.equal(top.at(-1)[0], randFrom(drawU32(5, 'mixer.blendMode/tex/e:synth.noise/scaleY'), 1, 10))
    const parts = noiseDraws('search synth\npart p {\n    if (true) {\n        noise(scaleY: rand(1, 10)).write(o0)\n    }\n}\nuse(p, _seed: 5)\nuse(p, _seed: 5)')
    assert.equal(parts.length, 2)
    assert.deepEqual(parts[1], parts[0])
    assert.equal(parts[0][0], randFrom(drawU32(5, 'part:p/if_1/b0/synth.noise@noise_1/scaleY'), 1, 10))
})

test('a let counts the effect values its positionals bind, past a hex colour that splats over r, g and b', () => {
    const float = { type: 'float', default: 0, min: 0, max: 1 }
    const splat = new Effect({
        name: 'SplatTex', namespace: 'filter', func: 'splatTex',
        globals: { r: { ...float, uniform: 'r' }, g: { ...float, uniform: 'g' }, b: { ...float, uniform: 'b' }, tex: { type: 'surface', default: 'none', uniform: 'tex' } },
        passes: [{ name: 'main', program: 'splat', inputs: { inputTex: 'inputTex', tex: 'tex' }, outputs: { color: 'outputTex' } }]
    })
    renderer.registerEffectWithRuntime({ namespace: 'filter', name: 'SplatTex', instance: splat })
    const lastNoise = body => {
        const c = compile(`search synth, mixer, filter\nseed 1\n${body}\nnoise(scaleY: rand(1, 10)).write(o3)`)
        assert.deepEqual(errors(c), [], body)
        return args(c, c.plans.length - 1).scaleY
    }
    const inline = lastNoise('noise().splatTex(#804020, noise(), r: 0.5).write(o0)')
    assert.equal(inline, randFrom(drawU32(1, 'synth.noise@noise_3/scaleY'), 1, 10))
    assert.equal(lastNoise('let c = splatTex(#804020, noise(), r: 0.5)\nnoise().c().write(o0)'), inline)
})

test('a save by a let\'s name keeps edits, replacements and maybe-only draws', () => {
    // An edit back to the effect default is written where the let is called.
    const edited = compile('search synth\nseed 1\nlet a = noise(octaves: 5)\na().write(o0)')
    const step = edited.plans[0].chain[0]
    const DEFAULT = noise.globals.octaves.default
    const text = unparse(edited, { 0: { ...step.args, octaves: DEFAULT } })
    assert.match(text, new RegExp(`a\\(octaves: ${DEFAULT}\\)`), text)
    assert.equal(args(compile(text)).octaves, DEFAULT)
    // Replacing a let-bound effect updates the declaration and keeps the call by name.
    const replaced = replaceEffect(compile('search synth\nseed 1\nlet a = noise(octaves: 2)\na().write(o0)'), 0, 'sacredGeometry')
    assert.ok(replaced.success, replaced.error)
    const replacedText = unparse(replaced.program)
    assert.match(replacedText, /\nlet a = sacredGeometry\(\)/, replacedText)
    assert.match(replacedText, /\na\(\)\n/, replacedText)
    assert.equal(compile(replacedText).plans[0].chain[0].op, 'synth.sacredGeometry')
    // A program whose only draws are a maybe decision keeps its let names.
    const maybeOnly = unparse(compile('search synth\nlet a = noise()\na().write(o0)\nmaybe(0.01) {\n    noise(scaleY: rand(1, 10)).write(o1)\n}'))
    assert.match(maybeOnly, /\n\na\(\)\n/, maybeOnly)
})

test('the ifs after a part use are numbered in their own naming body', () => {
    const c = compile('search synth\nseed 1\npart p {\n    if (true) {\n        noise().write(o0)\n    }\n}\nuse(p)\nif (true) {\n    noise(scaleY: rand(1, 10)).write(o1)\n}')
    assert.deepEqual(errors(c), [])
    const last = allSteps(c.plans).filter(step => step.op === 'synth.noise').at(-1)
    assert.equal(last.args.scaleY, randFrom(drawU32(1, 'if_1/b0/synth.noise@noise_1/scaleY'), 1, 10))
})

test('a save by a let\'s name keeps a call-site hex colour, a pinned seed, and a seed set by a host', () => {
    // A hex colour written where the let is called splats over r, g and b.
    for (const call of ['s(#804020)', 's(#804020, r: 0.25)']) {
        const first = compile(`search synth, mixer, filter\nseed 1\nlet s = splatTex()\nnoise().${call}.write(o0)`)
        assert.deepEqual(errors(first), [], call)
        const text = unparse(first)
        assert.ok(text.includes(`.${call}`), text)
        assert.deepEqual(allSteps(compile(text).plans).map(step => step.args), allSteps(first.plans).map(step => step.args), text)
        assert.equal(unparse(compile(text)), text)

        first.plans[0].chain[1].args.g = 0.5
        const edited = unparse(first)
        assert.doesNotMatch(edited, /\.s\(#804020/)
        assert.equal(compile(edited).plans[0].chain[1].args.g, 0.5)
    }
    // A pinned inherited seed is written where the let is called.
    const pinned = compile('search synth\nseed 3\nlet a = noise(octaves: 5)\na().write(o0)')
    const seed = pinned.plans[0].chain[0].args.seed
    assert.ok(pinParameter(pinned, 0, 'seed'))
    const pinnedText = unparse(pinned)
    assert.match(pinnedText, new RegExp(`a\\(seed: ${seed}\\)`), pinnedText)
    // A seed a host sets on a program that did not draw keeps the let names.
    const seeded = compile('search synth\nlet a = noise(octaves: 5)\na().write(o0)\na().write(o1)')
    setProgramSeed(seeded, 9)
    assert.match(unparse(seeded), /\n\na\(\)\n  \.write\(o0\)/)
})

test('a save leaves a let\'s own seed in the let, keeps let names for a copy, and writes a colour let', () => {
    const own = unparse(compile('search synth\nseed 1\nlet a = noise(seed: 5)\na().write(o0)'))
    assert.match(own, /\n\na\(\)\n/, own)
    for (const src of [
        'search synth\nlet a = noise(octaves: 5)\na(scaleY: rand(1, 10)).write(o0)',
        'search synth\nlet a = noise()\na().write(o0)\nmaybe(0.01) {\n    noise(scaleY: rand(1, 10)).write(o1)\n}',
        'search synth\nlet s = rand(1, 10)\nlet a = noise(octaves: 5)\na(scaleY: s).write(o0)'
    ]) {
        const drawn = compile(src)
        assert.equal(unparse({ ...drawn }), unparse(drawn), src)
    }
    const colour = compile('search synth, filter\nseed 1\nlet c = #804020\nnoise().tint(color: c).write(o0)')
    assert.deepEqual(errors(colour), [])
    const text = unparse(colour)
    assert.doesNotMatch(text, /object Object/)
    assert.deepEqual(errors(compile(text)), [], text)
})

test('a literal colour let used as an argument keeps its authored name until the host edits the value', () => {
    const src = 'search synth, filter\nlet c = #804020\nnoise().tint(color: c).write(o0)'
    const first = compile(src)
    assert.deepEqual(errors(first), [])
    const saved = unparse(first)
    assert.match(saved, /\.tint\(color: c\)/, saved)
    assert.deepEqual(allSteps(compile(saved).plans).map(step => step.args), allSteps(first.plans).map(step => step.args))
    assert.equal(unparse(compile(saved)), saved)

    const changed = [64 / 255, 128 / 255, 191 / 255, 1]
    first.plans[0].chain[1].args.color = changed
    const edited = unparse(first)
    assert.match(edited, /\.tint\(color: #4080bfff\)/, edited)
    assert.doesNotMatch(edited, /\.tint\(color: c\)/)
    assert.deepEqual(compile(edited).plans[0].chain[1].args.color, changed)
})

test('unchanged host overrides and ProgramState rewrites keep a literal colour let reference', () => {
    const src = 'search synth, filter\nlet c = #804020\nnoise().tint(color: c).write(o0)'
    const compiled = compile(src)
    const tintStep = compiled.plans[0].chain[1]
    assert.match(unparse(compiled, { 1: { color: tintStep.args.color } }), /\.tint\(color: c\)/)

    renderer.currentDsl = src
    const state = new ProgramState({ renderer })
    state.fromDsl(src)
    assert.match(state.toDsl(), /\.tint\(color: c\)/)

    state.setValue('step_0', 'scaleX', 2)
    assert.match(state.toDsl(), /\.tint\(color: c\)/)
    assert.match(state.setSeed(7), /\.tint\(color: c\)/)
})

test('a save by a let\'s name keeps a value a host changed in place on the step', () => {
    const c = compile('search synth\nseed 5\nlet a = noise(octaves: 3)\na().write(o0)\nnoise(scaleY: rand(1, 10)).write(o1)')
    const before = allSteps(c.plans).map(step => ({ ...step.args }))
    c.plans[0].chain[0].args.scaleX = 42
    c.plans[0].chain[0].args.octaves = noise.globals.octaves.default
    const text = unparse(c)
    assert.match(text, /\na\(/, text)
    const again = compile(text)
    assert.equal(args(again).scaleX, 42)
    assert.equal(args(again).octaves, noise.globals.octaves.default)
    // The other draws do not move.
    assert.deepEqual(allSteps(again.plans).slice(1).map(step => step.args), before.slice(1))
    // A value the host deleted is written back as the default.
    const deleted = compile('search synth\nseed 5\nlet a = noise(octaves: 3)\na().write(o0)')
    delete deleted.plans[0].chain[0].args.octaves
    assert.equal(args(compile(unparse(deleted))).octaves, noise.globals.octaves.default, unparse(deleted))
    // An unedited program still saves its let call bare.
    assert.match(unparse(compile('search synth\nseed 5\nlet a = noise(octaves: 2)\na().write(o0)')), /\na\(\)\n/)
})

test('a save by a let\'s name keeps in-place edits inside objects and arrays, and writes deleted values as defaults', () => {
    const saveOf = (src, edit) => {
        const c = compile(src)
        assert.deepEqual(errors(c), [], src)
        edit(c.plans.at(-1).chain)
        const text = unparse(c)
        const again = compile(text)
        assert.deepEqual(errors(again), [], text)
        return { text, chain: again.plans.at(-1).chain }
    }
    const blend = saveOf('search synth, mixer\nseed 5\nnoise().write(o1)\nlet b = blendMode(blendTex: read(o1))\nnoise(octaves: 3).b().write(o0)',
        chain => { chain.find(step => step.op === 'mixer.blendMode').args.blendTex.name = 'o2' })
    assert.equal(blend.chain.find(step => step.op === 'mixer.blendMode').args.blendTex.name, 'o2', blend.text)
    const tinted = saveOf('search synth, filter\nseed 5\nlet t = tint(color: #804020)\nnoise().t().write(o0)',
        chain => { chain[1].args.color[0] = 51 / 255 })
    assert.equal(tinted.chain[1].args.color[0], 51 / 255, tinted.text)
    const DEFAULT = noise.globals.octaves.default
    for (const call of ['a(octaves: 5)', 'a(octaves: randInt(3, 6))']) {
        const deleted = saveOf(`search synth\nseed 5\nlet a = noise(octaves: 3)\n${call}.write(o0)`, chain => { delete chain[0].args.octaves })
        assert.equal(deleted.chain[0].args.octaves, DEFAULT, deleted.text)
    }
    const seedDeleted = saveOf('search synth\nseed 5\nlet a = noise(octaves: 3)\na().write(o0)', chain => { delete chain[0].args.seed })
    assert.equal(seedDeleted.chain[0].args.seed, noise.globals.seed.default, seedDeleted.text)
})

test('a call-level seed draws under the constant key', () => {
    const c = compile('search synth\nseed 1\nnoise(scaleY: rand(1, 10, seed: 3150442103)).write(o0)')
    assert.deepEqual(errors(c), [])
    assert.equal(args(c).scaleY, randFrom(drawU32(3150442103, PIN_KEY), 1, 10))
    assert.ok(codes(compile('search synth\nnoise(scaleY: rand(1, 10, seed: randInt(1, 2))).write(o0)')).includes('S013'))
})

test('if branches and conditions have their own keys', () => {
    const c = compile(`search synth
seed 4
if (chance(1)) {
    noise(scaleY: rand(1, 10)).write(o0)
}`)
    assert.deepEqual(errors(c), [])
    assert.equal(c.plans[0].then[0].chain[0].args.scaleY, randFrom(drawU32(4, 'if_1/b0/synth.noise@noise_1/scaleY'), 1, 10))
})

test('invalid random calls are errors with their location', () => {
    for (const src of [
        'search synth\nnoise(octaves: randInt(1.5, 3)).write(o0)',
        'search synth\nnoise(ridges: chance(2)).write(o0)',
        'search synth\nnoise(scaleY: rand(1)).write(o0)',
        'search synth\nnoise(scaleY: rand(1, 2, 3)).write(o0)',
        'search synth\nnoise(scaleY: rand(low: 1)).write(o0)',
        'search synth\nlet rand = 1\nnoise(scaleY: rand(1, 2)).write(o0)',
        'search synth, filter\nnoise().tint(color: randColor(s: 2)).write(o0)'
    ]) {
        const c = compile(src)
        assert.ok(codes(c).includes('S012'), `${src}\n${JSON.stringify(c.diagnostics)}`)
        assert.ok(c.diagnostics.find(d => d.code === 'S012').location, src)
    }
})

test('random calls are refused where they cannot draw', () => {
    for (const src of [
        'search synth\nread(pick(o0, o1)).write(o2)',
        'search synth\nnoise(scaleY: () => rand(1, 2)).write(o0)',
        'search synth\nnoise(_skip: chance(0.5)).write(o0)',
        'search synth\nlet n = noise(scaleY: rand(1, 2))\nn().write(o0)'
    ]) {
        assert.ok(codes(compile(src)).includes('S013'), src)
    }
})

test('random calls unparse as written, and the round trip is lossless', () => {
    for (const src of [
        'search synth\nseed 7\n\nlet size = randInt(2, 6) * 10\n\nnoise(scaleX: size, scaleY: rand(1, 10))\n  .write(o0)\n\nrender(o0)',
        'search synth\nseed 1\n\nnoise(scaleX: (rand(1, 2) + 3) * 2)\n  .write(o0)',
        'search synth\nseed 1\n\nnoise(scaleX: 10 - (rand(1, 2) - 3))\n  .write(o0)'
    ]) {
        const c = compile(src)
        assert.deepEqual(errors(c), [], src)
        const once = unparse(c)
        const again = compile(once)
        assert.deepEqual(again.plans, c.plans, src)
        assert.equal(unparse(again), once, src)
    }
})

test('an authored seed equal to the default is kept only with a seed directive', () => {
    assert.match(unparse(compile('search synth\nseed 3\nnoise(seed: 1).write(o0)')), /seed: 1/)
    assert.doesNotMatch(unparse(compile('search synth\nnoise(seed: 1).write(o0)')), /seed: 1/)
})

test('an override that changes a drawn value replaces its call', () => {
    const c = compile('search synth\nseed 7\nnoise(scaleY: rand(1, 10)).write(o0)')
    assert.match(unparse(c, { 0: { scaleY: args(c).scaleY } }), /scaleY: rand\(1, 10\)/)
    assert.match(unparse(c, { 0: { scaleY: 4 } }), /scaleY: 4/)
})

test('no effect definition declares the reserved parameter _seed', async () => {
    const root = new URL('../effects/', import.meta.url)
    for (const ns of readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory())) {
        for (const effect of readdirSync(new URL(`${ns.name}/`, root), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('_'))) {
            const url = new URL(`${ns.name}/${effect.name}/definition.js`, root)
            const mod = await import(url)
            const instance = typeof mod.default === 'function' ? new mod.default() : mod.default
            assert.ok(!Object.hasOwn(instance?.globals || {}, '_seed'), `${ns.name}/${effect.name}`)
        }
    }
})

test('the construct and statement names are contextual: a let may take any of them', () => {
    for (const name of ['part', 'use', 'maybe', 'rand', 'randInt', 'pick', 'chance', 'choices', 'randColor']) {
        const c = compile(`search synth\nlet ${name} = 2\nnoise(scaleX: ${name}).write(o0)`)
        assert.deepEqual(errors(c), [], name)
        assert.equal(plain(args(c).scaleX), 2, name)
    }
})

test('pick() flattens a choices() list and keeps a vector or an array as one candidate', () => {
    const geometry = 'synth.sacredGeometry@sacredGeometry_1/geometry'
    const names = Object.keys(sacredGeometry.globals.geometry.choices)
    const listed = compile('search synth\nseed 3\nsacredGeometry(geometry: pick(choices(sacredGeometry, geometry), 2)).write(o0)')
    assert.deepEqual(errors(listed), [])
    const candidates = [...names.map(name => sacredGeometry.globals.geometry.choices[name]), 2]
    assert.equal(args(listed).geometry, candidates[pickIndex(drawU32(3, geometry), names.length + 1)])

    const color = 'filter.tint@tint_1/color'
    for (const [source, values] of [
        ['pick(vec3(1, 0, 0), vec3(0, 1, 0))', [[1, 0, 0], [0, 1, 0]]],
        ['pick([1, 0, 0], [0, 0, 1])', [[1, 0, 0], [0, 0, 1]]]
    ]) {
        for (const seed of [1, 2, 3, 4]) {
            const c = compile(`search synth, filter\nseed ${seed}\nnoise().tint(color: ${source}).write(o0)`)
            assert.deepEqual(errors(c), [], source)
            assert.deepEqual(args(c, 0, 1).color.slice(0, 3), values[pickIndex(drawU32(seed, color), 2)], `${source} seed ${seed}`)
        }
    }
})

test('unparse() preserves random and arithmetic AST nodes in arrays, vec calls, osc(), and midi()', () => {
    const stripLoc = (v) => JSON.parse(JSON.stringify(v, (k, val) => (k === 'loc' ? undefined : val)))
    for (const src of [
        'search synth, filter\nseed 7\nnoise().tint(color: [rand(0, 1), 0, 0]).write(o0)',
        'search synth, filter\nseed 7\nnoise().tint(color: [1 + rand(0, 0.5), -rand(0, 0.5), 0]).write(o0)',
        'search synth, filter\nseed 7\nlet c = [rand(0, 1), 0, 0]\nnoise().tint(color: c).write(o0)',
        'search synth, filter\nseed 7\nnoise().tint(color: vec3(rand(0, 1), 0, 0)).write(o0)',
        'search synth, filter\nseed 7\nlet c = vec3(rand(0, 1), 0, 0)\nnoise().tint(color: c).write(o0)',
        'search synth\nseed 7\nnoise(scaleX: osc(pick(sine, tri), min: rand(0, 0.5))).write(o0)',
        'search synth\nseed 7\nnoise(scaleX: midi(channel: 1, mode: pick(velocity, cc), min: rand(0, 0.5))).write(o0)',
        'search synth\nseed 7\nlet m = midi(channel: 1, mode: pick(velocity, cc))\nnoise(scaleX: m).write(o0)',
    ]) {
        const first = compile(src)
        assert.deepEqual(errors(first), [], src)
        const text = unparse(first)
        assert.doesNotMatch(text, /object Object/, text)
        const second = compile(text)
        assert.deepEqual(errors(second), [], text)
        assert.deepEqual(
            allSteps(second.plans).map(s => stripLoc(plain(s.args))),
            allSteps(first.plans).map(s => stripLoc(plain(s.args))),
            text,
        )
        assert.equal(unparse(second), text, `second unparse must stabilize:\n${text}`)
    }
    // Midi default mode (4 / velocity) remains omitted when non-random
    const defaultMidi = unparse(compile('search synth\nseed 7\nlet m = midi(channel: 1, mode: 4)\nnoise(scaleX: m).write(o0)'))
    assert.doesNotMatch(defaultMidi, /mode:/, defaultMidi)
})

test('a newline-leading chain tail in a part is not consumed by the preceding let expression', () => {
    const cases = [
        ['identifier', 'let x = 0.5\npart p {\n    let y = x\n    .tint(alpha: y)\n}', 'alpha'],
        ['enum member', 'part p {\n    let wave = oscKind.sine\n    .tint(alpha: 0.5)\n}', 'alpha'],
        ['vec call', 'part p {\n    let color = vec3(1, 0, 0)\n    .tint(color: color)\n}', 'color'],
        ['osc call', 'part p {\n    let level = osc(min: 0, max: 1)\n    .tint(alpha: level)\n}', 'alpha'],
        ['comment after call', 'part p {\n    let level = osc(min: 0, max: 1) // source\n    .tint(alpha: level)\n}', 'alpha'],
        ['midi call', 'part p {\n    let level = midi(channel: 1)\n    .tint(alpha: level)\n}', 'alpha'],
        ['audio call', 'part p {\n    let level = audio(band: audioBand.low)\n    .tint(alpha: level)\n}', 'alpha']
    ]

    for (const [name, declarations, parameter] of cases) {
        const src = `search synth, filter\n${declarations}\nnoise().use(p).write(o0)`
        const compiled = compile(src)
        assert.deepEqual(errors(compiled), [], name)
        assert.deepEqual(compiled.plans[0].chain.map(step => step.op), ['synth.noise', 'filter.tint', '_write'], name)
        assert.ok(parameter in compiled.plans[0].chain[1].args, name)
        const once = unparse(compiled)
        assert.match(once, /part p \{[\s\S]*\n\s*\.tint\(/, name)
        assert.equal(unparse(compile(once)), once, name)
    }

    const sameLine = compile('search synth, filter\npart p {\n    let colored = noise().tint(alpha: 0.25)\n    .tint(color: colored)\n}\nnoise().use(p).write(o0)')
    assert.deepEqual(errors(sameLine), [])
    assert.deepEqual(sameLine.parts[0].body[0].expr.chain.map(node => node.name), ['noise', 'tint'])
    assert.deepEqual(sameLine.plans[0].chain.map(step => step.op), ['synth.noise', 'filter.tint', '_write'])

    const nested = [
        'let mixed = blendMode(\n        tex: noise()\n            .tint(alpha: 0.5)\n    )',
        'let selected = pick(\n        noise()\n            .tint(alpha: 0.5),\n        sacredGeometry()\n    )',
        'let selected = (\n        noise()\n            .tint(alpha: 0.5)\n    )',
        'let items = [\n        noise()\n            .tint(alpha: 0.5)\n    ]',
        'let level = osc(\n        type: oscKind\n            .sine,\n        min: 0,\n        max: 1\n    )'
    ]
    for (const declaration of nested) {
        const src = `search synth, filter, mixer\npart p {\n    ${declaration}\n    .tint(alpha: 0.5)\n}\nnoise().use(p).write(o0)`
        const compiled = compile(src)
        assert.deepEqual(errors(compiled), [], declaration)
        assert.deepEqual(compiled.plans[0].chain.map(step => step.op), ['synth.noise', 'filter.tint', '_write'], declaration)
        assert.equal(unparse(compile(unparse(compiled))), unparse(compiled), declaration)
    }
})

test('choices() excludes UI group header labels ending in :', async () => {
    const loopKey = 'synth.noise@noise_1/loopOffset'
    const selectable = Object.entries(noise.globals.loopOffset.choices).filter(([name]) => !name.endsWith(':'))
    assert.ok(Object.keys(noise.globals.loopOffset.choices).length > selectable.length, 'synth/noise.loopOffset has group headers')

    for (const seed of [0, 1, 6, 12, 26, 31]) {
        const c = compile(`search synth\nseed ${seed}\nnoise(loopOffset: pick(choices(noise, loopOffset))).write(o0)`)
        assert.deepEqual(errors(c), [], `noise loopOffset seed ${seed}`)
        const expected = selectable[pickIndex(drawU32(seed, loopKey), selectable.length)][1]
        assert.equal(args(c).loopOffset, expected, `noise loopOffset value at seed ${seed}`)
    }

    // Verify every catalog parameter whose choices include ":" group headers compiles cleanly across seeds
    const root = new URL('../effects/', import.meta.url)
    let headerParamCount = 0
    for (const ns of readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory())) {
        for (const effect of readdirSync(new URL(`${ns.name}/`, root), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('_'))) {
            const mod = await import(new URL(`${ns.name}/${effect.name}/definition.js`, root))
            const instance = typeof mod.default === 'function' ? new mod.default() : mod.default
            const headerParams = Object.entries(instance?.globals || {})
                .filter(([, spec]) => spec?.choices && Object.keys(spec.choices).some(k => k.endsWith(':')))
            if (headerParams.length === 0) continue

            const reg = renderer.registerEffectWithRuntime({ namespace: ns.name, name: effect.name, instance })
            if (reg && Object.keys(reg).length > 0) await mergeIntoEnums(reg)
            renderer.registerStarterOpForEffect({ namespace: ns.name, name: effect.name, instance })
            const is3d = ns.name === 'synth3d'
            const isStarter = instance.starter ?? (instance.passes || []).every(
                p => !Object.values(p.inputs || {}).some(v => v === 'inputTex' || v === 'inputTex3d')
            )

            for (const [param, spec] of headerParams) {
                headerParamCount++
                const items = Object.entries(spec.choices).filter(([k]) => !k.endsWith(':'))
                const qualified = `${ns.name}.${instance.func}`
                const target = `${drawKeyEffectName(qualified)}@${instance.func}_1/${param}`
                for (const seed of [1, 4, 6, 13, 26]) {
                    const chain = is3d
                        ? `${instance.func}(${param}: pick(choices(${qualified}, ${param}))).write3d(vol0, geo0)`
                        : isStarter
                            ? `${instance.func}(${param}: pick(choices(${qualified}, ${param}))).write(o0)`
                            : `from(synth, noise()).${instance.func}(${param}: pick(choices(${qualified}, ${param}))).write(o0)`
                    const c = compile(`search ${ns.name}\nseed ${seed}\n${chain}`)
                    assert.deepEqual(errors(c), [], `${ns.name}/${effect.name}.${param} seed ${seed}`)
                    const step = isStarter || is3d ? args(c, 0, 0) : args(c, 0, 1)
                    const expected = items[pickIndex(drawU32(seed, target), items.length)][1]
                    assert.equal(step[param], expected, `${ns.name}/${effect.name}.${param} seed ${seed}`)
                }
            }
        }
    }
    assert.ok(headerParamCount >= 8, `expected at least 8 header-bearing choice parameters, got ${headerParamCount}`)
})

test('a let that holds an effect with an array literal saves and reopens with its source, keys and values', () => {
    const stripLoc = v => JSON.parse(JSON.stringify(v, (k, val) => (k === 'loc' ? undefined : val)))
    for (const [src, edit] of [
        ['search synth, filter\nseed 5\nlet t = tint(color: [1, 0, 0])\nnoise(scaleX: rand(1, 9)).t().write(o0)', null],
        ['search synth, filter\nseed 5\nlet t = tint(color: [1, 0, 0])\nnoise(scaleX: rand(1, 9)).t().write(o0)', steps => { steps[1].args.alpha = 0.3 }],
        ['search synth, filter\nseed 5\nlet a = [0, 1, 0]\nlet t = tint(color: a)\nnoise(scaleX: rand(1, 9)).t().write(o0)', steps => { steps[1].args.alpha = 0.3 }],
    ]) {
        const first = compile(src)
        assert.deepEqual(errors(first), [], src)
        if (edit) edit(allSteps(first.plans))
        const text = unparse(first)
        assert.doesNotMatch(text, /object Object/, text)
        assert.match(text, /^seed 5$/m, text)
        assert.match(text, /let t = tint\(color: (\[1, 0, 0\]|a)\)/, text)
        const second = compile(text)
        assert.deepEqual(errors(second), [], text)
        assert.deepEqual(allSteps(second.plans).map(s => stripLoc(plain(s.args))), allSteps(first.plans).map(s => stripLoc(plain(s.args))), text)
        const drawn = c => allSteps(c.plans).map(s => Object.keys(s.randomSources ?? {}).concat(Object.keys(s.inheritedSeeds ?? {})).sort())
        assert.deepEqual(drawn(second), drawn(first), text)
        assert.equal(unparse(second), text, `second unparse must stabilize:\n${text}`)
    }
})

test('a save by a let\'s name writes _skip: false where the let skips the element and the host un-skipped it', () => {
    const src = 'search synth, filter\nseed 5\nlet t = tint(alpha: 0.3, _skip: true)\nnoise(scaleX: rand(1, 9)).t().write(o0)\nnoise().t().write(o1)'
    const skipOf = c => allSteps(c.plans).filter(s => s.op === 'filter.tint').map(s => s.args._skip === true)
    const draws = c => allSteps(c.plans).map(s => plain(s.args.scaleX))
    const base = compile(src)
    assert.deepEqual(errors(base), [])
    assert.deepEqual(skipOf(base), [true, true])
    assert.doesNotMatch(unparse(base), /_skip: false/, 'an unedited program writes no _skip')

    for (const [label, unskip] of [
        ['deleted', c => { delete allSteps(c.plans).filter(s => s.op === 'filter.tint')[0].args._skip }],
        ['set false', c => { allSteps(c.plans).filter(s => s.op === 'filter.tint')[0].args._skip = false }],
    ]) {
        const c = compile(src)
        unskip(c)
        const text = unparse(c)
        assert.match(text, /let t = tint\(alpha: 0\.3, _skip: true\)/, `${label}: the let keeps its _skip\n${text}`)
        assert.match(text, /\.t\(_skip: false\)/, `${label}: the call writes _skip: false\n${text}`)
        const again = compile(text)
        assert.deepEqual(errors(again), [], text)
        assert.deepEqual(skipOf(again), [false, true], `${label}: only the un-skipped call runs\n${text}`)
        assert.deepEqual(draws(again), draws(base), `${label}: no draw moves`)
        assert.equal(unparse(again), text, `${label}: the save is stable`)
    }

    // The same edit through an override.
    const tintIndex = allSteps(base.plans).findIndex(s => s.op === 'filter.tint')
    const overridden = unparse(base, { [tintIndex]: { _skip: false } })
    assert.match(overridden, /\.t\(_skip: false\)/, overridden)

    // A let that does not skip writes no _skip: false.
    const plainLet = compile('search synth, filter\nseed 5\nlet t = tint(alpha: 0.3)\nnoise().t().write(o0)')
    delete allSteps(plainLet.plans).find(s => s.op === 'filter.tint').args._skip
    assert.doesNotMatch(unparse(plainLet), /_skip/)
})

test('audio(channel: ...) resolves seeded random calls deterministically and preserves other draw keys', () => {
    const src = 'search synth\nseed 7\nnoise(scaleX: audio(audioBand.low, channel: randInt(1, 4))).write(o0)\nrender(o0)'
    const first = compile(src)
    assert.deepEqual(first.diagnostics, [])
    const audioArg = allSteps(first.plans)[0].args.scaleX
    assert.equal(audioArg.type, 'Audio')
    assert.equal(audioArg._invalid, false)
    assert.equal(Number.isInteger(audioArg.channel), true)
    assert.ok(audioArg.channel >= 1 && audioArg.channel <= 4)

    // Determinism for the same seed and variation across seeds.
    const repeat = compile(src)
    assert.deepEqual(repeat.diagnostics, [])
    assert.equal(allSteps(repeat.plans)[0].args.scaleX.channel, audioArg.channel)
    const seen = new Set()
    for (let s = 1; s <= 12; s++) {
        const c = compile(src.replace('seed 7', `seed ${s}`))
        assert.deepEqual(c.diagnostics, [])
        const arg = allSteps(c.plans)[0].args.scaleX
        assert.equal(arg._invalid, false)
        assert.ok(Number.isInteger(arg.channel) && arg.channel >= 1 && arg.channel <= 4)
        seen.add(arg.channel)
    }
    assert.ok(seen.size > 1, 'audio(channel: randInt(1, 4)) must vary across seeds')

    // pick() on channel and stability of existing min/max draw keys when channel is added.
    const withoutChannel = compile('search synth\nseed 7\nnoise(scaleX: audio(audioBand.low, min: rand(0, 0.4), max: 1)).write(o0)\nrender(o0)')
    const withChannel = compile('search synth\nseed 7\nnoise(scaleX: audio(audioBand.low, min: rand(0, 0.4), max: 1, channel: pick(1, 2))).write(o0)\nrender(o0)')
    assert.deepEqual(withoutChannel.diagnostics, [])
    assert.deepEqual(withChannel.diagnostics, [])
    const withArg = allSteps(withChannel.plans)[0].args.scaleX
    assert.equal(withArg._invalid, false)
    assert.ok(withArg.channel === 1 || withArg.channel === 2)
    assert.equal(withArg.min, allSteps(withoutChannel.plans)[0].args.scaleX.min)
})

// GAP-177: the issue's own form, with a named device, a band and a channel.
const audioChannelSource = seed =>
    `search synth\nseed ${seed}\nnoise(scaleX: audio(band: low, name: "USB Mic", channel: randInt(1, 2))).write(o0)\nrender(o0)`

test('audio(band, name, channel: randInt(1, 2)) compiles clean and draws its channel from the k:channel key (GAP-177)', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7]) {
        const c = compile(audioChannelSource(seed))
        assert.deepEqual(c.diagnostics, [], `seed ${seed}: no diagnostics`)
        const audio = allSteps(c.plans)[0].args.scaleX
        assert.equal(audio._invalid, false, `seed ${seed}: the audio descriptor is valid`)
        assert.equal(audio.name, 'USB Mic', `seed ${seed}: the device name is kept`)
        assert.equal(
            audio.channel,
            randIntFrom(drawU32(seed, 'synth.noise@noise_1/scaleX/k:channel'), 1, 2),
            `seed ${seed}: the channel is the k:channel draw`
        )
    }
})

test('pinParameter pins the drawn audio channel, and the pinned program keeps it under other seeds (GAP-177)', () => {
    const c = compile(audioChannelSource(3))
    const drawn = allSteps(c.plans)[0].args.scaleX.channel
    assert.ok(pinParameter(c, 0, 'scaleX'), 'pinParameter reports that scaleX was pinned')
    const pinnedText = unparse(c)
    assert.match(pinnedText, /channel: randInt\(1, 2, seed: \d+\)/, pinnedText)
    for (const seed of [1, 2, 3, 4, 5, 6]) {
        const recompiled = compile(pinnedText.replace(/seed \d+/, `seed ${seed}`))
        assert.deepEqual(recompiled.diagnostics, [], `seed ${seed}: the pinned program compiles clean`)
        assert.equal(allSteps(recompiled.plans)[0].args.scaleX.channel, drawn, `seed ${seed}: the pinned channel is kept`)
    }
})

test('resolveRandom validates binary ops, resolves vector kwargs, and guards lookup tables', () => {
    const ctx = { seed: 7, key: 'test' }

    assert.throws(
        () => resolveRandom(
            { type: 'Binary', op: '/', left: { type: 'Number', value: 1 }, right: { type: 'Number', value: 0 } },
            ctx
        ),
        RandomCallError
    )
    assert.throws(
        () => resolveRandom(
            { type: 'Binary', op: '*', left: { type: 'Number', value: 1e308 }, right: { type: 'Number', value: 10 } },
            ctx
        ),
        RandomCallError
    )
    const binary = (op, left, right) => resolveRandom({
        type: 'Binary', op, left: { type: 'Number', value: left }, right: { type: 'Number', value: right }
    }, ctx)
    assert.equal(binary('%', 7, 3).value, 1)
    assert.equal(binary('%', -5, 3).value, -2)
    assert.throws(() => binary('%', 7, 0), RandomCallError)
    assert.throws(() => binary('^', 7, 3), RandomCallError)

    const vecKw = {
        type: 'Call',
        name: 'vec3',
        args: [{ type: 'Random', fn: 'rand', args: [] }],
        kwargs: { y: { type: 'Random', fn: 'rand', args: [] } }
    }
    assert.equal(containsRandom(vecKw), true)
    const resolvedVec = resolveRandom(vecKw, ctx)
    assert.equal(resolvedVec.args[0].type, 'Number')
    assert.equal(resolvedVec.kwargs.y.type, 'Number')
    assert.equal(resolvedVec.kwargs.y.value, randFrom(drawU32(7, 'test/k:y')))
    assert.equal(containsRandom(resolvedVec), false)

    for (const protoFn of ['toString', 'constructor', 'valueOf', 'unknownFn']) {
        assert.throws(
            () => resolveRandom({ type: 'Random', fn: protoFn, args: [] }, ctx),
            RandomCallError
        )
    }

    const protoNode = { type: 'toString' }
    assert.equal(containsRandom(protoNode), false)
    assert.equal(resolveRandom(protoNode, ctx), protoNode)
})

test('argValueKey, containsRandom, and resolveRandom handle cycles, BigInt values, and null contexts cleanly', () => {
    // 1. argValueKey handles cyclic objects, arrays, Maps, Sets, and BigInt values deterministically
    const cycA = { a: 1 }
    cycA.self = cycA
    const cycB = { a: 1 }
    cycB.self = cycB
    const cycDiff = { a: 2 }
    cycDiff.self = cycDiff
    assert.equal(typeof argValueKey(cycA), 'string')
    assert.equal(argValueKey(cycA), argValueKey(cycB))
    assert.notEqual(argValueKey(cycA), argValueKey(cycDiff))

    const cycArr = []
    cycArr.push(cycArr)
    assert.equal(typeof argValueKey(cycArr), 'string')

    const cycMap = new Map()
    cycMap.set('self', cycMap)
    assert.equal(typeof argValueKey(cycMap), 'string')

    const cycSet = new Set()
    cycSet.add(cycSet)
    assert.equal(typeof argValueKey(cycSet), 'string')

    // Non-cyclic shared DAG references still compare identically to unshared values
    const shared = { k: 1, z: 2 }
    assert.equal(argValueKey({ x: shared, y: shared }), argValueKey({ y: { z: 2, k: 1 }, x: { k: 1, z: 2 } }))

    // BigInt values encode cleanly and distinctly from numbers and strings
    assert.equal(typeof argValueKey(1n), 'string')
    assert.notEqual(argValueKey(1n), argValueKey(1))
    assert.notEqual(argValueKey(1n), argValueKey('1'))
    assert.equal(argValueKey({ b: 2n, a: 1n }), argValueKey({ a: 1n, b: 2n }))

    // 2. containsRandom terminates cleanly on cyclic ASTs
    const cycBin = { type: 'Binary', op: '+', right: { type: 'Number', value: 1 } }
    cycBin.left = cycBin
    assert.equal(containsRandom(cycBin), false)

    const cycWithRand = { type: 'Binary', op: '+', right: { type: 'Random', fn: 'rand', args: [] } }
    cycWithRand.left = cycWithRand
    assert.equal(containsRandom(cycWithRand), true)

    const cycArrNode = { type: 'ArrayLiteral', elements: [] }
    cycArrNode.elements.push(cycArrNode)
    assert.equal(containsRandom(cycArrNode), false)

    const cycOsc = { type: 'Oscillator' }
    cycOsc.min = cycOsc
    assert.equal(containsRandom(cycOsc), false)

    // 3. resolveRandom rejects cyclic ASTs with RandomCallError (not RangeError) while keeping non-cyclic DAGs working
    const ctx = { seed: 7, key: 'cyc' }
    assert.throws(() => resolveRandom(cycBin, ctx), err => err instanceof RandomCallError && !(err instanceof RangeError))
    assert.throws(() => resolveRandom(cycArrNode, ctx), err => err instanceof RandomCallError && !(err instanceof RangeError))
    assert.throws(() => resolveRandom(cycOsc, ctx), err => err instanceof RandomCallError && !(err instanceof RangeError))

    const sharedLit = { type: 'Number', value: 2 }
    const dagSum = { type: 'Binary', op: '+', left: sharedLit, right: sharedLit }
    assert.equal(resolveRandom(dagSum, ctx).value, 4)

    // 4. resolveRandom handles null/undefined ctx cleanly without null-dereference TypeError on ctx.isShadowed
    assert.throws(() => resolveRandom({ type: 'Random', fn: 'rand', args: [] }, null), RandomCallError)
    assert.throws(() => resolveRandom({ type: 'Random', fn: 'rand', args: [] }, undefined), RandomCallError)
    const pinnedWithNullCtx = resolveRandom(
        { type: 'Random', fn: 'rand', args: [], kwargs: { seed: { type: 'Number', value: 1 } } },
        null
    )
    assert.equal(pinnedWithNullCtx.type, 'Number')
    assert.equal(pinnedWithNullCtx.value, randFrom(drawU32(1, PIN_KEY)))
})

test('argValueKey bounds recursive toJSON chains and decodeJsonStringLiteralContent rejects non-strings (GAP-342)', async () => {
    const { decodeJsonStringLiteralContent } = await import('../src/lang/stringLiterals.js')

    const directToJson = function toJSON() { return { toJSON: directToJson } }
    assert.equal(typeof argValueKey({ toJSON: directToJson }), 'string')

    const nestedToJson = function toJSON() { return [{ toJSON: nestedToJson }] }
    assert.equal(typeof argValueKey({ toJSON: nestedToJson }), 'string')

    // Valid shallow toJSON still serializes normally
    assert.equal(argValueKey(new Date(0)), JSON.stringify('1970-01-01T00:00:00.000Z'))

    for (const nonString of [null, undefined, 123, Symbol('x'), Object.create(null), {}, []]) {
        assert.throws(() => decodeJsonStringLiteralContent(nonString), TypeError)
    }
    assert.equal(decodeJsonStringLiteralContent('hello\\nworld'), 'hello\nworld')

    // GAP-361: fallback decoder expands \uXXXX (including surrogate pairs) and \/ consistently with JSON.parse
    assert.equal(decodeJsonStringLiteralContent('say "hi" \\u0041 \\/ ok'), 'say "hi" A / ok')
    assert.equal(decodeJsonStringLiteralContent('caf\\u00e9 "bar" \\uD83D\\uDE00'), 'café "bar" 😀')
    assert.equal(decodeJsonStringLiteralContent('keep \\u123Z and \\u12 verbatim "x"'), 'keep \\u123Z and \\u12 verbatim "x"')
})

test('containsRandom, resolveRandom, and sourceCallsRandom handle Symbol and null-prototype invalid arguments safely (GAP-345)', () => {
    const toxicObj = Object.create(null)
    Object.defineProperty(toxicObj, Symbol.toStringTag, {
        get() { throw new Error('tag boom') }
    })
    const ctx = { seed: 7, key: 'safe' }

    // 1. containsRandom and resolveRandom ignore non-string node.type without Object.hasOwn TypeError
    for (const badType of [Object.create(null), Symbol('t'), toxicObj]) {
        const node = { type: badType }
        assert.equal(containsRandom(node), false)
        assert.equal(resolveRandom(node, ctx), node)
    }

    // 2. sourceCallsRandom returns false for non-string inputs without coercion TypeError
    for (const badSrc of [null, undefined, 123, Symbol('s'), Object.create(null), toxicObj]) {
        assert.equal(sourceCallsRandom(badSrc), false)
    }
    assert.equal(sourceCallsRandom('rand(0, 1)'), true)
    assert.equal(sourceCallsRandom('solid()'), false)

    // 3. resolveRandom throws RandomCallError (never coercion TypeError) for Symbol, null-prototype, or toxic fn and Binary op
    for (const badIdent of [Symbol('x'), Object.create(null), toxicObj]) {
        assert.throws(
            () => resolveRandom({ type: 'Random', fn: badIdent, args: [] }, ctx),
            (err) => err instanceof RandomCallError && /unknown random function/.test(err.message)
        )
        assert.throws(
            () => resolveRandom({ type: 'Random', fn: badIdent, args: [] }, { ...ctx, isShadowed: () => true }),
            (err) => err instanceof RandomCallError && /is a variable here/.test(err.message)
        )
        assert.throws(
            () => resolveRandom(
                { type: 'Binary', op: badIdent, left: { type: 'Number', value: 1 }, right: { type: 'Number', value: 2 } },
                ctx
            ),
            (err) => err instanceof RandomCallError && /unsupported operator/.test(err.message)
        )
        assert.throws(
            () => resolveRandom(
                { type: 'Binary', op: badIdent, left: { type: 'Ident', name: 'x' }, right: { type: 'Number', value: 2 } },
                ctx
            ),
            (err) => err instanceof RandomCallError && /requires a numeric argument/.test(err.message)
        )
    }
})

test('multi-element starter let chains compile without S006 after CanvasRenderer starter registration', async () => {
    renderer.registerStarterOpForEffect({ namespace: 'synth', name: 'Noise', instance: noise })
    const manifestRenderer = new CanvasRenderer()
    const origFetch = globalThis.fetch
    globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({
            'synth/noise': { starter: true },
            'synth/sacredGeometry': { starter: true }
        })
    })
    try {
        await manifestRenderer.loadManifest()
    } finally {
        globalThis.fetch = origFetch
    }

    const cases = [
        'search synth, filter, mixer\nseed 7\nlet a = noise().tint()\nnoise().blendMode(blendTex: a).write(o0)\nrender(o0)',
        'search synth, filter, mixer\nseed 7\nlet y = noise()\nlet z = y().tint()\nnoise().blendMode(blendTex: z).write(o0)\nrender(o0)',
        'search synth, filter, mixer\nseed 7\nlet a = sacredGeometry().tint()\nnoise().blendMode(blendTex: a).write(o0)\nrender(o0)',
        'search synth, filter, mixer\nseed 7\npart p {\n    let a = noise().tint()\n    noise().blendMode(blendTex: a).write(o0)\n}\nuse(p)\nrender(o0)',
        'search synth, filter, mixer\nseed 7\nif (true) {\n    let a = noise().tint()\n    noise().blendMode(blendTex: a).write(o0)\n}\nrender(o0)'
    ]
    for (const src of cases) {
        const c = compile(src)
        assert.deepEqual(c.diagnostics, [], src)
    }

    const chainNoWrite = compile('search synth, filter\nnoise().tint()\nrender(o0)')
    assert.deepEqual(codes(chainNoWrite), ['S006', 'S001'])

    const singleNoWrite = compile('search synth\nnoise()\nrender(o0)')
    assert.deepEqual(codes(singleNoWrite), ['S006', 'S001'])

    const manifestStarterNoWrite = compile('search synth, filter\nsacredGeometry().tint()\nrender(o0)')
    assert.deepEqual(codes(manifestStarterNoWrite), ['S006', 'S001'])
})

test('choices() supports enum-backed params, ignores same-named lets, and works in let bindings (GAP-439)', () => {
    const enumBacked = compile('search synth, filter\nseed 3\nnoise().palette(index: pick(choices(palette, index))).write(o0)')
    assert.deepEqual(errors(enumBacked), [])
    assert.equal(typeof plain(args(enumBacked, 0, 1).index), 'number')

    const qualifiedShadow = compile('search synth, filter\nseed 3\nlet filter = 5\nlet palette = 7\nnoise().palette(index: pick(choices(filter.palette, index))).write(o0)')
    assert.deepEqual(errors(qualifiedShadow), [])
    assert.equal(plain(args(qualifiedShadow, 0, 1).index), plain(args(enumBacked, 0, 1).index))

    const letBefore = compile('search synth\nseed 3\nlet geometry = 5\nsacredGeometry(geometry: pick(choices(sacredGeometry, geometry))).write(o0)')
    assert.deepEqual(errors(letBefore), [])
    assert.equal(typeof plain(args(letBefore, 0, 0).geometry), 'number')

    const letAfter = compile('search synth\nseed 3\nsacredGeometry(geometry: pick(choices(sacredGeometry, geometry))).write(o0)\nlet geometry = 5')
    assert.deepEqual(errors(letAfter), [])
    assert.equal(typeof plain(args(letAfter, 0, 0).geometry), 'number')

    const letBinding = compile('search synth\nseed 3\nlet m = pick(choices(sacredGeometry, geometry))\nsacredGeometry(geometry: m).write(o0)')
    assert.deepEqual(errors(letBinding), [])
    assert.equal(typeof plain(args(letBinding, 0, 0).geometry), 'number')

    // Re-aliasing a choice let and shadowing the drawn choice name (including self-named let) keep the choice literal
    const aliased = compile('search synth\nseed 3\nlet m = pick(choices(sacredGeometry, geometry))\nlet m2 = m\nsacredGeometry(geometry: m2).write(o0)')
    assert.deepEqual(errors(aliased), [])
    assert.equal(plain(args(aliased, 0, 0).geometry), plain(args(letBinding, 0, 0).geometry))

    const shadowedChoice = compile('search synth\nseed 3\nlet metatron = 99\nlet m = pick(choices(sacredGeometry, geometry))\nsacredGeometry(geometry: m).write(o0)')
    assert.deepEqual(errors(shadowedChoice), [])
    assert.equal(plain(args(shadowedChoice, 0, 0).geometry), plain(args(letBinding, 0, 0).geometry))

    const selfNamedChoice = compile('search synth\nseed 3\nlet metatron = pick(choices(sacredGeometry, geometry))\nsacredGeometry(geometry: metatron).write(o0)')
    assert.deepEqual(errors(selfNamedChoice), [])
    assert.equal(typeof plain(args(selfNamedChoice, 0, 0).geometry), 'number')

    // Shadowing `choices` itself still blocks calling choices()
    const shadowedChoicesFn = compile('search synth\nseed 3\nlet choices = 5\nsacredGeometry(geometry: pick(choices(sacredGeometry, geometry))).write(o0)')
    assert.deepEqual(codes(shadowedChoicesFn), ['S012'])
})

test('resolveRandom guards null seed kwargs, non-array args/elements, non-function hooks, bad choicesFor returns, and frozen AST nodes', () => {
    const ctx = { seed: 7, key: 'guards' }

    assert.throws(
        () => resolveRandom({ type: 'Random', fn: 'rand', args: [], kwargs: { seed: null } }, ctx),
        (err) => err instanceof RandomCallError && err.code === 'S012'
    )
    assert.throws(
        () => resolveRandom({ type: 'Random', fn: 'rand', args: [], kwargs: { seed: 42 } }, ctx),
        (err) => err instanceof RandomCallError && err.code === 'S012'
    )

    const nonArrayRand = resolveRandom({ type: 'Random', fn: 'rand', args: 'bad' }, ctx)
    assert.equal(nonArrayRand.type, 'Number')
    const nonArrayArr = resolveRandom({ type: 'ArrayLiteral', elements: 'bad' }, ctx)
    assert.deepEqual(nonArrayArr.elements, [])
    const nonArrayVec = resolveRandom({ type: 'Call', name: 'vec2', args: 'bad', kwargs: 123 }, ctx)
    assert.deepEqual(nonArrayVec.args, [])

    const withBadIsShadowed = resolveRandom({ type: 'Random', fn: 'rand', args: [] }, { ...ctx, isShadowed: true })
    assert.equal(withBadIsShadowed.type, 'Number')

    const choicesNode = { type: 'Random', fn: 'choices', args: [{ type: 'Ident', name: 'noise' }, { type: 'Ident', name: 'type' }] }
    assert.throws(
        () => resolveRandom(choicesNode, { ...ctx, choicesFor: true }),
        (err) => err instanceof RandomCallError && /not available/.test(err.message)
    )
    assert.throws(
        () => resolveRandom({ type: 'Random', fn: 'pick', args: [choicesNode] }, { ...ctx, choicesFor: () => null }),
        (err) => err instanceof RandomCallError && /list of choices/.test(err.message)
    )

    const frozenNode = Object.freeze({ type: 'Random', fn: 'rand', args: [] })
    const resolvedFrozen = resolveRandom(frozenNode, ctx)
    assert.equal(resolvedFrozen.type, 'Number')
    assert.equal(resolvedFrozen.value, randFrom(drawU32(7, 'guards')))
})

test('GAP-637: argValueKey handles throwing toJSON, getters, array accessors, and Proxy ownKeys deterministically', () => {
    const throwingToJson = { toJSON() { throw new Error('boom') } }
    assert.equal(typeof argValueKey(throwingToJson), 'string')

    const throwingGetter = { ok: 1 }
    Object.defineProperty(throwingGetter, 'bad', { enumerable: true, get() { throw new Error('boom') } })
    const key = argValueKey(throwingGetter)
    assert.equal(typeof key, 'string')
    assert.ok(key.includes('"ok":1'))

    const throwingArr = [1]
    Object.defineProperty(throwingArr, 1, { enumerable: true, get() { throw new Error('boom') } })
    assert.equal(typeof argValueKey(throwingArr), 'string')

    const throwingProxy = new Proxy({}, { ownKeys() { throw new Error('boom') } })
    assert.equal(typeof argValueKey(throwingProxy), 'string')
})

test('resolveRandom guards null seed kwargs, non-array args/elements, and non-function hooks', () => {
    assert.throws(
        () => resolveRandom({ type: 'Random', fn: 'rand', kwargs: { seed: null } }, { seed: 1, key: 'k' }),
        err => err instanceof RandomCallError && err.code === 'S012'
    )

    const nonArrayArgs = resolveRandom({ type: 'Random', fn: 'rand', args: 123 }, { seed: 1, key: 'k' })
    assert.equal(nonArrayArgs.type, 'Number')
    assert.ok(Number.isFinite(nonArrayArgs.value))

    const nonFnShadowed = resolveRandom({ type: 'Random', fn: 'rand' }, { seed: 1, key: 'k', isShadowed: true })
    assert.equal(nonFnShadowed.type, 'Number')

    const nonArrayElements = resolveRandom({ type: 'ArrayLiteral', elements: 123 }, { seed: 1, key: 'k' })
    assert.deepEqual(nonArrayElements.elements, [])

    const nonArrayVecArgs = resolveRandom({ type: 'Call', name: 'vec2', args: 'bad', kwargs: ['bad'] }, { seed: 1, key: 'k' })
    assert.deepEqual(nonArrayVecArgs.args, [])

    assert.throws(
        () => resolveRandom(
            { type: 'Random', fn: 'pick', args: [{ type: 'Random', fn: 'choices', args: ['a', 'b'] }] },
            { seed: 1, key: 'k', choicesFor: 123 }
        ),
        RandomCallError
    )
    assert.throws(
        () => resolveRandom(
            { type: 'Random', fn: 'pick', args: [{ type: 'Random', fn: 'choices', args: ['a', 'b'] }] },
            { seed: 1, key: 'k', choicesFor: () => null }
        ),
        RandomCallError
    )

    assert.equal(containsRandom({ type: 'Call', name: 'vec2', args: [], kwargs: ['bad'] }), false)
})
