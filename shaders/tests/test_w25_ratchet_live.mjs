#!/usr/bin/env node
/**
 * Live W25 wave-file and git-backed ratchet check on the real checkout.
 * Runs inside test:shaders:portable where CI checks out full git history
 * (fetch-depth: 0) and fails closed on a shallow clone.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { prepareHubEffects } from '../../scripts/prepare-hub-effects.mjs'

import {
    REPO_ROOT,
    W25_WAVES_RELATIVE,
    findLastBoundaryCommit,
    validateW25Ratchet,
} from '../../scripts/lib/w25-waves.mjs'
import { checkW25WavesFile } from '../scripts/generate-w25-waves.mjs'

test('live checkout W25 wave file and full-history ratchet pass', async () => {
    const catalog = await prepareHubEffects()
    const check = await checkW25WavesFile(REPO_ROOT, W25_WAVES_RELATIVE)
    assert.equal(check.ok, true, check.reason)

    const boundary = findLastBoundaryCommit(REPO_ROOT)
    assert.ok(boundary, 'W25 history must identify a wave boundary')
    const document = JSON.parse(execFileSync('git', ['show', `${boundary}:${W25_WAVES_RELATIVE}`], { cwd: REPO_ROOT }))
    assert.ok(Object.hasOwn(document, 'through'), 'The boundary must contain the wave marker')

    const problems = await validateW25Ratchet(REPO_ROOT, catalog)
    assert.deepEqual(problems, [])
})
