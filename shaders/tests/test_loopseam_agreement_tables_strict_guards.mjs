import test from 'node:test'
import assert from 'node:assert/strict'

import { parseLoopSeamArgs } from '../../scripts/loop-seam.mjs'
import { parseCliArgs, parseCommaList } from '../../scripts/cross-backend-agreement.mjs'
import {
    describeSchemaNode,
    parseGeneratePortableTablesArgs,
} from '../../shaders/scripts/generate-portable-tables.mjs'

test('loop-seam.mjs rejects duplicate flags and NUL-byte program or output paths', () => {
    assert.throws(() => parseLoopSeamArgs(['a.dsl', '--backend', 'webgl2', '--backend', 'webgpu']), /once|duplicate/i)
    assert.throws(() => parseLoopSeamArgs(['a.dsl', '--size', '64x64', '--size', '32x32']), /once|duplicate/i)
    assert.throws(() => parseLoopSeamArgs(['a.dsl', '--frames', '10', '--frames', '20']), /once|duplicate/i)
    assert.throws(() => parseLoopSeamArgs(['a.dsl', '--warmup-loops', '0', '--warmup-loops', '1']), /once|duplicate/i)
    assert.throws(() => parseLoopSeamArgs(['a.dsl', '--out', '/tmp/a', '--out', '/tmp/b']), /once|duplicate/i)
    assert.throws(() => parseLoopSeamArgs(['a\0.dsl']), /without NUL bytes|NUL/i)
    assert.throws(() => parseLoopSeamArgs(['a.dsl', '--out', '/tmp/out\0bad']), /without NUL bytes|NUL/i)
})

test('cross-backend-agreement.mjs rejects duplicate flags and NUL-byte filter entries', () => {
    assert.throws(() => parseCliArgs(['--effects', 'synth/noise', '--effects', 'synth/solid']), /once|duplicate/i)
    assert.throws(() => parseCliArgs(['--cases', 'default', '--cases', 'alt']), /once|duplicate/i)
    assert.throws(() => parseCliArgs(['--list', '--list']), /once|duplicate/i)
    assert.throws(() => parseCommaList('synth/noise\0bad', '--effects'), /without NUL bytes|NUL/i)
})

test('generate-portable-tables.mjs rejects duplicate --check flags and array additionalProperties', () => {
    assert.throws(() => parseGeneratePortableTablesArgs(['--check', '--check']), /once|duplicate/i)
    assert.throws(() => describeSchemaNode({ type: 'object', additionalProperties: [] }), TypeError)
})
