import test from 'node:test'
import assert from 'node:assert/strict'

import {
    compareExactRgbaFrames,
    injectShadersPragma,
} from '../../scripts/lib/w25-p3.mjs'

test('injectShadersPragma inserts shaders directive after multiline comma-continued search directive', () => {
    const multiline = [
        'search synth,',
        '  filter',
        'noise().write(o0)',
    ].join('\n')
    const injected = injectShadersPragma(multiline, '1')
    assert.equal(
        injected,
        [
            'search synth,',
            '  filter',
            'shaders 1',
            'noise().write(o0)',
        ].join('\n'),
    )
})

test('compareExactRgbaFrames rejects empty/invalid dimensions, null inputs/options, and NaN pixels', () => {
    assert.throws(() => compareExactRgbaFrames(null, new Uint8Array(4), { width: 1, height: 1 }), TypeError)
    assert.throws(() => compareExactRgbaFrames(new Uint8Array(0), new Uint8Array(0), { width: 0, height: 0, allowUniform: true }), /Invalid frame dimensions/)
    assert.throws(() => compareExactRgbaFrames(new Uint8Array(4), new Uint8Array(4), null), /Invalid frame dimensions/)
    assert.throws(
        () => compareExactRgbaFrames(
            [Number.NaN, 0, 0, 255],
            [0, 0, 0, 255],
            { width: 1, height: 1, allowUniform: true },
        ),
        /Non-finite RGBA sample/,
    )
    assert.throws(
        () => compareExactRgbaFrames(
            [0, 0, 0, 255],
            [0, Number.NaN, 0, 255],
            { width: 1, height: 1, allowUniform: true },
        ),
        /Non-finite RGBA sample/,
    )
})
