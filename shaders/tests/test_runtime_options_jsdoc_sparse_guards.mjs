import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { refuseScreenOutput } from '../src/runtime/color-output.js'
import { MidiState } from '../src/runtime/external-input.js'
import { SimulationClock } from '../src/runtime/simulation-clock.js'
import { FrameExportQueue } from '../src/runtime/frame-export.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { SinkManager } from '../src/runtime/sink.js'
import { GaussianRenderer } from '../src/rendering/gaussian-renderer.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('color-output.js keeps refuseScreenOutput JSDoc attached directly above export', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'shaders/src/runtime/color-output.js'), 'utf8')
    assert.match(
        source,
        /\* @param \{string\} passId\n \*\/\nexport function refuseScreenOutput\(/
    )
    assert.throws(() => refuseScreenOutput('display-p3', 'p0'), /Pass p0 writes to screen/)
})

test('external-input.js keeps MidiChannelState JSDoc attached and rejects array options/port records', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'shaders/src/runtime/external-input.js'), 'utf8')
    assert.match(
        source,
        /\* Tracks note number, velocity, gate state, and timing for trigger modes\.\n \*\/\nexport class MidiChannelState \{/
    )

    const arrayOpts = Object.assign([], { portRegistry: false })
    const state = new MidiState(arrayOpts)
    assert.ok(state._ports instanceof Map, 'array options must not disable portRegistry')

    const arrayPort = Object.assign([], { id: 'p1', name: 'Keyboard' })
    assert.equal(state.registerPort(arrayPort), null, 'array port record must be rejected')
    assert.ok(state.registerPort({ id: 'p1', name: 'Keyboard' }) instanceof MidiState)
})

test('SimulationClock.advance ignores array options records', () => {
    const clock = new SimulationClock(1)
    clock.advance(0)
    clock.markEdit()
    const arrayOpts = Object.assign([], { stopped: false })
    const res = clock.advance(0, arrayOpts)
    assert.equal(res.edit, true, 'array options must not override default stopped=true')
})

test('ready exports follow capture order across slot reuse without waiting on a slow frame', () => {
    const ready = new Set()
    const frames = []
    const queue = new FrameExportQueue({
        createSlot() { return {} },
        begin(slot, id) { slot.id = id },
        poll(slot) { return ready.has(slot.id) },
        read(slot) { return slot.id },
        destroySlot() {}
    })
    queue.configure({ width: 4, height: 4 })
    const capture = id => assert.ok(queue.enqueue(id, 0, frame => {
        frames.push(frame)
        if (frame === 'b') capture('e')
    }))
    capture('a')
    capture('b')
    capture('c')
    ready.add('a')
    queue.poll()
    capture('d')
    for (const frame of ['b', 'c', 'd', 'e']) ready.add(frame)
    queue.poll()
    assert.deepEqual(frames, ['a', 'b', 'c', 'd'])
    queue.poll()
    assert.deepEqual(frames, ['a', 'b', 'c', 'd', 'e'])
    capture('slow')
    capture('fast')
    ready.add('fast')
    queue.poll()
    assert.equal(frames.at(-1), 'fast')
    ready.add('slow')
    queue.poll()
    assert.deepEqual(frames.slice(-2), ['fast', 'slow'])
    assert.deepEqual(queue.stats, { accepted: 7, completed: 7, dropped: 0, failed: 0 })
    queue.close()
})

test('FrameExportQueue ignores array options in constructor and close()', () => {
    let destroyed = 0
    const adapter = {
        createSlot(i) { return { i } },
        begin() {},
        poll() { return false },
        read() { return null },
        destroySlot() { destroyed++ },
    }

    const arrayOpts = Object.assign([], { slots: 5 })
    const queue = new FrameExportQueue(adapter, arrayOpts)
    assert.equal(queue._slots.length, 3, 'array options must not override default slots=3')

    queue.configure({})
    queue.close(Object.assign([], { backendLost: true }))
    assert.equal(destroyed, 3, 'array close options must not skip destroySlot via backendLost')
})

test('sink removal between and during submissions preserves the other deliveries in order', () => {
    const events = []
    const manager = new SinkManager({ onError: error => events.push(error) })
    const sink = (id, onSubmit) => ({
        configure() {},
        submit(frame) {
            events.push([id, frame])
            onSubmit?.()
        },
        close(options) { events.push([id, 'close', options]) }
    })
    const a = sink('a')
    const b = sink('b')
    const d = sink('d')
    const c = sink('c', () => { manager.remove(a); manager.remove(d) })
    for (const output of [a, b, c, d]) manager.add(output)
    manager.remove(b)
    manager.submit('first', 0)
    manager.submit('second', 1)
    assert.deepEqual(events, [
        ['b', 'close', undefined], ['a', 'first'], ['c', 'first'],
        ['a', 'close', undefined], ['d', 'close', undefined], ['c', 'second']
    ])
    assert.deepEqual(manager.stats.get(c), { accepted: 0, dropped: 0, failed: 0 })
    manager.close()
})

test('pipeline disposal closes every sink once when one unregisters another during shutdown', () => {
    for (const byHandle of [false, true]) {
        const pipeline = new Pipeline({ programs: {}, passes: [], textures: new Map() }, null)
        const closed = []
        const first = new Error('first failure')
        const sink = (id, finish) => ({
            configure() {},
            submit() { return true },
            close(options) {
                closed.push([id, options])
                finish?.()
            }
        })
        const b = sink('b', () => { throw first })
        pipeline.addSink(sink('a', () => byHandle ? unregister() : pipeline.sinkManager.remove(b)))
        const unregister = pipeline.addSink(b)
        pipeline.addSink(sink('c', () => { throw new Error('later failure') }))
        assert.throws(() => pipeline.dispose({ backendLost: true }), error => error === first)
        unregister()
        pipeline.sinkManager.close()
        assert.deepEqual(closed.map(([id]) => id), ['a', 'b', 'c'])
        assert.deepEqual(closed[0][1], { backendLost: true })
        for (const [, options] of closed) assert.equal(options, closed[0][1])
    }
})

test('SinkManager ignores array options in constructor', () => {
    let reported = 0
    const arrayOpts = Object.assign([], { onError() { reported++ } })
    const manager = new SinkManager(arrayOpts)
    manager.add({
        configure() {},
        submit() { throw new Error('boom') },
        close() {},
    })
    manager.submit('tex0', 0)
    assert.equal(reported, 0, 'array options must not install onError callback')
})

test('GaussianRenderer rejects sparse resource arrays and sparse view/projection matrices under prototype pollution', () => {
    const budget = { transaction() { throw new Error('unexpected') } }
    const makeResource = (id) => ({
        id,
        kind: 'gaussians',
        disposed: false,
        budget,
        width: 1,
        height: 1,
        attributes: { scale: {}, rotation: {} },
        _views: new Set(),
    })
    const res0 = makeResource('r0')
    const res1 = makeResource('r1')
    const backend = {
        textures: new Map([
            ['scene_gbuf_depth', { width: 4, height: 4 }],
            ['scene_lit_color', { width: 4, height: 4 }],
        ]),
        capabilities: { maxTextureSize: 1024 },
        getName() { return 'webgl2' },
        destroyTexture() {},
    }

    withArrayPrototypePollution('1', res1, () => {
        const sparseResources = [res0]
        sparseResources.length = 2
        assert.throws(
            () => new GaussianRenderer(backend, sparseResources),
            /Gaussian|PointResource|renderable/i
        )
    })

    const renderer = new GaussianRenderer(backend, res0)
    withArrayPrototypePollution('1', 0, () => {
        const sparseMat = [1, , 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        const camera = {
            near: 0.1,
            far: 10,
            getViewMatrix() { return sparseMat },
            getProjectionMatrix() { return identity },
        }
        assert.throws(
            () => renderer.renderScene(camera, 4, 4),
            (err) => err instanceof TypeError && /16-element finite view and projection matrices/.test(err.message)
        )
    })
})
