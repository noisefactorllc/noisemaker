import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    convertEffects,
    parseMigratePortableArgs,
    unheldMembers,
    wrapperDrift,
    wrapperFor,
} from '../../scripts/migrate-portable-effects.mjs'

function withArrayProtoProps(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc === undefined) delete Array.prototype[key]
            else Object.defineProperty(Array.prototype, key, desc)
        }
    }
}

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

test('migrate-portable-effects guards sparse argv, trailing Array.prototype lookahead, NUL --convert IDs, and non-plain shapes', async () => {
    withArrayProtoProps({ 0: '--check' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseMigratePortableArgs(sparse), TypeError)
    })

    withArrayProtoProps({ 1: 'polluted-effects-root' }, () => {
        assert.throws(() => parseMigratePortableArgs(['--effects-root']), /--effects-root needs a directory/)
    })

    withArrayProtoProps({ 1: 'synth/noise' }, () => {
        assert.throws(() => parseMigratePortableArgs(['--convert']), /--convert needs one or more/)
    })

    assert.throws(
        () => parseMigratePortableArgs(['--convert', 'synth/noise\0']),
        /NUL bytes/i,
    )

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-migrate-shape-guard-'))
    try {
        await assert.rejects(
            () => convertEffects(['synth/fake'], { effectsRoot: tmp, shapes: new Map([['synth/fake', []]]) }),
            /no export kind is recorded for it/,
        )
        await assert.rejects(
            () => convertEffects(['synth/fake'], { effectsRoot: tmp, shapes: new Map([['synth/fake', 'bad']]) }),
            /no export kind is recorded for it/,
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
