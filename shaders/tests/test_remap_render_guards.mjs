import assert from 'node:assert/strict'
import test from 'node:test'
import { reportRemapParity } from './helpers/remap-parity.mjs'

const pixel = Buffer.from([1, 2, 3, 255])

test('remap parity requires a rendered case', t => {
    t.mock.method(console, 'error', () => {})
    assert.equal(reportRemapParity([], { WebGL2: new Map(), WebGPU: new Map() }, []), 1)
})

function report(t, gl, gpu, failures = []) {
    const lines = []
    const record = line => lines.push(line)
    t.mock.method(console, 'log', record)
    t.mock.method(console, 'error', record)
    const frames = {
        WebGL2: new Map([['seam', gl]]),
        WebGPU: new Map([['seam', gpu]]),
    }
    const status = reportRemapParity([{ name: 'seam' }], frames, failures)
    return { status, failures, output: lines.join('\n') }
}

for (const [reason, gl, gpu] of [
    ['missing WebGL2 captures', undefined, [pixel]],
    ['missing WebGPU captures', [pixel], undefined],
    ['empty captures', [], []],
    ['unequal capture counts', [pixel], [pixel, pixel]],
    ['missing frame', [pixel], [undefined]],
    ['empty frames', [Buffer.alloc(0)], [Buffer.alloc(0)]],
    ['unequal frame sizes', [pixel], [Buffer.concat([pixel, pixel])]],
    ['different pixels', [pixel], [Buffer.alloc(4)]],
]) {
    test('remap parity fails on ' + reason, t => {
        const { status, failures, output } = report(t, gl, gpu)
        assert.equal(status, 1)
        assert.deepEqual(failures, ['parity/seam'])
        assert.match(output, /FAIL parity +seam/)
        assert.doesNotMatch(output, /PASS parity|exact GLSL\/WGSL parity/)
    })
}

test('a failed backend cannot produce a second failure or a parity pass', t => {
    const { status, failures, output } = report(t, [], [], ['WebGL2/seam'])
    assert.equal(status, 1)
    assert.deepEqual(failures, ['WebGL2/seam'])
    assert.match(output, /SKIP parity +seam/)
    assert.doesNotMatch(output, /PASS parity|exact GLSL\/WGSL parity/)
})

test('complete identical captures report exact parity', t => {
    const { status, failures, output } = report(t, [pixel, pixel], [pixel, Buffer.from(pixel)])
    assert.equal(status, 0)
    assert.deepEqual(failures, [])
    assert.match(output, /exact GLSL\/WGSL parity/)
})
