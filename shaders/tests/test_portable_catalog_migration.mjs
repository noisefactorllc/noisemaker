import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
    BASELINE_RELATIVE, REPO_ROOT, RENDER_CASES_RELATIVE, WAVES_RELATIVE,
    describeCase, firstDifference, loadCatalog,
} from '../../scripts/audit-portable-migration.mjs'
import { readW25AwaitingSet, verifyAwaitingReplacement } from '../../scripts/lib/w25-waves.mjs'
import { EFFECTS_ROOT, readPortableCatalog } from '../../scripts/lib/portable-catalog.mjs'
import { wrapperDrift } from '../../scripts/migrate-portable-effects.mjs'

const ORDER = ['A', 'B', 'C', 'D', 'E']
const A1 = [
    'classicNoisedeck/noise3d', 'filter/adjust', 'filter/feedback', 'filter/text',
    'mixer/blendMode', 'render/meshLoader', 'synth/remap', 'synth/solid', 'synth3d/noise3d',
]
const A2 = ['filter/fibers', 'render/meshRender', 'render/pointsRender', 'render/render3d', 'synth/media']
const A = new Set([...A1, ...A2])
const B1 = ['synth/noise', 'synth/testPattern']
const B2 = [
    'filter/bloom', 'filter/blur', 'filter/celShading', 'filter/chrome', 'filter/convolutionFeedback',
    'filter/grade', 'filter/highPass', 'filter/morphology', 'filter/motionBlur',
]
const B3 = [
    'filter/normalize', 'filter/oilPaint', 'filter/outline', 'filter/photocopy',
    'filter/pixelSort', 'filter/plasticWrap', 'filter/reindex', 'filter/relief', 'filter/scatter',
]
const B4 = [
    'filter/smooth', 'filter/stamp', 'filter/strokes', 'filter/temporalAberration',
    'filter/unsharpMask', 'filter/watercolor', 'filter/wormhole',
]
const B5 = [
    'filter/bulge', 'filter/channel', 'filter/chroma', 'filter/chromaticAberration', 'filter/clouds',
    'filter/colorReplace', 'filter/craquelure', 'filter/crt', 'filter/deriv', 'filter/directionalBlur',
]
const B6 = [
    'filter/dither', 'filter/edge', 'filter/emboss', 'filter/extrude', 'filter/flipMirror',
    'filter/fxaa', 'filter/glowingEdge', 'filter/glyphMap', 'filter/grain', 'filter/grime',
]
const B7 = [
    'filter/halftone', 'filter/hatch', 'filter/historicPalette', 'filter/invert', 'filter/lens',
    'filter/lensFlare', 'filter/lensWarp', 'filter/lightLeak', 'filter/lighting', 'filter/lowPoly',
]
const B8 = [
    'filter/median', 'filter/mosaicTiles', 'filter/normalMap', 'filter/octaveWarp', 'filter/palette',
    'filter/parallax', 'filter/patchwork', 'filter/pinch', 'filter/pixels', 'filter/polar',
]
const B9 = [
    'filter/pondRipples', 'filter/posterize', 'filter/prismaticAberration', 'filter/repeat', 'filter/reverb',
    'filter/ridge', 'filter/rotate', 'filter/scale', 'filter/scanlineError', 'filter/scroll',
]
const B10 = [
    'filter/seamless', 'filter/sharpen', 'filter/simpleAberration', 'filter/sine', 'filter/skew',
    'filter/smoothstep', 'filter/snow', 'filter/sobel', 'filter/spatter', 'filter/spinBlur',
]
const B12 = [
    'filter/vignette', 'filter/warp', 'filter/waves', 'filter/wind', 'filter/wobble', 'filter/zoomBlur',
]
const B13 = ['filter/corrupt', 'filter/degauss', 'filter/tetraColorArray', 'filter/tetraCosine']
const B14 = ['filter/osd', 'filter/spookyTicker', 'synth/roll', 'synth/scope', 'synth/spectrum']
const B11 = [
    'filter/spiral', 'filter/step', 'filter/stipple', 'filter/texture', 'filter/threshold',
    'filter/tile', 'filter/tint', 'filter/translate', 'filter/tunnel', 'filter/vaseline',
]
const B18 = [
    'synth/newton', 'synth/osc2d', 'synth/pattern', 'synth/perlin',
    'synth/polygon', 'synth/sacredGeometry', 'synth/shape', 'synth/subdivide',
]
const B15 = [
    'mixer/alphaMask', 'mixer/applyMode', 'mixer/cellSplit', 'mixer/centerMask',
    'mixer/channelCombine', 'mixer/distortion', 'mixer/focusBlur',
]
const B16 = [
    'mixer/mashup', 'mixer/patternMix', 'mixer/shadow', 'mixer/shapeMask',
    'mixer/split', 'mixer/thresholdMix', 'mixer/uvRemap',
]
const B17 = [
    'synth/bitwise', 'synth/cell', 'synth/curl', 'synth/gabor', 'synth/gradient',
    'synth/julia', 'synth/mandala', 'synth/mandelbrot', 'synth/modPattern',
]
const B19 = ['synth/cellularAutomata', 'synth/mnca', 'synth/navierStokes', 'synth/reactionDiffusion']
const C1 = ['render/pointsEmit', 'points/heightGrid', 'render/pointsBillboardRender']
const C2 = [
    'points/attractor', 'points/buddhabrot', 'points/dla', 'points/flock', 'points/flow',
    'points/hydraulic', 'points/lenia', 'points/life', 'points/physarum', 'points/physical',
]
const C3 = ['synth3d/cell3d', 'synth3d/cellularAutomata3d', 'synth3d/reactionDiffusion3d', 'synth3d/shape3d']
const C5 = [
    'render/renderLandscape3d', 'render/renderLit3d', 'synth3d/flythrough3d', 'synth3d/fractal3d',
    'synth3d/heightmap3d',
]
const C6 = ['render/loopBegin', 'render/loopEnd']
const C4 = ['filter3d/flow3d', 'filter3d/palette3d', 'render/renderCubemap3d', 'render/renderCubemapSurface']
const D2 = [
    'classicNoisedeck/cellRefract', 'classicNoisedeck/colorLab', 'classicNoisedeck/effects',
    'classicNoisedeck/glitch', 'classicNoisedeck/kaleido', 'classicNoisedeck/lensDistortion',
    'classicNoisedeck/refract', 'classicNoisedeck/splat',
]
const D3 = ['classicNoisedeck/coalesce', 'classicNoisedeck/composite', 'classicNoisedeck/shapeMixer']
const D1 = [
    'classicNoisedeck/bitEffects', 'classicNoisedeck/caustic', 'classicNoisedeck/cellNoise',
    'classicNoisedeck/fractal', 'classicNoisedeck/moodscape', 'classicNoisedeck/noise',
    'classicNoisedeck/shapes', 'classicNoisedeck/shapes3d',
]
const E1 = ['filter/scratches', 'filter/strayHair']
const E = new Set(['filter/scratches', 'filter/strayHair'])
const B = new Set(['filter', 'mixer', 'synth'])
const C = new Set(['synth3d', 'filter3d', 'points', 'render'])

const readJson = relative => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8'))
const LEGACY_ERROR = /definition\.json|legacy catalog|allowLegacyCatalog|native definition/i

function waveFor(id) {
    if (A.has(id)) return 'A'
    if (E.has(id)) return 'E'
    const namespace = id.split('/')[0]
    if (B.has(namespace)) return 'B'
    if (C.has(namespace)) return 'C'
    if (namespace === 'classicNoisedeck') return 'D'
    return undefined
}

function validateWaves({ waves, added, through, closed }, baseline, converted, event = 'push') {
    assert.ok(['', ...ORDER].includes(through), 'through must be empty or a wave')
    assert.ok(closed === undefined || typeof closed === 'boolean', 'closed must be boolean when present')
    assert.ok(!closed || through === 'E', 'the migration cannot close before Wave E')
    assert.deepEqual(Object.keys(waves).sort(), ORDER, 'the manifest contains exactly Waves A to E')
    assert.ok(added && typeof added === 'object' && !Array.isArray(added), 'added maps effect IDs to waves')
    const additions = new Set(baseline.explainedDifferences.filter(entry => entry.change === 'added').map(entry => entry.effectId))
    for (const [id, wave] of Object.entries(added)) {
        assert.ok(baseline.effectIds.includes(id) && additions.has(id), `${id}: added must be an explained baseline addition`)
        assert.equal(waveFor(id), undefined, `${id}: added cannot override a wave rule`)
        assert.ok(ORDER.includes(wave), `${id}: added must name a valid wave`)
    }
    const expected = Object.fromEntries(ORDER.map(wave => [wave, []]))
    for (const id of baseline.effectIds) {
        const wave = waveFor(id) ?? added[id]
        assert.ok(wave, `${id}: an effect outside the wave rules must be listed in added`)
        expected[wave].push(id)
    }
    assert.deepEqual(ORDER.flatMap(wave => waves[wave]).sort(), [...baseline.effectIds].sort(), 'every baseline ID occurs exactly once')
    assert.deepEqual(waves, expected, 'membership must equal the wave rules in baseline order')

    const last = ORDER.indexOf(through)
    const required = ORDER.slice(0, last + 1).flatMap(wave => expected[wave])
    for (const id of required) assert.ok(converted.has(id), `${id}: missing from a completed wave`)
    const limit = last + (event === 'workflow_dispatch' ? 1 : 2)
    const allowed = new Set(ORDER.slice(0, limit).flatMap(wave => expected[wave]))
    for (const id of converted) assert.ok(allowed.has(id), `${id}: conversion is ahead of through ${through || '(empty)'}`)
}

function convertedEffects() {
    return new Set(fs.readdirSync(EFFECTS_ROOT, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(namespace => {
        const root = path.join(EFFECTS_ROOT, namespace.name)
        return fs.readdirSync(root, { withFileTypes: true }).filter(effect => effect.isDirectory())
            .filter(effect => fs.existsSync(path.join(root, effect.name, 'definition.json')))
            .map(effect => `${namespace.name}/${effect.name}`)
    }))
}

test('the tracked waves match the baseline and bound the live conversion set', () => {
    const baseline = readJson(BASELINE_RELATIVE)
    const converted = convertedEffects()
    validateWaves(readJson(WAVES_RELATIVE), baseline, converted, process.env.GITHUB_EVENT_NAME)
    for (const id of A1) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave A batch 1 is missing its definition.json`)
    }
    for (const id of A2) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave A batch 2 is missing its definition.json`)
    }
    // With batch 2, every Wave A ID is converted.
    for (const id of readJson(WAVES_RELATIVE).waves.A) assert.ok(converted.has(id), `${id}: a Wave A ID is not converted`)
    for (const id of B1) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 1 is missing its definition.json`)
    }
    for (const id of B2) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 2 is missing its definition.json`)
    }
    for (const id of B3) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 3 is missing its definition.json`)
    }
    for (const id of B4) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 4 is missing its definition.json`)
    }
    for (const id of B5) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 5 is missing its definition.json`)
    }
    for (const id of B6) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 6 is missing its definition.json`)
    }
    for (const id of B7) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 7 is missing its definition.json`)
    }
    for (const id of B8) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 8 is missing its definition.json`)
    }
    for (const id of B9) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 9 is missing its definition.json`)
    }
    for (const id of B10) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 10 is missing its definition.json`)
    }
    for (const id of B12) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 12 is missing its definition.json`)
    }
    for (const id of B13) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 13 is missing its definition.json`)
    }
    for (const id of B14) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 14 is missing its definition.json`)
    }
    for (const id of B11) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 11 is missing its definition.json`)
    }
    for (const id of B18) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 18 is missing its definition.json`)
    }
    for (const id of B15) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 15 is missing its definition.json`)
    }
    for (const id of B16) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 16 is missing its definition.json`)
    }
    for (const id of B17) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 17 is missing its definition.json`)
    }
    for (const id of B19) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave B batch 19 is missing its definition.json`)
    }
    for (const id of C1) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave C batch 1 is missing its definition.json`)
    }
    for (const id of C2) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave C batch 2 is missing its definition.json`)
    }
    for (const id of C3) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave C batch 3 is missing its definition.json`)
    }
    for (const id of C5) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave C batch 5 is missing its definition.json`)
    }
    for (const id of C6) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave C batch 6 is missing its definition.json`)
    }
    for (const id of C4) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave C batch 4 is missing its definition.json`)
    }
    for (const id of D2) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave D batch 2 is missing its definition.json`)
    }
    for (const id of D3) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave D batch 3 is missing its definition.json`)
    }
    for (const id of D1) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave D batch 1 is missing its definition.json`)
    }
    for (const id of E1) {
        if (baseline.effectIds.includes(id)) assert.ok(converted.has(id), `${id}: Wave E batch 1 is missing its definition.json`)
    }
})

// The Wave A and Wave E effects whose behavior is a provider's declare it in their definition.json,
// with the bindings and options their legacy modules passed. Each worm-overlay recipe is data the
// declaration owns (the descriptor's recipe option is an object); it must stay the recipe the
// catalog's overlays draw.
test('the provider effects of Waves A and E declare their capability with the legacy bindings and recipe', async () => {
    const { WORM_OVERLAY_RECIPES } = await import('../src/portable/providers/worm-overlay.js')
    const declared = id => readJson(`shaders/effects/${id}/definition.json`).capabilities
    for (const [id, recipe] of [
        ['filter/fibers', WORM_OVERLAY_RECIPES.fibers],
        ['filter/scratches', WORM_OVERLAY_RECIPES.scratches],
        ['filter/strayHair', WORM_OVERLAY_RECIPES.strayHair],
    ]) {
        assert.deepEqual(declared(id), [{ id: 'noisemaker/worm-overlay', version: 1,
            options: { recipe: JSON.parse(JSON.stringify(recipe)) },
            bindings: { parameters: { seed: 'seed', density: 'density' }, textures: { overlay: 'overlayTex' } } }])
    }
    assert.deepEqual(declared('synth/media'), [{ id: 'noisemaker/media-dimensions', version: 1,
        bindings: { parameters: { size: 'imageSize' } } }])
    for (const [id, namespace] of [['filter/fibers', 'filter'], ['filter/scratches', 'filter'], ['filter/strayHair', 'filter'], ['synth/media', 'synth']]) {
        assert.equal(readJson(`shaders/effects/${id}/definition.json`).namespace, namespace, `${id}: the catalog namespace`)
    }
})

// A generated module registers the engine's providers through its own side-effect import, so it
// works as the first and only module a host loads, as a bundle is.
test('a converted provider effect works when its generated module is the only module loaded', () => {
    for (const [id, methods] of [
        ['filter/fibers', ['asyncInit']],
        ['filter/scratches', ['asyncInit']],
        ['filter/strayHair', ['asyncInit']],
        ['synth/media', ['onInit', 'onUpdate', 'setMediaDimensions']],
    ]) {
        const file = path.join(EFFECTS_ROOT, ...id.split('/'), 'definition.js')
        const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
            import { pathToFileURL } from 'node:url';
            import { readFileSync } from 'node:fs';
            const text = readFileSync(process.argv[1], 'utf8');
            const exported = (await import(pathToFileURL(process.argv[1]).href)).default;
            const instance = typeof exported === 'function' ? new exported() : exported;
            const methods = ${JSON.stringify(methods)}.filter(name => typeof instance[name] === 'function');
            console.log(JSON.stringify({ generated: text.startsWith('// Generated from definition.json'), methods }));
        `, file], { encoding: 'utf8' })
        assert.equal(child.status, 0, `${id}: ${child.stderr}`)
        assert.deepEqual(JSON.parse(child.stdout), { generated: true, methods }, `${id}: the generated module alone gives its methods`)
    }
})

test('the wave checks reject wrong membership, additions, boundaries and closure', () => {
    const baseline = {
        effectIds: ['classicNoisedeck/other', 'custom/added', 'filter/feedback', 'filter/other', 'filter/scratches', 'points/other'],
        explainedDifferences: [{ effectId: 'custom/added', change: 'added' }],
    }
    const manifest = {
        through: '', added: { 'custom/added': 'C' },
        waves: {
            A: ['filter/feedback'], B: ['filter/other'], C: ['custom/added', 'points/other'],
            D: ['classicNoisedeck/other'], E: ['filter/scratches'],
        },
    }
    const a = new Set(['filter/feedback'])
    validateWaves(manifest, baseline, a)
    assert.throws(() => validateWaves({ ...manifest, through: 'X' }, baseline, a), /through must be/)
    assert.throws(() => validateWaves({ ...manifest, closed: true }, baseline, a), /cannot close/)
    assert.throws(() => validateWaves({ ...manifest, added: {} }, baseline, a), /must be listed in added/)
    assert.throws(() => validateWaves({ ...manifest, added: { 'custom/added': 'X' } }, baseline, a), /valid wave/)
    assert.throws(() => validateWaves({ ...manifest, added: { ...manifest.added, 'custom/absent': 'C' } }, baseline, a), /explained baseline addition/)
    const explainedRuleId = { ...baseline, explainedDifferences: [...baseline.explainedDifferences, { effectId: 'filter/other', change: 'added' }] }
    assert.throws(() => validateWaves({ ...manifest, added: { ...manifest.added, 'filter/other': 'C' } }, explainedRuleId, a), /cannot override/)
    assert.throws(() => validateWaves({ ...manifest, waves: { ...manifest.waves, B: ['filter/feedback'] } }, baseline, a), /exactly once/)
    assert.throws(() => validateWaves({ ...manifest, waves: { ...manifest.waves, A: manifest.waves.B, B: manifest.waves.A } }, baseline, a), /membership must equal/)
    assert.throws(() => validateWaves(manifest, baseline, new Set(['filter/other'])), /conversion is ahead/)
    assert.throws(() => validateWaves({ ...manifest, through: 'A' }, baseline, new Set()), /missing from a completed wave/)
    assert.throws(() => validateWaves(manifest, baseline, a, 'workflow_dispatch'), /conversion is ahead/)
    validateWaves({ ...manifest, through: 'A' }, baseline, a, 'workflow_dispatch')
    validateWaves({ ...manifest, through: 'E', closed: true }, baseline, new Set(baseline.effectIds), 'workflow_dispatch')
})

test('converted definitions keep the source loader metadata, export kind and render-case plan inputs', async () => {
    const baseline = readJson(BASELINE_RELATIVE)
    const { cases } = readJson(RENDER_CASES_RELATIVE)
    const awaiting = readW25AwaitingSet(REPO_ROOT)
    const ids = [...convertedEffects()].sort()
    const { exportKinds, metadata } = await loadCatalog(REPO_ROOT, ids)
    const expectedKinds = new Map(baseline.exportKinds)
    assert.deepEqual(exportKinds, ids.map(id => [id, expectedKinds.get(id)]))
    for (const id of ids) {
        if (awaiting.has(id)) {
            const replacement = await verifyAwaitingReplacement(REPO_ROOT, id)
            assert.equal(replacement.ok, true, `${id}: awaiting replacement failed: ${replacement.errors.join('; ')}`)
            continue
        }
        assert.equal(firstDifference(metadata[id], baseline.metadata[id]), null, `${id}: runtime metadata or lifecycle changed`)
        const { seeds, parameters } = await describeCase(REPO_ROOT, id, cases[id])
        assert.deepEqual(seeds, cases[id].seeds, `${id}: the render case resolves the same seeds`)
        assert.deepEqual(parameters, cases[id].parameters, `${id}: the render case resolves the same target parameters`)
    }
})

test('the migration keeps generated wrappers current and requires JSON-only discovery at Wave E', async () => {
    const baseline = readJson(BASELINE_RELATIVE)
    const manifest = readJson(WAVES_RELATIVE)
    assert.deepEqual(wrapperDrift().map(entry => entry.effectId), [], 'every native definition has its generated module')
    if (manifest.through === 'E') {
        const catalog = await readPortableCatalog()
        assert.deepEqual(catalog.map(entry => entry.effectId), baseline.effectIds)
        assert.ok(catalog.every(entry => entry.source === 'json'))
    }
})

function createLegacyBoundaryFixture(through) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `portable-wave-${through.toLowerCase()}-`))
    const id = 'synth/legacyBoundary'
    for (const part of ['scripts', 'shaders/src', 'shaders/scripts', 'shaders/tests/definition-schema.js', 'demo/shaders/lib', 'share']) {
        fs.cpSync(path.join(REPO_ROOT, part), path.join(root, part), { recursive: true })
    }
    fs.mkdirSync(path.dirname(path.join(root, WAVES_RELATIVE)), { recursive: true })
    fs.writeFileSync(path.join(root, WAVES_RELATIVE), JSON.stringify({ through, added: {}, waves: { A: [], B: [id], C: [], D: [], E: [] } }))
    fs.writeFileSync(path.join(root, BASELINE_RELATIVE), JSON.stringify({ effectIds: [id], exportKinds: [[id, 'instance']] }))
    fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}')
    const directory = path.join(root, 'shaders/effects', id)
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(path.join(directory, 'definition.js'), 'export default { name: "Boundary fixture", namespace: "synth", func: "legacyBoundary", globals: {}, passes: [] }\n')
    fs.writeFileSync(path.join(root, 'shaders/effects/manifest.json'), JSON.stringify({ [id]: {} }))
    return { root, id }
}

function runBundlerStub(root, effectName, buildReached) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { registerHooks } from 'node:module';
        import { pathToFileURL } from 'node:url';
        const url = 'data:text/javascript,' + encodeURIComponent('export function build() { throw new Error(${JSON.stringify(buildReached)}) }');
        registerHooks({ resolve(specifier, context, next) {
            return specifier === 'esbuild' ? { url, shortCircuit: true } : next(specifier, context);
        }});
        const file = process.argv[1];
        process.argv = [process.execPath, file, '--namespace', 'synth', '--effect', ${JSON.stringify(effectName)}];
        await import(pathToFileURL(file).href);
    `, path.join(root, 'scripts/bundle-effects.js')], { cwd: root, encoding: 'utf8' })
    assert.ifError(child.error)
    return { status: child.status, output: `${child.stdout}\n${child.stderr}` }
}

test('the manifest generator, bundler and discovery refuse a legacy-only definition at Wave E', async () => {
    const { root } = createLegacyBoundaryFixture('E')
    const load = file => import(pathToFileURL(path.join(root, file)).href)
    const accepted = []
    try {
        const { buildManifest } = await load('shaders/scripts/generate-shader-manifest.mjs')
        const { readPortableCatalog: discover } = await load('scripts/lib/portable-catalog.mjs')
        for (const [name, invoke] of [['manifest generator', buildManifest], ['discovery', discover]]) {
            for (const options of [{}, { allowLegacyCatalog: true }]) {
                try {
                    await (name === 'manifest generator' ? invoke(undefined, options) : invoke(options))
                    if (!accepted.includes(name)) accepted.push(name)
                } catch (error) {
                    assert.match(error.message, LEGACY_ERROR, `${name} must refuse legacy definitions explicitly`)
                }
            }
        }

        // Exercise the bundler's own entry point. The esbuild stub refuses to
        // generate anything if legacy input gets as far as the build stage.
        const buildReached = 'TEST REACHED ESBUILD'
        const { status, output } = runBundlerStub(root, 'legacyBoundary', buildReached)
        if (status === 0 || output.includes(buildReached)) accepted.push('bundler')
        else assert.match(output, LEGACY_ERROR, `bundler must refuse legacy definitions explicitly: ${output}`)

        assert.deepEqual(accepted, [], 'these Wave E entry points still accept legacy-only definitions')

        // External test fixtures outside shaders/effects keep legacy handling even at Wave E.
        const externalRoot = path.join(root, 'external-fixture')
        const externalDir = path.join(externalRoot, 'synth/externalLegacy')
        fs.mkdirSync(externalDir, { recursive: true })
        fs.writeFileSync(path.join(externalDir, 'definition.js'), 'export default { name: "External fixture", namespace: "synth", func: "externalLegacy", globals: {}, passes: [] }\n')
        const externalShapes = new Map([['synth/externalLegacy', { exportKind: 'instance' }]])
        const externalEntries = await discover({
            effectsRoot: externalRoot, allowLegacyCatalog: true,
            legacyIds: ['synth/externalLegacy'], exportShapes: externalShapes,
        })
        assert.deepEqual(externalEntries.map(entry => [entry.effectId, entry.source]), [['synth/externalLegacy', 'legacy']])
        const externalManifest = await buildManifest(externalRoot, { exportShapes: externalShapes })
        assert.ok(externalManifest['synth/externalLegacy'], 'external fixture manifest still reads legacy fixtures at Wave E')

        // Once the repo effect has a native definition.json + generated wrapper,
        // Wave E allows normal discovery/manifest/bundling while still refusing allowLegacyCatalog: true.
        const { generateWrapper, readDefinitionJson } = await load('scripts/lib/portable-catalog.mjs')
        const nativeDir = path.join(root, 'shaders/effects/synth/legacyBoundary')
        fs.mkdirSync(path.join(nativeDir, 'glsl'), { recursive: true })
        fs.writeFileSync(path.join(nativeDir, 'glsl/main.glsl'), '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n')
        fs.writeFileSync(path.join(nativeDir, 'definition.json'), JSON.stringify({
            format: 'noisemaker-portable-effect', version: 2, name: 'Boundary fixture', namespace: 'synth', func: 'legacyBoundary',
            description: 'Wave E boundary fixture', tags: ['color'], globals: {},
            passes: { main: { program: 'main', inputs: {}, outputs: { color: 'outputTex' } } },
        }, null, 2) + '\n')
        const readNative = readDefinitionJson(nativeDir, { catalog: true })
        assert.deepEqual(readNative.diagnostics, [], 'native Wave E fixture definition.json must be valid')
        fs.writeFileSync(path.join(nativeDir, 'definition.js'), generateWrapper({ definition: readNative.definition, exportKind: 'instance' }))
        const nativeEntries = await discover({})
        assert.deepEqual(nativeEntries.map(entry => [entry.effectId, entry.source]), [['synth/legacyBoundary', 'json']])
        const nativeManifest = await buildManifest()
        assert.ok(nativeManifest['synth/legacyBoundary'], 'manifest generator reads native definition.json at Wave E')
        const nativeBundle = runBundlerStub(root, 'legacyBoundary', buildReached)
        assert.ok(nativeBundle.output.includes(buildReached), `bundler must proceed for native definition.json at Wave E: ${nativeBundle.output}`)
        await assert.rejects(() => discover({ allowLegacyCatalog: true }), LEGACY_ERROR, 'discovery still refuses allowLegacyCatalog: true at Wave E')
        await assert.rejects(() => buildManifest(undefined, { allowLegacyCatalog: true }), LEGACY_ERROR, 'manifest generator still refuses allowLegacyCatalog: true at Wave E')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('earlier waves (A through D) keep legacy catalog discovery, manifest generation and bundling', async () => {
    const { root, id } = createLegacyBoundaryFixture('D')
    const load = file => import(pathToFileURL(path.join(root, file)).href)
    try {
        const { buildManifest } = await load('shaders/scripts/generate-shader-manifest.mjs')
        const { legacyCatalogRetired, readPortableCatalog: discover } = await load('scripts/lib/portable-catalog.mjs')
        for (const through of ['A', 'B', 'C', 'D']) {
            fs.writeFileSync(path.join(root, WAVES_RELATIVE), JSON.stringify({ through, added: {}, waves: { A: [], B: [id], C: [], D: [], E: [] } }))
            assert.equal(legacyCatalogRetired(), false, `through=${through} must not retire legacy catalog fallback`)
        }
        await assert.rejects(() => discover({}), LEGACY_ERROR, 'discovery still requires allowLegacyCatalog before Wave E')
        const entries = await discover({ allowLegacyCatalog: true })
        assert.deepEqual(entries.map(entry => [entry.effectId, entry.source]), [[id, 'legacy']])
        const manifest = await buildManifest()
        assert.ok(manifest[id], 'manifest generator still reads legacy catalog definitions before Wave E')
        const buildReached = 'TEST REACHED ESBUILD'
        const { output } = runBundlerStub(root, 'legacyBoundary', buildReached)
        assert.ok(output.includes(buildReached), `bundler must still reach esbuild before Wave E: ${output}`)
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('the introduction of a native definition preserves its shaders and assets', async () => {
    const awaiting = readW25AwaitingSet(REPO_ROOT)
    for (const id of convertedEffects()) {
        const directory = `shaders/effects/${id}`
        const run = args => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
        const introduction = run(['log', '-1', '--first-parent', '--diff-filter=A', '--format=%H', '--', `${directory}/definition.json`])
        if (awaiting.has(id)) {
            const replacement = await verifyAwaitingReplacement(REPO_ROOT, id)
            assert.equal(replacement.ok, true, `${id}: awaiting replacement failed: ${replacement.errors.join('; ')}`)
        }
        if (introduction) {
            const hadLegacy = spawnSync('git', ['cat-file', '-e', `${introduction}^:${directory}/definition.js`], { cwd: REPO_ROOT }).status === 0
            if (!hadLegacy) continue
        }
        const range = introduction ? [`${introduction}^`, introduction] : ['HEAD']
        const changed = run(['diff', '--name-only', ...range, '--', directory]).split('\n').filter(Boolean)
        if (!introduction) changed.push(...run(['ls-files', '--others', '--exclude-standard', '--', directory]).split('\n').filter(Boolean))
        if (!introduction && awaiting.has(id)) continue
        const conversionFiles = new Set(['definition.json', 'definition.js', 'parity-attestation.json'].map(file => `${directory}/${file}`))
        assert.deepEqual(changed.filter(file => !conversionFiles.has(file)), [],
            `${id}: conversion also changed shader, asset or case files`)
    }
})
