import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDslError, isDslSyntaxError } from '../src/lang/error-formatter.js'
import { SimulationClock } from '../src/runtime/simulation-clock.js'

test('clock ignores stopped properties on buffer views', () => {
    const clock = new SimulationClock()
    const control = new SimulationClock()
    for (const view of [new Uint8Array(1), new DataView(new ArrayBuffer(4))]) {
        Object.defineProperty(view, 'stopped', { get() { throw new Error('view stopped') } })
        assert.deepEqual(clock.advance(0.5, view), control.advance(0.5))
    }
})

test('unreadable syntax messages cannot change during fallback string conversion', () => {
    const error = new SyntaxError('parse')
    let reads = 0
    Object.defineProperty(error, 'message', { get() {
        if (++reads === 1) throw Error('unreadable')
        return 'different at line 1 col 1'
    } })
    const text = formatDslError('x', error)
    assert.equal(reads, 1)
    assert.doesNotMatch(text, /different/)
})

test('syntax detection handles inaccessible error prototypes', () => {
    const { proxy, revoke } = Proxy.revocable(new SyntaxError('Bad token at line 1 col 1'), {})
    revoke()
    assert.equal(isDslSyntaxError(proxy), false)
})

test('live delay recovery uses the same jump limit as discontinuity checks', () => {
    let reads = 0
    class Clock extends SimulationClock {
        get jumpLimit() {
            return ++reads === 1 ? super.jumpLimit : 0
        }
    }
    const clock = new Clock(1)
    const live = { stopped: false }
    clock.advance(0, live)
    clock.advance(3 / 60, live)
    reads = 0
    assert.deepEqual(clock.advance(5 / 60, live).steps, [5])
    assert.equal(reads, 1)
})

test('keeping playback state leaves unrelated subclass fields alone', () => {
    const clock = new SimulationClock(1)
    clock.advance(0)
    Object.defineProperty(clock, 'label', { enumerable: true, get() { throw Error('label read') } })
    const restore = clock.keep()
    clock.advance(1 / 60)
    restore()
    assert.equal(clock.lastStep, 0)
    assert.equal(clock.stepsSinceStart, 1)
})

test('fallback after an unreadable message avoids a second read through toString', () => {
    let reads = 0
    const error = {
        get message() {
            reads++
            throw Error('not available')
        },
        toString() { return this.message },
    }
    assert.equal(typeof formatDslError('x', error), 'string')
    assert.equal(reads, 1)
})

test('an inherited plain record message cannot supply a syntax location', () => {
    let reads = 0
    const error = Object.create({ get message() {
        reads++
        return 'unexpected at line 1 col 1'
    } })
    assert.doesNotMatch(formatDslError('x', error), /unexpected|error here/)
    assert.equal(reads, 0)
})

test('a live advance uses one delay record for expiry and overload', () => {
    const clock = new SimulationClock(1)
    const live = { stopped: false }
    clock.advance(0, live)
    clock.advance(3 / 60, live)
    let delay = clock._liveDelay
    let reads = 0
    Object.defineProperty(clock, '_liveDelay', {
        get() { return ++reads === 1 ? delay : null },
        set(value) { delay = value },
    })
    assert.deepEqual(clock.advance(5 / 60, live).steps, [5])
    assert.equal(reads, 1)
})

test('revoked context options use the default number of lines', () => {
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    const error = new SyntaxError('bad at line 2 col 1')
    assert.equal(formatDslError('a\nb', error, proxy), formatDslError('a\nb', error))
})
