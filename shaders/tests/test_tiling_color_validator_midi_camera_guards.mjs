import assert from 'node:assert/strict'
import test from 'node:test'

import { computeProgramOverlap, evaluateSamplingRadius } from '../src/runtime/tiling.js'
import {
    DISPLAY_P3,
    SRGB,
    configureWebGL2Canvas,
    configureWebGPUCanvas,
    resolveColorOutput,
} from '../src/runtime/color-output.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { AudioState, MidiState } from '../src/runtime/external-input.js'
import {
    ProgramCamera,
    clearProgramCameraWrites,
    defaultProgramCamera,
    programCameraWrites,
    toWebGPUClip,
    validateProgramCamera,
    viewMatrix,
} from '../src/scene/camera-contract.js'

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('tiling skips sparse array holes in evaluateSamplingRadius and computeProgramOverlap', () => {
    withArrayPrototypePollution('0', { px: 12 }, () => {
        const sparse = []
        sparse.length = 1
        assert.equal(evaluateSamplingRadius({ max: sparse }), 0)
        assert.equal(evaluateSamplingRadius({ sum: sparse }), 0)
        assert.equal(evaluateSamplingRadius({ prod: sparse }), 0)
    })

    withArrayPrototypePollution('0', { chain: [{ temp: 0, op: 'unknown/leaked' }] }, () => {
        const sparsePlans = []
        sparsePlans.length = 1
        const res = computeProgramOverlap({ plans: sparsePlans })
        assert.equal(res.canTile, true)
        assert.equal(res.overlap, 0)
        assert.deepEqual(res.blockers, [])
    })
})

test('color-output rejects array options and array WebGPU configuration', () => {
    const p3Env = { matchMedia: () => ({ matches: true }) }

    const gl = {
        drawingBufferColorSpace: SRGB,
        drawingBufferFormat: 0x8058,
        drawingBufferWidth: 16,
        drawingBufferHeight: 16,
        getExtension: () => ({}),
        drawingBufferStorage(fmt) { this.drawingBufferFormat = fmt },
    }
    const arrayGlOpts = Object.assign([], { requested: DISPLAY_P3, env: p3Env })
    assert.equal(configureWebGL2Canvas(gl, arrayGlOpts), SRGB)

    const arrayResolveOpts = Object.assign([], {
        requested: DISPLAY_P3,
        backend: 'webgl2',
        gl,
        env: p3Env,
    })
    assert.equal(resolveColorOutput(arrayResolveOpts), SRGB)

    const configured = []
    let currentCfg = null
    const gpuCtx = {
        configure(cfg) {
            configured.push(cfg)
            currentCfg = cfg
        },
        getConfiguration() { return currentCfg },
    }
    const arrayGpuOpts = Object.assign([], { requested: DISPLAY_P3, env: p3Env })
    const resArrOpts = configureWebGPUCanvas(gpuCtx, { device: {}, format: 'bgra8unorm' }, arrayGpuOpts)
    assert.equal(resArrOpts.colorOutput, SRGB)

    const arrayCfg = Object.assign([], { device: {}, format: 'bgra8unorm' })
    const resArrCfg = configureWebGPUCanvas(gpuCtx, arrayCfg, { requested: DISPLAY_P3, env: p3Env })
    assert.equal(resArrCfg.colorOutput, SRGB)
})

test('effect-validator rejects sparse arrays in blend, workgroups, openCategories, passes, tags, displayOrder, and layouts', () => {
    const validBase = () => ({
        name: 'Probe',
        namespace: 'filter',
        func: 'probe',
        passes: [{ program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    })

    const sparse2 = []
    sparse2.length = 2
    assert.ok(
        validateEffectDefinition({
            ...validBase(),
            passes: [{ program: 'main', blend: sparse2, outputs: { fragColor: 'outputTex' } }],
        }).some(e => e.includes('"blend"'))
    )
    assert.ok(
        validateEffectDefinition({
            ...validBase(),
            passes: [{ program: 'main', workgroups: sparse2, outputs: { fragColor: 'outputTex' } }],
        }).some(e => e.includes('"workgroups"'))
    )
    assert.ok(
        validateEffectDefinition({
            ...validBase(),
            openCategories: sparse2,
        }).some(e => e.includes('"openCategories"'))
    )

    withArrayPrototypePollution('0', 'color', () => {
        const sparseTags = []
        sparseTags.length = 1
        assert.ok(
            validateEffectDefinition({ ...validBase(), tags: sparseTags }).some(e => e.includes('"tags"'))
        )
    })

    withArrayPrototypePollution('0', 'alpha', () => {
        const sparseOrder = []
        sparseOrder.length = 1
        assert.ok(
            validateEffectDefinition({
                ...validBase(),
                globals: {
                    mode: {
                        type: 'int',
                        default: 0,
                        choices: { alpha: 0 },
                        displayOrder: sparseOrder,
                    },
                },
            }).some(e => e.includes('"displayOrder"'))
        )
    })

    withArrayPrototypePollution('0', { program: 'main', outputs: { fragColor: 'outputTex' } }, () => {
        const sparsePasses = []
        sparsePasses.length = 1
        assert.ok(
            validateEffectDefinition({ ...validBase(), passes: sparsePasses }).some(e => e.includes('Pass 0: must be an object'))
        )
    })

    withArrayPrototypePollution('0', { name: 'u_a', slot: 0, components: 'x' }, () => {
        const sparseLayout = []
        sparseLayout.length = 1
        assert.ok(
            validateEffectDefinition({ ...validBase(), uniformLayout: sparseLayout }).some(e => e.includes('uniformLayout[0]'))
        )
    })
})

test('a zero-velocity note on releases the key without retriggering it', () => {
    const channel = new MidiState().getChannel(1)
    channel.noteOn(60, 90)
    channel.noteOn(60, 0)
    assert.equal(channel.heldNotes.size, 0)
    assert.equal(channel.gate, 0)
    assert.equal(channel.velocity, 90)
})

test('aggregate MIDI note release restores the newest remaining port without retriggering', () => {
    const midi = new MidiState()
    const a = { id: 'a' }
    const b = { id: 'b' }
    const channel = midi.getChannel(1)
    midi.handleMessage([0x90, 60, 80], a)
    const order = channel.heldNotes.get(60).order
    midi.handleMessage([0x90, 60, 100], b)
    midi.handleMessage([0x80, 60, 0], b)
    assert.equal(channel.keys[60], 80)
    assert.equal(channel.heldNotes.get(60).order, order)
    assert.equal(channel.gate, 1)
    midi.handleMessage([0x90, 62, 110], b)
    midi.handleMessage([0x90, 60, 0], a)
    assert.equal(channel.gate, 1)
    assert.equal(channel.key, 62)
    midi.handleMessage([0x90, 60, 70], a)
    midi.disconnectPort('a')
    assert.equal(channel.key, 62)
    assert.equal(channel.velocity, 110)
    assert.equal(channel.gate, 1)
    midi.handleMessage([0x80, 62, 0], b)
    assert.equal(channel.gate, 0)
})

test('aggregate note resets recover held keys from connected and unscoped inputs', () => {
    const midi = new MidiState()
    const a = { id: 'a' }
    const b = { id: 'b' }
    const channel = midi.getChannel(1)
    midi.handleMessage([0x90, 60, 55])
    midi.handleMessage([0x90, 60, 65], a)
    midi.handleMessage([0x90, 60, 75], b)
    midi.handleMessage([0xb0, 123, 0], b)
    assert.equal(channel.keys[60], 65)
    midi.disconnectPort('a')
    assert.equal(channel.keys[60], 55)
    midi.handleMessage([0x90, 60, 0])
    assert.equal(channel.gate, 0)
    assert.equal(channel.heldNotes.size, 0)
})

test('shorter spectrum updates clear bins outside the new input', () => {
    const audio = new AudioState()
    audio.setSpectrum(new Uint8Array(128).fill(255))
    audio.setSpectrum(new Uint8Array([255]))
    assert.equal(audio.spectrum[0], 1)
    assert.ok(audio.spectrum.slice(1).every(v => v === 0))
    audio.setSpectrum(new Uint8Array())
    assert.equal(audio.spectrum[0], 0)
})

test('external-input rejects array selectors/options/entries, plain object MIDI data, and sparse inventory holes', () => {
    const midi = new MidiState()
    midi.registerPort({ id: 'p1', name: 'Board' })
    midi.handleMessage(new Uint8Array([0x91, 60, 100]), { id: 'p1', name: 'Board' })

    const arraySel = Object.assign([], { id: 'p1' })
    assert.equal(midi.getPortState(arraySel), midi)

    assert.ok(midi.getZoneVoice({ zone: 0 }))
    const arrayZoneOpts = Object.assign([], { zone: 0 })
    assert.equal(midi.getZoneVoice(arrayZoneOpts), null)

    const freshMidi = new MidiState()
    freshMidi.handleMessage({ 0: 0x90, 1: 64, 2: 120, length: 3 })
    assert.equal(freshMidi.getChannel(1).gate, 0)
    const dv = Object.assign(new DataView(new ArrayBuffer(4)), { length: 3, 0: 0x90, 1: 64, 2: 120 })
    freshMidi.handleMessage(dv)
    assert.equal(freshMidi.getChannel(1).gate, 0)

    withArrayPrototypePollution('0', 0x90, () => {
        const sparseMsg = []
        sparseMsg.length = 3
        sparseMsg[1] = 64
        sparseMsg[2] = 120
        freshMidi.handleMessage(sparseMsg)
        assert.equal(freshMidi.getChannel(1).gate, 0)
    })

    withArrayPrototypePollution('0', { id: 'p1', name: 'Board', connected: true }, () => {
        const sparseInv = []
        sparseInv.length = 1
        midi.setPortInventory(sparseInv)
        assert.equal(midi.getPortState({ name: 'Board' }), null)
    })

    const audio = new AudioState()
    const arrayDevice = Object.assign([], { id: 'd1', name: 'Mic', connected: true })
    audio.setDeviceInventory([arrayDevice])
    assert.equal(audio._deviceInventory.size, 0)
    withArrayPrototypePollution('0', { id: 'd1', name: 'Mic', connected: true }, () => {
        const sparseDevs = []
        sparseDevs.length = 1
        audio.setDeviceInventory(sparseDevs)
        assert.equal(audio._deviceInventory.size, 0)
    })
})

test('camera-contract rejects plain array-like vec3/matrix objects and array camera spoofs', () => {
    const base = defaultProgramCamera()
    assert.throws(
        () => validateProgramCamera({ ...base, pos: { 0: 1, 1: 2, 2: 3, length: 3 } }),
        TypeError
    )
    assert.throws(() => viewMatrix({ length: 16 }, base), TypeError)
    assert.throws(() => toWebGPUClip({ length: 16 }), TypeError)

    const arrayCamSpoof = Object.assign([], { _written: new Set(['fov']) })
    assert.throws(() => programCameraWrites(arrayCamSpoof), TypeError)
    assert.throws(() => clearProgramCameraWrites(arrayCamSpoof), TypeError)

    const cam = new ProgramCamera()
    assert.doesNotThrow(() => viewMatrix(new Float32Array(16), cam))
})
