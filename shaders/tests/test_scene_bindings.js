// shaders/tests/test_scene_bindings.js
import assert from 'node:assert'
import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { SceneTree } from '../src/scene/tree.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'
import { MidiState, AudioState } from '../src/runtime/external-input.js'
import { Pipeline } from '../src/runtime/pipeline.js'

// MIDI velocity decays with the milliseconds since note-on (evaluateMidi), and
// a note's time and an evaluation's time are both Date.now(). Held fixed, the
// clock cannot advance between the two, so an exact expected velocity does not
// depend on how fast the test runs. No assertion here needs time to pass.
const FIXED_NOW = Date.now()
Date.now = () => FIXED_NOW

function build(src) {
  const ir = compileScene(compile(src))
  const tree = SceneTree.fromIR(ir)
  const bindings = collectBindings(tree)
  return { ir, tree, bindings }
}

// A static scene yields no bindings and untouched transforms
{
  const { tree, bindings } = build(`
    search synth
    scene(mesh("box", pos: [1, 2, 3])).write(o0)
  `)
  assert.deepStrictEqual(bindings, [], 'no bindings in static scene')
  assert.deepStrictEqual(tree.getMeshNodes()[0].position, [1, 2, 3], 'static position intact')
}

// Canonical osc() rotation consumes the built-in percentage automation over
// the scene rotation range (0..360 degrees).
{
  const { tree, bindings } = build(`
    search synth
    scene(
      group(id: "spin", rot: [0, osc(type: oscKind.saw), 0],
        mesh("box")
      )
    ).write(o0)
  `)
  assert.strictEqual(bindings.length, 1, 'one binding collected')
  const b = bindings[0]
  assert.strictEqual(b.channel, 'rotation', 'rotation channel')
  assert.strictEqual(b.index, 1, 'component index')

  const spin = tree.getById('spin')
  assert.strictEqual(spin.rotation[1], 0, 'saw starts at zero degrees')
  assert.ok(Number.isFinite(spin.rotation[1]), 'no NaN in transforms')

  evaluateBindings(bindings, 0.25)
  assert.strictEqual(spin.rotation[1], 90, 'quarter loop maps to 90 degrees')
  evaluateBindings(bindings, 0.75)
  assert.strictEqual(spin.rotation[1], 270, 'three-quarter loop maps to 270 degrees')
}

// Evaluation dirties the node so world matrices recompute
{
  const { tree, bindings } = build(`
    search synth
    scene(
      mesh("box", pos: [osc(type: oscKind.saw), 0, 0])
    ).write(o0)
  `)
  const node = tree.getMeshNodes()[0]
  node.getWorldMatrix() // clean
  evaluateBindings(bindings, 0.25)
  assert.strictEqual(node._dirty, true, 'dirty after evaluation')
  assert.strictEqual(node.position[0], 0.25, 'unbounded position consumes raw oscillator percentage')
}

// Light intensity uses the same canonical evaluator without a second waveform.
{
  const { tree, bindings } = build(`
    search synth
    scene(
      light(type: "point", pos: [0, 4, 0], intensity: osc(type: oscKind.saw)),
      mesh("box")
    ).write(o0)
  `)
  assert.strictEqual(bindings.length, 1, 'light binding collected')
  assert.strictEqual(bindings[0].channel, 'intensity', 'intensity channel')
  assert.strictEqual(tree.lights[0].intensity, 0, 'saw starts at zero')
  evaluateBindings(bindings, 0.5)
  assert.strictEqual(tree.lights[0].intensity, 0.5, 'light follows canonical saw waveform')
}

// Built-in offset semantics are preserved for scene bindings.
{
  const { tree, bindings } = build(`
    search synth
    scene(
      mesh("box", pos: [0, osc(type: oscKind.sine, offset: 0.25), 0])
    ).write(o0)
  `)
  assert.ok(
    Math.abs(tree.getMeshNodes()[0].position[1] - 0.5) < 1e-12,
    'sine starts at midpoint with quarter-loop offset'
  )
  evaluateBindings(bindings, 0.25)
  assert.strictEqual(tree.getMeshNodes()[0].position[1], 1, 'offset advances to the sine peak')
  evaluateBindings(bindings, 0.5)
  assert.ok(
    Math.abs(tree.getMeshNodes()[0].position[1] - 0.5) < 1e-12,
    'half loop returns to midpoint'
  )
}

// A volume node animates exactly like a mesh: collectBindings walks every
// node in the tree, so the vol atlas placement is driven by the same clock.
{
  const { tree, bindings } = build(`
    search synth
    scene(
      volume(vol0, threshold: 0.4, rot: [0, osc(type: oscKind.saw), 0])
    ).write(o0)
  `)
  assert.strictEqual(bindings.length, 1, 'one volume binding collected')
  assert.strictEqual(bindings[0].channel, 'rotation', 'rotation channel')
  const volume = tree.getVolumeNodes()[0]
  assert.strictEqual(volume.rotation[1], 0, 'saw starts at zero degrees')
  volume.getWorldMatrix()
  evaluateBindings(bindings, 0.25)
  assert.strictEqual(volume.rotation[1], 90, 'quarter loop maps to 90 degrees')
  assert.strictEqual(volume._dirty, true, 'dirty after evaluation')
  assert.strictEqual(volume.threshold, 0.4, 'threshold is untouched by bindings')
}

// ---------------------------------------------------------------------------
// midi() and audio() bindings. They are collected and sanitized exactly like
// osc() ones, and evaluated through the same evaluators the pipeline uses for
// effect uniforms, against the same external state object the pipeline reads.
// ---------------------------------------------------------------------------

// A MIDI-driven rotation is collected, starts at its min, and follows the
// channel state once external state is threaded in.
{
  const { tree, bindings } = build(`
    search synth
    scene(
      group(id: "spin", rot: [0, midi(channel: 1, mode: midiMode.gateVelocity), 0],
        mesh("box")
      )
    ).write(o0)
  `)
  assert.strictEqual(bindings.length, 1, 'one midi binding collected')
  assert.strictEqual(bindings[0].channel, 'rotation', 'rotation channel')
  const spin = tree.getById('spin')
  assert.strictEqual(spin.rotation[1], 0, 'no external state yet: sits at the descriptor minimum')
  assert.ok(Number.isFinite(spin.rotation[1]), 'no NaN in transforms')

  const midi = new MidiState()
  const external = { midi, audio: null }
  midi.getChannel(1).noteOn(60, 127)
  evaluateBindings(bindings, 0, external)
  assert.ok(Math.abs(spin.rotation[1] - 360) < 1e-9, 'full velocity maps to the full rotation range')

  midi.getChannel(1).noteOff(60)
  evaluateBindings(bindings, 0, external)
  assert.strictEqual(spin.rotation[1], 0, 'gate off returns to zero degrees')
    assert.strictEqual(spin._dirty, true, 'dirty after evaluation')
}

// Scene bindings must route through the same selected-port registry as 2D
// uniforms. Two identical controller names must not collapse back into the
// aggregate state when an exact id is present.
{
  const { tree, bindings } = build(`
    search synth
    scene(
      group(id: "spin", rot: [0, midi(channel: 1, mode: midiMode.gateVelocity, name: "Launch Control XL", id: "left-id"), 0],
        mesh("box")
      )
    ).write(o0)
  `)
  const midi = new MidiState()
  midi.handleMessage(new Uint8Array([0x90, 60, 32]), { id: 'left-id', name: 'Launch Control XL' })
  midi.handleMessage(new Uint8Array([0x90, 72, 127]), { id: 'right-id', name: 'Launch Control XL' })

  evaluateBindings(bindings, 0, { midi, audio: null })
  assert.ok(
    Math.abs(tree.getById('spin').rotation[1] - (32 / 127) * 360) < 1e-9,
    'scene binding should read only the exact selected port'
  )
}

// A readable name remains a compatibility selector only while it identifies
// exactly one connected port. Ambiguity must hold the descriptor at its min.
{
  const { tree, bindings } = build(`
    search synth
    scene(mesh("box", pos: [midi(channel: 1, mode: midiMode.gateVelocity, min: 0.25, name: "Launch Control XL"), 0, 0])).write(o0)
  `)
  const midi = new MidiState()
  midi.handleMessage(new Uint8Array([0x90, 60, 64]), { id: 'left-id', name: 'Launch Control XL' })
  evaluateBindings(bindings, 0, { midi, audio: null })
  assert.ok(
    Math.abs(tree.getMeshNodes()[0].position[0] - (0.25 + (64 / 127) * 0.75)) < 1e-9,
    'one exact readable-name match should drive the scene'
  )

  midi.handleMessage(new Uint8Array([0x90, 72, 127]), { id: 'right-id', name: 'Launch Control XL' })
  evaluateBindings(bindings, 0, { midi, audio: null })
  assert.strictEqual(tree.getMeshNodes()[0].position[0], 0.25,
    'duplicate readable names should make the scene binding inert at min')
}

// The id remains authoritative across a port rename, then becomes unavailable
// immediately when that exact port disconnects.
{
  const { tree, bindings } = build(`
    search synth
    scene(mesh("box", pos: [midi(channel: 1, mode: midiMode.gateVelocity, min: 0.1, name: "Old Name", id: "port-id"), 0, 0])).write(o0)
  `)
  const midi = new MidiState()
  midi.handleMessage(new Uint8Array([0x90, 60, 127]), { id: 'port-id', name: 'New Name' })
  evaluateBindings(bindings, 0, { midi, audio: null })
  assert.strictEqual(tree.getMeshNodes()[0].position[0], 1,
    'exact id should drive the scene despite readable-name drift')

  midi.disconnectPort('port-id')
  evaluateBindings(bindings, 0, { midi, audio: null })
  assert.strictEqual(tree.getMeshNodes()[0].position[0], 0.1,
    'disconnected exact id should hold the scene binding at min')
}

// An audio-driven scale reads the same AudioState the pipeline reads.
{
  const { tree, bindings } = build(`
    search synth
    scene(
      mesh("box", scale: [audio(band: audioBand.low), 1, 1])
    ).write(o0)
  `)
  const node = tree.getMeshNodes()[0]
  assert.strictEqual(node.scale[0], 0, 'no external state yet: sits at the descriptor minimum')

  const audio = new AudioState()
  const external = { midi: null, audio }
  audio.low = 0.5
  evaluateBindings(bindings, 0, external)
  assert.ok(Math.abs(node.scale[0] - 0.5) < 1e-9, 'unbounded scale consumes the raw audio percentage')
  audio.low = 1
  evaluateBindings(bindings, 0.75, external)
  assert.strictEqual(node.scale[0], 1, 'audio is time-independent: loop position does not change it')
}

// Light intensity animates from midi() and audio() too.
{
  const { tree, bindings } = build(`
    search synth
    scene(
      light(type: "point", pos: [0, 4, 0], intensity: audio(audioBand.vol, min: 0.25, max: 1)),
      mesh("box")
    ).write(o0)
  `)
  assert.strictEqual(bindings.length, 1, 'light binding collected')
  assert.strictEqual(bindings[0].channel, 'intensity', 'intensity channel')
  assert.strictEqual(tree.lights[0].intensity, 0.25, 'starts at the descriptor minimum')

  const audio = new AudioState()
  audio.vol = 1
  evaluateBindings(bindings, 0, { midi: null, audio })
  assert.strictEqual(tree.lights[0].intensity, 1, 'light follows the audio band')
}

// All three kinds coexist on one node and advance together.
{
  const { tree, bindings } = build(`
    search synth
    scene(
      mesh("box", pos: [osc(type: oscKind.saw), midi(channel: 2, sensitivity: 0), audio(audioBand.high)])
    ).write(o0)
  `)
  assert.strictEqual(bindings.length, 3, 'one binding per animated component')
  const node = tree.getMeshNodes()[0]
  assert.deepStrictEqual(node.position, [0, 0, 0], 'every kind sanitizes to a finite loop-start value')

  const midi = new MidiState()
  const audio = new AudioState()
  midi.getChannel(2).noteOn(60, 127)
  audio.high = 0.25
  evaluateBindings(bindings, 0.5, { midi, audio })
  assert.strictEqual(node.position[0], 0.5, 'oscillator still follows normalized loop time')
  assert.ok(Math.abs(node.position[1] - 1) < 1e-9, 'midi component follows the channel')
  assert.ok(Math.abs(node.position[2] - 0.25) < 1e-9, 'audio component follows the band')
}

// Omitting the external state leaves midi/audio bindings at their minimum
// rather than producing NaN — the same contract the pipeline honours when no
// MidiState or AudioState has been set.
{
  const { tree, bindings } = build(`
    search synth
    scene(mesh("box", pos: [midi(1, min: 0.5), audio(audioBand.low, min: 0.25), 0])).write(o0)
  `)
  evaluateBindings(bindings, 0.5)
  const node = tree.getMeshNodes()[0]
  assert.strictEqual(node.position[0], 0.5, 'midi falls back to its minimum without state')
  assert.strictEqual(node.position[1], 0.25, 'audio falls back to its minimum without state')
}

// ---------------------------------------------------------------------------
// The state a scene binding reads is the pipeline's own externalState record —
// not a copy, not a parallel one. A scene and the 2D effects around it must
// answer to the same keyboard and the same track, so this hands
// evaluateBindings the very object resolveUniformValue reads and checks that
// setMidiState()/setAudioState() reach the scene through it.
// ---------------------------------------------------------------------------
{
  const { tree, bindings } = build(`
    search synth
    scene(
      mesh("box", pos: [midi(channel: 1, sensitivity: 0), audio(audioBand.vol), 0])
    ).write(o0)
  `)
  const node = tree.getMeshNodes()[0]
  const pipeline = new Pipeline(null, null)
  const midi = new MidiState()
  const audio = new AudioState()
  pipeline.setMidiState(midi)
  pipeline.setAudioState(audio)

  midi.getChannel(1).noteOn(60, 127)
  audio.vol = 0.5
  evaluateBindings(bindings, 0, pipeline.externalState)
  assert.ok(Math.abs(node.position[0] - 1) < 1e-9, 'the pipeline MidiState drives the scene')
  assert.ok(Math.abs(node.position[1] - 0.5) < 1e-9, 'the pipeline AudioState drives the scene')

  // Replacing the host state on the pipeline replaces it for the scene too:
  // the binding holds no reference of its own.
  const replacement = new AudioState()
  replacement.vol = 0.25
  pipeline.setAudioState(replacement)
  evaluateBindings(bindings, 0, pipeline.externalState)
  assert.ok(Math.abs(node.position[1] - 0.25) < 1e-9, 'a replaced AudioState reaches the scene')
}

{
  const { tree, bindings } = build(`search synth
    scene(mesh("box", pos: [midi(channel: 1, mode: midiMode.cc, cc: 74), audio(band: audioBand.low, channel: 2, name: "Interface", id: "right"), 0])).write(o0)`)
  const midi = new MidiState()
  midi.handleMessage(new Uint8Array([0xb0, 1, 127]))
  midi.handleMessage(new Uint8Array([0xb0, 74, 64]))
  const audio = new AudioState()
  audio.setBands(1, 0, 0)
  audio.registerDevice({ id: 'left', name: 'Interface', channelCount: 2 })
  audio.registerDevice({ id: 'right', name: 'Interface', channelCount: 2 })
  audio.setChannelValues('right', 2, { low: 0.3 })
  evaluateBindings(bindings, 0, { midi, audio })
  assert.ok(Math.abs(tree.getMeshNodes()[0].position[0] - 64 / 127) < 1e-9, 'selected MIDI controller drives scene')
  assert.strictEqual(tree.getMeshNodes()[0].position[1], 0.3, 'selected audio device and channel drive scene')
  audio.disconnectDevice('right')
  evaluateBindings(bindings, 0, { midi, audio })
  assert.strictEqual(tree.getMeshNodes()[0].position[1], 0, 'missing selected device stays at minimum')
}

{
  const { tree, bindings } = build(`search synth
    scene(mesh("box", pos: [midi(zone: midiZone.lower, members: 3, mode: midiMode.gateVelocity), 0, 0])).write(o0)`)
  assert.strictEqual(bindings.length, 1, 'zone selector is collected as a binding')
  const midi = new MidiState()
  midi.handleMessage(new Uint8Array([0x91, 60, 127]))
  evaluateBindings(bindings, 0, { midi, audio: null })
  assert.strictEqual(tree.getMeshNodes()[0].position[0], 1, 'zone member drives scene')
}

{
  const { tree, bindings } = build(`search synth
    scene(mesh("box", pos: [midi(channel: 1, mode: midiMode.cc14, cc: 10), midi(channel: 1, mode: midiMode.nrpn, nrpn: 130), 0])).write(o0)`)
  const midi = new MidiState()
  for (const message of [[0xb0, 10, 64], [0xb0, 42, 127], [0xb0, 99, 1], [0xb0, 98, 2], [0xb0, 6, 32], [0xb0, 38, 7]]) midi.handleMessage(message)
  evaluateBindings(bindings, 0, { midi, audio: null })
  assert.ok(Math.abs(tree.getMeshNodes()[0].position[0] - 8319 / 16383) < 1e-9, 'paired MIDI controller drives scene')
  assert.ok(Math.abs(tree.getMeshNodes()[0].position[1] - 4103 / 16383) < 1e-9, 'selected NRPN drives scene')
}

for (const selector of [
  'midi(channel: 1, mode: midiMode.cc14, cc: 32)',
  'midi(channel: 1, mode: midiMode.nrpn)',
  'midi(zone: midiZone.lower, members: 16)',
  'audio(band: audioBand.low, channel: 33)'
]) {
  assert.throws(() => build(`search synth\nscene(mesh("box", pos: [${selector}, 0, 0])).write(o0)`), /must be|requires/, `invalid selector ${selector} is rejected`)
}

// Defensive handling for null/malformed trees, cyclic node graphs, and
// null/malformed bindings passed to collectBindings / evaluateBindings.
{
  assert.deepStrictEqual(collectBindings(null), [], 'collectBindings(null) returns empty list')
  assert.deepStrictEqual(collectBindings(undefined), [], 'collectBindings(undefined) returns empty list')
  assert.deepStrictEqual(collectBindings({}), [], 'collectBindings({}) returns empty list')
  assert.deepStrictEqual(
    collectBindings({ root: { children: [null, undefined, 42] }, lights: [null, 'bad'] }),
    [],
    'collectBindings skips null and non-object child nodes and lights'
  )

  // Cyclic child graph must terminate without stack overflow and still collect valid bindings
  const oscDesc = { type: 'Oscillator', oscType: 2, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
  const cycRoot = { _position: [oscDesc, 0, 0], children: [], _dirty: false, _markDirty() { this._dirty = true } }
  const cycChild = { _rotation: [0, { ...oscDesc }, 0], children: [cycRoot], _dirty: false, _markDirty() { this._dirty = true } }
  cycRoot.children.push(cycChild, cycRoot)
  const cycBindings = collectBindings({ root: cycRoot, lights: [] })
  assert.strictEqual(cycBindings.length, 2, 'cyclic tree collects each reachable node binding once without stack overflow')
  assert.strictEqual(cycRoot._position[0], 0, 'root binding sanitized to loop start')
  assert.strictEqual(cycChild._rotation[1], 0, 'child rotation binding sanitized to loop start')
  evaluateBindings(cycBindings, 0.5)
  assert.strictEqual(cycRoot._position[0], 0.5, 'root binding updates cleanly')
  assert.strictEqual(cycChild._rotation[1], 180, 'child rotation binding updates cleanly')
  assert.strictEqual(cycRoot._dirty, true, 'root marked dirty')
  assert.strictEqual(cycChild._dirty, true, 'child marked dirty')

  // evaluateBindings handles null/non-iterable bindings and malformed entries without throwing
  assert.doesNotThrow(() => evaluateBindings(null, 0), 'evaluateBindings(null, 0) does not throw')
  assert.doesNotThrow(() => evaluateBindings(undefined, 0), 'evaluateBindings(undefined, 0) does not throw')
  assert.doesNotThrow(() => evaluateBindings('not-a-list', 0), 'evaluateBindings string does not throw')
  assert.doesNotThrow(() => evaluateBindings(123, 0), 'evaluateBindings number does not throw')

  const validTarget = { _position: [0, 0, 0], _dirty: false, _markDirty() { this._dirty = true } }
  const noMarkDirtyTarget = { _position: [0, 0, 0] }
  assert.doesNotThrow(() => evaluateBindings([
    null,
    undefined,
    {},
    { target: null, channel: 'position', index: 0, descriptor: oscDesc },
    { target: {}, channel: 'position', index: 0, descriptor: oscDesc },
    { target: { _position: [0] }, channel: 'position', index: 5, descriptor: oscDesc },
    { target: { _position: [0] }, channel: 'position', index: -1, descriptor: oscDesc },
    { target: { _position: [0] }, channel: 'proto__', index: 0, descriptor: oscDesc },
    { target: { _position: [0] }, channel: 'position', index: 0, descriptor: null },
    { target: noMarkDirtyTarget, channel: 'position', index: 0, descriptor: oscDesc, range: null },
    { target: validTarget, channel: 'position', index: 0, descriptor: oscDesc, range: null }
  ], 0.25), 'malformed entries skipped while valid entries still evaluate')
  assert.strictEqual(noMarkDirtyTarget._position[0], 0.25, 'target without _markDirty still updates without throwing')
  assert.strictEqual(validTarget._position[0], 0.25, 'valid binding after malformed entries still updates')
  assert.strictEqual(validTarget._dirty, true, 'valid binding marks target dirty')

  const light = { intensity: { ...oscDesc } }
  const mixed = collectBindings({ root: { children: 7 }, lights: new Set([null, light]) })
  assert.strictEqual(mixed.length, 1)
  assert.strictEqual(light.intensity, 0)
  evaluateBindings(new Set(mixed), 0.5)
  assert.strictEqual(light.intensity, 0.5)
  assert.deepStrictEqual(collectBindings({ root: { _position: { length: 1 } }, lights: {} }), [])

  const invalidRange = { target: validTarget, channel: 'position', index: 1, descriptor: oscDesc, range: {} }
  evaluateBindings([invalidRange], 0.75)
  assert.strictEqual(validTarget._position[1], 0.75)
}

// GAP-332: wide finite binding ranges never overflow max - min to NaN
{
  const wideTarget = { _position: [0, 0, 0], _dirty: false, _markDirty() { this._dirty = true } }
  const wideOsc = { type: 'Oscillator', oscType: 2, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
  const wideBindings = [{
    target: wideTarget,
    channel: 'position',
    index: 0,
    descriptor: wideOsc,
    range: { min: -1e308, max: 1e308 }
  }]
  evaluateBindings(wideBindings, 0)
  assert.ok(Number.isFinite(wideTarget._position[0]), `percentage 0 on wide range must stay finite, got ${wideTarget._position[0]}`)
  assert.strictEqual(wideTarget._position[0], -1e308, 'percentage 0 maps to range.min on wide range')
  evaluateBindings(wideBindings, 0.5)
  assert.ok(Number.isFinite(wideTarget._position[0]), `percentage 0.5 on wide range must stay finite, got ${wideTarget._position[0]}`)
  assert.strictEqual(wideTarget._position[0], 0, 'percentage 0.5 maps to midpoint on symmetric wide range')
}

// GAP-632: collectBindings handles null-prototype node ids and applyBinding blocks non-string/prototype-polluting channels
{
  const oscDesc = { type: 'Oscillator', oscType: 2, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
  const nullProtoId = Object.create(null)
  const toxicId = Object.create(null)
  Object.defineProperty(toxicId, Symbol.toStringTag, { get() { throw new Error('boom') } })

  for (const id of [nullProtoId, toxicId, Symbol('node')]) {
    const root = { id, _position: [{ ...oscDesc }, 0, 0], children: [] }
    const collected = collectBindings({ root, lights: [] })
    assert.strictEqual(collected.length, 1)
    assert.strictEqual(typeof collected[0].scope, 'string')
  }

  const target = {}
  const origProto = Object.getPrototypeOf(target)
  evaluateBindings([
    { target, channel: '__proto__', descriptor: oscDesc },
    { target, channel: 'constructor', descriptor: oscDesc },
    { target, channel: 'prototype', descriptor: oscDesc },
    { target, channel: undefined, descriptor: oscDesc }
  ], 0.5)
  assert.strictEqual(Object.getPrototypeOf(target), origProto)
  assert.strictEqual(Object.hasOwn(target, 'constructor'), false)
  assert.strictEqual(Object.hasOwn(target, 'prototype'), false)
  assert.strictEqual(Object.hasOwn(target, 'undefined'), false)
}

// GAP-648: light-vector position validation, safe diagnostic formatting, null world matrices,
// null-prototype node ids, array materials, and unsafe/missing scalar channels.
{
  // Light-vector position bindings must route to the light-vector branch and report `field` ("pos")
  assert.throws(
    () => validateEvaluatedSceneBindings(null, [{
      target: { _position: [NaN, 0, 0] },
      channel: 'position',
      index: 0,
      kind: 'light-vector',
      scope: 'light[0]',
      field: 'pos'
    }]),
    (err) => err instanceof RangeError && err.message.includes('light[0].pos[0]'),
    'light-vector position binding must report field name pos'
  )

  // Null-prototype / Symbol / unformattable values and scopes throw deterministic RangeError, not TypeError
  const unformattable = Object.create(null)
  Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('boom') } })
  assert.throws(
    () => validateEvaluatedSceneBindings(null, [{
      target: { emission: Object.create(null) },
      channel: 'emission',
      scope: Object.create(null),
      field: Symbol('emit')
    }]),
    (err) => err instanceof RangeError && err.message.includes('Symbol(emit)'),
    'null-prototype value/scope and Symbol field must throw RangeError'
  )
  assert.throws(
    () => validateEvaluatedSceneBindings(null, [{
      target: { emission: unformattable },
      channel: 'emission',
      scope: unformattable,
      field: 'emission'
    }]),
    (err) => err instanceof RangeError && err.message.includes('[unformattable value]'),
    'unformattable value/scope must throw RangeError'
  )

  // Null or short getWorldMatrix() on a bound parent scale throws RangeError, not TypeError
  for (const badMatrix of [null, undefined, [1, 2, 3]]) {
    assert.throws(
      () => validateEvaluatedSceneBindings(null, [{
        target: { _scale: [1, 1, 1], children: [{}], getWorldMatrix: () => badMatrix },
        channel: 'scale',
        index: 0,
        kind: 'transform',
        scope: 'parent0'
      }]),
      RangeError,
      'invalid parent world matrix must throw RangeError'
    )
  }

  // Non-numeric min/max bounds (e.g. Symbol) do not throw TypeError on comparison
  assert.doesNotThrow(
    () => validateEvaluatedSceneBindings(null, [{
      target: { intensity: 0.5 },
      channel: 'intensity',
      scope: 'light[0]',
      min: Symbol('min'),
      max: Symbol('max')
    }]),
    'Symbol min/max must not throw TypeError'
  )

  // collectBindings formats null-prototype / Symbol / throwing node.id safely and ignores array materials
  const oscDesc = { type: 'Oscillator', oscType: 2, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
  const idBindings = collectBindings({
    root: {
      id: Object.create(null),
      _position: [{ ...oscDesc }, 0, 0],
      children: [{ id: Symbol('child'), _position: [{ ...oscDesc }, 0, 0], children: [] }]
    },
    materials: [{ baseColor: [{ ...oscDesc }, 0, 0] }]
  })
  assert.strictEqual(idBindings.length, 2, 'array materials must be ignored while node bindings still collect')
  assert.strictEqual(idBindings[0].scope, '[object Object]')
  assert.strictEqual(idBindings[1].scope, 'Symbol(child)')

  // evaluateBindings ignores missing/empty/unsafe scalar channels without writing target.undefined or __proto__
  const scalarTarget = {}
  const origProto = Object.getPrototypeOf(scalarTarget)
  evaluateBindings([
    { target: scalarTarget, channel: undefined, descriptor: oscDesc },
    { target: scalarTarget, channel: '', descriptor: oscDesc },
    { target: scalarTarget, channel: '__proto__', descriptor: oscDesc },
    { target: scalarTarget, channel: 'constructor', descriptor: oscDesc },
    { target: scalarTarget, channel: 'prototype', descriptor: oscDesc }
  ], 0.5)
  assert.deepStrictEqual(Object.keys(scalarTarget), [], 'unsafe/missing scalar channels must not mutate target')
  assert.strictEqual(Object.getPrototypeOf(scalarTarget), origProto)
}

console.log('Scene bindings tests passed')
