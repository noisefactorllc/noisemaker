#!/usr/bin/env node
/**
 * Live W25 wave-file and git-backed ratchet check on the real checkout.
 * Runs inside test:shaders:portable where CI checks out full git history
 * (fetch-depth: 0) and fails closed on a shallow clone.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    REPO_ROOT,
    W25_WAVES_RELATIVE,
    validateW25Ratchet,
} from '../../scripts/lib/w25-waves.mjs'
import { checkW25WavesFile } from '../scripts/generate-w25-waves.mjs'

test('live checkout W25 wave file and full-history ratchet pass', async () => {
    const check = await checkW25WavesFile(REPO_ROOT, W25_WAVES_RELATIVE)
    assert.equal(check.ok, true, check.reason)

    const problems = await validateW25Ratchet(REPO_ROOT)
    assert.deepEqual(problems, [])
})
