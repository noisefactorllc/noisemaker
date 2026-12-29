import assert from 'node:assert/strict'
import test from 'node:test'

import { pinCaseErrors, withGpuBaseline } from '../scripts/pin-baselines.mjs'
import { childPath, generatedText } from '../scripts/script-files.mjs'
import { parseRunPinChecksArgs } from '../scripts/run-pin-checks.mjs'

test('withGpuBaseline snapshots resolution coordinates once when comparing existing baselines', () => {
    let leftReads = 0
    const leftRes = [64, 64]
    Object.defineProperty(leftRes, 0, {
        enumerable: true,
        configurable: true,
        get() {
            leftReads += 1
            return leftReads === 1 ? 64 : -1
        },
    })

    let rightReads = 0
    const rightRes = [64, 64]
    Object.defineProperty(rightRes, 0, {
        enumerable: true,
        configurable: true,
        get() {
            rightReads += 1
            return rightReads === 1 ? 64 : 999
        },
    })

    const existing = {
        case: 'synth/noise',
        resolution: leftRes,
        baselines: { 'GPU-A': { webgl2: { sha256: 'a' }, webgpu: { sha256: 'b' } } },
    }
    const updated = withGpuBaseline(existing, {
        case: 'synth/noise',
        resolution: rightRes,
        gpu: 'GPU-B',
        webgl2: { sha256: 'c' },
        webgpu: { sha256: 'd' },
    })

    assert.equal(leftReads, 1)
    assert.equal(rightReads, 1)
    assert.ok(Object.hasOwn(updated.baselines, 'GPU-A'))
    assert.ok(Object.hasOwn(updated.baselines, 'GPU-B'))
})

test('pinCaseErrors snapshots otherFields, parity fields, control, and audio once including non-enumerable own fields', () => {
    let otherReads = 0
    const otherFields = ['note']
    Object.defineProperty(otherFields, 0, {
        enumerable: true,
        configurable: true,
        get() {
            otherReads += 1
            return otherReads === 1 ? 'note' : 'other'
        },
    })

    let dslReads = 0
    let controlReads = 0
    let audioReads = 0
    const pinCase = {
        effects: ['synth/noise'],
        surface: 'o0',
        resolution: [64, 64],
        note: 'ok',
        get dsl() {
            dslReads += 1
            return dslReads === 1 ? 'search synth\nnoise().write(o0)\nrender(o0)' : ''
        },
        get control() {
            controlReads += 1
            return controlReads === 1 ? undefined : 'invalid-control'
        },
        get audio() {
            audioReads += 1
            return audioReads === 1 ? 'ramps' : 'invalid-audio'
        },
    }

    assert.deepEqual(pinCaseErrors(pinCase, 'synth/noise', otherFields), [])
    assert.equal(otherReads, 1)
    assert.equal(dslReads, 1)
    assert.equal(controlReads, 1)
    assert.equal(audioReads, 1)

    let badAudioReads = 0
    const badAudioCase = {
        effects: ['synth/noise'],
        dsl: 'search synth\nnoise().write(o0)\nrender(o0)',
        surface: 'o0',
        resolution: [64, 64],
    }
    Object.defineProperty(badAudioCase, 'audio', {
        enumerable: false,
        configurable: true,
        get() {
            badAudioReads += 1
            return badAudioReads === 1 ? 'sine' : 'ramps'
        },
    })
    const audioErrors = pinCaseErrors(badAudioCase, 'synth/noise')
    assert.equal(badAudioReads, 1)
    assert.match(audioErrors.join(' '), /pin case audio must be "ramps", not "sine"/)

    let nonEnumDslReads = 0
    const nonEnumCase = {
        effects: ['synth/noise'],
        surface: 'o0',
        resolution: [64, 64],
    }
    Object.defineProperty(nonEnumCase, 'dsl', {
        enumerable: false,
        configurable: true,
        get() {
            nonEnumDslReads += 1
            return nonEnumDslReads === 1 ? 'search synth\nnoise().write(o0)\nrender(o0)' : ''
        },
    })
    assert.deepEqual(pinCaseErrors(nonEnumCase, 'synth/noise'), [])
    assert.equal(nonEnumDslReads, 1)
})

test('script-files childPath and generatedText reject empty, blank, NUL, and non-string paths', () => {
    for (const bad of ['', '   ', '/tmp/bad\0path', null, undefined, 42]) {
        assert.throws(() => childPath(bad, 'file.json'), TypeError)
        assert.throws(() => generatedText(bad), TypeError)
    }
})

test('parseRunPinChecksArgs reads each CLI entry once', () => {
    let arg0Reads = 0
    const args = ['--unknown']
    Object.defineProperty(args, 0, {
        enumerable: true,
        configurable: true,
        get() {
            arg0Reads += 1
            return arg0Reads === 1 ? '--first-read' : '--second-read'
        },
    })
    assert.throws(() => parseRunPinChecksArgs(args), /Unknown argument: --first-read/)
    assert.equal(arg0Reads, 1)
})
