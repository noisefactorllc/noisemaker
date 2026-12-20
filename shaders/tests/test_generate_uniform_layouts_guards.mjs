import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { fileURLToPath } from 'node:url'

import * as uniformLayouts from '../scripts/generate_uniform_layouts.js'
import {
    EFFECTS_ROOT,
    findAllEffects,
    formatLayouts,
    parseGenerateUniformLayoutsArgs,
    parseUniformLayout,
    processEffect,
} from '../scripts/generate_uniform_layouts.js'

test('generate_uniform_layouts resolves real shaders/effects root and finds catalog effects without executing CLI on import', () => {
    assert.equal(fs.existsSync(EFFECTS_ROOT), true)
    assert.equal(EFFECTS_ROOT.endsWith(path.join('shaders', 'effects')), true)
    const effects = findAllEffects()
    assert.ok(effects.includes('synth/noise'))
})

test('parseUniformLayout strips WGSL line and block comments and guards non-string input', () => {
    assert.deepEqual(parseUniformLayout(null), {})
    const wgsl = `
        // let ghost = uniforms.data[0].x;
        /* let blockGhost: vec4<f32> = uniforms.data[1]; */
        let realVal = uniforms.data[2].xy;
        let fullVec: vec4<f32> = uniforms.data[3];
    `
    assert.deepEqual(parseUniformLayout(wgsl), {
        realVal: { slot: 2, components: 'xy' },
        fullVec: { slot: 3, components: 'xyzw' },
    })
})

test('processEffect rejects traversal or malformed effect IDs and parses valid temp WGSL layouts', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-uniform-layouts-'))
    try {
        assert.equal(processEffect('../escape/evil', tmp), null)
        assert.equal(processEffect('missingSlash', tmp), null)
        assert.equal(processEffect(null, tmp), null)

        const wgslDir = path.join(tmp, 'testNs', 'testFx', 'wgsl')
        fs.mkdirSync(wgslDir, { recursive: true })
        fs.writeFileSync(path.join(wgslDir, 'passA.wgsl'), 'let speed = uniforms.data[0].x;\n')
        const res = processEffect('testNs/testFx', tmp)
        assert.ok(res)
        assert.deepEqual(res.programs.passA, { speed: { slot: 0, components: 'x' } })
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('generate_uniform_layouts compares slots/components across passes, formats non-string IDs safely, handles __proto__ files, and validates slots', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-uniform-layouts-strict-'))
    try {
        // Non-string effectIds that throw on template coercion must return null cleanly
        assert.equal(processEffect(Symbol('fx'), tmp), null)
        assert.equal(processEffect(Object.create(null), tmp), null)

        // Two passes with identical variable names at different slots/components must NOT be marked identical
        const diffDir = path.join(tmp, 'testNs', 'diffPasses', 'wgsl')
        fs.mkdirSync(diffDir, { recursive: true })
        fs.writeFileSync(path.join(diffDir, 'passA.wgsl'), 'let speed = uniforms.data[0].x;\n')
        fs.writeFileSync(path.join(diffDir, 'passB.wgsl'), 'let speed = uniforms.data[2].z;\n')
        // Subdirectory ending in .wgsl must be ignored instead of throwing EISDIR
        fs.mkdirSync(path.join(diffDir, 'nested.wgsl'))
        const diffRes = processEffect('testNs/diffPasses', tmp)
        assert.ok(diffRes)
        assert.equal(diffRes.isSingleProgram, false)
        assert.equal(diffRes.areLayoutsIdentical, false)

        // Two passes with identical slots/components declared in different orders MUST be marked identical
        const sameDir = path.join(tmp, 'testNs', 'samePasses', 'wgsl')
        fs.mkdirSync(sameDir, { recursive: true })
        fs.writeFileSync(path.join(sameDir, 'passA.wgsl'), 'let alpha = uniforms.data[0].x;\nlet beta = uniforms.data[0].y;\n')
        fs.writeFileSync(path.join(sameDir, 'passB.wgsl'), 'let beta = uniforms.data[0].y;\nlet alpha = uniforms.data[0].x;\n')
        const sameRes = processEffect('testNs/samePasses', tmp)
        assert.ok(sameRes)
        assert.equal(sameRes.isSingleProgram, false)
        assert.equal(sameRes.areLayoutsIdentical, true)

        // __proto__.wgsl and double-suffix names must be stored safely as own properties
        const edgeDir = path.join(tmp, 'testNs', 'edgeNames', 'wgsl')
        fs.mkdirSync(edgeDir, { recursive: true })
        fs.writeFileSync(path.join(edgeDir, '__proto__.wgsl'), 'let gain = uniforms.data[0].x;\n')
        fs.writeFileSync(path.join(edgeDir, 'a.wgsl.wgsl'), 'let gain = uniforms.data[0].x;\n')
        const edgeRes = processEffect('testNs/edgeNames', tmp)
        assert.ok(edgeRes)
        assert.equal(Object.hasOwn(edgeRes.programs, '__proto__'), true)
        assert.equal(Object.hasOwn(edgeRes.programs, 'a.wgsl'), true)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    // formatLayouts must reject missing, negative, fractional, NaN, BigInt, or Symbol slots
    for (const badSlot of [undefined, null, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '0', 0n, Symbol('s')]) {
        assert.throws(
            () => formatLayouts({
                programs: { main: { gain: { slot: badSlot, components: 'x' } } },
                isSingleProgram: true,
                areLayoutsIdentical: true,
            }),
            TypeError,
        )
    }
})

test('generate_uniform_layouts skips empty-stem .wgsl dotfiles, guards file roots/dirs, ignores directory definitions, and validates swizzle components', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-uniform-layouts-files-'))
    const defJsonName = ['definition', 'json'].join('.')
    try {
        // Non-directory effectsRoot must return [] instead of throwing ENOTDIR
        const notADir = path.join(tmp, 'not-a-dir.txt')
        fs.writeFileSync(notADir, 'hello')
        assert.deepEqual(findAllEffects(notADir), [])

        // Effect directory whose only definition entry is a directory must not be listed
        const root = path.join(tmp, 'effects')
        fs.mkdirSync(path.join(root, 'synth', 'dirOnlyJson', defJsonName), { recursive: true })
        fs.mkdirSync(path.join(root, 'synth', 'dirOnlyJs', 'definition.js'), { recursive: true })
        const realFxDir = path.join(root, 'synth', 'realFx')
        fs.mkdirSync(path.join(realFxDir, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(realFxDir, defJsonName), '{}')
        // File at effectDir path must return null cleanly
        fs.writeFileSync(path.join(root, 'synth', 'fileFx'), 'not a dir')

        assert.deepEqual(findAllEffects(root), ['synth/realFx'])
        assert.equal(processEffect('synth/fileFx', root), null)

        // Empty-stem .wgsl dotfile must be ignored instead of creating an empty "" program key
        fs.writeFileSync(path.join(realFxDir, 'wgsl', '.wgsl'), 'let bad = uniforms.data[0].x;\n')
        fs.writeFileSync(path.join(realFxDir, 'wgsl', 'main.wgsl'), 'let speed = uniforms.data[0].x;\n')
        const res = processEffect('synth/realFx', root)
        assert.ok(res)
        assert.deepEqual(Object.keys(res.programs), ['main'])
        assert.equal(res.isSingleProgram, true)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    for (const badComp of ['rgb', 'xyzwa', 'x1', ' ', "x'; //"]) {
        assert.throws(
            () => formatLayouts({
                programs: { main: { gain: { slot: 0, components: badComp } } },
                isSingleProgram: true,
                areLayoutsIdentical: true,
            }),
            TypeError,
        )
    }
})

test('generate_uniform_layouts rejects NUL shader source, skips unsafe slots and >4-char swizzles, and rejects NUL/newline layout names', () => {
    assert.throws(
        () => parseUniformLayout('let speed = uniforms.data[0].x;\0'),
        (err) => err instanceof TypeError && /NUL/i.test(err.message),
    )

    const parsed = parseUniformLayout([
        'let hugeSwiz = uniforms.data[99999999999999999999].x;',
        'let wideSwiz = uniforms.data[0].xyzwx;',
        'let hugeVec: vec4<f32> = uniforms.data[99999999999999999999];',
        'let okSwiz = uniforms.data[1].xy;',
        'let okVec: vec4<f32> = uniforms.data[2];',
    ].join('\n'))
    assert.deepEqual(parsed, {
        okSwiz: { slot: 1, components: 'xy' },
        okVec: { slot: 2, components: 'xyzw' },
    })

    for (const badName of ['', 'bad\0name', 'bad\nname', 'bad\rname']) {
        assert.throws(
            () => formatLayouts({
                programs: { main: { [badName]: { slot: 0, components: 'x' } } },
                isSingleProgram: true,
                areLayoutsIdentical: true,
            }),
            TypeError,
        )
        assert.throws(
            () => formatLayouts({
                programs: { [badName]: { gain: { slot: 0, components: 'x' } } },
                isSingleProgram: true,
                areLayoutsIdentical: true,
            }),
            TypeError,
        )
    }
})

test('generate_uniform_layouts rejects non-identifier or __proto__ layout keys, malformed CLI effect IDs, and non-string isDirectEntry values', () => {
    for (const badIdent of ['   ', '123bad', 'foo bar', 'a: 1, b', 'a.wgsl', '__proto__']) {
        const badUniformLayout = {}
        Object.defineProperty(badUniformLayout, badIdent, {
            value: { slot: 0, components: 'x' },
            enumerable: true,
            writable: true,
            configurable: true,
        })
        assert.throws(
            () => formatLayouts({
                programs: { main: badUniformLayout },
                isSingleProgram: true,
                areLayoutsIdentical: true,
            }),
            TypeError,
        )

        const badPrograms = {}
        Object.defineProperty(badPrograms, badIdent, {
            value: { gain: { slot: 0, components: 'x' } },
            enumerable: true,
            writable: true,
            configurable: true,
        })
        assert.throws(
            () => formatLayouts({
                programs: badPrograms,
                isSingleProgram: false,
                areLayoutsIdentical: false,
            }),
            TypeError,
        )
    }

    const formatted = formatLayouts({
        programs: {
            passA: { gain_1: { slot: 0, components: 'x' } },
            passB: { $scale: { slot: 1, components: 'xy' } },
        },
        isSingleProgram: false,
        areLayoutsIdentical: false,
    })
    assert.ok(formatted.includes('passA:'))
    assert.ok(formatted.includes('gain_1:'))
    assert.ok(formatted.includes('$scale:'))

    for (const badId of ['../escape/evil', 'missingSlash', 'a/b/c', 'synth/noise bad']) {
        assert.throws(() => parseGenerateUniformLayoutsArgs([badId]), /Invalid effect ID/)
    }
    assert.deepEqual(
        parseGenerateUniformLayoutsArgs(['classicNoisedeck/bit_effects-2']),
        { all: false, effectId: 'classicNoisedeck/bit_effects-2' },
    )

    assert.equal(typeof uniformLayouts.isDirectEntry, 'function')
    assert.equal(uniformLayouts.isDirectEntry(123), false)
    assert.equal(uniformLayouts.isDirectEntry({}), false)
    assert.equal(uniformLayouts.isDirectEntry(Symbol('entry')), false)
    assert.equal(uniformLayouts.isDirectEntry(''), false)
    assert.equal(uniformLayouts.isDirectEntry(null), false)
    const scriptPath = fileURLToPath(new URL('../scripts/generate_uniform_layouts.js', import.meta.url))
    assert.equal(uniformLayouts.isDirectEntry(scriptPath), true)
    assert.equal(uniformLayouts.isDirectEntry(fileURLToPath(import.meta.url)), false)
})
