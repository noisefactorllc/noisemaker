#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { prepareHubEffects } from '../../scripts/prepare-hub-effects.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    PARITY_ATTESTATION_SCHEMA_VERSION,
    affectedParityEffectIds,
    changedEffectIds,
    comparePixelFrames,
    computeEffectSourceHash,
    computeParitySourceHash,
    feedMidiInputs,
    isReadbackPerformanceWarning,
    matchesTargetEffectPass,
    midiNoteOnMessages,
    registeredParityEffectIds,
    validateWgslTextureBindings,
    validateFrameEvidence,
    validateParityCase,
    validateParityAttestation,
} from '../../scripts/lib/shader-parity.mjs'

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-parity-attestation-'))
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const readbackWarning = '[.WebGL-0x2400154e00]GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels'
assert.equal(isReadbackPerformanceWarning('warning', readbackWarning), true)
assert.equal(isReadbackPerformanceWarning('error', readbackWarning), false)
assert.equal(isReadbackPerformanceWarning('warning', 'GPU stall due to ReadPixels'), false)
assert.equal(isReadbackPerformanceWarning('warning', readbackWarning.replace('Performance', 'Error')), false)
assert.equal(isReadbackPerformanceWarning('warning', 'Texture binding failed'), false)

try {
    // Both the JS runner and the shader suite run these probes directly.
    const parityDirectory = fs.mkdtempSync(path.join(tempRoot, 'index-'))
    const parityEnv = await prepareHubEffects(null, [], { parityDirectory })
    const brightestSource = fs.readFileSync(path.join(
        repoRoot,
        'shaders/effects/filter/pixelSort/wgsl/findBrightest.wgsl',
    ), 'utf8')
    const sampleBudget = brightestSource.match(/const\s+NUM_SAMPLES\s*:\s*i32\s*=\s*(\d+)\s*;/)
    assert.ok(sampleBudget, 'PixelSort WGSL must declare a fixed brightest-row sample budget')
    assert.equal(Number(sampleBudget[1]), 32,
        'PixelSort WGSL must cap the brightest-row search at 32 samples per output pixel')
    assert.match(brightestSource, /for\s*\([^;]+;\s*[^;]+<\s*NUM_SAMPLES\s*;/,
        'PixelSort WGSL must bound the brightest-row loop by NUM_SAMPLES')

    const effectDir = path.join(tempRoot, 'shaders/effects/filter/example')
    fs.mkdirSync(path.join(effectDir, 'glsl'), { recursive: true })
    fs.mkdirSync(path.join(effectDir, 'wgsl'), { recursive: true })
    fs.writeFileSync(path.join(effectDir, 'definition.js'), 'export default {}\n')
    fs.writeFileSync(path.join(effectDir, 'glsl/example.glsl'), 'uniform sampler2D originalTex;\nvoid main() {}\n')
    fs.writeFileSync(path.join(effectDir, 'wgsl/example.wgsl'), '@fragment fn main() {}\n')

    const originalHash = computeEffectSourceHash(tempRoot, 'filter/example')
    assert.match(originalHash, /^[a-f0-9]{64}$/)
    assert.equal(computeEffectSourceHash(tempRoot, 'filter/example'), originalHash,
        'effect source hashing must be deterministic')

    // An effect's authored definition is its definition.json once it has one,
    // and its definition.js is generated from it: both are sources. An effect
    // without one hashes as before.
    fs.writeFileSync(path.join(effectDir, 'definition.json'), '{"version": 2}\n')
    const jsonHash = computeEffectSourceHash(tempRoot, 'filter/example')
    assert.notEqual(jsonHash, originalHash, 'adding a definition.json must invalidate parity evidence')
    fs.writeFileSync(path.join(effectDir, 'definition.json'), '{"version": 2, "description": "changed"}\n')
    assert.notEqual(computeEffectSourceHash(tempRoot, 'filter/example'), jsonHash,
        'changing the definition.json must invalidate parity evidence')
    fs.rmSync(path.join(effectDir, 'definition.json'))
    assert.equal(computeEffectSourceHash(tempRoot, 'filter/example'), originalHash,
        'an effect without a definition.json hashes as before')
    assert.deepEqual(changedEffectIds(['shaders/effects/filter/example/definition.json']), ['filter/example'],
        'a changed definition.json names its effect')

    const dependencyDir = path.join(tempRoot, 'shaders/effects/synth/dependency')
    fs.mkdirSync(path.join(dependencyDir, 'glsl'), { recursive: true })
    fs.mkdirSync(path.join(dependencyDir, 'wgsl'), { recursive: true })
    fs.writeFileSync(path.join(dependencyDir, 'definition.js'), 'export default {}\n')
    fs.writeFileSync(path.join(dependencyDir, 'glsl/dependency.glsl'), 'void main() {}\n')
    fs.writeFileSync(path.join(dependencyDir, 'wgsl/dependency.wgsl'), '@fragment fn main() {}\n')
    const parityCase = { effects: ['synth/dependency', 'filter/example'] }
    fs.writeFileSync(path.join(effectDir, 'parity-case.json'), `${JSON.stringify(parityCase)}\n`)
    const originalParityHash = computeParitySourceHash(tempRoot, parityCase)
    fs.writeFileSync(path.join(dependencyDir, 'wgsl/dependency.wgsl'), '@fragment fn main() { let changed = 1; }\n')
    assert.notEqual(computeParitySourceHash(tempRoot, parityCase), originalParityHash,
        'changing a shader used by the parity case must invalidate its evidence')
    assert.deepEqual(affectedParityEffectIds(tempRoot, [
        'shaders/effects/synth/dependency/wgsl/dependency.wgsl',
    ]), ['filter/example', 'synth/dependency'],
    'a changed dependency must select both itself and parity cases that render it')
    assert.deepEqual(registeredParityEffectIds(tempRoot), ['filter/example'],
        'full verification must select every effect with a registered parity case')

    // A mesh fixture is part of the evidence: editing it invalidates the
    // hash and selects the case that loads it.
    fs.mkdirSync(path.join(tempRoot, 'share/meshes'), { recursive: true })
    const meshFile = path.join(tempRoot, 'share/meshes/fixture.obj')
    fs.writeFileSync(meshFile, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')
    const meshCase = { effects: ['filter/example'], meshInputs: [{ mesh: 'mesh0', path: 'share/meshes/fixture.obj' }] }
    const meshHash = computeParitySourceHash(tempRoot, meshCase)
    assert.notEqual(meshHash, computeParitySourceHash(tempRoot, { effects: ['filter/example'] }),
        'a mesh fixture must contribute to the evidence hash')
    fs.writeFileSync(meshFile, 'v 0 0 0\nv 2 0 0\nv 0 1 0\nf 1 2 3\n')
    assert.notEqual(computeParitySourceHash(tempRoot, meshCase), meshHash,
        'editing a mesh fixture must invalidate its evidence')
    const meshCasePath = path.join(effectDir, 'parity-case.json')
    const exampleCase = fs.readFileSync(meshCasePath, 'utf8')
    fs.writeFileSync(meshCasePath, `${JSON.stringify(meshCase)}\n`)
    assert.deepEqual(affectedParityEffectIds(tempRoot, ['share/meshes/fixture.obj']), ['filter/example'],
        'a changed mesh fixture must select the parity cases that load it')
    fs.writeFileSync(meshCasePath, exampleCase)
    fs.unlinkSync(meshFile)

    const completeParityCase = {
        schemaVersion: 1,
        effects: ['synth/dependency', 'filter/example'],
        dsl: 'dependency().example().write(o0)\nrender(o0)',
        surface: 'o0',
        resolution: [8, 8],
        epsilon: 0,
        requireColorVariation: true,
    }
    assert.deepEqual(validateParityCase(completeParityCase, 'filter/example'), [])
    const textureInput = { effect: 'filter/example', uniform: 'imageTex', width: 2, height: 2,
        data: [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 64, 128, 64, 32, 128] }
    assert.deepEqual(validateParityCase({ ...completeParityCase, textureInputs: [textureInput] }, 'filter/example'), [])
    for (const change of [{ width: 0 }, { data: [255] }, { data: new Array(16).fill(-1) },
        { effect: 'unknown/effect' }, { uniform: 'bad.name' }]) {
        assert.ok(validateParityCase({ ...completeParityCase, textureInputs: [{ ...textureInput, ...change }] },
            'filter/example').some(error => error.includes('texture')), 'invalid texture evidence must be rejected')
    }
    const meshInput = { mesh: 'mesh0', path: 'share/meshes/cube.obj' }
    assert.deepEqual(validateParityCase({ ...completeParityCase, meshInputs: [meshInput] }, 'filter/example'), [])
    for (const change of [{ mesh: 'mesh8' }, { path: '../secret.obj' }, { path: 'share/meshes/cube.png' }]) {
        assert.ok(validateParityCase({ ...completeParityCase, meshInputs: [{ ...meshInput, ...change }] },
            'filter/example').some(error => error.includes('mesh input')), 'invalid mesh evidence must be rejected')
    }
    const midiInput = { effect: 'filter/example', notes: [{ channel: 1, key: 40, velocity: 110 }] }
    assert.deepEqual(validateParityCase({ ...completeParityCase, midiInputs: [midiInput] }, 'filter/example'), [])
    // MidiState keys its channels 1 to 16, as MIDI names them.
    assert.deepEqual(validateParityCase({ ...completeParityCase, midiInputs: [{ ...midiInput, notes: [{ channel: 16, key: 40, velocity: 110 }] }] }, 'filter/example'), [])
    for (const change of [{ effect: 'unknown/effect' }, { notes: [] }, { notes: undefined },
        { notes: [{ channel: 0, key: 40, velocity: 110 }] },
        { notes: [{ channel: 17, key: 40, velocity: 110 }] },
        { notes: [{ channel: 1, key: 128, velocity: 110 }] },
        { notes: [{ channel: 1, key: 40, velocity: 0 }] }]) {
        assert.ok(validateParityCase({ ...completeParityCase, midiInputs: [{ ...midiInput, ...change }] },
            'filter/example').some(error => error.includes('midi')), 'invalid midi evidence must be rejected')
    }
    assert.deepEqual(validateParityCase({ ...completeParityCase, midiInputs: [{ ...midiInput, notes: [{ channel: 16, key: 40, velocity: 110 }] }] }, 'filter/example'), [])
    assert.ok(validateParityCase({ ...completeParityCase, midiInputs: [midiInput], timeline: { frames: [0, 1, 2] } }, 'filter/example')
        .some(error => error.includes('untimed form')), 'midiInputs in a timed case must be rejected')
    for (const midiInputs of [[{ ...midiInput, port: 'a' }], [{ ...midiInput, notes: [{ ...midiInput.notes[0], time: 0 }] }]]) {
        assert.ok(validateParityCase({ ...completeParityCase, midiInputs }, 'filter/example').some(error => error.includes('unknown field')),
            'an unknown midi input or note field must be rejected')
    }
    // The recorder feeds each note as a note-on message, in case order, so every reader of the MIDI state sees it:
    // a zone reader too, which reads the port-scoped state that only messages reach.
    const messages = midiNoteOnMessages([{ effect: 'synth/roll', notes: [{ channel: 1, key: 40, velocity: 110 }, { channel: 2, key: 60, velocity: 75 }] },
        { effect: 'synth/roll', notes: [{ channel: 16, key: 84, velocity: 100 }] }])
    assert.deepEqual(messages, [[0x90, 40, 110], [0x91, 60, 75], [0x9f, 84, 100]])
    const { MidiState } = await import(new URL('../src/runtime/external-input.js', import.meta.url))
    const midi = new MidiState()
    for (const bytes of messages) midi.handleMessage(new Uint8Array(bytes))
    assert.equal(midi.getZoneVoice({ zone: 0, members: 15 })?.key, 84, 'a zone reader sees the newest fed note')
    assert.equal(midi.channels[1].heldNotes.size, 1, 'a channel reader sees its note')
    // The note grid, which synth/roll reads, holds each fed note on its channel's row.
    midi.updateNoteGrid()
    for (const [channel, key, velocity] of [[1, 40, 110], [2, 60, 75], [16, 84, 100]]) {
        const offset = ((channel - 1) * 128 + key) * 4
        assert.deepEqual([midi.noteGrid[offset], midi.noteGrid[offset + 1]], [Math.fround(velocity / 127), 1], `the note grid holds channel ${channel} key ${key}`)
    }
    // The recorder runs feedMidiInputs in its page. Each fed note carries the fixed time 0, as before the note-on
    // messages, so a note's age reads the same on both backends and on every run.
    // The checks run the function rebuilt from its own source, as the page runs it, so it may name nothing outside itself.
    const pageFeed = new Function(`return ${feedMidiInputs.toString()}`)()
    const fed = { setMidiState() { this.state = new MidiState(); return this.state } }
    const realNow = Date.now
    Date.now = () => 1_000_000
    try {
        pageFeed(fed, [midiNoteOnMessages([{ effect: 'synth/roll', notes: [{ channel: 2, key: 60, velocity: 75 }] }])])
        assert.equal(Date.now(), 1_000_000, 'feeding leaves Date.now as it found it')
    } finally {
        Date.now = realNow
    }
    assert.equal(fed.state.channels[2].time, 0, 'a fed note is at time 0 for a channel reader')
    assert.equal(fed.state.getZoneVoice({ zone: 0, members: 15 })?.time, 0, 'a fed note is at time 0 for a zone reader')
    const { CanvasRenderer } = await import(new URL('../src/renderer/canvas.js', import.meta.url))
    const combined = Object.create(CanvasRenderer.prototype)
    const multipleMidiInputs = [
        { effect: 'filter/example', notes: [{ channel: 1, key: 40, velocity: 110 }] },
        { effect: 'synth/dependency', notes: [{ channel: 1, key: 60, velocity: 75 }, { channel: 16, key: 84, velocity: 100 }] },
    ]
    assert.deepEqual(validateParityCase({ ...completeParityCase, midiInputs: multipleMidiInputs }, 'filter/example'), [])
    pageFeed(combined, multipleMidiInputs.map(input => midiNoteOnMessages([input])))
    combined.midiState.updateNoteGrid()
    for (const [channel, key, velocity] of [[1, 40, 110], [1, 60, 75], [16, 84, 100]]) {
        const offset = ((channel - 1) * 128 + key) * 4
        assert.deepEqual([combined.midiState.noteGrid[offset], combined.midiState.noteGrid[offset + 1]],
            [Math.fround(velocity / 127), 1], `the recorder retains channel ${channel} key ${key} from every MIDI input`)
    }
    const existingMidiState = combined.midiState
    pageFeed(combined, [])
    assert.equal(combined.midiState, existingMidiState, 'a case without MIDI inputs leaves the state unchanged')
    const recorder = fs.readFileSync(new URL('../../scripts/attest-shader-parity.mjs', import.meta.url), 'utf8')
    assert.match(recorder, /\(\$\{feedMidiInputs\.toString\(\)\}\)\(renderer, /, 'the recorder runs feedMidiInputs in its page')
    assert.match(recorder, /midiNoteOnMessages\(\[midiInput\]\)/, 'the recorder feeds each midi input through midiNoteOnMessages')
    assert.doesNotMatch(recorder, /\.noteOn\(/, 'the recorder does not write channel state directly')

    // The recorder must request dynamic port selection (port 0) so the harness
    // honors NM_TS_PORT and its fixed loopback fallback ports instead of forcing
    // an unconstrained ephemeral bind.
    const harnessUrl = pathToFileURL(path.join(repoRoot, 'vendor/shade-mcp/harness/index.js')).href
    const recorderScript = path.join(repoRoot, 'scripts/attest-shader-parity.mjs')
    const portProbe = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { register } from 'node:module'
        import { pathToFileURL } from 'node:url'
        const harnessUrl = process.argv[1]
        const scriptPath = process.argv[2]
        const scriptUrl = pathToFileURL(scriptPath).href
        const stub = 'data:text/javascript,' + encodeURIComponent(
            'export async function acquireServer(port) {' +
            '  console.log("ACQUIRE_PORT=" + JSON.stringify(port));' +
            '  throw new Error("PORT_PROBE_STOP");' +
            '}' +
            'export function releaseServer() {}'
        )
        const hook = 'data:text/javascript,' + encodeURIComponent(
            'let target, replacement;' +
            'export function initialize(data) { target = data.target; replacement = data.replacement; }' +
            'export async function resolve(specifier, context, next) {' +
            '  const resolved = await next(specifier, context);' +
            '  return resolved.url === target ? { url: replacement, shortCircuit: true } : resolved;' +
            '}'
        )
        register(hook, scriptUrl, { data: { target: harnessUrl, replacement: stub } })
        process.argv = [process.execPath, scriptPath, 'synth/noise']
        try {
            await import(scriptUrl)
        } catch (error) {
            if (error?.message !== 'PORT_PROBE_STOP') throw error
        }
    `, harnessUrl, recorderScript], { cwd: repoRoot, env: parityEnv, encoding: 'utf8' })
    assert.equal(portProbe.status, 0,
        `attest-shader-parity port probe failed:\n${portProbe.stdout}${portProbe.stderr}`)
    const portMatch = portProbe.stdout.match(/^ACQUIRE_PORT=(.+)$/m)
    assert.ok(portMatch, `attest-shader-parity must call acquireServer:\n${portProbe.stdout}${portProbe.stderr}`)
    assert.equal(portMatch[1], '0',
        `attest-shader-parity must pass port 0 to acquireServer (got ${portMatch[1]})`)

    const { acquireServer, releaseServer } = await import(harnessUrl)
    const priorPort = process.env.NM_TS_PORT
    delete process.env.NM_TS_PORT
    try {
        const dynamicUrl = await acquireServer(0, repoRoot, path.join(repoRoot, 'shaders/effects'))
        const dynamicPort = Number(new URL(dynamicUrl).port)
        assert.ok(dynamicPort > 0, 'acquireServer(0, ...) must bind a positive port')
        releaseServer()

        process.env.NM_TS_PORT = String(dynamicPort)
        const overrideUrl = await acquireServer(0, repoRoot, path.join(repoRoot, 'shaders/effects'))
        assert.equal(Number(new URL(overrideUrl).port), dynamicPort,
            'acquireServer(0, ...) must honor NM_TS_PORT for dynamic port selection')
    } finally {
        releaseServer()
        if (priorPort === undefined) delete process.env.NM_TS_PORT
        else process.env.NM_TS_PORT = priorPort
    }
    assert.deepEqual(validateParityCase({ ...completeParityCase, tiles: { size: [4, 8], renderScale: 2 } }, 'filter/example'), [])
    for (const tiles of [{ size: [3, 8] }, { size: [8, 8] }, { size: [4] }, { size: [0, 8] }, { size: [4, 4], renderScale: 0 },
        { size: [4, 4], renderScale: 'x' }, null]) {
        assert.ok(validateParityCase({ ...completeParityCase, tiles }, 'filter/example').some(error => error.includes('tiles')),
            'invalid tile plans must be rejected')
    }
    assert.equal(matchesTargetEffectPass({
        effectKey: 'example',
        effectFunc: 'example',
        effectNamespace: null,
    }, 'filter/example'), true,
    'effects whose definitions omit namespace must still prove target execution')
    assert.equal(matchesTargetEffectPass({
        effectKey: 'example',
        effectFunc: 'example',
        effectNamespace: 'other',
    }, 'filter/example'), false,
    'an explicit conflicting namespace must not match the target effect')
    const invalidCaseErrors = validateParityCase({
        ...completeParityCase,
        effects: ['synth/dependency'],
        dsl: '   ',
        requireColorVariation: false,
    }, 'filter/example')
    assert.ok(invalidCaseErrors.includes('parity case effects must include filter/example'))
    assert.ok(invalidCaseErrors.includes('parity case DSL must be non-empty'))
    assert.ok(invalidCaseErrors.includes('parity case must require color variation'))

    fs.writeFileSync(path.join(effectDir, 'wgsl/example.wgsl'), '@fragment fn main() { let changed = 1; }\n')
    assert.notEqual(computeEffectSourceHash(tempRoot, 'filter/example'), originalHash,
        'changing either shader language must invalidate parity evidence')

    fs.writeFileSync(path.join(effectDir, 'wgsl/example.wgsl'), `
@group(0) @binding(0) var original_texture: texture_2d<f32>;
@fragment fn main() {}
`)
    assert.deepEqual(validateWgslTextureBindings(tempRoot, 'filter/example', {
        passes: [{ program: 'example', inputs: { originalTex: 'inputTex' } }],
    }), [
        'example.wgsl declares texture original_texture, but pass example inputs are originalTex',
    ], 'WGSL texture names must match the effect pass bindings')

    fs.writeFileSync(path.join(effectDir, 'wgsl/example.wgsl'), `
@group(0) @binding(0) var originalTex: texture_2d<f32>;
@fragment fn main() {}
`)
    assert.deepEqual(validateWgslTextureBindings(tempRoot, 'filter/example', {
        passes: [{ program: 'example', inputs: { originalTex: 'inputTex' } }],
    }), [])
    fs.writeFileSync(path.join(effectDir, 'glsl/example.glsl'), `
uniform sampler2D originalTex;
void main() {}
`)
    assert.deepEqual(validateWgslTextureBindings(tempRoot, 'filter/example', {
        passes: [{
            program: 'example',
            inputs: { originalTex: 'inputTex', neverBound: 'otherTex' },
        }],
    }), [], 'chain-only pass inputs that GLSL does not sample must not be required in WGSL')

    fs.writeFileSync(path.join(effectDir, 'wgsl/example.wgsl'), `
@group(0) @binding(0) var tex0: texture_2d<f32>;
@fragment fn main() {}
`)
    fs.writeFileSync(path.join(effectDir, 'glsl/example.glsl'), 'uniform sampler2D inputTex;\nvoid main() {}\n')
    assert.deepEqual(validateWgslTextureBindings(tempRoot, 'filter/example', {
        passes: [{ program: 'example', inputs: { inputTex: 'inputTex' } }],
    }), [], 'the runtime texN alias must satisfy the corresponding pass input')

    fs.rmSync(path.join(effectDir, 'glsl/example.glsl'))
    fs.writeFileSync(path.join(effectDir, 'wgsl/example.wgsl'), '@fragment fn main() {}\n')
    assert.deepEqual(validateWgslTextureBindings(tempRoot, 'filter/example', {
        passes: [{ program: 'example', inputs: { inputTex: 'inputTex' } }],
    }), [], 'backend-specific or chain-only inputs must not require a matching sampled texture')

    const oneByteDifference = comparePixelFrames(
        { width: 1, height: 1, data: Uint8Array.from([0, 0, 0, 255]) },
        { width: 1, height: 1, data: Uint8Array.from([1, 0, 0, 255]) },
    )
    assert.equal(oneByteDifference.epsilon, 0)
    assert.equal(oneByteDifference.maxDiff, 1)
    assert.equal(oneByteDifference.mismatchCount, 1,
        'a one-byte channel difference must fail strict pixel parity')

    assert.deepEqual(changedEffectIds([
        'shaders/effects/filter/example/wgsl/example.wgsl',
        'shaders/effects/filter/example/help.md',
        'shaders/effects/synth/noise/glsl/noise.glsl',
        'shaders/effects/synth/noise/parity-attestation.json',
        'shaders/src/runtime/backends/webgpu.js',
    ]), ['filter/example', 'synth/noise'])

    const validFrame = {
        width: 8,
        height: 8,
        nonzeroRgbPixels: 64,
        nonzeroAlphaPixels: 64,
        uniqueColors: 16,
    }
    const emptyBeforeMismatch = {
        schemaVersion: PARITY_ATTESTATION_SCHEMA_VERSION,
        effect: 'filter/example',
        sourceHash: 'source-hash',
        caseHash: 'case-hash',
        resolution: [8, 8],
        frames: {
            webgl2: validFrame,
            webgpu: { ...validFrame, nonzeroRgbPixels: 0, uniqueColors: 1 },
        },
        execution: { webgl2TargetPasses: 1, webgpuTargetPasses: 1 },
        parity: { epsilon: 0, maxDiff: 255, meanDiff: 4, mismatchCount: 128, mismatchPercent: 50 },
    }
    assert.deepEqual(validateFrameEvidence(emptyBeforeMismatch.frames, true),
        ['WebGPU frame is empty (zero non-black RGB pixels)'])
    assert.deepEqual(validateParityAttestation(emptyBeforeMismatch, {
        effectId: 'filter/example',
        sourceHash: 'source-hash',
        caseHash: 'case-hash',
        resolution: [8, 8],
        epsilon: 0,
        requireColorVariation: true,
    }), ['WebGPU frame is empty (zero non-black RGB pixels)'],
    'empty output must fail before pixel comparison is considered')

    const validAttestation = {
        ...emptyBeforeMismatch,
        frames: { webgl2: validFrame, webgpu: validFrame },
        parity: { epsilon: 0, maxDiff: 0, meanDiff: 0, mismatchCount: 0, mismatchPercent: 0 },
    }
    assert.deepEqual(validateParityAttestation(validAttestation, {
        effectId: 'filter/example',
        sourceHash: 'source-hash',
        caseHash: 'case-hash',
        resolution: [8, 8],
        epsilon: 0,
        requireColorVariation: true,
    }), [])

    const malformedAttestation = {
        ...validAttestation,
        resolution: undefined,
        frames: {
            webgl2: { ...validFrame, width: undefined },
            webgpu: validFrame,
        },
    }
    const malformedErrors = validateParityAttestation(malformedAttestation, {
        effectId: 'filter/example',
        sourceHash: 'source-hash',
        caseHash: 'case-hash',
        resolution: [8, 8],
        epsilon: 0,
        requireColorVariation: true,
    })
    assert.ok(malformedErrors.includes('attestation resolution must equal 8x8'))
    assert.ok(malformedErrors.includes('WebGL2 frame width must equal 8'))
    assert.ok(validateParityAttestation({
        ...validAttestation,
        resolution: [8, 8, 1],
    }, {
        effectId: 'filter/example',
        sourceHash: 'source-hash',
        caseHash: 'case-hash',
        resolution: [8, 8],
        epsilon: 0,
        requireColorVariation: true,
    }).includes('attestation resolution must equal 8x8'),
    'attestation resolution must contain exactly two dimensions')
    assert.ok(validateParityAttestation({
        ...validAttestation,
        execution: undefined,
    }, {
        effectId: 'filter/example',
        sourceHash: 'source-hash',
        caseHash: 'case-hash',
        resolution: [8, 8],
        epsilon: 0,
        requireColorVariation: true,
    }).includes('attestation must show filter/example executed on WebGL2 and WebGPU'))

    const verifier = spawnSync(process.execPath, [
        path.join(repoRoot, 'scripts/verify-shader-parity-attestations.mjs'),
        '--files',
        'shaders/effects/filter/pixelSort/wgsl/finalize.wgsl',
    ], { cwd: repoRoot, env: parityEnv, encoding: 'utf8' })
    assert.equal(verifier.status, 0,
        `current PixelSort evidence must pass the CPU-only verifier:\n${verifier.stdout}${verifier.stderr}`)
    assert.match(verifier.stdout, /filter\/pixelSort: parity evidence is current/)

    const allVerifier = spawnSync(process.execPath, [
        path.join(repoRoot, 'scripts/verify-shader-parity-attestations.mjs'),
    ], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: {
            ...parityEnv,
            CI: '1',
            SHADER_PARITY_ALL: '1',
            SHADER_PARITY_BASE: '',
        },
    })
    assert.equal(allVerifier.status, 0,
        `full parity-evidence verification must pass:\n${allVerifier.stdout}${allVerifier.stderr}`)
    assert.match(allVerifier.stdout, /filter\/pixelSort: parity evidence is current/,
        'full verification must select every registered parity case')

    console.log('Shader parity attestation contracts passed')
} finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
}
