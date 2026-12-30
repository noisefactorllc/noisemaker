import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { Backend } from '../src/runtime/backend.js'
import { FrameExportQueue } from '../src/runtime/frame-export.js'

class FakeAdapter {
    constructor() {
        this.slots = []
        this.beginErrorForTexture = null
        this.pollErrorForIndex = null
        this.pollResultIndex = null
        this.pollResult = undefined
        this.readErrorForIndex = null
        this.destroyErrorForIndex = null
        this.createErrorForIndex = null
        this.createError = null
        this.beginCalls = 0
    }

    createSlot(index, descriptor) {
        if (index === this.createErrorForIndex) {
            throw this.createError || new Error(`create ${index} failed`)
        }
        const slot = {
            index,
            descriptor,
            textureId: null,
            timestamp: null,
            ready: false,
            frame: null,
            reads: 0,
            destroys: 0
        }
        this.slots.push(slot)
        return slot
    }

    begin(slot, textureId, timestamp) {
        this.beginCalls++
        slot.ready = false
        slot.frame = null
        if (textureId === this.beginErrorForTexture) {
            throw new Error('begin failed')
        }
        slot.textureId = textureId
        slot.timestamp = timestamp
    }

    poll(slot) {
        if (slot.index === this.pollErrorForIndex) {
            throw new Error('poll failed')
        }
        if (slot.index === this.pollResultIndex) {
            return this.pollResult
        }
        return slot.ready
    }

    read(slot) {
        if (slot.index === this.readErrorForIndex) {
            throw new Error('read failed')
        }
        slot.reads++
        return slot.frame
    }

    destroySlot(slot) {
        slot.destroys++
        if (slot.index === this.destroyErrorForIndex) {
            throw new Error(`destroy ${slot.index} failed`)
        }
    }

    complete(index, frame) {
        const slot = this.slots[index]
        slot.frame = frame
        slot.ready = true
    }
}

test('FrameExportQueue leaves slots in use by the adapter alone during nested polls', () => {
    for (const phase of ['begin', 'poll', 'read']) {
        const adapter = new FakeAdapter()
        const queue = new FrameExportQueue(adapter)
        const original = adapter[phase].bind(adapter)
        let nested = false
        adapter[phase] = (...args) => {
            const result = original(...args)
            if (phase === 'begin') adapter.complete(0, 'first')
            if (!nested) {
                nested = true
                queue.poll()
            }
            return result
        }
        const frames = []
        queue.configure({})
        assert.equal(queue.enqueue('tex', 1, frame => frames.push(frame)), true)
        assert.deepEqual(frames, [])
        adapter.complete(0, 'first')
        queue.poll()
        assert.deepEqual(frames, ['first'], phase)
        assert.equal(adapter.slots[0].reads, 1, phase)
        assert.equal(queue.stats.failed, 0, phase)
        queue.close()
    }
})

test('FrameExportQueue validates its adapter and bounded slot count', () => {
    const adapter = new FakeAdapter()

    assert.throws(() => new FrameExportQueue({}, {}), TypeError)
    for (const method of ['createSlot', 'begin', 'poll', 'read', 'destroySlot']) {
        const malformed = new FakeAdapter()
        malformed[method] = null
        assert.throws(() => new FrameExportQueue(malformed), TypeError)
    }
    assert.throws(() => new FrameExportQueue(adapter, { slots: 1 }), RangeError)
    assert.throws(() => new FrameExportQueue(adapter, { slots: 9 }), RangeError)
    assert.throws(() => new FrameExportQueue(adapter, { slots: 2.5 }), RangeError)
    assert.doesNotThrow(() => new FrameExportQueue(adapter, { slots: 2 }))
})

test('Backend exposes an absent frame export capability by default', () => {
    assert.equal(new Backend().createFrameExportQueue(), null)
})

test('FrameExportQueue configures reusable slots with one descriptor and preserves stats identity', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter, { slots: 2 })
    const stats = queue.stats
    const firstDescriptor = { width: 640, height: 480, format: 'rgba8unorm' }
    const secondDescriptor = { width: 1280, height: 720, format: 'rgba16float' }

    assert.equal(queue.available, false)
    queue.configure(firstDescriptor)
    assert.equal(queue.available, true)
    assert.equal(adapter.slots.length, 2)
    assert.equal(adapter.slots[0].descriptor, firstDescriptor)
    assert.equal(adapter.slots[1].descriptor, firstDescriptor)

    queue.configure(secondDescriptor)

    assert.equal(queue.stats, stats)
    assert.equal(adapter.slots[0].destroys, 1)
    assert.equal(adapter.slots[1].destroys, 1)
    assert.equal(adapter.slots.length, 4)
    assert.equal(adapter.slots[2].descriptor, secondDescriptor)
    assert.equal(adapter.slots[3].descriptor, secondDescriptor)
    assert.equal(queue.available, true)
})

test('FrameExportQueue reconfiguration drops only pending accepted frames before replacing slots', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter, { slots: 2 })
    queue.configure({ width: 4, height: 4 })
    queue.enqueue('completed', 10, () => {})
    queue.enqueue('canceled', 20, () => assert.fail('reconfigured queue delivered a canceled callback'))
    adapter.complete(0, 'frame')
    queue.poll()

    queue.configure({ width: 8, height: 8 })

    assert.deepEqual(queue.stats, { accepted: 2, dropped: 1, completed: 1, failed: 0 })
    assert.equal(queue.stats.accepted,
        queue.stats.completed + queue.stats.failed + queue.stats.dropped)
    assert.equal(queue.available, true)
    assert.equal(queue.enqueue('replacement', 30, () => {}), true)
})

test('FrameExportQueue rolls back a partially created ring and preserves the primary configure error', () => {
    const adapter = new FakeAdapter()
    const cleanupErrors = []
    const queue = new FrameExportQueue(adapter, {
        slots: 3,
        onError(error) { cleanupErrors.push(error) }
    })
    const primaryError = new Error('slot one creation failed')
    adapter.createErrorForIndex = 1
    adapter.createError = primaryError
    adapter.destroyErrorForIndex = 0

    assert.throws(() => queue.configure({ width: 4, height: 4 }), error => error === primaryError)
    assert.equal(adapter.slots.length, 1)
    assert.equal(adapter.slots[0].destroys, 1)
    assert.deepEqual(cleanupErrors.map(error => error.message), ['destroy 0 failed'])
    assert.equal(queue.available, false)
    assert.equal(queue._configured, false)
    for (const record of queue._slots) {
        assert.equal(record.created, false)
        assert.equal(record.adapterSlot, null)
    }

    adapter.createErrorForIndex = null
    adapter.createError = null
    adapter.destroyErrorForIndex = null
    assert.doesNotThrow(() => queue.configure({ width: 8, height: 8 }))
    assert.equal(queue.available, true)
    assert.equal(adapter.slots.length, 4)
    assert.equal(queue._slots.filter(record => record.created).length, 3)
})

test('FrameExportQueue reports only the create failure when cleanup succeeds', () => {
    const adapter = new FakeAdapter()
    const errors = []
    const queue = new FrameExportQueue(adapter, { onError: error => errors.push(error) })
    adapter.createErrorForIndex = 1
    assert.throws(() => queue.configure({ width: 4, height: 4 }), /create 1 failed/)
    assert.equal(adapter.slots[0].destroys, 1)
    assert.deepEqual(errors, [])
})

test('FrameExportQueue drops without a slot and immediately reuses a completed default slot', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter)
    const frames = []

    assert.equal(queue.enqueue('not-configured', 1, () => {}), false)
    queue.configure({ width: 4, height: 4 })
    assert.equal(queue.enqueue('first', 10, (frame, timestamp) => frames.push([frame, timestamp])), true)
    assert.equal(queue.enqueue('second', 20, () => {}), true)
    assert.equal(queue.enqueue('third', 30, () => {}), true)
    assert.equal(queue.available, false)
    assert.equal(queue.enqueue('fourth', 40, () => {}), false)

    adapter.complete(0, 'frame-one')
    queue.poll()

    assert.deepEqual(frames, [['frame-one', 10]])
    assert.equal(queue.available, true)
    assert.equal(queue.enqueue('replacement', 50, () => {}), true)
    assert.deepEqual(queue.stats, { accepted: 4, dropped: 2, completed: 1, failed: 0 })
})

test('FrameExportQueue preserves opaque context until frame completion', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter, { slots: 2 })
    const context = { sequence: 42 }
    let completedContext
    queue.configure({ width: 4, height: 4 })

    assert.equal(queue.enqueue('texture', 10, (_frame, _timestamp, value) => {
        completedContext = value
    }, context), true)
    adapter.complete(0, 'frame')
    queue.poll()

    assert.equal(completedContext, context)
})

test('FrameExportQueue rejects a non-function callback before claiming adapter state', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter, { slots: 2 })
    queue.configure({ width: 4, height: 4 })

    assert.throws(() => queue.enqueue('invalid', 10, null), TypeError)
    assert.equal(adapter.beginCalls, 0)
    assert.equal(adapter.slots[0].textureId, null)
    assert.equal(adapter.slots[1].textureId, null)
    assert.equal(queue.available, true)
    assert.deepEqual(queue.stats, { accepted: 0, dropped: 0, completed: 0, failed: 0 })

    assert.equal(queue.enqueue('valid', 20, () => {}), true)
    assert.equal(adapter.beginCalls, 1)
    assert.equal(adapter.slots[0].textureId, 'valid')
})

test('FrameExportQueue releases a begin failure, reports it in isolation, and remains reusable', () => {
    const adapter = new FakeAdapter()
    const errors = []
    const queue = new FrameExportQueue(adapter, {
        slots: 2,
        onError(error) {
            errors.push(error.message)
            throw new Error('reporter failed')
        }
    })
    queue.configure({ width: 4, height: 4 })
    adapter.beginErrorForTexture = 'bad'

    assert.equal(queue.enqueue('bad', 10, () => {}), false)
    assert.equal(queue.available, true)
    assert.equal(queue.enqueue('good', 20, () => {}), true)
    assert.deepEqual(errors, ['begin failed'])
    assert.deepEqual(queue.stats, { accepted: 1, dropped: 0, completed: 0, failed: 1 })
})

test('FrameExportQueue reuses every slot after repeated begin failures', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter, { slots: 2 })
    queue.configure({ width: 4, height: 4 })
    adapter.beginErrorForTexture = 'bad'
    for (let i = 0; i < 4; i++) assert.equal(queue.enqueue('bad', i, () => {}), false)
    assert.deepEqual(queue.stats, { accepted: 0, dropped: 0, completed: 0, failed: 4 })
    assert.equal(queue.enqueue('first', 4, () => {}), true)
    assert.equal(queue.enqueue('second', 5, () => {}), true)
})

test('FrameExportQueue keeps pending slots, isolates polling failures, and continues later slots', () => {
    const adapter = new FakeAdapter()
    const errors = []
    const frames = []
    const queue = new FrameExportQueue(adapter, {
        slots: 2,
        onError(error) { errors.push(error.message) }
    })
    queue.configure({ width: 4, height: 4 })
    queue.enqueue('first', 10, () => frames.push('first'))
    queue.enqueue('second', 20, (frame, timestamp) => frames.push([frame, timestamp]))

    queue.poll()
    assert.equal(queue.available, false)
    assert.deepEqual(frames, [])

    adapter.pollErrorForIndex = 0
    adapter.complete(1, 'frame-two')
    queue.poll()

    assert.deepEqual(errors, ['poll failed'])
    assert.deepEqual(frames, [['frame-two', 20]])
    assert.equal(queue.available, true)
    assert.deepEqual(queue.stats, { accepted: 2, dropped: 0, completed: 1, failed: 1 })
})

test('FrameExportQueue keeps a callback-enqueued replacement pending after the callback throws', () => {
    const adapter = new FakeAdapter()
    const errors = []
    const frames = []
    const queue = new FrameExportQueue(adapter, {
        slots: 2,
        onError(error) { errors.push(error.message) }
    })
    queue.configure({ width: 4, height: 4 })
    queue.enqueue('first', 10, () => {
        assert.equal(queue.enqueue('replacement', 20, (frame, timestamp) => frames.push([frame, timestamp])), true)
        throw new Error('callback failed')
    })
    adapter.complete(0, 'frame-one')

    queue.poll()
    queue.poll()

    assert.deepEqual(errors, ['callback failed'])
    assert.deepEqual(frames, [])
    assert.deepEqual(queue.stats, { accepted: 2, dropped: 0, completed: 0, failed: 1 })

    adapter.complete(0, 'replacement-frame')
    queue.poll()

    assert.deepEqual(frames, [['replacement-frame', 20]])
    assert.deepEqual(queue.stats, { accepted: 2, dropped: 0, completed: 1, failed: 1 })
    assert.equal(queue.available, true)
})

test('FrameExportQueue contains non-boolean readiness and continues later slots', () => {
    const adapter = new FakeAdapter()
    const errors = []
    const frames = []
    const queue = new FrameExportQueue(adapter, {
        slots: 2,
        onError(error) { errors.push(error.message) }
    })
    queue.configure({ width: 4, height: 4 })
    queue.enqueue('invalid-ready', 10, () => frames.push('invalid'))
    queue.enqueue('valid-ready', 20, (frame, timestamp) => frames.push([frame, timestamp]))
    adapter.pollResultIndex = 0
    adapter.pollResult = 'ready'
    adapter.complete(1, 'frame-two')

    queue.poll()

    assert.deepEqual(errors, ['Frame export adapter poll must return a boolean'])
    assert.deepEqual(frames, [['frame-two', 20]])
    assert.deepEqual(queue.stats, { accepted: 2, dropped: 0, completed: 1, failed: 1 })
    assert.equal(queue.available, true)
})

test('FrameExportQueue stops polling when the error handler replaces the slots', () => {
    const adapter = new FakeAdapter()
    const polls = []
    const frames = []
    adapter.poll = slot => {
        polls.push(slot.textureId)
        return slot.textureId === 'old' ? null : true
    }
    const queue = new FrameExportQueue(adapter, {
        slots: 2,
        onError() {
            queue.configure({ width: 8, height: 8 })
            for (const id of ['left', 'right']) queue.enqueue(id, 1, () => frames.push(id))
        }
    })
    queue.configure({ width: 4, height: 4 })
    queue.enqueue('old', 0, () => frames.push('old'))
    queue.poll()
    assert.deepEqual(polls, ['old'])
    assert.deepEqual(frames, [])
    queue.poll()
    assert.deepEqual(polls, ['old', 'left', 'right'])
    assert.deepEqual(frames, ['left', 'right'])
    assert.deepEqual(queue.stats, { accepted: 3, dropped: 0, completed: 2, failed: 1 })
})

test('FrameExportQueue releases read failures and continues polling later slots', () => {
    const adapter = new FakeAdapter()
    const errors = []
    const frames = []
    const queue = new FrameExportQueue(adapter, {
        slots: 2,
        onError(error) { errors.push(error.message) }
    })
    queue.configure({ width: 4, height: 4 })
    queue.enqueue('first', 10, () => frames.push('first'))
    queue.enqueue('second', 20, frame => frames.push(frame))
    adapter.readErrorForIndex = 0
    adapter.complete(0, 'lost')
    adapter.complete(1, 'kept')

    queue.poll()

    assert.deepEqual(errors, ['read failed'])
    assert.deepEqual(frames, ['kept'])
    assert.equal(queue.available, true)
    assert.deepEqual(queue.stats, { accepted: 2, dropped: 0, completed: 1, failed: 1 })
})

test('FrameExportQueue closes pending slots exactly once, attempts every destroy, and is terminal', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter, { slots: 2 })
    queue.configure({ width: 4, height: 4 })
    queue.enqueue('first', 10, () => assert.fail('closed queue delivered a callback'))
    queue.enqueue('second', 20, () => assert.fail('closed queue delivered a callback'))
    adapter.destroyErrorForIndex = 0

    assert.throws(() => queue.close(), /destroy 0 failed/)
    adapter.complete(0, 'stale')
    adapter.complete(1, 'stale')
    queue.poll()
    queue.close()

    assert.equal(adapter.slots[0].destroys, 1)
    assert.equal(adapter.slots[1].destroys, 1)
    assert.equal(queue.adapter, null)
    assert.equal(queue.available, false)
    assert.deepEqual(queue.stats, { accepted: 2, dropped: 2, completed: 0, failed: 0 })
    assert.equal(queue.stats.accepted,
        queue.stats.completed + queue.stats.failed + queue.stats.dropped)
    assert.equal(queue.enqueue('later', 30, () => {}), false)
    assert.deepEqual(queue.stats, { accepted: 2, dropped: 3, completed: 0, failed: 0 })
})

test('FrameExportQueue backendLost close abandons every slot and adapter reference without GPU destruction', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter, { slots: 2 })
    let callbacks = 0
    queue.configure({ width: 4, height: 4 })
    queue.enqueue('pending', 10, () => { callbacks++ }, { sequence: 1 })

    queue.close({ backendLost: true })
    queue.close()

    assert.equal(adapter.slots.length, 2)
    assert.deepEqual(adapter.slots.map(slot => slot.destroys), [0, 0])
    assert.equal(queue.adapter, null)
    assert.equal(queue.available, false)
    for (const record of queue._slots) {
        assert.equal(record.created, false)
        assert.equal(record.adapterSlot, null)
        assert.equal(record.pending, false)
        assert.equal(record.textureId, null)
        assert.equal(record.onFrame, null)
        assert.equal(record.context, undefined)
    }
    adapter.complete(0, 'late')
    queue.poll()
    assert.equal(callbacks, 0)
    assert.deepEqual(queue.stats, { accepted: 1, dropped: 1, completed: 0, failed: 0 })
    assert.equal(queue.stats.accepted,
        queue.stats.completed + queue.stats.failed + queue.stats.dropped)
})

test('FrameExportQueue destroys just-created slot and stops when createSlot re-entrantly closes queue', () => {
    const events = []
    let queue
    const adapter = {
        createSlot(index) {
            events.push(['create', index])
            const slot = { index }
            if (index === 0) queue.close()
            return slot
        },
        begin() {},
        poll() { return false },
        read() { return null },
        destroySlot(slot) { events.push(['destroy', slot.index]) }
    }
    queue = new FrameExportQueue(adapter, { slots: 2 })

    queue.configure({ width: 4, height: 4 })

    assert.deepEqual(events, [['create', 0], ['destroy', 0]])
    assert.equal(queue.adapter, null)
    assert.equal(queue.available, false)

    const lostEvents = []
    let lostQueue
    const lostAdapter = {
        createSlot(index) {
            lostEvents.push(['create', index])
            if (index === 1) {
                lostQueue.close({ backendLost: true })
            }
            return { index }
        },
        begin() {},
        poll() { return false },
        read() { return null },
        destroySlot(slot) { lostEvents.push(['destroy', slot.index]) }
    }
    lostQueue = new FrameExportQueue(lostAdapter, { slots: 2 })

    lostQueue.configure({ width: 4, height: 4 })

    assert.deepEqual(lostEvents, [['create', 0], ['create', 1]])
    assert.equal(lostQueue.adapter, null)
    assert.equal(lostQueue.available, false)
})

test('FrameExportQueue stops reconfigure when destroySlot re-entrantly closes queue', () => {
    const events = []
    let queue
    const adapter = {
        createSlot(index, descriptor) {
            events.push(['create', index, descriptor.width])
            return { index }
        },
        begin() {},
        poll() { return false },
        read() { return null },
        destroySlot(slot) {
            events.push(['destroy', slot.index])
            queue.close()
        }
    }
    queue = new FrameExportQueue(adapter, { slots: 2 })
    queue.configure({ width: 4, height: 4 })

    queue.configure({ width: 8, height: 8 })

    assert.deepEqual(events, [
        ['create', 0, 4],
        ['create', 1, 4],
        ['destroy', 0],
        ['destroy', 1]
    ])
    assert.equal(queue.adapter, null)
    assert.equal(queue.available, false)
})

test('FrameExportQueue enqueue returns false without inflating accepted or failed after re-entrant close in begin', () => {
    const errors = []
    let queue
    const adapter = {
        createSlot(index) { return { index } },
        begin() { queue.close() },
        poll() { return false },
        read() { return null },
        destroySlot() {}
    }
    queue = new FrameExportQueue(adapter, { slots: 2, onError: err => errors.push(err) })
    queue.configure({ width: 4, height: 4 })

    assert.equal(queue.enqueue('o0', 1, () => {}), false)
    assert.deepEqual(queue.stats, { accepted: 0, dropped: 1, completed: 0, failed: 0 })
    assert.deepEqual(errors, [])

    let throwingQueue
    const throwingErrors = []
    const throwingAdapter = {
        createSlot(index) { return { index } },
        begin() {
            throwingQueue.close()
            throw new Error('begin after close')
        },
        poll() { return false },
        read() { return null },
        destroySlot() {}
    }
    throwingQueue = new FrameExportQueue(throwingAdapter, { slots: 2, onError: err => throwingErrors.push(err) })
    throwingQueue.configure({ width: 4, height: 4 })

    assert.equal(throwingQueue.enqueue('o0', 2, () => {}), false)
    assert.deepEqual(throwingQueue.stats, { accepted: 0, dropped: 1, completed: 0, failed: 0 })
    assert.deepEqual(throwingErrors, [])
})

test('FrameExportQueue poll stops cleanly when adapter.poll, adapter.read, or onFrame re-entrantly closes queue', () => {
    // 1. Re-entrant close in adapter.poll()
    {
        const errors = []
        let reads = 0
        let queue
        const adapter = {
            createSlot(index) { return { index } },
            begin() {},
            poll() { queue.close(); return true },
            read() { reads++; return 'frame' },
            destroySlot() {}
        }
        queue = new FrameExportQueue(adapter, { slots: 2, onError: err => errors.push(err) })
        queue.configure({ width: 4, height: 4 })
        queue.enqueue('o0', 1, () => {})

        queue.poll()

        assert.equal(reads, 0)
        assert.deepEqual(errors, [])
        assert.deepEqual(queue.stats, { accepted: 1, dropped: 1, completed: 0, failed: 0 })
    }

    // 2. Re-entrant close in adapter.read()
    {
        const errors = []
        const delivered = []
        let queue
        const adapter = {
            createSlot(index) { return { index } },
            begin() {},
            poll() { return true },
            read() { queue.close(); return 'frame' },
            destroySlot() {}
        }
        queue = new FrameExportQueue(adapter, { slots: 2, onError: err => errors.push(err) })
        queue.configure({ width: 4, height: 4 })
        queue.enqueue('o0', 1, frame => delivered.push(frame))

        queue.poll()

        assert.deepEqual(delivered, [])
        assert.deepEqual(errors, [])
        assert.deepEqual(queue.stats, { accepted: 1, dropped: 1, completed: 0, failed: 0 })
    }

    // 3. Re-entrant close in onFrame()
    {
        const adapter = new FakeAdapter()
        const queue = new FrameExportQueue(adapter, { slots: 2 })
        const delivered = []
        queue.configure({ width: 4, height: 4 })
        queue.enqueue('first', 1, frame => {
            delivered.push(frame)
            queue.close()
        })
        queue.enqueue('second', 2, frame => delivered.push(frame))
        adapter.complete(0, 'frame-0')
        adapter.complete(1, 'frame-1')

        queue.poll()

        assert.deepEqual(delivered, ['frame-0'])
        assert.deepEqual(queue.stats, { accepted: 2, dropped: 1, completed: 1, failed: 0 })
    }
})

test('FrameExportQueue accepts null options in constructor and close without leaking adapter slots', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter, null)
    queue.configure({ width: 4, height: 4 })
    assert.equal(adapter.slots.length, 3)

    assert.doesNotThrow(() => queue.close(null))
    assert.equal(queue.adapter, null)
    assert.equal(queue.available, false)
    assert.deepEqual(adapter.slots.map(s => s.destroys), [1, 1, 1])
})

test('FrameExportQueue guards re-entrant configure() during createSlot, destroySlot, begin, poll, read, and onFrame', () => {
    const makeTrackedAdapter = (hooks = {}) => {
        let nextId = 1
        const created = new Set()
        const destroyed = new Set()
        const descriptors = new Map()
        return {
            created,
            destroyed,
            descriptors,
            createSlot(index, descriptor) {
                const id = nextId++
                created.add(id)
                descriptors.set(id, descriptor)
                hooks.createSlot?.(id, index, descriptor)
                return id
            },
            begin(slot, textureId, timestamp) {
                hooks.begin?.(slot, textureId, timestamp)
            },
            poll(slot) {
                return hooks.poll ? hooks.poll(slot) : true
            },
            read(slot) {
                return hooks.read ? hooks.read(slot) : { fromSlot: slot }
            },
            destroySlot(slot) {
                destroyed.add(slot)
                hooks.destroySlot?.(slot)
            }
        }
    }

    // 1. Re-entrant configure() during createSlot() destroys orphaned outer slots and keeps inner ring intact
    for (const triggerIndex of [0, 1]) {
        let reentered = false
        let queue
        const innerDesc = { width: 8, height: 8 }
        const adapter = makeTrackedAdapter({
            createSlot(_id, index) {
                if (!reentered && index === triggerIndex) {
                    reentered = true
                    queue.configure(innerDesc)
                }
            }
        })
        queue = new FrameExportQueue(adapter, { slots: 2 })
        queue.configure({ width: 4, height: 4 })
        assert.equal(queue.available, true)
        const liveIds = queue._slots.map(s => s.adapterSlot)
        for (const id of liveIds) {
            assert.equal(adapter.descriptors.get(id), innerDesc)
            assert.equal(adapter.destroyed.has(id), false)
        }
        queue.close()
        assert.deepEqual([...adapter.destroyed].sort((a, b) => a - b), [...adapter.created].sort((a, b) => a - b))
    }

    // 2. Re-entrant configure() during destroySlot() does not destroy inner generation slots
    {
        let reentered = false
        let queue
        const adapter = makeTrackedAdapter({
            destroySlot() {
                if (!reentered) {
                    reentered = true
                    queue.configure({ width: 16, height: 16 })
                }
            }
        })
        queue = new FrameExportQueue(adapter, { slots: 2 })
        queue.configure({ width: 4, height: 4 })
        queue.configure({ width: 8, height: 8 })
        assert.equal(queue.available, true)
        for (const slot of queue._slots) {
            assert.equal(slot.created, true)
            assert.equal(adapter.destroyed.has(slot.adapterSlot), false)
        }
        queue.close()
        assert.deepEqual([...adapter.destroyed].sort((a, b) => a - b), [...adapter.created].sort((a, b) => a - b))
    }

    // 3. Re-entrant configure() during begin() returns false without inflating accepted or failed
    for (const shouldThrow of [false, true]) {
        let reentered = false
        let queue
        const errors = []
        const adapter = makeTrackedAdapter({
            begin() {
                if (!reentered) {
                    reentered = true
                    queue.configure({ width: 8, height: 8 })
                    if (shouldThrow) throw new Error('stale begin failure')
                }
            }
        })
        queue = new FrameExportQueue(adapter, { slots: 2, onError: err => errors.push(err) })
        queue.configure({ width: 4, height: 4 })
        assert.equal(queue.enqueue('tex0', 1, () => {}), false)
        assert.deepEqual(queue.stats, { accepted: 0, dropped: 1, completed: 0, failed: 0 })
        assert.deepEqual(errors, [])
        assert.equal(queue.available, true)
        queue.close()
    }

    // 4. Re-entrant configure() during poll() stops stale generation without touching new slot
    {
        let reentered = false
        let queue
        const delivered = []
        const adapter = makeTrackedAdapter({
            poll() {
                if (!reentered) {
                    reentered = true
                    queue.configure({ width: 8, height: 8 })
                    queue.enqueue('texNew', 200, (frame, ts) => delivered.push({ cb: 'new', frame, ts }))
                }
                return true
            }
        })
        queue = new FrameExportQueue(adapter, { slots: 2 })
        queue.configure({ width: 4, height: 4 })
        queue.enqueue('texOld', 100, (frame, ts) => delivered.push({ cb: 'old', frame, ts }))
        queue.poll()
        assert.deepEqual(delivered, [])
        // Second poll delivers the new generation's frame cleanly
        queue.poll()
        assert.equal(delivered.length, 1)
        assert.equal(delivered[0].cb, 'new')
        assert.equal(delivered[0].ts, 200)
        assert.ok(!adapter.destroyed.has(delivered[0].frame.fromSlot))
        queue.close()
    }

    // 5. Re-entrant configure() during read() does not release new slot or deliver stale frame to new callback
    {
        let reentered = false
        let queue
        const delivered = []
        const adapter = makeTrackedAdapter({
            read(slot) {
                if (!reentered) {
                    reentered = true
                    queue.configure({ width: 8, height: 8 })
                    queue.enqueue('texNew', 200, (frame, ts) => delivered.push({ cb: 'new', frame, ts }))
                }
                return { fromSlot: slot }
            }
        })
        queue = new FrameExportQueue(adapter, { slots: 2 })
        queue.configure({ width: 4, height: 4 })
        queue.enqueue('texOld', 100, (frame, ts) => delivered.push({ cb: 'old', frame, ts }))
        queue.poll()
        assert.deepEqual(delivered, [])
        queue.poll()
        assert.equal(delivered.length, 1)
        assert.equal(delivered[0].cb, 'new')
        assert.equal(delivered[0].ts, 200)
        assert.ok(!adapter.destroyed.has(delivered[0].frame.fromSlot))
        queue.close()
    }
})

test('FrameExportQueue teardown propagates and reports falsy destroySlot throws', () => {
    for (const falsy of [0, null, '', false, undefined]) {
        // 1. close() rethrows first falsy destroySlot throw while destroying remaining slots
        const destroyedClose = []
        const qClose = new FrameExportQueue({
            createSlot(i) { return `slot_${i}` },
            begin() {},
            poll() { return false },
            read() { return null },
            destroySlot(slot) {
                destroyedClose.push(slot)
                if (slot === 'slot_0') throw falsy
                throw new Error('later close error must not overwrite first falsy throw')
            }
        }, { slots: 2 })
        qClose.configure({ width: 4, height: 4 })

        let caughtClose = Symbol('not-caught')
        try {
            qClose.close()
        } catch (error) {
            caughtClose = error
        }
        assert.deepEqual(destroyedClose, ['slot_0', 'slot_1'])
        assert.equal(Object.is(caughtClose, falsy), true, `close() must rethrow ${String(falsy)}`)

        // 2. Re-configure() rethrows first falsy destroySlot throw from previous slots
        const destroyedReconf = []
        const qReconf = new FrameExportQueue({
            createSlot(i) { return `reconf_${i}` },
            begin() {},
            poll() { return false },
            read() { return null },
            destroySlot(slot) {
                destroyedReconf.push(slot)
                if (slot === 'reconf_0') throw falsy
                throw new Error('later reconf error')
            }
        }, { slots: 2 })
        qReconf.configure({ width: 4, height: 4 })

        let caughtReconf = Symbol('not-caught')
        try {
            qReconf.configure({ width: 8, height: 8 })
        } catch (error) {
            caughtReconf = error
        }
        assert.deepEqual(destroyedReconf, ['reconf_0', 'reconf_1'])
        assert.equal(Object.is(caughtReconf, falsy), true, `configure() must rethrow ${String(falsy)}`)

        // 3. configure() failure cleanup reports falsy destroySlot throw to onError
        const reported = []
        const createFailure = new Error('createSlot failed on slot 1')
        const qCleanup = new FrameExportQueue({
            createSlot(i) {
                if (i === 1) throw createFailure
                return `partial_${i}`
            },
            begin() {},
            poll() { return false },
            read() { return null },
            destroySlot() { throw falsy }
        }, { slots: 2, onError: (err) => reported.push(err) })

        let caughtCreate = null
        try {
            qCleanup.configure({ width: 4, height: 4 })
        } catch (error) {
            caughtCreate = error
        }
        assert.equal(caughtCreate, createFailure)
        assert.equal(reported.length, 1, `configure() cleanup must report ${String(falsy)} to onError`)
        assert.equal(Object.is(reported[0], falsy), true, `reported error must equal ${String(falsy)}`)
    }
})

test('GAP-780: FrameExportQueue ignores inherited prototype slots and onError options', () => {
    const adapter = new FakeAdapter()
    let inheritedErrorCalls = 0
    const inheritedOptions = Object.create({
        slots: 5,
        onError: () => { inheritedErrorCalls++ }
    })
    const inheritedQueue = new FrameExportQueue(adapter, inheritedOptions)
    assert.equal(inheritedQueue._slots.length, 3)
    assert.equal(inheritedQueue._onError, undefined)

    inheritedQueue.configure({ width: 4, height: 4 })
    adapter.beginErrorForTexture = 'fail-inherited'
    assert.equal(inheritedQueue.enqueue('fail-inherited', 1, () => {}), false)
    assert.equal(inheritedErrorCalls, 0)

    let ownErrorCalls = 0
    const ownQueue = new FrameExportQueue(adapter, {
        slots: 5,
        onError: () => { ownErrorCalls++ }
    })
    assert.equal(ownQueue._slots.length, 5)
    assert.equal(typeof ownQueue._onError, 'function')

    ownQueue.configure({ width: 4, height: 4 })
    adapter.beginErrorForTexture = 'fail-own'
    assert.equal(ownQueue.enqueue('fail-own', 2, () => {}), false)
    assert.equal(ownErrorCalls, 1)
})

test('backend loss during slot destruction abandons the rest of the queue', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter)
    queue.configure({ width: 4, height: 4 })
    queue.enqueue('first', 1, () => {})
    queue.enqueue('second', 2, () => {})
    adapter.destroySlot = slot => {
        slot.destroys++
        queue.close({ backendLost: true })
    }
    queue.close()
    queue.close()
    assert.deepEqual(adapter.slots.map(slot => slot.destroys), [1, 0, 0])
    assert.equal(queue.stats.dropped, 2)
    assert.equal(queue.available, false)
})

test('reentrant loss during close prevents destruction of an in-flight slot', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter)
    let destroyed = 0
    adapter.createSlot = index => {
        queue.close({ get backendLost() {
            queue.close({ backendLost: true })
            return false
        } })
        return { index }
    }
    adapter.destroySlot = () => { destroyed++ }
    queue.configure({ width: 4, height: 4 })
    assert.equal(destroyed, 0)
})

test('a failed backendLost read leaves frame export cleanup retryable', () => {
    const adapter = new FakeAdapter()
    const queue = new FrameExportQueue(adapter)
    queue.configure({ width: 4, height: 4 })
    assert.throws(() => queue.close({ get backendLost() { throw new Error('lost getter') } }), /lost getter/)
    queue.close()
    queue.close()
    assert.deepEqual(adapter.slots.map(slot => slot.destroys), [1, 1, 1])
})

test('GAP-795: FrameExportQueue.close requires own backendLost option property', () => {
    const run = (closeOpts) => {
        let destroyed = 0
        const adapter = {
            createSlot(i) { return { id: i } },
            destroySlot() { destroyed++ },
            begin() {},
            poll() { return null },
            read() {},
        }
        const q = new FrameExportQueue(adapter)
        q.configure({ width: 4, height: 4, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'opaque' })
        q.close(closeOpts)
        return { backendLost: q._backendLost, destroyed }
    }
    const inherited = run(Object.create({ backendLost: true }))
    assert.equal(inherited.backendLost, false)
    assert.equal(inherited.destroyed, 3)

    const own = run({ backendLost: true })
    assert.equal(own.backendLost, true)
    assert.equal(own.destroyed, 0)
})

test('frame slots bypass inherited setters and ignore foreign view options on creation and close', () => {
    const adapter = new FakeAdapter()
    const options = runInNewContext('Object.assign(new Uint8Array(1), { slots: 2, backendLost: true })')
    const saved = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    let queue
    try {
        Object.defineProperty(Array.prototype, 0, {
            configurable: true, set() { throw new Error('inherited slot') }
        })
        queue = new FrameExportQueue(adapter, options)
    } finally {
        if (saved) Object.defineProperty(Array.prototype, 0, saved)
        else delete Array.prototype[0]
    }
    assert.equal(queue._slots.length, 3)
    queue.configure({})
    queue.close(options)
    assert.equal(queue._backendLost, false)
})
