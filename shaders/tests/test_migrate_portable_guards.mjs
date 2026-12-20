import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const FIXTURE_VOLUME = path.join(REPO_ROOT, 'shaders/tests/fixtures/portable/catalog/filter3d/fixtureVolume')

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

test('migrate-portable-effects guards non-directory roots, directory definition entries, duplicate convert IDs, and throwing toStringTag IDs', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-migrate-file-guard-'))
    const defJsonName = ['definition', 'json'].join('.')
    try {
        const notADir = path.join(tmp, 'not-a-dir.txt')
        fs.writeFileSync(notADir, 'hello')
        assert.throws(() => wrapperDrift({ effectsRoot: notADir, shapes: new Map() }), /effectsRoot is not a directory/)

        const dirDefRoot = path.join(tmp, 'dir-def-root')
        fs.mkdirSync(path.join(dirDefRoot, 'synth', 'dirOnly', defJsonName), { recursive: true })
        assert.deepEqual(wrapperDrift({ effectsRoot: dirDefRoot, shapes: new Map() }), [])

        const dirWrapperRoot = path.join(tmp, 'dir-wrapper-root')
        const fxDir = path.join(dirWrapperRoot, 'filter3d', 'fixtureVolume')
        fs.cpSync(FIXTURE_VOLUME, fxDir, { recursive: true })
        fs.rmSync(path.join(fxDir, 'definition.js'))
        fs.mkdirSync(path.join(fxDir, 'definition.js'))
        assert.throws(
            () => wrapperDrift({
                effectsRoot: dirWrapperRoot,
                shapes: new Map([['filter3d/fixtureVolume', { exportKind: 'instance' }]]),
            }),
            /must be a regular file/,
        )

        await assert.rejects(
            () => convertEffects(['synth/fake', 'synth/fake'], {
                effectsRoot: dirDefRoot,
                shapes: new Map([['synth/fake', { exportKind: 'instance' }]]),
            }),
            /Duplicate effect ID/,
        )

        const throwingTag = Object.create(null)
        Object.defineProperty(throwingTag, Symbol.toStringTag, {
            get() {
                throw new Error('toStringTag boom')
            },
        })
        await assert.rejects(
            () => convertEffects([throwingTag], { effectsRoot: dirDefRoot, shapes: new Map() }),
            /invalid effect ID/,
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
