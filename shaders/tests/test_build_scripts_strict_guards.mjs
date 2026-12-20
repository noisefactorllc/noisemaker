import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as buildMod from '../../scripts/build.js'
const { buildModuleBundles, parseBuildArgs } = buildMod
import { buildCli, isDirectEntry as isBuildCliDirectEntry, parseBuildCliArgs } from '../../scripts/build-cli.js'
import { createSEAConfig, parseBuildStandaloneCliArgs } from '../../scripts/build-standalone-cli.js'

test('build.js rejects non-string CLI entries and NUL-byte distDir paths', () => {
    assert.throws(() => parseBuildArgs([123]), TypeError)
    assert.throws(() => parseBuildArgs([null]), TypeError)
    assert.throws(() => buildModuleBundles('/tmp/dist\0bad'), TypeError)
})

test('build-cli.js rejects non-string CLI entries with TypeError', () => {
    assert.throws(() => parseBuildCliArgs([123]), TypeError)
    assert.throws(() => parseBuildCliArgs([null]), TypeError)
    assert.throws(() => parseBuildCliArgs(['--unknown', 123]), TypeError)
    assert.throws(() => parseBuildCliArgs(['--unknown\0flag']), /without NUL bytes|NUL/i)
    const trailingSparse = ['--unknown', undefined]
    delete trailingSparse[1]
    Object.defineProperty(Array.prototype, 1, { value: '--extra', configurable: true, writable: true })
    try {
        assert.throws(() => parseBuildCliArgs(trailingSparse), TypeError)
    } finally {
        delete Array.prototype[1]
    }
})

test('build-cli.js guards isDirectEntry argv1 and preflights input/output paths before building', async () => {
    assert.equal(isBuildCliDirectEntry(123), false)
    assert.equal(isBuildCliDirectEntry(null), false)
    assert.equal(isBuildCliDirectEntry(''), false)
    assert.equal(isBuildCliDirectEntry('/tmp/build-cli\0.js'), false)

    await assert.rejects(() => buildCli(null), TypeError)
    await assert.rejects(() => buildCli([]), TypeError)
    await assert.rejects(() => buildCli({ entryPoint: '/tmp/a\0.js' }), TypeError)
    await assert.rejects(() => buildCli({ presetsDslPath: '   ' }), TypeError)
    await assert.rejects(() => buildCli({ cliDistDir: 42 }), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-build-cli-guards-'))
    try {
        const entryFile = path.join(tmp, 'cli-entry.js')
        const presetsFile = path.join(tmp, 'presets.dsl')
        const entryDir = path.join(tmp, 'entry-dir')
        const presetsDir = path.join(tmp, 'presets-dir')
        const fileDist = path.join(tmp, 'file-dist')
        fs.writeFileSync(entryFile, '#!/usr/bin/env node\nconsole.log(1)\n')
        fs.writeFileSync(presetsFile, '')
        fs.mkdirSync(entryDir)
        fs.mkdirSync(presetsDir)
        fs.writeFileSync(fileDist, 'not a dir\n')

        await assert.rejects(
            () => buildCli({ entryPoint: entryDir, presetsDslPath: presetsFile, cliDistDir: path.join(tmp, 'out-1') }),
            /CLI entry must be a regular file/i,
        )
        assert.equal(fs.existsSync(path.join(tmp, 'out-1')), false)

        await assert.rejects(
            () => buildCli({ entryPoint: entryFile, presetsDslPath: presetsDir, cliDistDir: path.join(tmp, 'out-2') }),
            /Preset DSL source must be a regular file/i,
        )
        assert.equal(fs.existsSync(path.join(tmp, 'out-2')), false)

        await assert.rejects(
            () => buildCli({ entryPoint: entryFile, presetsDslPath: presetsFile, cliDistDir: fileDist }),
            /cliDistDir exists and is not a directory/,
        )

        const blockedDist = path.join(tmp, 'blocked-dist')
        fs.mkdirSync(path.join(blockedDist, 'noisemaker-bundle.cjs'), { recursive: true })
        await assert.rejects(
            () => buildCli({ entryPoint: entryFile, presetsDslPath: presetsFile, cliDistDir: blockedDist }),
            /output path must not be a directory/,
        )

        const collisionDist = path.join(tmp, 'collision-dist')
        fs.mkdirSync(collisionDist)
        const collidingEntry = path.join(collisionDist, 'noisemaker-bundle.cjs')
        fs.writeFileSync(collidingEntry, 'console.log(1)\n')
        await assert.rejects(
            () => buildCli({ entryPoint: collidingEntry, presetsDslPath: presetsFile, cliDistDir: collisionDist }),
            /output path must not match input path/,
        )

        const okDist = path.join(tmp, 'ok-dist')
        await buildCli({ entryPoint: entryFile, presetsDslPath: presetsFile, cliDistDir: okDist })
        assert.equal(fs.statSync(path.join(okDist, 'noisemaker-bundle.cjs')).isFile(), true)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('build-standalone-cli.js rejects non-string CLI entries and NUL-byte SEA config paths', async () => {
    assert.throws(() => parseBuildStandaloneCliArgs([123]), TypeError)
    assert.throws(() => parseBuildStandaloneCliArgs([null]), TypeError)

    await assert.rejects(() => createSEAConfig('/tmp/a\0.cjs', '/tmp/a.blob', '/tmp/a.json'), TypeError)
    await assert.rejects(() => createSEAConfig('/tmp/a.cjs', '/tmp/a\0.blob', '/tmp/a.json'), TypeError)
    await assert.rejects(() => createSEAConfig('/tmp/a.cjs', '/tmp/a.blob', '/tmp/a\0.json'), TypeError)
})

test('build.js rejects file-backed distDir and directory-blocked bundle outputs without partial writes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-build-js-guards-'))
    try {
        const fileDist = path.join(tmp, 'file-dist')
        fs.writeFileSync(fileDist, 'not a dir\n')
        assert.throws(() => buildModuleBundles(fileDist), /distDir exists and is not a directory/)

        const esmDirBlocked = path.join(tmp, 'esm-blocked')
        fs.mkdirSync(path.join(esmDirBlocked, 'noisemaker.mjs'), { recursive: true })
        assert.throws(() => buildModuleBundles(esmDirBlocked), /output path must not be a directory/)
        assert.equal(fs.existsSync(path.join(esmDirBlocked, 'noisemaker.umd.js')), false)

        const umdDirBlocked = path.join(tmp, 'umd-blocked')
        fs.mkdirSync(path.join(umdDirBlocked, 'noisemaker.umd.js'), { recursive: true })
        assert.throws(() => buildModuleBundles(umdDirBlocked), /output path must not be a directory/)
        assert.equal(fs.existsSync(path.join(umdDirBlocked, 'noisemaker.mjs')), false)

        const okDist = path.join(tmp, 'ok-dist')
        buildModuleBundles(okDist)
        assert.equal(fs.statSync(path.join(okDist, 'noisemaker.mjs')).isFile(), true)
        assert.equal(fs.statSync(path.join(okDist, 'noisemaker.umd.js')).isFile(), true)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('build.js validates trailing CLI entries upfront and guards isDirectEntry argv1', () => {
    assert.throws(() => parseBuildArgs(['--unknown', 123]), TypeError)
    const trailingHole = ['--unknown', undefined]
    delete trailingHole[1]
    Object.defineProperty(Array.prototype, 1, { value: '--extra', configurable: true, writable: true })
    try {
        assert.throws(() => parseBuildArgs(trailingHole), TypeError)
    } finally {
        delete Array.prototype[1]
    }
    assert.throws(() => parseBuildArgs(['--unknown']), /Unknown argument: --unknown/)

    assert.equal(typeof buildMod.isDirectEntry, 'function')
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/build.js')
    assert.equal(buildMod.isDirectEntry(scriptPath), true)
    assert.equal(buildMod.isDirectEntry(''), false)
    assert.equal(buildMod.isDirectEntry(null), false)
    assert.equal(buildMod.isDirectEntry(123), false)
    assert.equal(buildMod.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(buildMod.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(buildMod.isDirectEntry(path.join(path.dirname(scriptPath), 'does-not-exist.js')), false)
})
