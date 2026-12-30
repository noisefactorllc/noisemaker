import assert from 'node:assert/strict'
import test from 'node:test'
import { crossLayout, CROSS_CELL } from '../src/renderer/cubeExport.js'
import { detectSoftwareRendering, resolveSoftwareRendering } from '../src/renderer/software-rendering.js'

test('crossLayout reports the count it actually rejected', () => {
    let reads = 0
    const faces = new Proxy([], {
        get(target, key) {
            if (key === 'length') return ++reads === 1 ? 0 : 6
            return target[key]
        },
    })
    assert.throws(() => crossLayout(faces), /requires 6 faces, got 0/)
    assert.equal(reads, 1)
})

test('crossLayout rejects a missing grid coordinate without reading the prototype', () => {
    const faces = Array.from({ length: 6 }, () => ({ width: 1, height: 1, data: new Uint8Array(4) }))
    const saved = CROSS_CELL[0]
    const proto = Object.create(Array.prototype)
    let reads = 0
    Object.defineProperty(proto, 0, { get() { reads++; return 0 } })
    try {
        CROSS_CELL[0] = Object.setPrototypeOf([, 1], proto)
        assert.throws(() => crossLayout(faces), TypeError)
        assert.equal(reads, 0)
    } finally {
        CROSS_CELL[0] = saved
    }
})

test('a shadowed call property cannot replace a renderer method', () => {
    const getParameter = () => 'Apple M4'
    getParameter.call = () => 'SwiftShader'
    const report = detectSoftwareRendering({ createCanvas: () => ({ getContext: () => ({ getParameter }) }) })
    assert.equal(report.renderer, 'Apple M4')
    assert.equal(report.software, false)
})

test('probe methods keep their receiver and are read once per canvas and context', () => {
    let contexts = 0, extensions = 0, params = 0, releases = 0
    class Probe {
        get getParameter() {
            params++
            return function () {
                assert.ok(this instanceof Probe)
                return 'SwiftShader'
            }
        }
        get getExtension() {
            extensions++
            return function (name) {
                assert.ok(this instanceof Probe)
                return name === 'WEBGL_lose_context' ? { loseContext() { releases++ } } : null
            }
        }
    }
    class Canvas {
        get getContext() {
            contexts++
            return function () {
                assert.ok(this instanceof Canvas)
                return new Probe()
            }
        }
    }
    const report = detectSoftwareRendering({ createCanvas: () => new Canvas() })
    assert.equal(report.renderer, 'SwiftShader')
    assert.equal(report.software, true)
    assert.deepEqual([contexts, extensions, params, releases], [2, 2, 1, 2])
})

test('an unavailable getContext getter does not prevent the second probe', () => {
    let attempts = 0
    const report = detectSoftwareRendering({ createCanvas() {
        if (++attempts === 1) return { get getContext() { throw Error('unavailable') } }
        return { getContext() { return { getParameter: () => 'Apple M4' } } }
    } })
    assert.equal(report.caveatProbe, 'failed')
    assert.equal(report.renderer, 'Apple M4')
    assert.equal(report.software, false)
})

test('a shared probe context has a single extension lookup and release', () => {
    let reads = 0, releases = 0
    const shared = {
        getParameter: () => 'Apple M4',
        get getExtension() {
            reads++
            return () => ({ loseContext() { releases++ } })
        },
    }
    const report = detectSoftwareRendering({ createCanvas: () => ({ getContext: () => shared }) })
    assert.equal(report.renderer, 'Apple M4')
    assert.deepEqual([reads, releases], [1, 1])
})

test('an unavailable canvas factory getter leaves the probe unavailable', () => {
    const report = detectSoftwareRendering({ get createCanvas() { throw Error('unavailable') } })
    assert.equal(report.webgl2, false)
})

test('invalid mode warnings ignore inherited array slots', () => {
    const proto = Object.create(Array.prototype)
    let reads = 0
    Object.defineProperty(proto, 0, { get() { reads++; return 'inherited' } })
    const original = console.warn
    const warnings = []
    try {
        console.warn = message => warnings.push(message)
        const report = resolveSoftwareRendering(Object.setPrototypeOf(new Array(1), proto))
        assert.equal(report.active, false)
    } finally {
        console.warn = original
    }
    assert.equal(warnings.length, 1)
    assert.equal(reads, 0)
})

test('a throwing getParameter getter preserves probe cleanup', () => {
    let released = 0
    const report = detectSoftwareRendering({
        createCanvas: () => ({ getContext: () => ({
            get getParameter() { throw Error('unavailable') },
            getExtension() { return { loseContext() { released++ } } },
        }) }),
    })
    assert.equal(report.webgl2, true)
    assert.equal(report.renderer, null)
    assert.equal(released, 2)
})
