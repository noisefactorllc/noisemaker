import test from 'node:test'
import assert from 'node:assert/strict'

import { agreementFingerprint } from '../../scripts/lib/agreement-source.mjs'
import { createStaticServer, safeJoin } from '../../shaders/scripts/serve.js'
import {
    parseCliArgs,
    resolveAwaitingSubstitutions,
    stripDerivedCaseFields,
} from '../../shaders/scripts/framing-corpus.mjs'

test('agreement-source.mjs explicitly rejects NUL bytes in root path', async () => {
    await assert.rejects(() => agreementFingerprint('/tmp/repo\0bad'), /without NUL bytes/i)
})

test('serve.js rejects NUL bytes in base and createStaticServer rootDir', () => {
    assert.equal(safeJoin('/tmp/root\0bad', 'index.html'), null)
    assert.throws(() => createStaticServer('/tmp/root\0bad'), /without NUL bytes/i)
})

test('framing-corpus.mjs rejects NUL-byte CLI paths and non-plain-object entry/options', () => {
    assert.throws(
        () => parseCliArgs(['cases', '--ports', '/tmp/ports\0bad', '--noisedeck', '/tmp/nd']),
        /without NUL bytes|NUL/i,
    )
    assert.throws(
        () => parseCliArgs(['verify', '--ports', '/tmp/ports', '--noisedeck', '/tmp/nd\0bad']),
        /without NUL bytes|NUL/i,
    )
    assert.throws(() => stripDerivedCaseFields(null), /plain object|entry object/i)
    assert.throws(() => stripDerivedCaseFields([]), /plain object|entry object/i)
    assert.throws(() => resolveAwaitingSubstitutions(null), /plain object|options object/i)
    assert.throws(() => resolveAwaitingSubstitutions([]), /plain object|options object/i)
})
