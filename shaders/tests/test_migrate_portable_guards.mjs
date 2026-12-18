import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { convertEffects, unheldMembers, wrapperDrift, wrapperFor } from '../../scripts/migrate-portable-effects.mjs'

test('migrate-portable-effects rejects traversal effect IDs and guards null options, shapes, and module/instance inputs', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-migrate-guard-'))
    try {
        await assert.rejects(
            () => convertEffects(['../escape/evil'], { effectsRoot: tmp, shapes: new Map() }),
            /invalid effect ID/
        )
        await assert.rejects(
            () => convertEffects(['a/b/c'], { effectsRoot: tmp, shapes: new Map() }),
            /invalid effect ID/
        )
        assert.deepEqual(await convertEffects([], null), [])
        await assert.rejects(
            () => convertEffects(['synth/noise'], null),
            /already has a/i
        )
        assert.throws(() => wrapperFor('synth/noise', tmp, null), /shapes map is required/)
        assert.deepEqual(wrapperDrift({ effectsRoot: tmp, shapes: new Map() }), [])
        assert.deepEqual(unheldMembers(null, null, null), [])
        assert.deepEqual(unheldMembers({ default: {}, extra: 1 }, null, null), ['the named export extra'])
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
