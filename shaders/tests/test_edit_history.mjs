import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer, EditHistory } from '../src/index.js'

const initial = 'search synth\n// keep this comment\nnoise().write(o0)\nrender(o0)\n'
const changed = initial.replace('noise()', 'noise(scale: 3)')
const extended = changed.replace('.write', '.invert().write')

function session(dsl = initial, limits) {
    const calls = []
    const rejected = new Map()
    const renderer = {
        currentDsl: dsl,
        pipeline: { dsl },
        async compile(source) {
            calls.push(source)
            await Promise.resolve()
            if (rejected.has(source)) throw rejected.get(source)
            if (source === 'cancelled') return null
            this.currentDsl = source
            this.pipeline = { dsl: source }
            return this.pipeline
        }
    }
    return { renderer, calls, rejected, history: new EditHistory(renderer, limits) }
}

test('history ignores buffer views passed as entry limits', () => {
    const options = new Uint8Array(1)
    Object.defineProperty(options, 'maxEntries', { get() { throw new Error('view limit') } })
    const { history } = session(initial, options)
    assert.deepEqual(history.entries, [])
})

test('all edit routes retain the exact authored string, including whitespace and comments', async () => {
    for (const route of ['controls', 'dsl', 'nodes', 'host', 'mcp']) {
        const { renderer, history, calls } = session()
        await history.commit(changed, route)
        assert.deepEqual(history.entries, [{ revision: 1, route, before: initial, after: changed }])
        assert.equal(renderer.currentDsl, changed)
        assert.deepEqual(calls, [changed])
        assert.equal(history.cursor, 1)
        const snapshot = history.entries
        assert.throws(() => { snapshot[0].after = 'tampered' }, TypeError)
        await history.commit(extended, route)
        assert.equal(snapshot.length, 1)
        assert.deepEqual(history.entries[1], { revision: 2, route, before: changed, after: extended })
    }
})

test('invalid routes, rejected programs and cancelled compilation leave the accepted session intact', async () => {
    const { renderer, history, calls, rejected } = session()
    const pipeline = renderer.pipeline
    await assert.rejects(history.commit(changed, 'other'), /route/i)
    assert.deepEqual(calls, [])
    for (const source of ['syntax error', 'unknownEffect()']) {
        const error = new Error(source)
        rejected.set(source, error)
        await assert.rejects(history.commit(source, 'dsl'), e => e === error)
    }
    assert.equal(await history.commit('cancelled', 'host'), null)
    assert.equal(renderer.pipeline, pipeline)
    assert.equal(renderer.currentDsl, initial)
    assert.deepEqual(history.entries, [])
    assert.equal(history.cursor, 0)
    await history.commit(changed, 'host')
    assert.equal(history.entries[0].revision, 1)
})

test('undo and redo stay on the accepted program when compile rejects either direction', async () => {
    const { renderer, history, rejected, calls } = session()
    assert.equal(await history.undo(), null)
    await history.commit(changed, 'nodes')
    const entries = history.entries
    for (const [action, target, source, cursor] of [['undo', initial, changed, 1], ['redo', changed, initial, 0]]) {
        const diagnostic = new Error('effect no longer available')
        rejected.set(target, diagnostic)
        const pipeline = renderer.pipeline
        await assert.rejects(history[action](), error => error === diagnostic)
        assert.equal(renderer.pipeline, pipeline)
        assert.equal(renderer.currentDsl, source)
        assert.equal(history.cursor, cursor)
        assert.deepEqual(history.entries, entries)
        rejected.clear()
        await history[action]()
        assert.equal(renderer.currentDsl, target)
        assert.equal(history.cursor, 1 - cursor)
    }
    assert.equal(await history.redo(), null)
    assert.deepEqual(calls, [changed, initial, initial, changed, changed])
})

test('a recompile, identical edit or failed edit preserves redo, an accepted branch replaces it', async () => {
    const { renderer, history, rejected } = session()
    await history.commit(changed, 'controls')
    await history.commit(extended, 'dsl')
    await history.undo()
    const entries = history.entries
    await renderer.compile(changed)
    await history.commit(changed, 'mcp')
    rejected.set('bad', new Error('invalid'))
    await assert.rejects(history.commit('bad', 'dsl'), /invalid/)
    assert.deepEqual(history.entries, entries)
    assert.equal(history.cursor, 1)
    await history.commit(initial, 'host')
    assert.deepEqual(history.entries, [entries[0], { revision: 3, route: 'host', before: changed, after: initial }])
    assert.equal(await history.redo(), null)
})

test('gesture compiles updates in order and only records its accepted endpoints', async () => {
    const { renderer, history, calls, rejected } = session()
    await history.beginGesture('controls')
    await Promise.all([history.updateGesture(changed), history.updateGesture(extended)])
    assert.equal(renderer.currentDsl, extended)
    assert.deepEqual(history.entries, [])
    rejected.set('bad', new Error('invalid'))
    await assert.rejects(history.updateGesture('bad'), /invalid/)
    await assert.rejects(history.undo(), /gesture/i)
    await assert.rejects(history.commit(changed, 'host'), /gesture/i)
    await history.endGesture()
    assert.deepEqual(history.entries, [{ revision: 1, route: 'controls', before: initial, after: extended }])
    assert.deepEqual(calls, [changed, extended, 'bad'])
    await history.beginGesture('nodes')
    await history.updateGesture(changed)
    await history.updateGesture(extended)
    await history.endGesture()
    assert.equal(history.entries.length, 1)
    await history.undo()
    assert.equal(renderer.currentDsl, initial)
    await assert.rejects(history.updateGesture(changed), /gesture/i)
    await assert.rejects(history.endGesture(), /gesture/i)
})

test('replay preserves each revision and route, including gaps, and uses ordinary compile', async () => {
    const { history } = session()
    await history.commit(changed, 'controls')
    await history.commit(initial, 'nodes')
    await history.undo()
    await history.commit(extended, 'dsl')
    const replay = session()
    const entries = JSON.parse(JSON.stringify(history.entries))
    await replay.history.replay(entries)
    entries[1].after = 'tampered'
    assert.deepEqual(replay.calls, [changed, extended])
    assert.deepEqual(replay.history.entries, history.entries)
    assert.equal(replay.history.cursor, 2)
    assert.equal(replay.renderer.currentDsl, extended)
    await replay.history.commit(initial, 'host')
    assert.equal(replay.history.entries.at(-1).revision, 4)
})

test('exhausted revision numbers cannot change the renderer or enter a gesture', async () => {
    const { history, renderer, calls } = session('a')
    const last = { revision: Number.MAX_SAFE_INTEGER, route: 'host', before: 'a', after: 'b' }
    await history.replay([last])
    assert.equal(await history.commit('b', 'host'), null)
    await assert.rejects(history.commit('c', 'host'), RangeError)
    await assert.rejects(history.beginGesture('host'), RangeError)
    assert.deepEqual(calls, ['b'])
    assert.equal(renderer.currentDsl, 'b')
    assert.equal(history.cursor, 1)
    assert.deepEqual(history.entries, [last])
    await history.undo()
    assert.equal(renderer.currentDsl, 'a')
    await history.redo()
    assert.equal(renderer.currentDsl, 'b')
})

test('replay checks the initial program and chain, and stops on a compile diagnostic', async () => {
    const { history, rejected, renderer, calls } = session()
    const a = { revision: 4, route: 'mcp', before: initial, after: changed }
    const b = { revision: 5, route: 'nodes', before: changed, after: extended }
    for (const records of [[b], [a, a], [a, { ...b, revision: 4 }], [a, { ...b, route: 'other' }]]) {
        await assert.rejects(history.replay(records))
    }
    assert.deepEqual(calls, [])
    rejected.set(extended, new Error('compile failed'))
    await assert.rejects(history.replay([a, b]), /compile failed/)
    assert.equal(renderer.currentDsl, changed)
    assert.deepEqual(history.entries, [a])
    assert.equal(history.cursor, 1)
})

test('entry limit drops oldest transactions and preserves the retained replay base', async () => {
    const { renderer, history } = session('a', { maxEntries: 2 })
    for (const text of ['b', 'c', 'd']) await history.commit(text, 'dsl')
    assert.deepEqual(history.entries.map(e => e.revision), [2, 3])
    assert.equal(history.cursor, 2)
    const replay = session('b')
    await replay.history.replay(history.entries)
    assert.deepEqual(replay.history.entries, history.entries)
    await history.undo()
    await history.undo()
    assert.equal(await history.undo(), null)
    assert.equal(renderer.currentDsl, 'b')
})

test('byte limit measures both full UTF-8 strings and discards oversized entries', async () => {
    const entry = { revision: 2, route: 'dsl', before: '雪', after: '🎨' }
    const bytes = new TextEncoder().encode(JSON.stringify(entry)).length
    const { history, renderer } = session('x', { maxBytes: bytes })
    await history.commit('雪', 'dsl')
    await history.commit('🎨', 'dsl')
    assert.deepEqual(history.entries, [entry])
    const tooSmall = session('雪', { maxBytes: bytes - 1 })
    assert.equal(await tooSmall.history.commit('🎨', 'dsl'), null)
    assert.equal(tooSmall.renderer.currentDsl, '🎨')
    assert.equal(await tooSmall.history.undo(), null)
    assert.deepEqual(tooSmall.history.entries, [])
    await history.commit(initial, 'dsl')
    assert.equal(renderer.currentDsl, initial)
    assert.deepEqual(history.entries, [])
    assert.equal(history.cursor, 0)
    assert.equal(await history.undo(), null)
})

test('an oversized gesture applies without returning a discarded history entry', async () => {
    const { history, renderer } = session('a', { maxBytes: 1 })
    await history.beginGesture('controls')
    await history.updateGesture('b')
    assert.equal(await history.endGesture(), null)
    assert.equal(renderer.currentDsl, 'b')
    assert.equal(history.cursor, 0)
})

test('a gesture replacing redo frees its bytes before enforcing the history limit', async () => {
    const first = { revision: 1, route: 'dsl', before: 'a', after: 'b' }
    const last = { revision: 3, route: 'controls', before: 'b', after: 'd' }
    const bytes = [first, last].reduce((sum, entry) => sum + new TextEncoder().encode(JSON.stringify(entry)).length, 0)
    const { history, renderer } = session('a', { maxBytes: bytes })
    await history.commit('b', 'dsl')
    await history.commit('c', 'controls')
    await history.undo()
    await history.beginGesture('controls')
    await history.updateGesture('intermediate')
    await history.updateGesture('d')
    await history.endGesture()
    assert.deepEqual(history.entries, [first, last])
    assert.equal(await history.redo(), null)
    await history.undo()
    await history.undo()
    assert.equal(renderer.currentDsl, 'a')
})

test('queued edits take their before text from the last successful compile', async () => {
    const { history, renderer, rejected } = session()
    rejected.set('bad', new Error('invalid'))
    await Promise.all([
        history.commit(changed, 'controls'),
        assert.rejects(history.commit('bad', 'dsl'), /invalid/),
        history.commit(extended, 'nodes'),
        history.undo()
    ])
    assert.equal(renderer.currentDsl, changed)
    assert.equal(history.cursor, 1)
    assert.deepEqual(history.entries, [
        { revision: 1, route: 'controls', before: initial, after: changed },
        { revision: 2, route: 'nodes', before: changed, after: extended }
    ])
})

test('opening different text outside history keeps stale undo from overwriting it', async () => {
    const { history, renderer, calls } = session()
    await history.commit(changed, 'controls')
    await renderer.compile(extended)
    assert.equal(await history.undo(), null)
    assert.deepEqual(calls, [changed, extended])
    assert.equal(history.cursor, 1)
    await history.commit(initial, 'host')
    assert.deepEqual(history.entries, [{ revision: 2, route: 'host', before: extended, after: initial }])
})

test('late gesture updates leave a program opened outside history in place', async () => {
    const { history, renderer, calls } = session()
    await history.beginGesture('controls')
    await history.updateGesture(changed)
    await renderer.compile(extended)
    const late = history.updateGesture(initial)
    const later = history.updateGesture(changed)
    const ended = history.endGesture()
    await Promise.all([late, later])
    assert.equal(await ended, null)
    assert.deepEqual(calls, [changed, extended])
    assert.equal(renderer.currentDsl, extended)
    assert.deepEqual(history.entries, [])
    await history.commit(initial, 'host')
    assert.equal((await history.undo()).before, extended)
    assert.equal(renderer.currentDsl, extended)
})

test('a gesture follows the accepted program when a queued open succeeds or fails', async () => {
    for (const fails of [false, true]) {
        const renderer = Object.create(CanvasRenderer.prototype)
        renderer.currentDsl = initial
        const history = new EditHistory(renderer)
        const started = Promise.withResolvers()
        const update = Promise.withResolvers()
        const open = Promise.withResolvers()
        // Keep the renderer's compile queue and failure recovery. Only substitute the build.
        renderer._compileSource = async source => {
            if (source === changed) {
                started.resolve()
                await update.promise
            }
            if (source === extended) await open.promise
            return { source }
        }
        await history.beginGesture('controls')
        const drag = history.updateGesture(changed)
        await started.promise
        const opening = renderer.compile(extended)
        update.resolve()
        await drag
        assert.equal(renderer.currentDsl, extended)
        const late = history.updateGesture(initial)
        await Promise.resolve()
        if (fails) {
            open.reject(new Error('could not open'))
            await assert.rejects(opening, /could not open/)
        } else {
            open.resolve()
            await opening
        }
        await late
        assert.equal(renderer.currentDsl, fails ? changed : extended)
        const entry = await history.endGesture()
        if (fails) {
            assert.deepEqual(entry, { revision: 1, route: 'controls', before: initial, after: changed })
            await history.undo()
            assert.equal(renderer.currentDsl, initial)
        } else {
            assert.equal(entry, null)
            assert.deepEqual(history.entries, [])
            assert.equal((await history.commit(initial, 'host')).before, extended)
        }
    }
})

test('a cancelled gesture update or replay stops at the last accepted text', async () => {
    const { history, renderer } = session()
    await history.beginGesture('controls')
    await history.updateGesture(changed)
    await history.updateGesture('cancelled')
    await history.endGesture()
    assert.equal(renderer.currentDsl, changed)
    assert.deepEqual(history.entries, [{ revision: 1, route: 'controls', before: initial, after: changed }])
    const replay = session()
    assert.equal(await replay.history.replay([
        ...history.entries,
        { revision: 2, route: 'dsl', before: changed, after: 'cancelled' },
        { revision: 3, route: 'host', before: 'cancelled', after: extended }
    ]), null)
    assert.deepEqual(replay.calls, [changed, 'cancelled'])
    assert.deepEqual(replay.history.entries, history.entries)
    assert.equal(replay.renderer.currentDsl, changed)
    await assert.rejects(replay.history.replay([]), /fresh/)
})

test('constructor and replay guard null/non-object renderer, options, and entries', async () => {
    assert.throws(() => new EditHistory(null), TypeError)
    assert.throws(() => new EditHistory('not-a-renderer'), TypeError)

    const { renderer } = session()
    const historyWithNullOpts = new EditHistory(renderer, null)
    assert.equal(historyWithNullOpts.cursor, 0)
    await historyWithNullOpts.commit(changed, 'dsl')
    assert.equal(historyWithNullOpts.cursor, 1)

    const fresh = session()
    await assert.rejects(fresh.history.replay(null), TypeError)
    await assert.rejects(fresh.history.replay('not-an-array'), TypeError)
    await assert.rejects(fresh.history.replay([null]), /Invalid edit history chain/)
    await assert.rejects(fresh.history.replay([42]), /Invalid edit history chain/)
    assert.deepEqual(fresh.calls, [])
    assert.equal(fresh.history.cursor, 0)
})

test('EditHistory guards null renderer, null options, and malformed replay entries', async () => {
    assert.throws(() => new EditHistory(null), /Expected a renderer object/)
    assert.throws(() => new EditHistory('bad'), /Expected a renderer object/)

    const renderer = { currentDsl: initial, compile: async () => ({}) }
    const history = new EditHistory(renderer, null)
    assert.equal(history.cursor, 0)

    await assert.rejects(() => history.replay(null), TypeError)
    await assert.rejects(() => history.replay('not-an-array'), TypeError)
    await assert.rejects(() => history.replay([null]), /Invalid edit history chain/)
})
