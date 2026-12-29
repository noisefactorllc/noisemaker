import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as stabilityDocsMod from '../scripts/generate-stability-docs.mjs'

const {
    documentationFiles,
    experimentalPage,
    featureEntry,
    fillRegions,
    generateFrom,
    parseGenerateStabilityDocsArgs,
    readDocumentation,
    readProse,
    regionBody,
} = stabilityDocsMod
import {
    findAllEffects,
    formatLayouts,
    parseGenerateUniformLayoutsArgs,
    parseUniformLayout,
    processEffect,
} from '../scripts/generate_uniform_layouts.js'
import {
    discreteIntProblems,
    scanCatalogFloatHashes,
} from '../../scripts/check-w25-integer-math.mjs'

test('generate-stability-docs validates CLI flags, root paths, prose JSON shape, and map/features inputs', () => {
    assert.deepEqual(parseGenerateStabilityDocsArgs([]), { check: false })
    assert.deepEqual(parseGenerateStabilityDocsArgs(['--check']), { check: true })
    assert.throws(() => parseGenerateStabilityDocsArgs('--check'), TypeError)
    assert.throws(() => parseGenerateStabilityDocsArgs(null), TypeError)
    assert.throws(() => parseGenerateStabilityDocsArgs(['--chek']), /Unknown argument/)

    assert.throws(() => documentationFiles(''), TypeError)
    assert.throws(() => documentationFiles(null), TypeError)
    assert.throws(() => readDocumentation(''), TypeError)
    assert.throws(() => readDocumentation(null), TypeError)
    assert.throws(() => readProse(''), TypeError)
    assert.throws(() => readProse(null), TypeError)
    assert.throws(() => experimentalPage({}, null), TypeError)
    assert.throws(() => experimentalPage({}, []), TypeError)
    assert.throws(() => generateFrom(null, {}), TypeError)
    assert.throws(() => generateFrom('bad', {}), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-stability-prose-'))
    try {
        const docsDir = path.join(tmp, 'docs', 'shaders')
        fs.mkdirSync(docsDir, { recursive: true })
        fs.writeFileSync(path.join(docsDir, 'experimental-features.json'), '[]\n')
        assert.throws(() => readProse(tmp), /object/i)

        fs.writeFileSync(path.join(docsDir, 'experimental-features.json'), '{"feat": null}\n')
        assert.throws(() => readProse(tmp), /object/i)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('generate-stability-docs skips .rst directories, rejects directory targets, and validates readProse page objects', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-stability-files-'))
    try {
        const docsDir = path.join(tmp, 'docs', 'shaders')
        fs.mkdirSync(docsDir, { recursive: true })
        fs.writeFileSync(path.join(docsDir, 'scene.rst'), 'Scene\n')
        fs.mkdirSync(path.join(docsDir, 'subdir.rst'))
        fs.writeFileSync(path.join(tmp, 'README.md'), 'Readme\n')
        fs.writeFileSync(path.join(tmp, 'llms.txt'), 'llms\n')
        fs.writeFileSync(path.join(tmp, 'llms-full.txt'), 'llms-full\n')

        assert.deepEqual(
            documentationFiles(tmp),
            ['docs/shaders/scene.rst', 'README.md', 'llms.txt', 'llms-full.txt'],
        )
        const texts = readDocumentation(tmp)
        assert.equal(texts.get('docs/shaders/scene.rst'), 'Scene\n')
        assert.equal(texts.get('docs/shaders/experimental.rst'), '')

        fs.mkdirSync(path.join(docsDir, 'experimental.rst'))
        assert.throws(() => readDocumentation(tmp), /regular file/)
        fs.rmSync(path.join(docsDir, 'experimental.rst'), { recursive: true, force: true })

        fs.rmSync(path.join(tmp, 'README.md'))
        fs.mkdirSync(path.join(tmp, 'README.md'))
        assert.throws(() => readDocumentation(tmp), /regular file/)

        const prosePath = path.join(docsDir, 'experimental-features.json')
        fs.mkdirSync(prosePath)
        assert.throws(() => readProse(tmp), /regular file/)
        fs.rmSync(prosePath, { recursive: true, force: true })

        for (const badPage of [
            undefined,
            null,
            [],
            'not-an-object',
            { label: '', url: 'https://example.invalid' },
            { label: 'feat-label', url: '   ' },
            { label: 123, url: 'https://example.invalid' },
        ]) {
            const entry = { title: 'Feature', does: 'Does something.' }
            if (badPage !== undefined) entry.page = badPage
            fs.writeFileSync(prosePath, `${JSON.stringify({ feat: entry })}\n`)
            assert.throws(() => readProse(tmp), /page/)
        }

        fs.writeFileSync(
            prosePath,
            `${JSON.stringify({
                feat: {
                    title: 'Feature',
                    does: 'Does something.',
                    page: { label: 'feat-label', url: 'https://example.invalid/feat' },
                },
            })}\n`,
        )
        const parsed = readProse(tmp)
        assert.equal(parsed.feat.page.label, 'feat-label')
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('generate-stability-docs validates file, id/key, and optional limits/guideLimits types', () => {
    const validProse = {
        feat: {
            title: 'Feature',
            does: 'Does something.',
            page: { label: 'feat-label', url: 'https://example.invalid/feat' },
        },
    }
    const nullProto = Object.create(null)

    for (const badFile of [null, undefined, '', '   ', 123, Symbol('f'), nullProto]) {
        assert.throws(() => featureEntry(badFile, 'feat', validProse), { name: 'TypeError', message: /file/i })
        assert.throws(() => regionBody(badFile, 'experimental-features', validProse, {}), { name: 'TypeError', message: /file/i })
        assert.throws(() => fillRegions(badFile, 'plain text', validProse, {}), { name: 'TypeError', message: /file/i })
    }

    for (const badId of [null, undefined, '', '   ', 123, Symbol('id'), nullProto]) {
        assert.throws(() => featureEntry('docs/shaders/experimental.rst', badId, validProse), { name: 'TypeError', message: /id/i })
        assert.throws(() => regionBody('README.md', badId, validProse, {}), { name: 'TypeError', message: /key/i })
    }

    // Non-string limits on .rst and non-string guideLimits/limits on .md must throw TypeError
    assert.throws(
        () => featureEntry('docs/shaders/experimental.rst', 'feat', {
            feat: { ...validProse.feat, limits: 42 },
        }),
        { name: 'TypeError', message: /limits/i },
    )
    assert.throws(
        () => featureEntry('README.md', 'feat', {
            feat: { ...validProse.feat, limits: nullProto },
        }),
        { name: 'TypeError', message: /limits/i },
    )
    assert.throws(
        () => featureEntry('README.md', 'feat', {
            feat: { ...validProse.feat, guideLimits: Symbol('lim') },
        }),
        { name: 'TypeError', message: /guideLimits/i },
    )
    assert.throws(
        () => featureEntry('README.md', 'feat', {
            feat: { ...validProse.feat, guideLimits: 123 },
        }),
        { name: 'TypeError', message: /guideLimits/i },
    )
})

test('uniform layout reads integer casts around rounded components', () => {
    assert.deepEqual(parseUniformLayout('let n = i32(round(uniforms.data[2u].y));'), { n: { slot: 2, components: 'y' } })
})

test('uniform layout reads hexadecimal integer slots with and without swizzles', () => {
    const source = [
        'let gain = uniforms.data[0xAu].y;',
        'let color: vec4f = uniforms.data[0Xbi];',
        'let raw: vec4<f32> = uniforms.data[0x10];',
        'let invalid = uniforms.data[0x2.0p0].w;',
    ].join('\n')
    assert.deepEqual(parseUniformLayout(source), {
        gain: { slot: 10, components: 'y' },
        color: { slot: 11, components: 'xyzw' },
        raw: { slot: 16, components: 'xyzw' },
    })
})

test('uniform layout reads vec4f and typed decimal indices without losing swizzles', () => {
    const source = [
        'let color: vec4f = uniforms.data[2u];',
        'let pos: vec4<f32> = uniforms.data[ 3i ];',
        'let gain = uniforms.data[4u].y;',
        'let tint: vec4f = uniforms.data[5i] /* channels */ .wzyx;',
        'let wrong: vec4f = uniforms.data[6f];',
    ].join('\r')
    assert.deepEqual(parseUniformLayout(source), {
        color: { slot: 2, components: 'xyzw' },
        pos: { slot: 3, components: 'xyzw' },
        gain: { slot: 4, components: 'y' },
        tint: { slot: 5, components: 'wzyx' },
    })
})

test('uniform layout generation ignores nested WGSL comments and keeps declarations after line comments', () => {
    for (const ending of ['\r', '\r\n', '\n']) {
        const source = [
            '// controls',
            'let gain = uniforms.data[0].x; // /*',
            'let exposure = uniforms.data[2].w; // */',
            '/* outer /* inner */ let ghost = uniforms.data[0].y; */',
        ].join(ending)
        assert.deepEqual(parseUniformLayout(source), {
            gain: { slot: 0, components: 'x' },
            exposure: { slot: 2, components: 'w' },
        })
    }
})

test('uniform layout generation preserves a typed vector swizzle beside an unswizzled vector', () => {
    const source = 'let color: vec4<f32> = uniforms.data[3].wzyx;\nlet raw: vec4<f32> = uniforms.data[4];'
    assert.deepEqual(parseUniformLayout(source), {
        color: { slot: 3, components: 'wzyx' },
        raw: { slot: 4, components: 'xyzw' },
    })
})

test('uniform layout generation keeps swizzles separated by comments', () => {
    assert.deepEqual(parseUniformLayout('let tint = uniforms.data[1]/* tint */. /* RGB */ xyz;'), {
        tint: { slot: 1, components: 'xyz' },
    })
})

test('uniform layout formatting sorts and emits the values it validated', () => {
    let slotReads = 0
    let componentReads = 0
    const gain = {
        get slot() { return ++slotReads === 1 ? 2 : NaN },
        get components() { return ++componentReads === 1 ? 'xy' : 'xz' },
    }
    const programs = { main: { offset: { slot: 2, components: 'z' }, gain } }
    const output = formatLayouts({ programs, isSingleProgram: true })
    assert.match(output, /gain: \{ slot: 2, components: 'xy' \}.*offset:/s)
    assert.equal(slotReads, 1)
    assert.equal(componentReads, 1)
})

test('uniform layout formatting rejects swizzles the packed uniform writer cannot represent', () => {
    for (const components of ['wzyx', 'xz', 'xx']) {
        const programs = { main: { color: { slot: 3, components } } }
        assert.throws(() => formatLayouts({ programs, isSingleProgram: true }), /Invalid uniform layout spec for color/)
    }
    const programs = { main: { color: { slot: 3, components: 'yzw' } } }
    assert.match(formatLayouts({ programs, isSingleProgram: true }), /components: 'yzw'/)
})

test('generate_uniform_layouts validates CLI args, roots, formatLayouts inputs, and own __proto__ properties', () => {
    assert.deepEqual(parseGenerateUniformLayoutsArgs(['--all']), { all: true, effectId: null })
    assert.deepEqual(parseGenerateUniformLayoutsArgs(['synth/noise']), { all: false, effectId: 'synth/noise' })
    assert.throws(() => parseGenerateUniformLayoutsArgs('--all'), TypeError)
    assert.throws(() => parseGenerateUniformLayoutsArgs(null), TypeError)
    assert.throws(() => parseGenerateUniformLayoutsArgs([]), /Usage:/)
    assert.throws(() => parseGenerateUniformLayoutsArgs(['--bogus']), /Unknown argument/)
    assert.throws(() => parseGenerateUniformLayoutsArgs(['--all', 'extra']), /Unexpected extra argument/)
    assert.throws(() => parseGenerateUniformLayoutsArgs(['synth/noise', 'extra']), /Unexpected extra argument/)

    const layout = parseUniformLayout('let __proto__ = uniforms.data[0].x;\nlet gain = uniforms.data[0].y;\n')
    assert.equal(Object.getPrototypeOf(layout), Object.prototype)
    assert.equal(Object.hasOwn(layout, '__proto__'), true)
    assert.deepEqual(layout['__proto__'], { slot: 0, components: 'x' })
    assert.deepEqual(layout.gain, { slot: 0, components: 'y' })

    assert.throws(() => processEffect('synth/noise', ''), TypeError)
    assert.throws(() => processEffect('synth/noise', null), TypeError)
    assert.throws(() => findAllEffects(''), TypeError)
    assert.throws(() => findAllEffects(null), TypeError)
    assert.throws(() => formatLayouts(null), TypeError)
    assert.throws(() => formatLayouts([]), TypeError)
    assert.throws(() => formatLayouts({}), TypeError)
    assert.throws(() => formatLayouts({ programs: {} }), /at least one program/i)
})

test('check-w25-integer-math validates repoRoot and discreteIntProblems options', async () => {
    await assert.rejects(() => scanCatalogFloatHashes(''), TypeError)
    await assert.rejects(() => scanCatalogFloatHashes(null), TypeError)
    await assert.rejects(() => discreteIntProblems(''), TypeError)
    await assert.rejects(() => discreteIntProblems('/example/repo', []), TypeError)
})

test('generate-stability-docs omits whitespace-only limits, validates readProse title/does, and guards isDirectEntry argv1', () => {
    const baseEntry = {
        title: 'Feature',
        does: 'Does something.',
        page: { label: 'feat-label', url: 'https://example.invalid/feat' },
    }
    const rstWsLimits = featureEntry('docs/shaders/experimental.rst', 'feat', {
        feat: { ...baseEntry, limits: '   ' },
    })
    assert.equal(rstWsLimits.some((line) => line.includes('Current limits:')), false)

    const mdWsLimits = featureEntry('README.md', 'feat', {
        feat: { ...baseEntry, limits: '   ' },
    })
    assert.equal(mdWsLimits.some((line) => line.includes('Current limits:')), false)

    const mdWsGuideLimits = featureEntry('README.md', 'feat', {
        feat: { ...baseEntry, limits: 'Real limit.', guideLimits: '   ' },
    })
    assert.equal(mdWsGuideLimits.some((line) => line.includes('Current limits:')), false)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-stability-prose-fields-'))
    try {
        const docsDir = path.join(tmp, 'docs', 'shaders')
        fs.mkdirSync(docsDir, { recursive: true })
        const prosePath = path.join(docsDir, 'experimental-features.json')

        for (const bad of [
            { does: 'Does.', page: baseEntry.page },
            { title: '   ', does: 'Does.', page: baseEntry.page },
            { title: 'Feat', page: baseEntry.page },
            { title: 'Feat', does: '   ', page: baseEntry.page },
        ]) {
            fs.writeFileSync(prosePath, `${JSON.stringify({ feat: bad })}
`)
            assert.throws(() => readProse(tmp), /must be a non-empty string/)
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.equal(typeof stabilityDocsMod.isDirectEntry, 'function')
    const scriptPath = fileURLToPath(new URL('../scripts/generate-stability-docs.mjs', import.meta.url))
    assert.equal(stabilityDocsMod.isDirectEntry(scriptPath), true)
    assert.equal(stabilityDocsMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(stabilityDocsMod.isDirectEntry(''), false)
    assert.equal(stabilityDocsMod.isDirectEntry(null), false)
    assert.equal(stabilityDocsMod.isDirectEntry({}), false)
    assert.equal(stabilityDocsMod.isDirectEntry(123), false)
})

test('generate-stability-docs validates dense string CLI entries upfront before parsing flags', () => {
    assert.throws(() => parseGenerateStabilityDocsArgs(['--unknown', 123]), TypeError)
    assert.throws(() => parseGenerateStabilityDocsArgs(['--check', '--check', 123]), TypeError)
    const sparse = ['--unknown']
    sparse.length = 2
    assert.throws(() => parseGenerateStabilityDocsArgs(sparse), TypeError)
})
