import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { before, test } from 'node:test'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { firstDifference } from '../../scripts/audit-portable-migration.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
const baseline = read('shaders/tests/fixtures/portable/catalog-baseline.json')
const cases = read('shaders/tests/fixtures/portable/render-cases.json').cases
const programs = {
    duplicateSynthFirst: 'search synth3d, classicNoisedeck, render\nnoise3d(seed: 1).render3d().write(o1)\nrender(o1)',
    duplicateClassicFirst: 'search classicNoisedeck, synth3d\nnoise3d(seed: 2).write(o1)\nrender(o1)',
    repeatedFeedback: 'search synth, filter\nnoise(seed: 1).temporalAberration(_id: "first", redDelay: 1).temporalAberration(_id: "second", redDelay: 3).write(o0)\nrender(o0)',
}

// Preserve object key order, undefined, collections and callback identity.
// JSON.stringify alone silently drops several parts of an execution graph.
function snapshot(value) {
    if (value === undefined) return { type: 'undefined' }
    if (typeof value === 'function') return { type: 'function', source: value.toString() }
    if (typeof value === 'number' && !Number.isFinite(value)) return { type: 'number', value: String(value) }
    if (value instanceof Map) return { type: 'Map', entries: [...value].map(snapshot) }
    if (value instanceof Set) return { type: 'Set', entries: [...value].map(snapshot) }
    if (ArrayBuffer.isView(value)) return { type: value.constructor.name, values: Array.from(value) }
    if (Array.isArray(value)) return value.map(snapshot)
    if (value && typeof value === 'object') return { entries: Object.entries(value).map(([key, item]) => [key, snapshot(item)]) }
    return value
}

async function inspect(mode) {
    const engine = await import('../src/index.js')
    const { readDefinitionJson } = await import('../../scripts/lib/portable-catalog.mjs')
    const { CATALOG_CONTEXT } = await import('../src/portable/instantiate.js')
    const { stdEnums } = await import('../src/lang/std_enums.js')
    const renderer = new engine.CanvasRenderer({ basePath: pathToFileURL(path.join(root, 'shaders')).href })
    renderer._manifest = read('shaders/effects/manifest.json')
    // Node cannot fetch file URLs. Keep the production module/shader loader,
    // supplying its actual repository bytes at the IO boundary in this worker.
    globalThis.fetch = async url => {
        const file = fileURLToPath(url)
        assert.ok(file.startsWith(root), 'shader requests stay inside the catalog checkout')
        return new Response(await fs.promises.readFile(file))
    }
    const initialState = {}
    for (const id of baseline.effectIds) {
        const [namespace, name] = id.split('/')
        let instance
        if (mode === 'native') {
            const loaded = readDefinitionJson(path.join(root, 'shaders/effects', id), { catalog: true })
            assert.deepEqual(loaded.diagnostics, [], id)
            instance = engine.instantiatePortableEffect(loaded, { registrationContext: CATALOG_CONTEXT })
        } else {
            const module = await import(pathToFileURL(path.join(root, 'shaders/effects', id, 'definition.js')).href)
            instance = typeof module.default === 'function' ? new module.default() : module.default
        }
        const effect = { namespace, name, instance }
        if (mode === 'modules') await renderer.loadEffectShaders(effect)
        await engine.mergeIntoEnums(renderer.registerEffectWithRuntime(effect))
        renderer.registerStarterOpForEffect(effect)
        initialState[id] = snapshot({ state: instance.state, uniforms: instance.uniforms })
        assert.equal(engine.getEffect(`${namespace}.${name}`), instance, id)
    }
    await engine.mergeIntoEnums(stdEnums)
    const observations = {}
    for (const [id, source] of [...baseline.effectIds.map(id => [id, cases[id].dsl]), ...Object.entries(programs)]) {
        const compiled = engine.compile(source)
        assert.deepEqual(compiled.diagnostics.filter(item => item.severity === 'error'), [], `${id}: saved program`)
        const emitted = engine.unparse(compiled, {}, { getEffectDef: engine.getEffect })
        const reparsed = engine.compile(emitted)
        assert.deepEqual(reparsed.diagnostics.filter(item => item.severity === 'error'), [], `${id}: unparsed program`)
        const graph = engine.compileGraph(source, { width: cases[id]?.resolution[0] ?? 64, height: cases[id]?.resolution[1] ?? 64 })
        delete graph.compiledAt // The only wall-clock field, not an execution contract.
        // Program lookups and GLSL/WGSL descriptors have no execution order;
        // source fetches complete independently. Keep every key/source byte,
        // and preserve ordering everywhere else, especially execution passes.
        graph.programs = Object.fromEntries(Object.entries(graph.programs).sort(([a], [b]) => a.localeCompare(b))
            .map(([name, program]) => [name, Object.fromEntries(Object.entries(program).sort(([a], [b]) => a.localeCompare(b)))]))
        if (id.startsWith('duplicate')) {
            const identities = [...new Set(graph.passes.map(pass => pass.effectKey).filter(Boolean))]
            const expected = id === 'duplicateSynthFirst' ? 'synth3d.noise3d' : 'classicNoisedeck.noise3d'
            const other = id === 'duplicateSynthFirst' ? 'classicNoisedeck.noise3d' : 'synth3d.noise3d'
            assert.ok(identities.includes(expected), `${id}: search order must select ${expected}`)
            assert.ok(!identities.includes(other), `${id}: the other namespace must remain distinct`)
            assert.equal(graph.renderSurface, 'o1')
        } else if (id === 'repeatedFeedback') {
            const first = graph.elementKeys.first
            const second = graph.elementKeys.second
            assert.ok(first && second, 'both named feedback instances have state keys')
            assert.notDeepEqual(first, second, 'repeated instances must not share state keys')
        } else {
            assert.ok(graph.passes.some(pass => pass.effectKey === id.replace('/', '.')), `${id}: its own passes execute`)
        }
        observations[id] = snapshot({ compiled, emitted, reparsed, graph })
    }
    return { ids: baseline.effectIds, initialState, observations }
}

async function isolated(mode, signal) {
    signal.throwIfAborted()
    const worker = new Worker(new URL(import.meta.url), { workerData: { mode } })
    let result
    const failure = []
    worker.on('message', message => { result = message })
    worker.on('error', error => failure.push(error))
    const abort = () => { void worker.terminate() }
    signal.addEventListener('abort', abort, { once: true })
    let code
    try { code = await new Promise(resolve => worker.once('exit', resolve)) }
    finally { signal.removeEventListener('abort', abort) }
    signal.throwIfAborted()
    assert.equal(code, 0, `${mode}: ${failure.map(error => error.stack).join('\n')}`)
    assert.ok(result, `${mode}: no catalog result`)
    return result
}

if (!isMainThread) {
    parentPort.postMessage(await inspect(workerData.mode))
} else {
    let native, modules
    before(async t => {
        // Separate, sequential module registries: no alias, enum or starter leaks.
        modules = await isolated('modules', t.signal)
        native = await isolated('native', t.signal)
    }, { timeout: 120000 })

    test('every catalog ID preserves its initial state, saved DSL, unparse result and complete allocated graph', () => {
        assert.deepEqual(modules.ids, baseline.effectIds)
        assert.deepEqual(native.ids, baseline.effectIds)
        assert.deepEqual(Object.keys(native.observations), [...baseline.effectIds, ...Object.keys(programs)])
        assert.equal(firstDifference(native.initialState, modules.initialState), null, 'initial state or uniforms changed')
        for (const id of baseline.effectIds) {
            assert.equal(firstDifference(native.observations[id], modules.observations[id]), null, `${id}: language or graph contract changed`)
        }
    })

    for (const name of Object.keys(programs)) test(`${name}: native and generated loading preserve resolution and state allocation`, () => {
        assert.equal(firstDifference(native.observations[name], modules.observations[name]), null, name)
    })

    test('contract comparison exposes a changed pass allocation and a missing catalog identity', () => {
        const altered = structuredClone(native)
        delete altered.observations[baseline.effectIds[0]]
        assert.notEqual(firstDifference(altered.observations, modules.observations), null)
        const graph = { allocations: new Map([['history', 'tex1']]), outputs: { color: 'o0' } }
        const changed = { allocations: new Map([['history', 'tex2']]), outputs: { color: 'o0' } }
        assert.notEqual(firstDifference(snapshot(graph), snapshot(changed)), null)
    })
}
