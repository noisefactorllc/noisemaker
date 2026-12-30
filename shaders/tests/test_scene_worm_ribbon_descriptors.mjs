import assert from 'node:assert/strict'
import test from 'node:test'
import { collectBindings } from '../src/scene/bindings.js'
import { expandEcho } from '../src/scene/echo.js'
import { traceWorms } from '../src/cpu/wormTracer.js'
import { buildRibbonGeometry } from '../src/geometry/non-solid.js'

function withInheritedAccessor(key, run) {
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, key)
    try {
        Object.defineProperty(Object.prototype, key, {
            __proto__: null, configurable: true, value() { throw new Error('inherited accessor') }
        })
        return run()
    } finally {
        delete Object.prototype[key]
        if (prior) Object.defineProperty(Object.prototype, key, prior)
    }
}

test('stateful camera bindings keep their clock and sampler nonenumerable', () => {
    const field = { type: 'SceneSignal', op: 'stateful', args: ['zoom', 'smooth', 51, 0] }
    const bindings = withInheritedAccessor('get', () => collectBindings({}, 10, { fields: { fov: field } }))
    assert.ok(bindings.signalClock)
    assert.equal(typeof bindings.sampleSignals, 'function')
    assert.deepEqual(Object.keys(bindings), [])
})

test('echo stores clock metadata independently of inherited accessors', () => {
    const frames = withInheritedAccessor('set', () => expandEcho({ copies: 1, phase: 0.25 }))
    assert.equal(frames[0].phase, 0.25)
})

test('echo evaluates an accessor once and restores the original position', () => {
    const position = [41, 0, 0]
    let reads = 0
    const target = { name: 'mesh', get _position() { reads++; return position } }
    const binding = { target, channel: 'position', kind: 'transform', index: 0,
        descriptor: { type: 'SceneSignal', op: 'time', args: [] } }
    const frames = withInheritedAccessor('get', () => expandEcho({
        copies: 1, phase: 0.25, bindings: [binding]
    }, () => position))
    assert.equal(frames[0].values[0], 0.25)
    assert.equal(position[0], 41)
    assert.equal(reads, 1)
})

test('worm initialization writes owned entries before the first yield', async () => {
    let strokes = 0
    const ctx = { beginPath() {}, moveTo() {}, lineTo() {}, stroke() { strokes++ } }
    await withInheritedAccessor('set', () => traceWorms(ctx, {
        width: 1, height: 1, duration: 1, density: 1, colorFn: () => ({ r: 1, g: 1, b: 1, a: 1 })
    }))
    assert.equal(strokes, 1)
})

test('ribbon path and centerline preserve vertex data', () => {
    const options = { points: [[0, 0, 0], [1, 0, 0]], width: 2 }
    const expected = buildRibbonGeometry(options)
    assert.deepEqual(withInheritedAccessor('get', () => buildRibbonGeometry(options)), expected)
})
