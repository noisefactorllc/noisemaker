import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { CanvasSink, SinkManager } from '../src/runtime/sink.js'

test('CanvasSink presents each submitted texture once and closes idempotently', () => {
    const presented = []
    const sink = new CanvasSink({
        present(textureId) {
            presented.push(textureId)
        }
    })
    const descriptor = { width: 1920, height: 1080, format: 'rgba8unorm' }

    assert.doesNotThrow(() => sink.configure(descriptor))
    assert.equal(sink.submit(17, 1234), true)
    sink.close()
    sink.close()

    assert.deepEqual(presented, [17])
})

test('CanvasSink ignores configuration and submissions after close', () => {
    const sink = new CanvasSink({ present() { assert.fail('closed sink presented') } })
    const descriptor = { width: 32 }
    sink.configure(descriptor)
    sink.close()
    sink.configure({ width: 64 })
    assert.equal(sink.descriptor, descriptor)
    assert.equal(sink.submit('frame', 1), false)
})

test('SinkManager rejects malformed sinks during registration', () => {
    const manager = new SinkManager()

    assert.throws(() => manager.add({}), TypeError)
    assert.throws(() => manager.add({ configure() {}, submit() {} }), TypeError)
    assert.throws(() => manager.add({ configure() {}, close() {} }), TypeError)
})

test('SinkManager configures current and later sinks with one descriptor', () => {
    const configured = []
    const first = {
        configure(descriptor) { configured.push(descriptor) },
        submit() { return true },
        close() {}
    }
    const later = {
        configure(descriptor) { configured.push(descriptor) },
        submit() { return true },
        close() {}
    }
    const descriptor = { width: 640, height: 480, format: 'rgba16float' }
    const manager = new SinkManager()

    manager.add(first)
    manager.configure(descriptor)
    manager.add(later)

    assert.equal(configured.length, 2)
    assert.equal(configured[0], configured[1])
    assert.deepEqual(configured[0], descriptor)
})

test('SinkManager isolates configure failures and retries the failed sink later', () => {
    const canvas = new CanvasSink({ present() {} })
    const configureError = new Error('configure failed')
    const reported = []
    const attempts = []
    let shouldThrow = true
    const failed = {
        configure(descriptor) {
            attempts.push(['failed', descriptor])
            if (shouldThrow) throw configureError
        },
        submit() { return true },
        close() {}
    }
    const later = {
        configure(descriptor) { attempts.push(['later', descriptor]) },
        submit() { return true },
        close() {}
    }
    const manager = new SinkManager({
        onError(error, sink) {
            reported.push([error, sink])
            throw new Error('reporter failed')
        }
    })
    const descriptor = { width: 640, height: 480, format: 'rgba8unorm' }

    manager.add(canvas)
    manager.add(failed)
    manager.add(later)

    assert.doesNotThrow(() => manager.configure(descriptor))
    assert.equal(canvas.descriptor, descriptor)
    assert.deepEqual(attempts, [
        ['failed', descriptor],
        ['later', descriptor]
    ])
    assert.deepEqual(reported, [[configureError, failed]])
    assert.deepEqual(manager.stats.get(failed), { accepted: 0, dropped: 0, failed: 1 })

    const retryDescriptor = { width: 1280, height: 720, format: 'rgba8unorm' }
    shouldThrow = false
    manager.configure(retryDescriptor)

    assert.equal(canvas.descriptor, retryDescriptor)
    assert.deepEqual(attempts.slice(2), [
        ['failed', retryDescriptor],
        ['later', retryDescriptor]
    ])
    assert.deepEqual(manager.stats.get(failed), { accepted: 0, dropped: 0, failed: 1 })
})

test('SinkManager sends identical frame arguments to every active sink', () => {
    const frames = []
    const first = {
        configure() {},
        submit(textureId, timestamp) { frames.push(['first', textureId, timestamp]); return true },
        close() {}
    }
    const second = {
        configure() {},
        submit(textureId, timestamp) { frames.push(['second', textureId, timestamp]); return true },
        close() {}
    }
    const manager = new SinkManager()

    manager.add(first)
    manager.add(second)
    manager.submit(29, 4567)

    assert.deepEqual(frames, [
        ['first', 29, 4567],
        ['second', 29, 4567]
    ])
    assert.deepEqual(manager.stats.get(first), { accepted: 1, dropped: 0, failed: 0 })
    assert.deepEqual(manager.stats.get(second), { accepted: 1, dropped: 0, failed: 0 })
})

test('SinkManager counts outcomes and continues after a sink throws', () => {
    const errors = []
    let laterCalls = 0
    const accepted = {
        configure() {},
        submit() { return true },
        close() {}
    }
    const dropped = {
        configure() {},
        submit() { return false },
        close() {}
    }
    const failed = {
        configure() {},
        submit() { throw new Error('sink failed') },
        close() {}
    }
    const later = {
        configure() {},
        submit() { laterCalls++; return true },
        close() {}
    }
    const manager = new SinkManager({
        onError(error, sink) { errors.push([error.message, sink]) }
    })

    manager.add(accepted)
    manager.add(dropped)
    manager.add(failed)
    manager.add(later)
    manager.submit(5, 10)

    assert.deepEqual(manager.stats.get(accepted), { accepted: 1, dropped: 0, failed: 0 })
    assert.deepEqual(manager.stats.get(dropped), { accepted: 0, dropped: 1, failed: 0 })
    assert.deepEqual(manager.stats.get(failed), { accepted: 0, dropped: 0, failed: 1 })
    assert.equal(laterCalls, 1)
    assert.deepEqual(errors, [['sink failed', failed]])
})

test('SinkManager removal closes once and removes active stats idempotently', () => {
    let closes = 0
    let submissions = 0
    const sink = {
        configure() {},
        submit() { submissions++; return true },
        close() { closes++ }
    }
    const manager = new SinkManager()
    const remove = manager.add(sink)

    manager.remove(sink)
    remove()
    manager.remove(sink)
    manager.submit(1, 2)

    assert.equal(closes, 1)
    assert.equal(submissions, 0)
    assert.equal(manager.stats.has(sink), false)
})

test('SinkManager continues to later sinks when a sink removes itself during submission', () => {
    let laterCalls = 0
    const manager = new SinkManager()
    const selfRemoving = {
        configure() {},
        submit() { manager.remove(selfRemoving); return true },
        close() {}
    }
    const later = {
        configure() {},
        submit() { laterCalls++; return true },
        close() {}
    }

    manager.add(selfRemoving)
    manager.add(later)
    manager.submit(1, 2)

    assert.equal(laterCalls, 1)
    assert.deepEqual(manager.stats.get(later), { accepted: 1, dropped: 0, failed: 0 })
})

test('SinkManager ignores reporter errors and continues to later sinks', () => {
    let laterCalls = 0
    const failed = {
        configure() {},
        submit() { throw new Error('sink failed') },
        close() {}
    }
    const later = {
        configure() {},
        submit() { laterCalls++; return true },
        close() {}
    }
    const manager = new SinkManager({
        onError() { throw new Error('reporter failed') }
    })

    manager.add(failed)
    manager.add(later)

    assert.doesNotThrow(() => manager.submit(1, 2))
    assert.equal(laterCalls, 1)
})

test('SinkManager removal handles are bound to their registration', () => {
    let closes = 0
    let submissions = 0
    const sink = {
        configure() {},
        submit() { submissions++; return true },
        close() { closes++ }
    }
    const manager = new SinkManager()
    const oldRemove = manager.add(sink)

    manager.remove(sink)
    const currentRemove = manager.add(sink)
    oldRemove()
    manager.submit(1, 2)

    assert.equal(closes, 1)
    assert.equal(submissions, 1)
    assert.equal(manager.stats.has(sink), true)
    currentRemove()
})

test('SinkManager reclaims tombstones after direct and submission-time removal', () => {
    const directManager = new SinkManager()
    for (let i = 0; i < 4; i++) {
        const sink = {
            configure() {},
            submit() { return true },
            close() {}
        }
        directManager.add(sink)
        directManager.remove(sink)
    }

    const submitManager = new SinkManager()
    const selfRemoving = {
        configure() {},
        submit() { submitManager.remove(selfRemoving); return true },
        close() {}
    }
    submitManager.add(selfRemoving)
    submitManager.submit(1, 2)

    assert.deepEqual(
        [directManager._registrations.length, submitManager._registrations.length],
        [0, 0]
    )
})

test('SinkManager close is terminal and inert after closing active sinks once', () => {
    let closes = 0
    let configurations = 0
    let submissions = 0
    const sink = {
        configure() { configurations++ },
        submit() { submissions++; return true },
        close() { closes++ }
    }
    const manager = new SinkManager()

    manager.add(sink)
    manager.configure({ width: 320, height: 240 })
    manager.close()
    manager.close()
    manager.configure({ width: 640, height: 480 })
    manager.submit(1, 2)

    assert.equal(closes, 1)
    assert.equal(configurations, 1)
    assert.equal(submissions, 0)
    assert.equal(manager.stats.size, 0)
    assert.throws(() => manager.add({ configure() {}, submit() { return true }, close() {} }), Error)
})

test('SinkManager terminal close forwards one loss descriptor to every sink', () => {
    const options = { backendLost: true }
    const received = []
    const manager = new SinkManager()
    for (let index = 0; index < 2; index++) {
        manager.add({
            configure() {},
            submit() { return true },
            close(candidate) { received.push(candidate) }
        })
    }

    manager.close(options)
    manager.close({ backendLost: false })

    assert.deepEqual(received, [options, options])
})

test('SinkManager skips a callback whose getter removed its registration', () => {
    for (const method of ['submit', 'configure']) {
        const manager = new SinkManager()
        const sink = { configure() {}, submit() {}, close() {} }
        const remove = manager.add(sink)
        let stale = 0
        let next = 0
        Object.defineProperty(sink, method, {
            get() {
                remove()
                return () => { stale++ }
            }
        })
        manager.add({ configure() {}, submit() {}, close() {}, [method]() { next++ } })
        manager[method]({})
        assert.equal(stale, 0, method)
        assert.equal(next, 1, method)
    }
})

test('SinkManager never applies an older descriptor after a configure lookup reenters it', () => {
    for (const pending of [true, false]) {
        const manager = new SinkManager()
        const seen = []
        let reads = 0
        const sink = {
            submit() {},
            close() {},
            get configure() {
                if (++reads === 2) manager.configure('latest')
                return function (descriptor) {
                    assert.equal(this, sink)
                    seen.push(descriptor)
                }
            }
        }
        if (pending) manager.configure('older')
        else manager.add(sink)
        if (pending) manager.add(sink)
        else manager.configure('older')
        assert.deepEqual(seen, ['latest'])
    }
})

test('SinkManager calls the actual backlog probe even when its call property is shadowed', () => {
    const manager = new SinkManager()
    const sink = { configure() {}, submit() {}, close() {}, deferRender() { return this === sink } }
    sink.deferRender.call = null
    manager.add(sink)
    assert.equal(manager.shouldDeferRender(), true)
    assert.equal(manager.stats.get(sink).failed, 0)
})

test('a sink removed during a backlog probe cannot defer the frame', () => {
    for (const phase of ['lookup', 'call', 'shutdown']) {
        const manager = new SinkManager()
        let probes = 0
        let next = 0
        const remove = manager.add({
            configure() {}, submit() {}, close() {},
            get deferRender() {
                if (phase === 'lookup') remove()
                return () => {
                    probes++
                    if (phase === 'shutdown') manager.close()
                    else remove()
                    return true
                }
            }
        })
        manager.add({ configure() {}, submit() {}, close() {}, deferRender() { next++; return false } })
        assert.equal(manager.shouldDeferRender(), false, phase)
        assert.equal(probes, phase === 'lookup' ? 0 : 1)
        assert.equal(next, phase === 'shutdown' ? 0 : 1)
    }
})

test('SinkManager defers rendering only when an active sink asks with true', () => {
    const manager = new SinkManager()
    let backlog = false
    manager.add({ configure() {}, submit() { return true }, close() {} })
    const remove = manager.add({
        configure() {},
        submit() { return true },
        close() {},
        deferRender() { return backlog }
    })
    manager.add({ configure() {}, submit() { return true }, close() {}, deferRender() { return 1 } })

    assert.equal(manager.shouldDeferRender(), false)
    backlog = true
    assert.equal(manager.shouldDeferRender(), true)
    remove()
    assert.equal(manager.shouldDeferRender(), false)
    manager.add({ configure() {}, submit() { return true }, close() {}, deferRender() { return true } })
    manager.close()
    assert.equal(manager.shouldDeferRender(), false)
})

test('SinkManager reports a throwing deferRender and does not defer', () => {
    const reported = []
    const manager = new SinkManager({ onError: (error, sink) => reported.push([error.message, sink]) })
    const sink = {
        configure() {},
        submit() { return true },
        close() {},
        deferRender() { throw new Error('backlog probe failed') }
    }
    manager.add(sink)

    assert.equal(manager.shouldDeferRender(), false)
    assert.deepEqual(reported, [['backlog probe failed', sink]])
    assert.equal(manager.stats.get(sink).failed, 1)
})

test('SinkManager isolates a failing deferRender lookup and checks the next sink once', () => {
    const reported = []
    const manager = new SinkManager({ onError: (error, sink) => reported.push([error, sink]) })
    const failure = new Error('backlog unavailable')
    const broken = {
        configure() {},
        submit() { return true },
        close() {},
        get deferRender() { throw failure }
    }
    let reads = 0
    const next = {
        configure() {},
        submit() { return true },
        close() {},
        get deferRender() {
            reads++
            return function () { return this === next }
        }
    }
    manager.add(broken)
    manager.add(next)

    assert.equal(manager.shouldDeferRender(), true)
    assert.deepEqual(reported, [[failure, broken]])
    assert.equal(manager.stats.get(broken).failed, 1)
    assert.equal(reads, 1)
})

test('SinkManager rejects registration when validation closes the manager', () => {
    const manager = new SinkManager()
    const sink = {
        get configure() { manager.close(); return () => {} },
        submit() { return true },
        close() {},
    }
    assert.throws(() => manager.add(sink), /SinkManager is closed/)
    assert.equal(manager.stats.size, 0)
})

test('SinkManager.add rejects registration and closes sink if configure re-entrantly closes manager', () => {
    const manager = new SinkManager()
    manager.configure({ width: 16, height: 16 })
    const closeOptions = { backendLost: true }
    const receivedClose = []
    const sink = {
        configure() { manager.close(closeOptions) },
        submit() { return true },
        close(options) { receivedClose.push(options) }
    }

    assert.throws(() => manager.add(sink), /SinkManager is closed/)
    assert.equal(manager.stats.has(sink), false)
    assert.equal(manager._registrations.length, 0)
    assert.deepEqual(receivedClose, [closeOptions])
})

test('a pending sink receives close options even if configure closes the manager and throws', () => {
    const manager = new SinkManager()
    manager.configure({ width: 16, height: 16 })
    const failure = new Error('configure failed')
    const options = { backendLost: true }
    const closed = []
    const sink = {
        configure() { manager.close(options); throw failure },
        submit() { return true },
        close(value) { closed.push(value); throw new Error('close failed') }
    }
    assert.throws(() => manager.add(sink), error => error === failure)
    assert.deepEqual(closed, [options])
    assert.equal(manager.stats.size, 0)
})

test('re-registering a sink during submission or deferral cannot deliver the same frame twice', () => {
    for (const method of ['submit', 'deferRender']) {
        const manager = new SinkManager()
        let calls = 0
        let next = 0
        const sink = {
            configure() {},
            submit() {},
            close() {},
            [method]() {
                if (++calls === 1) {
                    manager.remove(sink)
                    manager.add(sink)
                }
                return false
            }
        }
        manager.add(sink)
        manager.add({ configure() {}, close() {}, submit() {}, [method]() { next++; return false } })
        for (let frame = 1; frame <= 2; frame++) {
            if (method === 'submit') manager.submit('color', frame)
            else assert.equal(manager.shouldDeferRender(), false)
            assert.equal(calls, frame, method)
            assert.equal(next, frame, method)
        }
    }
})

test('SinkManager.add rejects re-entrant duplicate registration during configure', () => {
    const manager = new SinkManager()
    manager.configure({ width: 16, height: 16 })
    let innerError = null
    let configureCalls = 0
    const sink = {
        configure() {
            configureCalls++
            try {
                manager.add(sink)
            } catch (error) {
                innerError = error
            }
        },
        submit() { return true },
        close() {}
    }

    const remove = manager.add(sink)
    assert.match(innerError?.message || '', /Sink is already registered/)
    assert.equal(configureCalls, 1)
    assert.equal(manager._registrations.length, 1)
    remove()
    assert.equal(manager._registrations.length, 0)
})

test('SinkManager.shouldDeferRender passes original sink to onError when deferRender self-removes and throws', () => {
    const reported = []
    const manager = new SinkManager({ onError: (error, sink) => reported.push([error.message, sink]) })
    let remove
    const sink = {
        configure() {},
        submit() { return true },
        close() {},
        deferRender() {
            remove()
            throw new Error('defer failed after remove')
        }
    }
    remove = manager.add(sink)

    assert.equal(manager.shouldDeferRender(), false)
    assert.deepEqual(reported, [['defer failed after remove', sink]])
    assert.equal(manager.stats.has(sink), false)
})

test('CanvasSink falls back to null gamut when gamutOf is not a function', () => {
    const presented = []
    const sink = new CanvasSink({
        present(textureId, options) {
            presented.push([textureId, options])
        }
    }, null)

    assert.equal(sink.submit(42, 100), true)
    assert.deepEqual(presented, [[42, { gamut: null }]])
})

test('SinkManager accepts null or non-object options', () => {
    const manager = new SinkManager(null)
    let submitted = 0
    manager.add({
        configure() {},
        submit() { submitted++; return true },
        close() {}
    })

    manager.submit(42, 100)
    assert.equal(submitted, 1)
})

test('SinkManager.add converges pending sink to latest descriptor on re-entrant configure', () => {
    const manager = new SinkManager()
    manager.configure({ width: 100 })
    const widths = []
    const sink = {
        configure(descriptor) {
            widths.push(descriptor.width)
            if (descriptor.width === 100) {
                manager.configure({ width: 200 })
            }
        },
        submit() { return true },
        close() {}
    }

    manager.add(sink)

    assert.deepEqual(widths, [100, 200])
    assert.equal(manager.stats.has(sink), true)
})

test('SinkManager.configure does not double-configure a sink added re-entrantly', () => {
    const manager = new SinkManager()
    const addedWidths = []
    const addedSink = {
        configure(descriptor) { addedWidths.push(descriptor.width) },
        submit() { return true },
        close() {}
    }
    let didAdd = false
    manager.add({
        configure() {
            if (!didAdd) {
                didAdd = true
                manager.add(addedSink)
            }
        },
        submit() { return true },
        close() {}
    })

    manager.configure({ width: 100 })

    assert.deepEqual(addedWidths, [100])
})

test('SinkManager.configure does not double-configure downstream sinks on re-entrant configure', () => {
    const manager = new SinkManager()
    const downstreamWidths = []
    let reconfigured = false
    manager.add({
        configure() {
            if (!reconfigured) {
                reconfigured = true
                manager.configure({ width: 200 })
            }
        },
        submit() { return true },
        close() {}
    })
    manager.add({
        configure(descriptor) { downstreamWidths.push(descriptor.width) },
        submit() { return true },
        close() {}
    })

    manager.configure({ width: 100 })

    assert.deepEqual(downstreamWidths, [200])
})

test('SinkManager.close rethrows falsy thrown values and preserves first thrown value', () => {
    for (const falsy of [null, 0, '', false, undefined]) {
        const manager = new SinkManager()
        let secondClosed = false
        manager.add({
            configure() {},
            submit() { return true },
            close() { throw falsy }
        })
        manager.add({
            configure() {},
            submit() { return true },
            close() {
                secondClosed = true
                throw new Error('later error must not shadow first falsy throw')
            }
        })

        let caught = Symbol('not-caught')
        try {
            manager.close()
        } catch (error) {
            caught = error
        }

        assert.equal(secondClosed, true, `subsequent sink must still close for ${String(falsy)}`)
        assert.equal(Object.is(caught, falsy), true, `expected first falsy throw ${String(falsy)}, got ${String(caught)}`)
    }
})

test('CanvasSink rejects null or non-presentable backends upfront with TypeError', () => {
    assert.throws(() => new CanvasSink(null), TypeError)
    assert.throws(() => new CanvasSink(undefined), TypeError)
    assert.throws(() => new CanvasSink({}), TypeError)
    assert.throws(() => new CanvasSink({ present: 'nope' }), TypeError)
})

test('GAP-784: SinkManager ignores prototype-inherited onError option', () => {
    let inheritedCalls = 0
    const inheritedManager = new SinkManager(Object.create({ onError: () => { inheritedCalls++ } }))
    assert.equal(inheritedManager._onError, undefined)
    inheritedManager.configure({ width: 4, height: 4 })
    inheritedManager.add({
        configure() {},
        submit() { throw new Error('boom') },
        close() {}
    })
    inheritedManager.submit({}, 0)
    assert.equal(inheritedCalls, 0)

    let ownCalls = 0
    const ownManager = new SinkManager({ onError: () => { ownCalls++ } })
    assert.equal(typeof ownManager._onError, 'function')
    ownManager.configure({ width: 4, height: 4 })
    ownManager.add({
        configure() {},
        submit() { throw new Error('boom') },
        close() {}
    })
    ownManager.submit({}, 0)
    assert.equal(ownCalls, 1)
})

test('sink registration bypasses list hooks and ignores typed options and handles', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(8))')
    Object.assign(view, { onError() {}, present() {}, configure() {}, submit() {}, close() {} })
    const manager = new SinkManager(view)
    assert.equal(manager._onError, undefined)
    assert.throws(() => new CanvasSink(view), TypeError)
    assert.throws(() => manager.add(view), TypeError)
    manager._registrations.push = () => { throw new Error('inherited registration operation') }
    let submitted
    manager.add(new CanvasSink({ present(id) { submitted = id } }))
    manager.submit('image', 0)
    assert.equal(submitted, 'image')
})

function withPatchedRegistrationProtos(patches, fn) {
    const saved = []
    for (const [proto, key, value] of patches) {
        saved.push([proto, key, Object.getOwnPropertyDescriptor(proto, key)])
        Object.defineProperty(proto, key, {
            configurable: true,
            writable: true,
            value
        })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const [proto, key, desc] = saved[i]
            if (desc) Object.defineProperty(proto, key, desc)
            else delete proto[key]
        }
    }
}

test('SinkManager rejects duplicate registration and delivers one frame after Map.prototype.has returns false', () => {
    let submits = 0
    const sink = {
        configure() {},
        submit() { submits++; return true },
        close() {}
    }
    const manager = new SinkManager()
    manager.add(sink)

    withPatchedRegistrationProtos([
        [Map.prototype, 'has', () => false]
    ], () => {
        assert.throws(() => manager.add(sink), /Sink is already registered/)
    })

    manager.submit('frame0', 1)
    assert.equal(submits, 1)
    assert.equal(manager._registrations.length, 1)
    assert.deepEqual(manager.stats.get(sink), { accepted: 1, dropped: 0, failed: 0 })
})

test('SinkManager rejects re-entrant duplicate registration during configure under Set and Map prototype replacement', () => {
    const manager = new SinkManager()
    manager.configure({ width: 32, height: 32 })

    let innerError = null
    let configureCalls = 0
    let submits = 0
    const sink = {
        configure() {
            configureCalls++
            try {
                manager.add(sink)
            } catch (error) {
                innerError = error
            }
        },
        submit() { submits++; return true },
        close() {}
    }

    withPatchedRegistrationProtos([
        [Map.prototype, 'has', () => false],
        [Map.prototype, 'get', () => { throw new Error('unexpected Map.get') }],
        [Map.prototype, 'set', () => { throw new Error('unexpected Map.set') }],
        [Map.prototype, 'delete', () => { throw new Error('unexpected Map.delete') }],
        [Map.prototype, 'clear', () => { throw new Error('unexpected Map.clear') }],
        [Set.prototype, 'has', () => false],
        [Set.prototype, 'add', () => { throw new Error('unexpected Set.add') }],
        [Set.prototype, 'delete', () => { throw new Error('unexpected Set.delete') }]
    ], () => {
        manager.add(sink)
    })

    assert.match(innerError?.message || '', /Sink is already registered/)
    assert.equal(configureCalls, 1)
    manager.submit('frame1', 2)
    assert.equal(submits, 1)
    assert.equal(manager._registrations.length, 1)
    assert.deepEqual(manager.stats.get(sink), { accepted: 1, dropped: 0, failed: 0 })
})

test('SinkManager preserves removal, stats cleanup, re-registration, and close under Map and Set prototype replacement', () => {
    const manager = new SinkManager()
    const closed = []
    let firstSubmits = 0
    let secondSubmits = 0
    const first = {
        configure() {},
        submit() { firstSubmits++; return true },
        close(options) { closed.push(['first', options]) }
    }
    const second = {
        configure() {},
        submit() { secondSubmits++; return true },
        close(options) { closed.push(['second', options]) }
    }
    const lossOptions = { backendLost: true }

    withPatchedRegistrationProtos([
        [Map.prototype, 'has', () => false],
        [Map.prototype, 'get', () => undefined],
        [Map.prototype, 'set', () => { throw new Error('unexpected Map.set') }],
        [Map.prototype, 'delete', () => { throw new Error('unexpected Map.delete') }],
        [Map.prototype, 'clear', () => { throw new Error('unexpected Map.clear') }],
        [Set.prototype, 'has', () => false],
        [Set.prototype, 'add', () => { throw new Error('unexpected Set.add') }],
        [Set.prototype, 'delete', () => { throw new Error('unexpected Set.delete') }]
    ], () => {
        const removeFirst = manager.add(first)
        manager.remove(first)
        removeFirst()
        manager.submit('dropped', 0)

        manager.add(first)
        manager.add(second)
        manager.submit('frame2', 1)
        manager.close(lossOptions)
    })

    assert.equal(firstSubmits, 1)
    assert.equal(secondSubmits, 1)
    assert.deepEqual(closed, [
        ['first', undefined],
        ['first', lossOptions],
        ['second', lossOptions]
    ])
    assert.equal(manager._registrations.length, 0)
    assert.equal(manager.stats.size, 0)
    assert.equal(manager.stats.has(first), false)
    assert.equal(manager.stats.has(second), false)
})
