import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene, compileScenes } from '../src/rendering/scene-compiler.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { withOpsMap } from '../src/lang/ops.js'
import { analyzeSceneDependencies, resolveActivePlans } from '../src/lang/validator.js'

const producer = 'scene(mesh("box")).write(o1)'
const filter = 'read(o1).blur().write(o2)'
const consumer = 'scene(mesh("plane").material(surface(o2))).write(o0)'

function program(...lines) {
    const effects = {
        'filter.blur': { name: 'blur', args: [] },
        'filter.mix': { name: 'mix', args: [{ name: 'tex', type: 'surface' }] }
    }
    const result = withOpsMap(effects, () => compile(['search synth, filter', ...lines, 'render(o0)'].join('\n')))
    assert.deepEqual(result.diagnostics.filter(d => d.severity === 'error'), [])
    return result
}

test('every scene → filter → scene permutation has the same current-frame order without changing source identity', () => {
    for (const lines of [
        [producer, filter, consumer], [producer, consumer, filter],
        [filter, producer, consumer], [filter, consumer, producer],
        [consumer, producer, filter], [consumer, filter, producer]
    ]) {
        const compiled = program(...lines)
        const before = unparse(compiled)
        const steps = compiled.plans.map(plan => plan.chain[0])
        const { order, diagnostics } = analyzeSceneDependencies(compiled.plans)
        assert.deepEqual(diagnostics, [])
        assert.deepEqual(order.map(i => lines[i]), [producer, filter, consumer])
        assert.equal(unparse(compiled), before)
        steps.forEach((step, i) => assert.equal(compiled.plans[i].chain[0], step))
    }
})

function withChangedMethod(Type, key, run) {
    const original = Object.getOwnPropertyDescriptor(Type.prototype, key)
    try {
        const fail = () => { throw new Error(`unexpected ${Type.name}.${String(key)}`) }
        Object.defineProperty(Type.prototype, key, original.get
            ? { ...original, get: fail }
            : { ...original, value: fail })
        return run()
    } finally {
        Object.defineProperty(Type.prototype, key, original)
    }
}

for (const [Type, key] of [
    [Set, 'has'], [Set, 'add'], [Set, 'delete'], [Set, 'size'], [Set, 'values'], [Set, Symbol.iterator],
    [Map, 'has'], [Map, 'get'], [Map, 'set'], [Map, 'delete'], [Map, 'size'],
    [Map, 'entries'], [Map, 'keys'], [Map, 'values']
]) {
    test(`multi-scene order survives changes to ${Type.name}.${String(key)}`, () => {
        const { plans } = program(consumer, filter, producer)
        const result = withChangedMethod(Type, key, () => analyzeSceneDependencies(plans))
        assert.deepEqual(result, { order: [2, 1, 0], diagnostics: [] })
    })

    test(`cycle location and marked history survive changes to ${Type.name}.${String(key)}`, () => {
        const loop = 'scene(mesh("box").material(surface(o0))).write(o1)'
        const { plans } = program(consumer, filter, loop)
        const result = withChangedMethod(Type, key, () => analyzeSceneDependencies(plans))
        assert.deepEqual(result.order, [])
        assert.equal(result.diagnostics.length, 1)
        const [error] = result.diagnostics
        assert.equal(error.code, 'S005')
        assert.equal(error.identifier, 'o2')
        assert.deepEqual(error.location, { line: 2, column: 30 })
        const history = plans[2].chain[0]
        const resolved = withChangedMethod(Type, key, () =>
            analyzeSceneDependencies(plans, (step, ref) => step === history && ref.name === 'o0'))
        assert.deepEqual(resolved, { order: [2, 1, 0], diagnostics: [] })
    })
}

test('active scene plans keep branch selection and identity when Set methods change', () => {
    const [draw, blur, display] = program(producer, filter, consumer).plans
    const active = { type: 'Branch', source: { type: 'MaybeStmt' }, cond: true }
    active.then = [{ type: 'VarAssign' }, draw, active, blur]
    const skipped = { ...active, cond: false, then: [display] }
    const dynamic = { ...active, source: { type: 'IfStmt' }, then: [display] }
    const { has, add } = Set.prototype
    let plans
    try {
        Set.prototype.has = Set.prototype.add = () => { throw new Error('unexpected Set method') }
        plans = resolveActivePlans([skipped, active, dynamic, display])
    } finally {
        Object.assign(Set.prototype, { has, add })
    }
    assert.equal(plans.length, 4)
    assert.equal(plans[0], draw)
    assert.equal(plans[1], blur)
    assert.equal(plans[2], dynamic)
    assert.equal(plans[3], display)
})

test('active plans retain source order for ties and respect intermediate writes and named reads', () => {
    const named = 'read(o3).mix(tex: read(o1)).write(o2)'
    const p = program(consumer, named, 'read(o4).write(o5)', 'scene(mesh("box")).write(o1).write(o6)')
    assert.deepEqual(analyzeSceneDependencies(p.plans), { order: [2, 3, 1, 0], diagnostics: [] })
    const versioned = program(consumer, filter, producer, 'read(o4).write(o1)')
    assert.deepEqual(analyzeSceneDependencies(versioned.plans).order, [2, 1, 0, 3])
    const prior = program(producer, filter, 'read(o4).write(o1)', consumer)
    assert.deepEqual(analyzeSceneDependencies(prior.plans).order, [0, 1, 2, 3])
    const latest = program(producer, 'read(o4).write(o1)', filter, consumer, 'read(o5).write(o4)')
    assert.deepEqual(analyzeSceneDependencies(latest.plans).order, [0, 4, 1, 2, 3])
})

test('implicit cycles report a read inside the cycle, never an earlier dependent', () => {
    const a = 'scene(mesh("box").material(surface(o0))).write(o1)'
    const p = program('read(o0).write(o5)', a, filter, consumer)
    const { order, diagnostics } = analyzeSceneDependencies(p.plans)
    assert.deepEqual(order, [])
    assert.equal(diagnostics.length, 1)
    const [error] = diagnostics
    assert.equal(error.code, 'S005')
    assert.equal(error.severity, 'error')
    assert.match(error.message, /cycle/i)
    const { line, column } = error.location
    const source = new Map([[3, a], [4, filter], [5, consumer]]).get(line)
    assert.ok(source)
    assert.ok(source.slice(column - 1).startsWith((line === 4 ? 'read(' : 'surface(') + error.identifier + ')'))
})

test('explicit history cuts only the marked read, leaving the other consumers current', () => {
    const loop = 'scene(mesh("box").material(surface(o0))).write(o1)'
    const p = program(consumer, 'read(o0).write(o3)', filter, loop)
    const history = p.plans[3].chain[0]
    assert.deepEqual(analyzeSceneDependencies(p.plans, (step, ref) => step === history && ref.name === 'o0'),
        { order: [3, 2, 0, 1], diagnostics: [] })
    assert.equal(analyzeSceneDependencies(p.plans).diagnostics.length, 1)
    const self = program(producer, 'scene(environment(o2)).write(o2)')
    const [error] = analyzeSceneDependencies(self.plans).diagnostics
    assert.deepEqual(error.location, { line: 3, column: 7 })
    assert.equal(error.identifier, 'o2')
    assert.deepEqual(analyzeSceneDependencies(self.plans, (_, ref) => ref.name === 'o2').order, [0, 1])
})

test('volume and deformation reads follow their producers, unrelated simulation is left alone', () => {
    const p = program('scene(volume(vol0)).write(o2)', 'read3d(vol1, geo1).write3d(vol0, geo0)',
        'scene(mesh("box").deform(mode: "heightMap", heightMap: o2, strength: 1)).write(o1)',
        'read(o4).write(o5)', 'read(o5).write(o4)')
    assert.deepEqual(analyzeSceneDependencies(p.plans), { order: [1, 0, 2, 3, 4], diagnostics: [] })
})

test('scatter follows its mask producer, skipped reads do not create cycles or activate a second scene', () => {
    const p = program('scene(scatter(layout: "mask", source: o1, count: 3, sprite())).write(o2)',
        'read(o2, _skip: true).mix(tex: read(o3)).write(o1)', 'scene(mesh("box")).write(o3)')
    assert.deepEqual(analyzeSceneDependencies(p.plans), { order: [2, 1, 0], diagnostics: [] })
    p.plans[2].chain[0].args._skip = true
    assert.deepEqual(analyzeSceneDependencies(p.plans), { order: [0, 1, 2], diagnostics: [] })
})

test('cyclic built-in reads retain their source locations in both dimensions', () => {
    for (const [loop, scene, name] of [
        ['read(o2).write(o2)', consumer, 'o2'],
        ['read3d(vol0, geo1).write3d(vol0, geo0)', 'scene(volume(vol0)).write(o2)', 'vol0']
    ]) {
        const p = program(producer, loop, scene)
        const [error] = analyzeSceneDependencies(p.plans).diagnostics
        assert.deepEqual(error.location, { line: 3, column: 1 })
        assert.equal(error.identifier, name)
    }
})

test('ordinary and single-scene programs retain source order, S015 and simulation state', () => {
    const late = program(consumer, filter)
    const state = program('read(o2).write(o3)', consumer, 'read(o3).write(o2)')
    const ordinary = program('read(o0).write(o1)', 'read(o1).write(o0)')
    for (const compiled of [late, state, ordinary]) {
        const before = structuredClone(compiled.diagnostics)
        assert.deepEqual(analyzeSceneDependencies(compiled.plans), {
            order: compiled.plans.map((_, i) => i), diagnostics: []
        })
        assert.deepEqual(compiled.diagnostics, before)
    }
    assert.deepEqual(late.diagnostics.map(d => [d.code, d.identifier]), [['S015', 'o2']])
    assert.deepEqual(state.diagnostics, [])
})

test('previous() survives save and reopen at one read without hiding a current read of the same output', () => {
    const writer = 'scene(mesh("box")).write(o2)'
    for (const priorMaterial of [true, false]) {
        const env = priorMaterial ? 'o2' : 'previous(o2)'
        const tex = priorMaterial ? 'previous(o2)' : 'o2'
        const mixed = `scene(environment(${env}), mesh("plane").material(surface(${tex}))).write(o0)`
        const result = program(mixed, writer)
        const saved = unparse(result)
        assert.ok(saved.includes('previous(o2)'))
        const reopened = compile(saved)
        assert.equal(unparse(reopened), saved)
        for (const compiled of [result, reopened]) {
            const { order, diagnostics } = analyzeSceneDependencies(compiled.plans)
            assert.deepEqual(diagnostics, [])
            assert.deepEqual(order, [1, 0])
            const [, { ir }] = compileScenes(compiled, { order })
            assert.equal(ir.environment.surface, 'o2')
            assert.equal(ir.materials.mat_0.albedoSurface, 'o2')
            assert.equal(ir.materials.mat_0.previousFrame, priorMaterial ? true : undefined)
            assert.equal(ir.environment.previousFrame, priorMaterial ? undefined : true)
        }
    }
})

test('only a marked read breaks its own cycle and preserves history in the ordered graph', () => {
    const prior = 'scene(environment(previous(o2))).write(o2)'
    const marked = program(producer, prior)
    assert.deepEqual(analyzeSceneDependencies(marked.plans), { order: [0, 1], diagnostics: [] })
    assert.equal(compileScenes(marked)[1].ir.environment.previousFrame, true)
    const alsoCurrent = 'scene(environment(previous(o2)), mesh("box").material(surface(o2))).write(o2)'
    const { diagnostics: [cycle] } = analyzeSceneDependencies(program(producer, alsoCurrent).plans)
    assert.equal(cycle.code, 'S005')
    assert.equal(cycle.identifier, 'o2')
    assert.deepEqual(cycle.location, { line: 3, column: alsoCurrent.indexOf('surface(') + 1 })
    for (const read of [prior, consumer.replace('o2', 'previous(o1)')]) {
        const source = ['search synth', producer, read, 'render(o0)'].join('\n')
        const { ir } = compileGraph(source).sceneDraws[1]
        assert.equal((read === prior ? ir.environment : ir.materials.mat_0).previousFrame, true)
        assert.throws(() => compileScenes(program(read)), /previous\(\).*multiple/)
        assert.throws(() => compileScene(program(read)), /previous\(\).*multiple/)
    }
})

test('history requires a writer in the expanded frame, regardless of declaration order', () => {
    const writer = 'scene(mesh("box")).write(o7)'
    const graph = (...lines) => compileGraph(['search synth', ...lines, 'render(o0)'].join('\n'))
    for (const read of ['environment(previous(o7))', 'mesh("plane").material(surface(previous(o7)))']) {
        const draw = `scene(${read}).write(o0)`
        assert.throws(() => graph(producer, draw), /writer for previous\(o7\)/)
        assert.throws(() => graph(producer, `maybe(0) { ${writer} }`, draw), /writer for previous\(o7\)/)
        for (const lines of [[draw, writer], [writer, draw], [producer, draw, 'read(o1).write(o7)'],
            [writer, draw, writer], [`part emit { ${writer} }`, draw, 'use(emit)']]) {
            assert.ok(graph(...lines).passes.some(pass => pass.outputs?.color === 'global_o7'))
        }
    }
})

test('ordered scenes reject incompatible active GI layouts before staging', () => {
    const draw = (gi, shadow, target) => `scene(${gi}light(shadow: ${shadow}), mesh("box")).write(${target})`
    const full = 'gi(mode: "full"), '
    const first = draw(full, false, 'o1')
    const graph = second => compileGraph(['search synth', first, second, 'render(o0)'].join('\n'))
    assert.throws(() => graph(draw('gi(mode: "world"), ', false, 'o0')), /mix gi\(\) modes/)
    assert.throws(() => graph(draw(full, true, 'o0')), /mix gi\(\) shadow layouts/)
    assert.throws(() => graph(draw('gi(mode: "world", intensity: time), ', false, 'o0')), /mix gi\(\) modes/)
    for (const second of [draw(full, false, 'o0'), draw('', true, 'o0'),
        draw('gi(mode: "world", intensity: 0), ', true, 'o0')]) {
        assert.equal(graph(second).sceneDraws.length, 2)
    }
})

test('material history belongs to a single read and needs another active scene', () => {
    const pair = 'scene(mesh("box").material(surface(previous(o7))), mesh("plane").material(surface(o7))).write(o0)'
    const result = program(pair, 'scene(mesh("box")).write(o7)')
    const reopened = compile(unparse(result))
    const { order } = analyzeSceneDependencies(reopened.plans)
    assert.deepEqual(order, [1, 0])
    const [, { ir }] = compileScenes(reopened, { order })
    const materials = ir.nodes.map(node => ir.materials[node.material])
    assert.deepEqual(materials.map(m => [m.albedoSurface, m.previousFrame]), [['o7', true], ['o7', undefined]])
    reopened.plans[1].chain[0].args._skip = true
    assert.throws(() => compileScenes(reopened), /previous\(\).*multiple/)
})

test('scene geometry references cannot be inherited or coerced into resource names', () => {
    for (const [source, reference] of [
        ['volume(vol0)', node => node.args[0]],
        ['mesh(mesh0)', node => node.args[0]],
        ['mesh("plane").deform(mode: "heightMap", heightMap: o2, strength: 1)', node => node.chain[1].kwargs.heightMap],
        ['scatter(layout: "mask", source: o2, count: 3, sprite())', node => node.kwargs.source],
        ['scatter(layout: "volume", source: vol0, count: 3, sprite())', node => node.kwargs.source],
        ['scatter(layout: "points", source: xyz0, count: 3, sprite())', node => node.kwargs.source]
    ]) {
        const compiled = program(`scene(${source}).write(o0)`)
        const node = compiled.plans[0].chain[0].args._ast.args[0]
        const ref = reference(node)
        const expected = compileScene(compiled)
        const name = ref.name
        for (const invalid of [[name], Symbol(name)]) {
            ref.name = invalid
            assert.throws(() => compileScene(compiled), err => err instanceof SyntaxError && /line 2 col/.test(err.message))
        }
        delete ref.name
        Object.setPrototypeOf(ref, { name })
        assert.throws(() => compileScene(compiled), SyntaxError)
        ref.name = name
        assert.deepEqual(compileScene(compiled), expected)
    }
})

test('compiled scene reads require a single owned output slot in the supported range', () => {
    const pair = program(producer, 'scene(environment(previous(o7)), mesh("box").material(surface(o7))).write(o0)')
    const [environment, mesh] = pair.plans[1].chain[0].args._ast.args
    const previous = environment.args[0]
    const surface = mesh.chain[1].args[0]
    const baseline = compileScenes(pair)[1].ir
    for (const call of [previous, surface]) {
        const args = call.args
        const inherited = Object.setPrototypeOf(new Array(1), Object.assign(Object.create(Array.prototype), { 0: args[0] }))
        for (const invalid of [
            [{ type: 'OutputRef', name: 'o8' }],
            [{ type: 'OutputRef', name: ['o7'] }],
            [Object.create(args[0])],
            inherited,
            [args[0], undefined]
        ]) {
            call.args = invalid
            assert.throws(() => compileScenes(pair), error =>
                error instanceof SyntaxError && error.message.includes(`line 3 col ${call.loc.col}`))
        }
        call.args = args
    }
    const material = mesh.chain[1]
    material.args = Object.setPrototypeOf(new Array(1), Object.assign(Object.create(Array.prototype), { 0: surface }))
    assert.throws(() => compileScenes(pair), /material\(\) takes one positional argument/)
    material.args = [surface]
    assert.deepEqual(compileScenes(pair)[1].ir, baseline)
})

test('only an authored boolean can enable a directional shadow map', () => {
    const result = program('scene(light(type: "directional"), mesh("box")).write(o0)')
    const light = result.plans[0].chain[0].args._ast.args[0]
    Object.setPrototypeOf(light.kwargs, { shadow: { type: 'Boolean', value: true } })
    assert.equal(compileScene(result).lights[0].shadow, undefined)
    light.kwargs.shadow = { type: 'Boolean', value: 'false' }
    assert.throws(() => compileScene(result), /shadow must be true or false/)
    light.kwargs.shadow.value = true
    assert.equal(compileScene(result).lights[0].shadow, true)
})

test('previous() requires one output reference at the marked site', () => {
    for (const args of ['', 's0', 'vol0', 'previous(o2)', 'o2, o3', 'o2, tint: 0']) {
        for (const read of ['environment', 'surface']) {
            const wrapped = `previous(${args})`
            const line = read === 'environment' ? `scene(environment(${wrapped})).write(o0)` : consumer.replace('o2', wrapped)
            const compiled = program(producer, line)
            assert.throws(() => compileScenes(compiled), error =>
                error instanceof SyntaxError && error.message.includes('previous()') &&
                error.message.includes('at line 3 col ' + (line.indexOf('previous(') + 1)))
        }
    }
})

test('reordered multi-scene forward reads do not emit false S015 diagnostics', () => {
    const s015 = (...lines) => program(...lines).diagnostics.filter(d => d.code === 'S015').map(d => d.identifier)

    // Every permutation of scene -> filter -> scene runs producer before consumer.
    for (const lines of [
        [producer, filter, consumer], [producer, consumer, filter],
        [filter, producer, consumer], [filter, consumer, producer],
        [consumer, producer, filter], [consumer, filter, producer]
    ]) {
        assert.deepEqual(s015(...lines), [])
    }

    // Forward reads via environment(), deform(heightMap:), scatter(source:),
    // inline .write(), mixer input, let-bound surface ref, use(part), and maybe(1).
    assert.deepEqual(s015(
        'scene(environment(o2), mesh("sphere")).write(o0)',
        'scene(mesh("box")).write(o2)'
    ), [])
    assert.deepEqual(s015(
        'scene(mesh("plane").deform(mode: "heightMap", heightMap: o2, strength: 0.5)).write(o0)',
        'scene(mesh("sphere")).write(o2)'
    ), [])
    assert.deepEqual(s015(
        'scene(scatter(layout: "mask", source: o2, count: 3, sprite())).write(o0)',
        'scene(mesh("sphere")).write(o2)'
    ), [])
    assert.deepEqual(s015(
        'scene(mesh("box").material(surface(o2))).write(o1)',
        'scene(mesh("sphere")).write(o2).blur().write(o0)'
    ), [])
    assert.deepEqual(s015(
        'scene(mesh("box").material(surface(o3))).write(o0)',
        'read(o4).mix(tex: read(o2)).write(o3)',
        'scene(mesh("sphere")).write(o2)'
    ), [])
    assert.deepEqual(s015(
        'let tex = o2',
        'scene(mesh("box").material(surface(tex))).write(o0)',
        'scene(mesh("sphere")).write(o2)'
    ), [])
    assert.deepEqual(s015(
        'part bg {',
        '  scene(mesh("sphere")).write(o2)',
        '}',
        'scene(mesh("box").material(surface(o2))).write(o0)',
        'use(bg)'
    ), [])
    assert.deepEqual(s015(
        'scene(mesh("box").material(surface(o2))).write(o0)',
        'maybe(1) {',
        '  scene(mesh("sphere")).write(o2)',
        '}'
    ), [])

    // Multi-scene dependency cycles fail with S005 and must not also claim S015.
    assert.deepEqual(s015(
        'scene(mesh("box").material(surface(o0))).write(o0)',
        'scene(mesh("sphere")).write(o1)'
    ), [])
    assert.deepEqual(s015(
        'scene(mesh("box").material(surface(o2))).write(o0)',
        'scene(mesh("sphere").material(surface(o0))).write(o2)'
    ), [])

    // Single-scene programs (including dead maybe(0) second scenes) and legacy
    // shaders 1 programs still emit S015 in authored order.
    assert.deepEqual(s015(
        'scene(mesh("box").material(surface(o2))).write(o0)',
        'maybe(0) {',
        '  scene(mesh("sphere")).write(o1)',
        '}',
        'read(o3).write(o2)'
    ), ['o2'])
    assert.deepEqual(s015(
        'shaders 1',
        'scene(mesh("box").material(surface(o2))).write(o0)',
        'scene(mesh("sphere")).write(o2)'
    ), ['o2'])

    // Single-scene scatter() reading an xyz simulation-state surface must not
    // emit false S015 when an earlier chain reads xyz0 before writing it.
    assert.deepEqual(s015(
        'read(xyz0).write(o3)',
        'scene(scatter(layout: "stream", source: xyz0, sprite())).write(o0)',
        'read(o3).write(xyz0)'
    ), [])
})

test('unparse preserves Use nodes inside scene() and replicate() without throwing', () => {
    const cases = [
        'search synth\npart p {\n  mesh("sphere")\n}\nscene(use(p)).write(o0)\nrender(o0)',
        'search synth\npart p {\n  mesh("sphere")\n}\nscene(replicate(copies: 2, use(p))).write(o0)\nrender(o0)',
        'search synth\npart p {\n  mesh("sphere")\n}\nscene(group(use(p, scale: 2))).write(o0)\nrender(o0)',
        'search synth\npart a {\n  mesh("sphere")\n}\npart b {\n  mesh("box")\n}\nscene(use(choose(a, b), scale: 2)).write(o0)\nrender(o0)',
        'search synth\npart p {\n  mesh("sphere")\n}\nscene(use(p).material(solid(color: [1, 0, 0]))).write(o0)\nrender(o0)',
        'search synth\npart p {\n  mesh("sphere")\n}\nscene(\n  use(\n    // kept comment\n    p,\n    // kwarg comment\n    scale: 2\n    // end use comment\n  )\n).write(o0)\nrender(o0)'
    ]
    for (const src of cases) {
        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics.filter(d => d.severity === 'error'), [])
        const emitted = unparse(compiled)
        assert.match(emitted, /\buse\(/)
        const reparsed = compile(emitted)
        assert.deepEqual(reparsed.diagnostics.filter(d => d.severity === 'error'), [])
        assert.equal(unparse(reparsed), emitted)
        if (src.includes('// kept comment')) {
            assert.match(emitted, /\/\/ kept comment/)
            assert.match(emitted, /\/\/ kwarg comment/)
            assert.match(emitted, /\/\/ end use comment/)
        }
    }
})

test('unparse preserves MaybeTail, Subchain, Read, Read3D, Func, and from() inside scene()', () => {
    const cases = [
        {
            src: 'search synth\nscene(\n  mesh("box")\n    // before maybe\n    .maybe(0.5) {\n      // inside maybe\n      .material(solid())\n      // end maybe\n    }\n).write(o0)\nrender(o0)',
            expect: [/maybe\(0\.5\)/, /\/\/ before maybe/, /\/\/ inside maybe/, /\/\/ end maybe/]
        },
        {
            src: 'search synth\nscene(mesh("box").maybe(sin(// phase\n time /* seconds */)) {\n  .material(solid())\n}).write(o0)\nrender(o0)',
            expect: [/\.maybe\(sin\(\s*\/\/ phase\s+time\s*\/\* seconds \*\/\s*\)\)/]
        },
        {
            src: 'search synth\nscene(mesh("box").subchain(name: "s", id: "sub1") {\n  // inside subchain\n  .material(solid())\n}).write(o0)\nrender(o0)',
            expect: [/subchain\(name: "s", id: "sub1"\)/, /\/\/ inside subchain/]
        },
        {
            src: 'search synth\nscene(\n  read(\n    // read arg\n    o1\n    // read end\n  ),\n  read(_id: "r1", surface: o2, _skip: true)\n).write(o0)\nrender(o0)',
            expect: [/read\(/, /\/\/ read arg/, /\/\/ read end/, /_id: "r1"/, /_skip: true/]
        },
        {
            src: 'search synth\nscene(\n  read3d(\n    // vol arg\n    vol0,\n    geo0\n    // read3d end\n  ),\n  read3d(_id: "v1", tex3d: vol1, _skip: true)\n).write(o0)\nrender(o0)',
            expect: [/read3d\(/, /\/\/ vol arg/, /\/\/ read3d end/, /_id: "v1"/, /tex3d: vol1/, /_skip: true/]
        },
        {
            src: 'search synth\nscene(mesh("box", fn: () => 1 + 2)).write(o0)\nrender(o0)',
            expect: [/\(\) => 1 \+ 2/]
        },
        {
            src: 'search synth\nscene(from(synth, mesh("box"))).write(o0)\nrender(o0)',
            expect: [/from\(synth, mesh\("box"\)\)/]
        }
    ]
    for (const { src, expect } of cases) {
        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics.filter(d => d.severity === 'error'), [])
        const emitted = unparse(compiled)
        for (const pattern of expect) assert.match(emitted, pattern)
        const reparsed = compile(emitted)
        assert.deepEqual(reparsed.diagnostics.filter(d => d.severity === 'error'), [])
        assert.equal(unparse(reparsed), emitted)
    }
})

test('unparse preserves quoted string parameters and byte-for-byte idempotence across multi-scene, part/use, and filter collisions', () => {
    const effects = {
        'filter.blur': { name: 'blur', args: [] },
        'filter.scatter': { name: 'scatter', args: [{ name: 'amount', type: 'float', default: 0.5 }] },
        'filter.smooth': { name: 'smooth', args: [{ name: 'amount', type: 'float', default: 0.5 }] },
        'filter.text': {
            name: 'text',
            args: [
                { name: 'text', type: 'string', default: '' },
                { name: 'font', type: 'string', default: 'sans' },
                { name: 'justify', type: 'string', default: 'left' },
                { name: 'style', type: 'string', default: '' }
            ]
        }
    }
    const source = [
        'search synth, filter',
        'part fx {',
        '  .scatter(amount: 0.25)',
        '  .smooth(amount: 0.4)',
        '}',
        'part backdrop {',
        '  scene(',
        '    fog(density: 0.15, color: [0.2, 0.3, 0.4]),',
        '    gi(mode: world, bounces: 1),',
        '    mesh("sphere").material(solid(color: [1, 0.5, 0]).blend(mode: add, opacity: 0.7))',
        '  ).write(o1)',
        '}',
        'scene(',
        '  camera(fov: 55, pos: [0, 1, 4]),',
        '  environment(previous(o1)),',
        '  volume(previous(vol0)),',
        '  iterate(i: 3, mesh("box", pos: [i.index, smooth(sin(time), speed: 2, _id: "sm1"), 0]).deform(mode: "heightMap", heightMap: o2, strength: 0.4)),',
        '  replicate(copies: 2, scale: 2, mesh("sphere")),',
        '  scatter(layout: "mask", source: o2, count: 4, sprite()),',
        '  echo(copies: 2, mesh("sphere"))',
        ').write(o0)',
        'use(backdrop)',
        'read(o1).use(fx).text(text: "#ff0000", font: "Inter", justify: "center", style: "Bold").write(o2)',
        'read(o2).text(text: "#00ff00", font: "Sans", justify: "right", style: "Italic").write(o3)',
        'read3d(vol1, geo1).write3d(vol0, geo0)',
        'render(o0)'
    ].join('\n')

    const compiled = withOpsMap(effects, () => compile(source))
    assert.deepEqual(compiled.diagnostics.filter(d => d.severity === 'error'), [])
    const emitted = unparse(compiled)
    assert.match(emitted, /text: "#ff0000"/)
    assert.match(emitted, /font: "Inter"/)
    assert.match(emitted, /justify: "center"/)
    assert.match(emitted, /style: "Bold"/)
    assert.match(emitted, /text: "#00ff00"/)
    assert.match(emitted, /font: "Sans"/)
    assert.match(emitted, /justify: "right"/)
    assert.match(emitted, /style: "Italic"/)
    const reparsed = withOpsMap(effects, () => compile(emitted))
    assert.deepEqual(reparsed.diagnostics.filter(d => d.severity === 'error'), [])
    assert.equal(unparse(reparsed), emitted)

    // Host override editing a string parameter on a source-preserved chain must
    // also keep single-word string values quoted when only ops schema is present.
    let stepIndex = 0
    let textOverrideIndex = -1
    const walkSteps = plans => {
        for (const plan of plans) {
            if (plan.type === 'Branch') { walkSteps(plan.then || []); continue }
            for (const step of plan.chain || []) {
                if (step.op === 'filter.text' && textOverrideIndex < 0) textOverrideIndex = stepIndex
                stepIndex++
            }
        }
    }
    walkSteps(compiled.plans)
    assert.ok(textOverrideIndex >= 0)
    const edited = withOpsMap(effects, () => unparse(compiled, { [textOverrideIndex]: { font: 'Mono', text: 'hello' } }))
    assert.match(edited, /font: "Mono"/)
    assert.match(edited, /text: "hello"/)
    const recompiledEdited = withOpsMap(effects, () => compile(edited))
    assert.deepEqual(recompiledEdited.diagnostics.filter(d => d.severity === 'error'), [])
})

test('untaken maybe(0) branches do not leak scene/camera declarations while live duplicates keep exact diagnostic locations', () => {
    const errors = src => compile(src).diagnostics.filter(d => d.severity === 'error')

    // Dead maybe(0) scene/camera branches must not emit false S001 errors.
    for (const src of [
        'search synth\nmaybe(0) {\n  scene(camera(fov: 40), mesh("box")).write(o1)\n}\nscene(camera(fov: 60), mesh("sphere")).write(o0)\nrender(o0)',
        'search synth\ncamera(pos: [0, 0, 5])\nmaybe(0) {\n  scene(mesh("box")).write(o1)\n}\nread(o2).write(o0)\nrender(o0)',
        'search synth\npart cam {\n  scene(camera(fov: 30), mesh("box")).write(o1)\n}\nmaybe(0) {\n  use(cam)\n}\nscene(camera(fov: 60), mesh("sphere")).write(o0)\nrender(o0)',
        'search synth\nmaybe(1) {\n  maybe(0) {\n    scene(camera(fov: 30), mesh("box")).write(o1)\n  }\n}\nscene(camera(fov: 60), mesh("sphere")).write(o0)\nrender(o0)'
    ]) {
        assert.deepEqual(errors(src), [])
    }

    // Taken maybe(1) camera + live camera still diagnoses S001 at exact location.
    const dupMaybe = errors([
        'search synth',
        'maybe(1) {',
        '  scene(camera(fov: 40), mesh("box")).write(o1)',
        '}',
        'scene(camera(fov: 60), mesh("sphere")).write(o0)',
        'render(o0)'
    ].join('\n'))
    assert.equal(dupMaybe.length, 1)
    assert.equal(dupMaybe[0].code, 'S001')
    assert.deepEqual(dupMaybe[0].location, { line: 5, column: 7 })
    assert.match(dupMaybe[0].message, /line 3, column 9/)

    // Two distinct parts declaring cameras diagnose S001 at the second part's camera.
    const dupParts = errors([
        'search synth',
        'part a {',
        '  scene(camera(fov: 40), mesh("box")).write(o1)',
        '}',
        'part b {',
        '  scene(camera(fov: 60), mesh("sphere")).write(o0)',
        '}',
        'use(a)',
        'use(b)',
        'render(o0)'
    ].join('\n'))
    assert.equal(dupParts.length, 1)
    assert.equal(dupParts[0].code, 'S001')
    assert.deepEqual(dupParts[0].location, { line: 6, column: 9 })
    assert.match(dupParts[0].message, /line 3, column 9/)

    // Multi-scene cycle across part-expanded scenes reports S005 at exact read site.
    const partCycle = compile([
        'search synth',
        'part p1 {',
        '  scene(mesh("box").material(surface(o2))).write(o0)',
        '}',
        'part p2 {',
        '  scene(mesh("sphere").material(surface(o0))).write(o2)',
        '}',
        'use(p1)',
        'use(p2)',
        'render(o0)'
    ].join('\n'))
    const { diagnostics: [cycle] } = analyzeSceneDependencies(resolveActivePlans(partCycle.plans))
    assert.equal(cycle.code, 'S005')
    assert.equal(cycle.identifier, 'o2')
    assert.deepEqual(cycle.location, { line: 3, column: 30 })
})
