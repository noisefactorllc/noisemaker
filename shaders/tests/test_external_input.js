/**
 * Tests for External Input State Classes (MIDI & Audio)
 *
 * Tests the MidiState, MidiChannelState, and AudioState classes
 * that provide real-time input state for midi() and audio() functions.
 */

import { MidiState, MidiChannelState, MidiInputManager, AudioInputManager, AudioState } from '../src/runtime/external-input.js'
import { Pipeline, evaluateAudio, evaluateMidi } from '../src/runtime/pipeline.js'

let passCount = 0
let failCount = 0

function test(name, fn) {
    try {
        fn()
        console.log(`PASS: ${name}`)
        passCount++
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e.message)
        failCount++
    }
}

async function asyncTest(name, fn) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
        passCount++
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e.message)
        failCount++
    }
}

function assert(condition, message) {
    if (!condition) {
        throw new Error(message || 'Assertion failed')
    }
}

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        throw new Error(`${message || 'Assertion failed'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
}

function assertApprox(actual, expected, tolerance = 0.001, message) {
    if (Math.abs(actual - expected) > tolerance) {
        throw new Error(`${message || 'Assertion failed'}: expected ~${expected}, got ${actual}`)
    }
}

test('AudioState reuses its analyser frequency buffer between frames', () => {
    const audio = new AudioState({ deviceRegistry: false })
    const buffers = []
    const analyser = {
        frequencyBinCount: 128,
        getByteFrequencyData(buffer) {
            buffers.push(buffer)
            buffer.fill(0)
        }
    }

    audio.updateFromAnalyser(analyser)
    audio.updateFromAnalyser(analyser)

    assertEqual(buffers.length, 2, 'both frames should be analyzed')
    assert(buffers[0] === buffers[1], 'unchanged FFT size should reuse one typed array')
})

// ============================================================================
// MidiChannelState Tests
// ============================================================================

console.log('\n=== MidiChannelState Tests ===\n')

test('MidiChannelState initializes with zeros', () => {
    const channel = new MidiChannelState()
    assertEqual(channel.key, 0, 'key should be 0')
    assertEqual(channel.velocity, 0, 'velocity should be 0')
    assertEqual(channel.gate, 0, 'gate should be 0')
    assertEqual(channel.time, 0, 'time should be 0')
})

test('MidiChannelState.noteOn sets all properties', () => {
    const channel = new MidiChannelState()
    const before = Date.now()
    channel.noteOn(60, 100)
    const after = Date.now()

    assertEqual(channel.key, 60, 'key should be 60')
    assertEqual(channel.velocity, 100, 'velocity should be 100')
    assertEqual(channel.gate, 1, 'gate should be 1')
    assert(channel.time >= before && channel.time <= after, 'time should be set to current time')
})

test('MidiChannelState.noteOff clears gate but preserves key/velocity', () => {
    const channel = new MidiChannelState()
    channel.noteOn(60, 100)
    channel.noteOff()

    assertEqual(channel.key, 60, 'key should remain 60')
    assertEqual(channel.velocity, 100, 'velocity should remain 100')
    assertEqual(channel.gate, 0, 'gate should be 0')
})

test('MidiChannelState.reset clears all properties', () => {
    const channel = new MidiChannelState()
    channel.noteOn(60, 100)
    channel.reset()

    assertEqual(channel.key, 0, 'key should be 0')
    assertEqual(channel.velocity, 0, 'velocity should be 0')
    assertEqual(channel.gate, 0, 'gate should be 0')
    assertEqual(channel.time, 0, 'time should be 0')
})

// ============================================================================
// MidiState Tests
// ============================================================================

console.log('\n=== MidiState Tests ===\n')

test('MidiState initializes 16 channels', () => {
    const midi = new MidiState()
    for (let i = 1; i <= 16; i++) {
        assert(midi.channels[i] instanceof MidiChannelState, `channel ${i} should exist`)
    }
})

test('MidiState.getChannel returns correct channel', () => {
    const midi = new MidiState()
    midi.channels[5].noteOn(64, 80)

    const ch5 = midi.getChannel(5)
    assertEqual(ch5.key, 64, 'should return channel 5')
    assertEqual(ch5.velocity, 80, 'should have correct velocity')
})

test('MidiState.getChannel falls back to channel 1 for invalid channels', () => {
    const midi = new MidiState()
    midi.channels[1].noteOn(60, 100)

    const invalid = midi.getChannel(99)
    assertEqual(invalid.key, 60, 'should fall back to channel 1')
})

test('invalid channel data cannot introduce or reconnect a duplicate named MIDI input', () => {
    const midi = new MidiState()
    const source = { id: 'a', name: 'Controller' }
    const duplicate = { id: 'b', name: 'Controller' }
    midi.handleMessage([0x90, 60, 100], source)
    const named = { name: source.name }
    const original = midi.getPortState(named)
    assert(original)
    for (const data of [[0x90], [0x90, 60], [0xb0, 1, 128], new Uint8Array([0xd0])]) {
        midi.handleMessage(data, duplicate)
        assertEqual(midi.getPorts().length, 1)
        assertEqual(midi.getPortState(named), original)
    }
    midi.handleMessage([0xd0, 75], duplicate)
    assertEqual(midi.getPortState(duplicate).getChannel(1).pressure, 75)
    assertEqual(midi.getPortState(named), null)
    midi.disconnectPort(duplicate.id)
    midi.handleMessage([0x80, 60], duplicate)
    assertEqual(midi.getPortState(named), original)
    midi.handleMessage([0xf8], duplicate)
    assertEqual(midi.getPortState(duplicate).clockCount, 1)
    assertEqual(midi.clockCount, 1)
})

test('MidiState.handleMessage processes note on', () => {
    const midi = new MidiState()
    // Note On, channel 1 (0x90), key 60, velocity 100
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))

    const ch1 = midi.getChannel(1)
    assertEqual(ch1.key, 60, 'key should be 60')
    assertEqual(ch1.velocity, 100, 'velocity should be 100')
    assertEqual(ch1.gate, 1, 'gate should be 1')
})

test('MidiState.handleMessage processes note on for channel 5', () => {
    const midi = new MidiState()
    // Note On, channel 5 (0x94), key 72, velocity 64
    midi.handleMessage(new Uint8Array([0x94, 72, 64]))

    const ch5 = midi.getChannel(5)
    assertEqual(ch5.key, 72, 'key should be 72')
    assertEqual(ch5.velocity, 64, 'velocity should be 64')
    assertEqual(ch5.gate, 1, 'gate should be 1')
})

test('MidiState.handleMessage processes note off (0x80)', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))  // Note on
    midi.handleMessage(new Uint8Array([0x80, 60, 0]))    // Note off

    const ch1 = midi.getChannel(1)
    assertEqual(ch1.gate, 0, 'gate should be 0')
    assertEqual(ch1.key, 60, 'key should remain')
})

test('MidiState.handleMessage processes note on with velocity 0 as note off', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))  // Note on
    midi.handleMessage(new Uint8Array([0x90, 60, 0]))    // Note on with vel 0

    const ch1 = midi.getChannel(1)
    assertEqual(ch1.gate, 0, 'gate should be 0')
})

test('MidiState.reset clears all channels', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))
    midi.handleMessage(new Uint8Array([0x95, 72, 80]))
    midi.reset()

    for (let i = 1; i <= 16; i++) {
        assertEqual(midi.channels[i].gate, 0, `channel ${i} gate should be 0`)
        assertEqual(midi.channels[i].key, 0, `channel ${i} key should be 0`)
    }
})

test('MidiState restores the newest held note on both the port and aggregate channels', () => {
    const midi = new MidiState()
    const port = { id: 'left-id', name: 'Keyboard' }
    midi.handleMessage(new Uint8Array([0x90, 60, 40]), port)
    midi.handleMessage(new Uint8Array([0x90, 72, 100]), port)
    midi.handleMessage(new Uint8Array([0x80, 72, 0]), port)
    const channels = [midi.getPortState(port).getChannel(1), midi.getChannel(1)]
    for (const channel of channels) {
        assertEqual(channel.gate, 1, 'a key is still held')
        assertEqual(channel.key, 60, 'restore the held key')
        assertEqual(channel.velocity, 40, 'restore its velocity')
        assertEqual(channel.time, channel.heldNotes.get(60).time, 'restore its time')
    }
    midi.handleMessage(new Uint8Array([0x90, 60, 0]), port)
    for (const channel of channels) assertEqual(channel.gate, 0, 'last release clears gate')
})

test('MidiState isolates messages by Web MIDI port while preserving the aggregate', () => {
    const midi = new MidiState()

    midi.handleMessage(new Uint8Array([0x90, 60, 40]), { id: 'left-id', name: 'Launch Control XL' })
    midi.handleMessage(new Uint8Array([0x90, 72, 100]), { id: 'right-id', name: 'Launch Control XL' })

    assertEqual(midi.getChannel(1).key, 72, 'legacy aggregate should retain the latest message')
    assertEqual(midi.getPortState({ name: 'Launch Control XL', id: 'left-id' }).getChannel(1).key,
        60, 'left port should retain only its own message')
    assertEqual(midi.getPortState({ name: 'Launch Control XL', id: 'right-id' }).getChannel(1).key,
        72, 'right port should retain only its own message')
})

test('MidiState resolves a unique readable name but rejects an ambiguous one', () => {
    const midi = new MidiState()
    midi.registerPort({ id: 'left-id', name: 'Launch Control XL' })

    assert(midi.getPortState({ name: 'Launch Control XL' }), 'one readable-name match should resolve')

    midi.registerPort({ id: 'right-id', name: 'Launch Control XL' })
    assertEqual(midi.getPortState({ name: 'Launch Control XL' }), null,
        'duplicate readable names should be ambiguous')
})

test('MidiState uses id as authority when a port name changes', () => {
    const midi = new MidiState()
    midi.registerPort({ id: 'port-id', name: 'Renamed Controller' })

    const selected = midi.getPortState({ name: 'Old Controller Name', id: 'port-id' })
    assert(selected, 'matching id should resolve despite a stale readable name')
})

test('MidiState makes a disconnected selected port unavailable and clears its held notes', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 127]), { id: 'port-id', name: 'Launch Control XL' })
    const portState = midi.getPortState({ name: 'Launch Control XL', id: 'port-id' })
    assertEqual(portState.getChannel(1).gate, 1, 'fixture should begin with a held note')

    midi.disconnectPort('port-id')

    assertEqual(portState.getChannel(1).gate, 0, 'disconnect should clear held notes')
    assertEqual(midi.getPortState({ name: 'Launch Control XL', id: 'port-id' }), null,
        'disconnected exact port should not resolve')
})

test('MidiState exposes structured connected-port inventory', () => {
    const midi = new MidiState()
    midi.registerPort({ id: 'port-id', name: 'Launch Control XL' })

    assertEqual(JSON.stringify(midi.getPorts()), JSON.stringify([
        { id: 'port-id', name: 'Launch Control XL', connected: true }
    ]), 'inventory should expose the Web MIDI identity fields and connection state')
})

console.log('\n=== MidiInputManager Tests ===\n')

await asyncTest('MidiInputManager routes messages with structured port identity and reports hot-plug state', async () => {
    const input = {
        id: 'port-id',
        manufacturer: 'Novation',
        name: 'Launch Control XL',
        type: 'input',
        version: '1',
        state: 'connected',
        connection: 'closed',
        onmidimessage: null,
        open() { this.connection = 'open'; return Promise.resolve(this) },
        close() { this.connection = 'closed'; return Promise.resolve(this) }
    }
    const access = {
        inputs: new Map([[input.id, input]]),
        outputs: new Map(),
        onstatechange: null,
        sysexEnabled: false
    }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { requestMIDIAccess: async () => access }
    })

    try {
        const midiState = new MidiState()
        const manager = new MidiInputManager({ setMidiState: () => midiState })
        const inventories = []
        const statuses = []
        manager.onPortsChange(ports => inventories.push(ports))
        manager.onStatusChange((message, status) => statuses.push({ message, status }))

        assertEqual(await manager.enable(), true, 'manager should enable')
        assertEqual(manager.getStatus().state, 'enabled',
            'manager should expose a structured enabled state')
        assertEqual(manager.getStatus().message, 'MIDI enabled (1 device)',
            'manager should expose the enabled status message')
        assertEqual(manager.getStatus().deviceCount, 1,
            'manager should expose the enabled device count')
        assert(statuses.some(entry => entry.status?.state === 'enabled'),
            'status callback should include a structured enabled state')
        assertEqual(JSON.stringify(manager.getPorts()), JSON.stringify([
            { id: 'port-id', name: 'Launch Control XL', connected: true }
        ]), 'initial inventory should be structured')

        input.onmidimessage({ data: new Uint8Array([0x90, 60, 100]) })
        assertEqual(midiState.getPortState({ id: 'port-id' }).getChannel(1).key, 60,
            'input callback should retain the originating port identity')

        input.state = 'disconnected'
        access.inputs.delete(input.id)
        access.onstatechange({ port: input })
        assertEqual(manager.getStatus().state, 'disconnected',
            'disconnect should expose a structured disconnected state')
        assertEqual(manager.getStatus().port.id, 'port-id',
            'disconnect status should identify the affected port')
        assertEqual(midiState.getPortState({ id: 'port-id' }), null,
            'disconnect event should make the exact port unavailable')
        assert(inventories.some(ports => ports[0]?.connected === false),
            'port callback should report the disconnected state')
    } finally {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: previousNavigator
        })
    }
})

await asyncTest('MidiInputManager classifies non-permission access failures as operational errors', async () => {
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { requestMIDIAccess: async () => { throw new Error('adapter unavailable') } }
    })

    try {
        const manager = new MidiInputManager({ setMidiState: () => new MidiState() })
        assertEqual(await manager.enable(), false, 'manager should report failed enable')
        assertEqual(manager.getStatus().state, 'error',
            'non-permission access failure should not be reported as denied')
    } finally {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: previousNavigator
        })
    }
})

await asyncTest('MidiInputManager handles rejected port open without an unhandled promise', async () => {
    const input = {
        id: 'broken-port',
        name: 'Broken Controller',
        type: 'input',
        state: 'connected',
        connection: 'closed',
        onmidimessage: null,
        open: async () => { throw new Error('open failed') }
    }
    const access = {
        inputs: new Map([[input.id, input]]),
        outputs: new Map(),
        onstatechange: null
    }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { requestMIDIAccess: async () => access }
    })

    try {
        const midiState = new MidiState()
        const manager = new MidiInputManager({ setMidiState: () => midiState })
        assertEqual(await manager.enable(), true, 'MIDI access itself should remain enabled')
        assertEqual(manager.getStatus().state, 'error', 'port open rejection should be an operational error')
        assertEqual(midiState.getPortState({ id: 'broken-port' }), null,
            'a port that failed to open must not be registered as connected')
    } finally {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: previousNavigator
        })
    }
})

await asyncTest('MidiInputManager coalesces concurrent enable requests', async () => {
    let requestCount = 0
    let resolveAccess
    const accessPromise = new Promise(resolve => { resolveAccess = resolve })
    const access = { inputs: new Map(), outputs: new Map(), onstatechange: null }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
            requestMIDIAccess: () => {
                requestCount++
                return accessPromise
            }
        }
    })

    try {
        let stateCount = 0
        const manager = new MidiInputManager({
            setMidiState: () => { stateCount++; return new MidiState() }
        })
        const first = manager.enable()
        const second = manager.enable()
        assertEqual(requestCount, 1, 'concurrent callers should share one permission request')
        resolveAccess(access)
        assertEqual(await first, true, 'first caller should receive successful enable')
        assertEqual(await second, true, 'second caller should share successful enable')
        assertEqual(stateCount, 1, 'renderer should receive only one MidiState')
    } finally {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: previousNavigator
        })
    }
})

await asyncTest('MidiInputManager disable cancels a pending permission request', async () => {
    let resolveAccess
    const accessPromise = new Promise(resolve => { resolveAccess = resolve })
    const access = { inputs: new Map(), outputs: new Map(), onstatechange: null }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { requestMIDIAccess: () => accessPromise }
    })

    try {
        let stateCount = 0
        const manager = new MidiInputManager({
            setMidiState: () => { stateCount++; return new MidiState() }
        })
        const enabling = manager.enable()
        manager.disable()
        resolveAccess(access)

        assertEqual(await enabling, false, 'cancelled enable should report false')
        assertEqual(manager.enabled, false, 'manager must remain disabled')
        assertEqual(stateCount, 0, 'cancelled request must not install renderer state')
        assertEqual(access.onstatechange, null, 'cancelled request must not install a port listener')
    } finally {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: previousNavigator
        })
    }
})

await asyncTest('MidiInputManager disable survives a stale port-open rejection', async () => {
    let rejectOpen
    const openPromise = new Promise((resolve, reject) => { rejectOpen = reject })
    const input = {
        id: 'slow-port',
        name: 'Slow Controller',
        type: 'input',
        state: 'connected',
        connection: 'closed',
        onmidimessage: null,
        open: () => openPromise
    }
    const access = { inputs: new Map([[input.id, input]]), outputs: new Map(), onstatechange: null }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { requestMIDIAccess: async () => access }
    })

    try {
        const manager = new MidiInputManager({ setMidiState: () => new MidiState() })
        const enabling = manager.enable()
        await Promise.resolve()
        manager.disable()
        rejectOpen(new Error('late open failure'))

        assertEqual(await enabling, false, 'stale open failure should settle as cancelled')
        assertEqual(manager.getStatus().state, 'disabled',
            'stale open failure must not overwrite disabled status')
    } finally {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: previousNavigator
        })
    }
})

await asyncTest('stale port-open rejection cannot disconnect a newer generation', async () => {
    let rejectOldOpen
    const oldOpen = new Promise((resolve, reject) => { rejectOldOpen = reject })
    const oldInput = {
        id: 'shared-port',
        name: 'Old Controller',
        type: 'input',
        state: 'connected',
        connection: 'closed',
        onmidimessage: null,
        open: () => oldOpen
    }
    const newInput = {
        id: 'shared-port',
        name: 'New Controller',
        type: 'input',
        state: 'connected',
        connection: 'open',
        onmidimessage: null
    }
    const accesses = [
        { inputs: new Map([[oldInput.id, oldInput]]), outputs: new Map(), onstatechange: null },
        { inputs: new Map([[newInput.id, newInput]]), outputs: new Map(), onstatechange: null }
    ]
    let requestIndex = 0
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { requestMIDIAccess: async () => accesses[requestIndex++] }
    })

    try {
        const manager = new MidiInputManager({ setMidiState: () => new MidiState() })
        const oldEnable = manager.enable()
        await Promise.resolve()
        manager.disable()
        assertEqual(await manager.enable(), true, 'new generation should enable')
        rejectOldOpen(new Error('stale failure'))
        assertEqual(await oldEnable, false, 'old generation should settle as cancelled')

        assertEqual(manager.enabled, true, 'new generation should remain enabled')
        assertEqual(JSON.stringify(manager.getPorts()), JSON.stringify([
            { id: 'shared-port', name: 'New Controller', connected: true }
        ]), 'stale failure must not mutate the new generation port state')
        assertEqual(manager.getStatus().state, 'enabled',
            'stale failure must not overwrite the new generation status')
    } finally {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: previousNavigator
        })
    }
})

await asyncTest('a stale hot-plug open cannot resurrect a disconnected port', async () => {
    let resolveOpen
    const openPromise = new Promise(resolve => { resolveOpen = resolve })
    const input = {
        id: 'slow-hotplug-port',
        name: 'Slow Hotplug Controller',
        type: 'input',
        state: 'connected',
        connection: 'closed',
        onmidimessage: null,
        open: () => openPromise
    }
    const access = { inputs: new Map(), outputs: new Map(), onstatechange: null }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { requestMIDIAccess: async () => access }
    })

    try {
        const manager = new MidiInputManager({ setMidiState: () => new MidiState() })
        assertEqual(await manager.enable(), true, 'manager should enable without initial ports')

        access.inputs.set(input.id, input)
        const connecting = access.onstatechange({ port: input })
        await Promise.resolve()

        input.state = 'disconnected'
        access.inputs.delete(input.id)
        await access.onstatechange({ port: input })
        resolveOpen(input)
        await connecting

        assertEqual(manager.getStatus().state, 'disconnected',
            'stale open completion must not overwrite disconnected status')
        assertEqual(manager.getPorts().length, 1,
            'physical inventory should retain the encountered input')
        assertEqual(manager.getPorts()[0].connected, false,
            'stale open completion must not reconnect the physical inventory entry')
        assertEqual(input.onmidimessage, null,
            'stale open completion must not restore the message listener')
    } finally {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: previousNavigator
        })
    }
})

await asyncTest('MIDI physical inventory keeps failed-open duplicate names ambiguous', async () => {
    const a = { id: 'twin-a', name: 'Twin', type: 'input', state: 'connected', connection: 'closed',
        onmidimessage: null, async open() { this.connection = 'open'; return this } }
    const b = { id: 'twin-b', name: 'Twin', type: 'input', state: 'connected', connection: 'closed',
        onmidimessage: null, async open() { throw new Error('busy') } }
    const access = { inputs: new Map([[a.id, a], [b.id, b]]), onstatechange: null }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true,
        value: { requestMIDIAccess: async () => access } })
    const midi = new MidiState()
    const manager = new MidiInputManager({ setMidiState: () => midi })
    try {
        let inventoryEvents = 0
        manager.onPortsChange(() => { inventoryEvents++ })
        assertEqual(await manager.enable(), true, 'access succeeds despite one failed open')
        const beforeMessages = inventoryEvents
        a.onmidimessage({ data: new Uint8Array([0xb0, 74, 127]) })
        assert(midi.getPortState({ name: 'Twin' }) === null, 'physical duplicate remains ambiguous')
        assertEqual(midi.getPortState({ id: a.id }).getChannel(1).cc[74], 127, 'available exact input works')
        assertEqual(midi.getPortState({ id: b.id }), null, 'failed exact input stays inert')
        const pipeline = new Pipeline(null, null)
        pipeline.setMidiState(midi)
        assertEqual(pipeline.resolveUniformValue({ type: 'Midi', mode: 8, channel: 1,
            name: b.name, id: b.id, min: 0.2, max: 1 }, 0), 0.2,
        'failed-open bend must not expose initialized center as a live value')
        assertEqual(manager.getPorts().filter(port => port.connected).length, 2, 'inventory includes inaccessible physical input')
        assertEqual(inventoryEvents, beforeMessages, 'messages do not publish inventory')
    } finally {
        manager.disable()
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
})

await asyncTest('MIDI disconnect during startup clears state before another input finishes opening', async () => {
    let releaseOpen
    let signalOpening
    const opening = new Promise(resolve => { signalOpening = resolve })
    const a = { id: 'ready-a', name: 'Ready', type: 'input', state: 'connected', connection: 'closed',
        onmidimessage: null, async open() { this.connection = 'open'; return this } }
    const b = { id: 'pending-b', name: 'Pending', type: 'input', state: 'connected', connection: 'closed',
        onmidimessage: null, open() {
            signalOpening()
            return new Promise(resolve => { releaseOpen = () => { this.connection = 'open'; resolve(this) } })
        } }
    const access = { inputs: new Map([[a.id, a], [b.id, b]]), onstatechange: null }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true,
        value: { requestMIDIAccess: async () => access } })
    const midi = new MidiState()
    const manager = new MidiInputManager({ setMidiState: () => midi })
    let enabling
    try {
        enabling = manager.enable()
        await opening
        const pipeline = new Pipeline(null, null)
        pipeline.setMidiState(midi)
        assertEqual(pipeline.resolveUniformValue({ type: 'Midi', mode: 8, channel: 1,
            name: b.name, id: b.id, min: 0.2, max: 1 }, 0), 0.2,
        'pending bend must remain inert')
        const staleHandler = a.onmidimessage
        staleHandler({ data: new Uint8Array([0xb0, 74, 127]) })
        a.state = 'disconnected'
        access.inputs.delete(a.id)
        assert(typeof access.onstatechange === 'function', 'lifecycle listener must exist before opens complete')
        await access.onstatechange({ port: a })
        assertEqual(a.onmidimessage, null, 'disconnect detaches handler immediately')
        assertEqual(midi.getPortState({ id: a.id }), null, 'disconnect invalidates exact source immediately')
        assertEqual(midi.getChannel(1).cc[74], 0, 'disconnect clears aggregate origin immediately')
        staleHandler({ data: new Uint8Array([0xb0, 74, 127]) })
        assertEqual(midi.getPortState({ id: a.id }), null, 'queued stale callback cannot resurrect input')
        releaseOpen()
        assertEqual(await enabling, true, 'remaining input can finish enabling')
        assertEqual(midi.getPortState({ id: a.id }), null, 'final startup reconciliation preserves disconnect')
        assertEqual(midi.getChannel(1).cc[74], 0, 'final startup has no stale signal')
    } finally {
        releaseOpen?.()
        manager.disable()
        await enabling
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
})

await asyncTest('MIDI startup tracks hot-plug inputs and disable cleans objects removed from access', async () => {
    let releaseOpen
    let signalOpening
    const opening = new Promise(resolve => { signalOpening = resolve })
    const initial = { id: 'initial', name: 'Initial', type: 'input', state: 'connected', connection: 'closed',
        onmidimessage: null, open() {
            signalOpening()
            return new Promise(resolve => { releaseOpen = () => resolve(this) })
        } }
    const added = { id: 'added', name: 'Added', type: 'input', state: 'connected', connection: 'closed',
        onmidimessage: null, async open() { this.connection = 'open'; return this } }
    const access = { inputs: new Map([[initial.id, initial]]), onstatechange: null }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true,
        value: { requestMIDIAccess: async () => access } })
    const midi = new MidiState()
    const manager = new MidiInputManager({ setMidiState: () => midi })
    let enabling
    try {
        enabling = manager.enable()
        await opening
        access.inputs.set(added.id, added)
        assert(typeof access.onstatechange === 'function', 'startup must observe hot-plug events')
        await access.onstatechange({ port: added })
        const staleHandler = added.onmidimessage
        staleHandler({ data: new Uint8Array([0xd0, 127]) })
        access.inputs.delete(added.id)
        manager.disable()
        assertEqual(added.onmidimessage, null, 'disable detaches known objects missing from access map')
        assertEqual(midi.getPortState({ id: added.id }), null, 'disable disconnects removed object state')
        staleHandler({ data: new Uint8Array([0xd0, 127]) })
        assertEqual(midi.getChannel(1).pressure, 0, 'stale message after disable is ignored')
        releaseOpen()
        assertEqual(await enabling, false, 'disabled startup must not complete as enabled')
    } finally {
        releaseOpen?.()
        manager.disable()
        await enabling
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
})

await asyncTest('MIDI reconnect using the same port object supersedes its pending open', async () => {
    const completions = []
    const input = { id: 'reused', name: 'Reused', type: 'input', state: 'connected', connection: 'closed',
        onmidimessage: null, open() { return new Promise(resolve => { completions.push(() => resolve(this)) }) } }
    const access = { inputs: new Map(), onstatechange: null }
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true,
        value: { requestMIDIAccess: async () => access } })
    const midi = new MidiState()
    const manager = new MidiInputManager({ setMidiState: () => midi })
    const operations = []
    try {
        await manager.enable()
        access.inputs.set(input.id, input)
        operations.push(access.onstatechange({ port: input }))
        input.state = 'disconnected'
        access.inputs.delete(input.id)
        await access.onstatechange({ port: input })
        input.state = 'connected'
        access.inputs.set(input.id, input)
        operations.push(access.onstatechange({ port: input }))
        assertEqual(completions.length, 2, 'reconnect must start a current operation even for the same object')
        completions[1]()
        await operations[1]
        completions[0]()
        await operations[0]
        assert(typeof input.onmidimessage === 'function', 'current reconnect owns the live handler')
        input.onmidimessage({ data: new Uint8Array([0xb0, 74, 90]) })
        assertEqual(midi.getPortState({ id: input.id }).getChannel(1).cc[74], 90,
            'stale open completion cannot detach the current reconnect')
    } finally {
        completions.forEach(resolve => resolve())
        await Promise.all(operations)
        manager.disable()
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
})

await asyncTest('MIDI enable failure after opening inputs detaches listeners and disconnects ports', async () => {
    const input = {
        id: 'fail-in',
        name: 'Synth',
        type: 'input',
        state: 'connected',
        connection: 'closed',
        onmidimessage: null,
        async open() { this.connection = 'open'; return this }
    }
    const access = { inputs: new Map([[input.id, input]]), onstatechange: null }
    const previousNavigator = globalThis.navigator
    const previousError = console.error
    console.error = () => {}
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { requestMIDIAccess: async () => access }
    })
    const midi = new MidiState()
    const manager = new MidiInputManager({ setMidiState: () => midi })
    try {
        let portCalls = 0
        let capturedStateChange = null
        let capturedMidiHandler = null
        manager.onPortsChange(() => {
            portCalls++
            if (portCalls === 1) capturedStateChange = access.onstatechange
            if (portCalls === 2) {
                capturedMidiHandler = input.onmidimessage
                throw new Error('ports callback failed after open')
            }
        })
        assertEqual(await manager.enable(), false, 'failed enable must resolve false')
        assertEqual(manager.enabled, false, 'failed enable must leave manager disabled')
        assertEqual(access.onstatechange, null, 'failed enable must detach onstatechange')
        assertEqual(input.onmidimessage, null, 'failed enable must detach opened input handler')
        assertEqual(midi.getPortState({ id: input.id }), null, 'failed enable must disconnect port state')
        assertEqual(manager.getStatus().state, 'error', 'failed enable must report error status')

        // Stale references captured before failure must stay inert.
        assert(typeof capturedMidiHandler === 'function', 'input handler existed before failure')
        capturedMidiHandler({ data: new Uint8Array([0x90, 60, 100]) })
        assertEqual(midi.getChannel(1).key, 0, 'stale onmidimessage after failed enable must not mutate state')
        assert(typeof capturedStateChange === 'function', 'onstatechange existed before failure')
        await capturedStateChange({ port: input })
        assertEqual(input.onmidimessage, null, 'stale onstatechange after failed enable must not reattach input')
    } finally {
        console.error = previousError
        manager.disable()
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
})

await asyncTest('MIDI enable failure inside enabled status callback resets enabled and tears down listeners', async () => {
    const input = {
        id: 'status-fail-in',
        name: 'Synth',
        type: 'input',
        state: 'connected',
        connection: 'closed',
        onmidimessage: null,
        async open() { this.connection = 'open'; return this }
    }
    const access = { inputs: new Map([[input.id, input]]), onstatechange: null }
    const previousNavigator = globalThis.navigator
    const previousError = console.error
    console.error = () => {}
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { requestMIDIAccess: async () => access }
    })
    const midi = new MidiState()
    const manager = new MidiInputManager({ setMidiState: () => midi })
    try {
        manager.onStatusChange((_message, detail) => {
            if (detail.state === 'enabled') throw new Error('status callback failed')
        })
        assertEqual(await manager.enable(), false, 'status callback failure must fail enable')
        assertEqual(manager.enabled, false, 'enabled flag must be reset after status callback failure')
        assertEqual(access.onstatechange, null, 'onstatechange must be detached after status callback failure')
        assertEqual(input.onmidimessage, null, 'input handler must be detached after status callback failure')
        assertEqual(midi.getPortState({ id: input.id }), null, 'port must be disconnected after status callback failure')
        assertEqual(manager.getStatus().state, 'error', 'error status must be recorded')
    } finally {
        console.error = previousError
        manager.disable()
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
})

// ============================================================================
// AudioState Tests
// ============================================================================

console.log('\n=== AudioState Tests ===\n')

test('AudioState initializes with zeros', () => {
    const audio = new AudioState()
    assertEqual(audio.low, 0, 'low should be 0')
    assertEqual(audio.mid, 0, 'mid should be 0')
    assertEqual(audio.high, 0, 'high should be 0')
    assertEqual(audio.vol, 0, 'vol should be 0')
    assertEqual(audio.fft.length, 16, 'fft should have 16 bins')
})

test('AudioState.setBands sets frequency bands directly', () => {
    const audio = new AudioState()
    audio.setBands(0.5, 0.3, 0.8)

    assertEqual(audio.low, 0.5, 'low should be 0.5')
    assertEqual(audio.mid, 0.3, 'mid should be 0.3')
    assertEqual(audio.high, 0.8, 'high should be 0.8')
    assertApprox(audio.vol, (0.5 + 0.3 + 0.8) / 3, 0.001, 'vol should be average')
})

test('AudioState.setBands clamps values to 0-1', () => {
    const audio = new AudioState()
    audio.setBands(-0.5, 1.5, 0.5)

    assertEqual(audio.low, 0, 'low should be clamped to 0')
    assertEqual(audio.mid, 1, 'mid should be clamped to 1')
    assertEqual(audio.high, 0.5, 'high should remain 0.5')
})

test('AudioState.reset clears all values', () => {
    const audio = new AudioState()
    audio.setBands(0.5, 0.5, 0.5)
    audio.reset()

    assertEqual(audio.low, 0, 'low should be 0')
    assertEqual(audio.mid, 0, 'mid should be 0')
    assertEqual(audio.high, 0, 'high should be 0')
    assertEqual(audio.vol, 0, 'vol should be 0')
    assertEqual(audio.raw, 0, 'raw signal should be centered at zero')
})

test('AudioState shrinks and disconnects default channels without reviving stale samples', () => {
    const audio = new AudioState()
    audio.registerDefaultChannels(32)
    const first = audio.getDefaultChannelState(1)
    const last = audio.getDefaultChannelState(32)
    first.setRaw(0.25)
    last.setRaw(-0.5)
    for (const count of [0, 1.5, 33]) {
        assertEqual(audio.registerDefaultChannels(count), null, 'reject invalid channel count')
        assertEqual(audio.getDefaultChannelState(32), last, 'keep existing channels')
    }
    audio.registerDefaultChannels(1)
    assertEqual(last.rawReady, false, 'retired channel was reset')
    assertEqual(audio.getDefaultChannelState(32), null, 'retired channel is unreachable')
    assertEqual(first.raw, 0.25, 'retained channel keeps its sample')
    audio.disconnectDefaultInput()
    assertEqual(audio.getDefaultChannelState(1), null, 'disconnected channel is hidden')
    audio.registerDefaultChannels(32)
    assertEqual(audio.getDefaultChannelState(1).rawReady, false, 'reconnection starts silent')
    assertEqual(audio.getDefaultChannelState(32).rawReady, false, 'added channel starts silent')
})

test('AudioState.resetAggregate clears legacy samples and smoothing without disturbing selected channels', () => {
    const audio = new AudioState()
    audio.registerDevice({ id: 'selected', name: 'Selected', channelCount: 1 })
    audio.registerDefaultChannels(1)
    const selected = audio.getDeviceChannelState({ id: 'selected', channel: 1 })
    const defaultChannel = audio.getDefaultChannelState(1)
    let sample = 128
    const analyser = { frequencyBinCount: 128, getByteFrequencyData(data) { data.fill(sample) } }
    audio.updateFromAnalyser(analyser)
    selected.updateFromAnalyser(analyser)
    audio.setRaw(0.8)
    selected.setRaw(-0.25)
    defaultChannel.setRaw(0.5)
    audio.setSpectrum(new Uint8Array(128).fill(128))
    audio.setWaveform(new Uint8Array(128).fill(255))
    audio.resetAggregate()
    for (const field of ['low', 'mid', 'high', 'vol', 'raw']) assertEqual(audio[field], 0, `${field} should clear`)
    assertEqual(audio.rawReady, false, 'aggregate raw readiness clears')
    assert(audio.fft.every(value => value === 0), 'aggregate fft clears')
    assert(audio.spectrum.every(value => value === 0), 'aggregate spectrum clears')
    assert(audio.waveform.every(value => value === 0.5), 'aggregate waveform returns to silence')
    assertEqual(selected.raw, -0.25, 'named channel remains live')
    assertEqual(defaultChannel.raw, 0.5, 'default channel remains live')
    assertEqual(selected.rawReady, true, 'named readiness is preserved')
    assertEqual(defaultChannel.rawReady, true, 'default readiness is preserved')
    sample = 32
    audio.updateFromAnalyser(analyser)
    selected.updateFromAnalyser(analyser)
    assertApprox(audio.low, 32 / 255, 1e-12, 'new aggregate source has no previous smoothing history')
    assertApprox(selected.low, 80 / 255, 1e-12, 'selected smoothing history is preserved')
    audio.reset()
    assertEqual(selected.rawReady, false, 'full reset still clears named channels')
    assertEqual(defaultChannel.rawReady, false, 'full reset still clears default channels')
})

test('AudioState stores bipolar raw signal without losing its sign', () => {
    const audio = new AudioState()
    audio.setRaw(-0.75)
    assertEqual(audio.raw, -0.75, 'negative CV should stay negative')
    audio.setRaw(2)
    assertEqual(audio.raw, 1, 'raw signal should clamp at positive full scale')
    audio.setRaw(-2)
    assertEqual(audio.raw, -1, 'raw signal should clamp at negative full scale')
})

test('AudioState can invalidate raw readiness without inventing a zero sample', () => {
    const audio = new AudioState()
    audio.registerDevice({ id: 'interface-a', name: 'Interface', channelCount: 2 })
    audio.setChannelValues('interface-a', 1, { raw: 0 })
    audio.setChannelValues('interface-a', 2, { raw: -0.5 })

    assertEqual(audio.getDeviceChannelState({ id: 'interface-a', channel: 1 }).rawReady, true,
        'real zero should be marked ready')
    audio.setDeviceRawUnavailable('interface-a')
    assertEqual(audio.getDeviceChannelState({ id: 'interface-a', channel: 1 }).rawReady, false,
        'device invalidation should clear zero readiness')
    assertEqual(audio.getDeviceChannelState({ id: 'interface-a', channel: 2 }).rawReady, false,
        'device invalidation should clear every channel')
})

test('AudioState isolates analysis by input device and one-based channel', () => {
    const audio = new AudioState()
    audio.registerDevice({ id: 'left', name: 'Interface', channelCount: 2 })
    audio.registerDevice({ id: 'right', name: 'Interface', channelCount: 4 })
    audio.setChannelValues('left', 2, { low: 0.2, mid: 0.3, high: 0.4, vol: 0.5, raw: -0.6 })
    audio.setChannelValues('right', 2, { low: 0.8, mid: 0.7, high: 0.6, vol: 0.5, raw: 0.4 })

    const selected = audio.getDeviceChannelState({ name: 'Interface', id: 'right', channel: 2 })
    assertEqual(selected.low, 0.8, 'exact id should select the right device')
    assertEqual(selected.raw, 0.4, 'selected channel should retain bipolar raw signal')
    assertEqual(audio.getDeviceChannelState({ name: 'Interface', channel: 2 }), null,
        'duplicate readable names should be ambiguous')
})

test('AudioState resolves a unique readable device name and disconnects inertly', () => {
    const audio = new AudioState()
    audio.registerDevice({ id: 'solo', name: 'Unique Interface', channelCount: 2 })
    audio.setChannelValues('solo', 1, { low: 0.9, raw: 0.25 })

    assertEqual(audio.getDeviceChannelState({ name: 'Unique Interface', channel: 1 }).low, 0.9,
        'unique readable name should resolve')
    audio.disconnectDevice('solo')
    assertEqual(audio.getDeviceChannelState({ name: 'Unique Interface', id: 'solo', channel: 1 }), null,
        'disconnected exact device should not resolve')
    assertEqual(audio.getDevices()[0].connected, false,
        'device inventory should retain disconnected identity')
})

test('AudioState rejects unavailable channels without falling back', () => {
    const audio = new AudioState()
    audio.registerDevice({ id: 'stereo', name: 'Stereo', channelCount: 2 })
    assertEqual(audio.getDeviceChannelState({ name: 'Stereo', id: 'stereo', channel: 3 }), null,
        'channel 3 must not fall back to channel 1')
})

test('AudioState smoothing accumulates over multiple updates', () => {
    const audio = new AudioState()

    // Set smoothing to 3 frames
    audio._maxBufferLength = 3

    // First update - buffer has 1 value
    audio.setBands(0.9, 0.9, 0.9)
    audio._smoothingBuffers.low = [0.9]
    audio._smoothingBuffers.mid = [0.9]
    audio._smoothingBuffers.high = [0.9]

    // Simulate smoothing behavior
    const result = audio._smooth('low', 0.3)
    // Buffer now [0.9, 0.3], average = 0.6
    assertApprox(result, 0.6, 0.001, 'smoothed value should be average')
})

// ============================================================================
// AudioState Waveform Tests
// ============================================================================

console.log('\n=== AudioState Waveform Tests ===\n')

test('AudioState initializes waveform as 128-element Float32Array', () => {
    const audio = new AudioState()
    assert(audio.waveform instanceof Float32Array, 'waveform should be Float32Array')
    assertEqual(audio.waveform.length, 128, 'waveform should have 128 elements')
    assertApprox(audio.waveform[0], 0.5, 0.01, 'waveform should default to 0.5 (silence)')
})

test('AudioState replaces stale waveform samples with silence on shorter buffers', () => {
    const audio = new AudioState()
    audio.setWaveform(new Uint8Array(128).fill(255))
    audio.setWaveform(new Uint8Array([0]))
    assertEqual(audio.waveform[0], 0, 'current data is preserved')
    assert(audio.waveform.subarray(1).every(value => value === 0.5), 'tail must be silent')
    audio.setWaveform(new Uint8Array())
    assertEqual(audio.waveform[0], 0.5, 'empty buffer silences all samples')
})

test('AudioState.setWaveform populates waveform from Uint8Array', () => {
    const audio = new AudioState()
    const raw = new Uint8Array(128)
    for (let i = 0; i < 64; i++) raw[i] = 255
    for (let i = 64; i < 128; i++) raw[i] = 0
    audio.setWaveform(raw)
    assertApprox(audio.waveform[0], 1.0, 0.01, 'first sample should be 1.0')
    assertApprox(audio.waveform[63], 1.0, 0.01, 'sample 63 should be 1.0')
    assertApprox(audio.waveform[64], 0.0, 0.01, 'sample 64 should be 0.0')
    assertApprox(audio.waveform[127], 0.0, 0.01, 'last sample should be 0.0')
})

test('AudioState.reset clears waveform to silence', () => {
    const audio = new AudioState()
    const raw = new Uint8Array(128)
    raw.fill(255)
    audio.setWaveform(raw)
    audio.reset()
    assertApprox(audio.waveform[0], 0.5, 0.01, 'waveform should reset to 0.5')
})

// ============================================================================
// MidiChannelState Per-Key Tracking Tests
// ============================================================================

console.log('\n=== MidiChannelState Per-Key Tests ===\n')

test('MidiChannelState initializes keys array with 128 zeros', () => {
    const channel = new MidiChannelState()
    assert(channel.keys instanceof Uint8Array, 'keys should be Uint8Array')
    assertEqual(channel.keys.length, 128, 'keys should have 128 elements')
    assertEqual(channel.keys[60], 0, 'key 60 should be 0')
})

test('MidiChannelState.noteOn sets velocity in keys array', () => {
    const channel = new MidiChannelState()
    channel.noteOn(60, 100)
    assertEqual(channel.keys[60], 100, 'key 60 should have velocity 100')
})

test('MidiChannelState.noteOff clears specific key in keys array', () => {
    const channel = new MidiChannelState()
    channel.noteOn(60, 100)
    channel.noteOn(64, 80)
    channel.noteOff(60)
    assertEqual(channel.keys[60], 0, 'key 60 should be cleared')
    assertEqual(channel.keys[64], 80, 'key 64 should remain')
})

test('MidiChannelState.reset clears all keys', () => {
    const channel = new MidiChannelState()
    channel.noteOn(60, 100)
    channel.noteOn(64, 80)
    channel.reset()
    assertEqual(channel.keys[60], 0, 'key 60 should be 0')
    assertEqual(channel.keys[64], 0, 'key 64 should be 0')
})

// ============================================================================
// MidiState Clock & Per-Key Message Tests
// ============================================================================

console.log('\n=== MidiState Clock & Per-Key Tests ===\n')

test('MidiState initializes clockCount to 0', () => {
    const midi = new MidiState()
    assertEqual(midi.clockCount, 0, 'clockCount should be 0')
})

test('MidiState.handleMessage increments clockCount on 0xF8', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0xF8]))
    assertEqual(midi.clockCount, 1, 'clockCount should be 1')
    midi.handleMessage(new Uint8Array([0xF8]))
    assertEqual(midi.clockCount, 2, 'clockCount should be 2')
})

test('MidiState.handleMessage updates per-key velocity on note on', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))
    assertEqual(midi.getChannel(1).keys[60], 100, 'key 60 velocity should be 100')
})

test('MidiState.handleMessage clears per-key velocity on note off', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))
    midi.handleMessage(new Uint8Array([0x80, 60, 0]))
    assertEqual(midi.getChannel(1).keys[60], 0, 'key 60 should be cleared')
})

test('MidiState.handleMessage clears per-key on note on velocity 0', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))
    midi.handleMessage(new Uint8Array([0x90, 60, 0]))
    assertEqual(midi.getChannel(1).keys[60], 0, 'key 60 should be cleared')
})

test('MidiState.reset clears clockCount', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0xF8]))
    midi.handleMessage(new Uint8Array([0xF8]))
    midi.reset()
    assertEqual(midi.clockCount, 0, 'clockCount should be 0 after reset')
})

// ============================================================================
// MidiState Note Grid Tests
// ============================================================================

console.log('\n=== MidiState Note Grid Tests ===\n')

test('MidiState.noteGrid is a pre-allocated Float32Array(128 * 16 * 4)', () => {
    const midi = new MidiState()
    assert(midi.noteGrid instanceof Float32Array, 'noteGrid should be Float32Array')
    assertEqual(midi.noteGrid.length, 128 * 16 * 4, 'noteGrid should have 128*16*4 elements')
})

test('MidiState.updateNoteGrid packs active notes into grid', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))  // Ch1, key 60, vel 100
    midi.updateNoteGrid()

    // Channel 1 = row 0, key 60 = column 60
    // Pixel at (60, 0): offset = (0 * 128 + 60) * 4
    const offset = 60 * 4
    assertApprox(midi.noteGrid[offset], 100 / 127, 0.01, 'R should be velocity/127')
    assertEqual(midi.noteGrid[offset + 1], 1, 'G should be 1 (gate on)')
})

test('MidiState.updateNoteGrid clears released notes', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))
    midi.handleMessage(new Uint8Array([0x80, 60, 0]))
    midi.updateNoteGrid()

    const offset = 60 * 4
    assertEqual(midi.noteGrid[offset], 0, 'R should be 0 (note off)')
    assertEqual(midi.noteGrid[offset + 1], 0, 'G should be 0 (gate off)')
})

test('MidiState.updateNoteGrid handles multiple channels', () => {
    const midi = new MidiState()
    midi.handleMessage(new Uint8Array([0x90, 60, 100]))  // Ch1
    midi.handleMessage(new Uint8Array([0x95, 72, 80]))   // Ch6
    midi.updateNoteGrid()

    // Ch1, key 60: row 0
    const offset1 = 60 * 4
    assertApprox(midi.noteGrid[offset1], 100 / 127, 0.01, 'Ch1 key 60 velocity')

    // Ch6, key 72: row 5
    const offset6 = (5 * 128 + 72) * 4
    assertApprox(midi.noteGrid[offset6], 80 / 127, 0.01, 'Ch6 key 72 velocity')
})

// AudioInputManager Tests
// ============================================================================

console.log('\n=== AudioInputManager Tests ===\n')

const FIXTURE_DEVICES = [
    { deviceId: 'fixture-device', label: 'Fixture Microphone' },
    { deviceId: 'other-device', label: 'Other Interface' },
    { deviceId: 'stack-a', label: 'Stacked Input' },
    { deviceId: 'stack-b', label: 'Stacked Input' }
]

function createAudioManagerFixtures() {
    // Distinct per-analyser frequency content: the main analyser of each
    // capture, then one analyser per captured channel, each with its own
    // band levels in a repeating pattern.
    let analyserOrdinal = 0
    const freqLevels = [64, 200, 10, 128]
    const timeLevels = [255, 128, 160, 96]
    const openedStreams = []
    class MockAudioContext {
        constructor() {
            this.closed = false
        }

        createAnalyser() {
            const index = analyserOrdinal++
            const frequencyData = new Uint8Array(128).fill(freqLevels[index % freqLevels.length])
            const timeData = new Uint8Array(256).fill(timeLevels[index % timeLevels.length])
            return {
                fftSize: 256,
                frequencyBinCount: 128,
                smoothingTimeConstant: 0.8,
                getByteFrequencyData: buf => buf.set(frequencyData.subarray(0, buf.length)),
                getByteTimeDomainData: buf => buf.set(timeData.subarray(0, buf.length))
            }
        }

        createMediaStreamSource() {
            return { connect() {}, disconnect() {} }
        }

        createChannelSplitter() {
            return { connect() {} }
        }

        close() {
            this.closed = true
        }
    }
    const getUserMedia = async constraints => {
        const requestedId = constraints?.audio?.deviceId?.exact
        const device = requestedId
            ? FIXTURE_DEVICES.find(entry => entry.deviceId === requestedId)
            : FIXTURE_DEVICES[0]
        if (requestedId && !device) {
            const error = new Error('device not found')
            error.name = 'OverconstrainedError'
            throw error
        }
        const track = {
            label: device.label,
            getSettings: () => ({ deviceId: device.deviceId, channelCount: 2 }),
            stopped: false,
            stop() { this.stopped = true }
        }
        const stream = {
            getAudioTracks: () => [track],
            getTracks: () => [track]
        }
        openedStreams.push(stream)
        return stream
    }
    const enumerateDevices = async () => FIXTURE_DEVICES.map(device => ({
        kind: 'audioinput',
        deviceId: device.deviceId,
        label: device.label
    }))
    return { MockAudioContext, getUserMedia, enumerateDevices, openedStreams }
}

async function withAudioManagerEnvironment({ warnings, getUserMedia, enumerateDevices } = {}, fn) {
    const fixtures = createAudioManagerFixtures()
    const openStream = getUserMedia || fixtures.getUserMedia
    const listDevices = enumerateDevices || fixtures.enumerateDevices
    const previousNavigator = globalThis.navigator
    const previousAudioContext = globalThis.AudioContext
    const rafCallbacks = []
    const cancelled = []
    const previousRaf = globalThis.requestAnimationFrame
    const previousCancel = globalThis.cancelAnimationFrame
    const previousWarn = console.warn
    if (warnings) console.warn = message => warnings.push(message)
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { mediaDevices: { getUserMedia: openStream, enumerateDevices: listDevices } }
    })
    globalThis.AudioContext = fixtures.MockAudioContext
    globalThis.requestAnimationFrame = callback => rafCallbacks.push(callback)
    globalThis.cancelAnimationFrame = id => cancelled.push(id)

    try {
        return await fn({ rafCallbacks, cancelled, openedStreams: fixtures.openedStreams })
    } finally {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: previousNavigator
        })
        if (previousAudioContext === undefined) delete globalThis.AudioContext
        else globalThis.AudioContext = previousAudioContext
        globalThis.requestAnimationFrame = previousRaf
        globalThis.cancelAnimationFrame = previousCancel
        console.warn = previousWarn
    }
}

function tick(rafCallbacks) {
    const callback = rafCallbacks.shift()
    rafCallbacks.length = 0
    callback()
}

await asyncTest('AudioInputManager populates the captured device, default channels, and raw readiness', async () => {
    const audioState = new AudioState()
    const manager = new AudioInputManager({ setAudioState: () => audioState })
    await withAudioManagerEnvironment({}, async ({ rafCallbacks }) => {
        assertEqual(await manager.enable(), true, 'manager should enable')
        assertEqual(manager.enabled, true, 'manager should report enabled')

        // One update tick from the captured rAF callback chain.
        assertEqual(rafCallbacks.length, 1, 'enable should schedule exactly one update tick')
        tick(rafCallbacks)
        assertEqual(rafCallbacks.length, 1, 'the update loop should keep scheduling')

        // Default-channel state is populated per channel, not the aggregate.
        const channelOne = audioState.getDefaultChannelState(1)
        const channelTwo = audioState.getDefaultChannelState(2)
        assert(channelOne, 'channel 1 default state should be registered')
        assert(channelTwo, 'channel 2 default state should be registered')
        assertApprox(channelOne.low, 200 / 255, 0.001, 'channel 1 low band')
        assertApprox(channelTwo.low, 10 / 255, 0.001, 'channel 2 low band')
        assert(channelOne.rawReady, 'channel 1 raw sample should be ready')
        assertApprox(channelOne.raw, 0, 1e-9, 'channel 1 raw is a real zero sample, not unavailable')
        assertApprox(channelTwo.raw, (160 - 128) / 127.5, 0.01, 'channel 2 raw maps the time-domain mean')

        // The captured (browser-selected) device is registered and populated.
        const deviceChannel = audioState.getDeviceChannelState({ id: 'fixture-device', channel: 2 })
        assert(deviceChannel, 'the captured device channel should be registered')
        assertApprox(deviceChannel.high, 10 / 255, 0.001, 'captured device channel 2 high band')
        assert(deviceChannel.rawReady, 'captured device channel raw sample should be ready')

        // The named captured device resolves without host inventory work.
        assert(audioState.getDeviceChannelState({ name: 'Fixture Microphone', channel: 1 }),
            'the captured device should resolve by its unique name')

        // Aggregate raw readiness is populated from the main analyser.
        assert(audioState.rawReady, 'aggregate raw sample should be ready')
        assertApprox(audioState.raw, (255 - 128) / 127.5, 0.01, 'aggregate raw maps the time-domain mean')
    })
})

await asyncTest('AudioInputManager opens and populates every selected-device requirement', async () => {
    const audioState = new AudioState()
    const requirements = {
        needsLegacy: true,
        needsLegacyRaw: false,
        selected: [
            { id: null, name: null, channel: 1, needsRaw: false },
            { id: 'other-device', name: 'Other Interface', channel: 2, needsRaw: true },
            { name: 'Fixture Microphone', channel: 1, needsRaw: false }
        ]
    }
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: { getAudioInputRequirements: () => requirements }
    })
    const warnings = []
    await withAudioManagerEnvironment({ warnings }, async ({ rafCallbacks, openedStreams }) => {
        assertEqual(await manager.enable(), true, 'manager should enable')
        assertEqual(openedStreams.length, 2,
            'the manager should open one stream per required device (default + selected)')
        tick(rafCallbacks)

        // The selected device is captured and populated per channel.
        const selected = audioState.getDeviceChannelState({ id: 'other-device', channel: 2 })
        assert(selected, 'the selected device should be registered and connected')
        assertApprox(selected.low, 64 / 255, 0.001, 'selected device channel 2 low band')
        assert(selected.rawReady, 'selected device raw sample should be ready')
        assertApprox(selected.raw, (255 - 128) / 127.5, 0.01, 'selected device channel 2 raw value')

        // No warning when every requirement is captured.
        assertEqual(warnings.length, 0, 'a fully captured graph should not warn')

        manager.disable()
        for (const stream of openedStreams) {
            const [track] = stream.getAudioTracks()
            assert(track.stopped, `disable must stop ${track.label}`)
        }
    })
})

await asyncTest('AudioInputManager re-syncs captures when the compiled graph changes', async () => {
    const audioState = new AudioState()
    let selected = []
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: { getAudioInputRequirements: () => ({ needsLegacy: true, needsLegacyRaw: false, selected }) }
    })
    await withAudioManagerEnvironment({}, async ({ rafCallbacks, openedStreams }) => {
        assertEqual(await manager.enable(), true, 'manager should enable')
        assertEqual(openedStreams.length, 1, 'only the default stream should be open initially')

        selected = [{ id: 'other-device', name: 'Other Interface', channel: 1, needsRaw: false }]
        // 60 ticks trigger the periodic re-sync; it resolves asynchronously.
        for (let i = 0; i < 60; i++) tick(rafCallbacks)
        await new Promise(resolve => setTimeout(resolve, 0))
        assertEqual(openedStreams.length, 2, 'the re-sync should open the newly required device')
        assert(audioState.getDeviceChannelState({ id: 'other-device', channel: 1 }),
            'the newly required device should be registered')

        selected = []
        for (let i = 0; i < 60; i++) tick(rafCallbacks)
        await new Promise(resolve => setTimeout(resolve, 0))
        assertEqual(audioState.getDeviceChannelState({ id: 'other-device', channel: 1 }), null,
            'the released device should be disconnected')
        assert(openedStreams[1].getTracks().every(track => track.stopped !== false),
            'teardown should stop the released stream tracks')
    })
})

await asyncTest('AudioInputManager warns instead of silently dropping uncapturable requirements', async () => {
    const audioState = new AudioState()
    const requirements = {
        needsLegacy: true,
        needsLegacyRaw: false,
        selected: [
            { id: 'missing-device', name: 'Ghost Interface', channel: 1, needsRaw: true },
            { name: 'Stacked Input', channel: 1, needsRaw: true }
        ]
    }
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        // An inventory with two devices of the same name makes the name-only
        // requirement ambiguous.
        pipeline: { getAudioInputRequirements: () => requirements }
    })
    const warnings = []
    await withAudioManagerEnvironment({ warnings }, async ({ rafCallbacks }) => {
        assertEqual(await manager.enable(), true, 'manager should enable even with unmet requirements')
        tick(rafCallbacks)
        assert(warnings.some(message => message.includes('missing-device (failed to open)')),
            'an unknown device id should be attempted and its failure warned about')
        assert(warnings.some(message => message.includes('Stacked Input') &&
            message.includes('multiple devices')),
            'an ambiguous name should be warned about, never silently captured')
        assertEqual(audioState.getDeviceChannelState({ id: 'missing-device', channel: 1 }), null,
            'an uncapturable device must not resolve')
    })
})

await asyncTest('AudioInputManager propagates device inventory and blocks ambiguous names on the browser-selected capture', async () => {
    const audioState = new AudioState()
    const requirements = {
        needsLegacy: true,
        needsLegacyRaw: false,
        selected: [
            { id: null, name: 'USB Interface', channel: 1, needsRaw: false }
        ]
    }
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: { getAudioInputRequirements: () => requirements }
    })
    let devices = [
        { kind: 'audioinput', deviceId: 'dev-1', label: 'USB Interface' },
        { kind: 'audioinput', deviceId: 'dev-2', label: 'USB Interface' }
    ]
    const warnings = []
    await withAudioManagerEnvironment({
        warnings,
        enumerateDevices: async () => devices,
        getUserMedia: async () => {
            const track = {
                label: 'USB Interface',
                getSettings: () => ({ deviceId: 'dev-1', channelCount: 2 }),
                stop: () => {}
            }
            return { getAudioTracks: () => [track], getTracks: () => [track] }
        }
    }, async ({ rafCallbacks }) => {
        assertEqual(await manager.enable(), true, 'manager should enable with ambiguous browser-selected capture')
        tick(rafCallbacks)
        audioState.setChannelValues('dev-1', 1, { low: 0.9, mid: 0.5, high: 0.2, vol: 0.6 })

        assert(audioState._deviceInventory instanceof Map,
            'syncCaptures must propagate enumerated input inventory into AudioState')
        assert(warnings.some(message => message.includes('USB Interface channel 1 (name matches multiple devices)')),
            'duplicate name including browser-selected device must warn as ambiguous')
        assertEqual(audioState.getDeviceChannelState({ name: 'USB Interface', channel: 1 }), null,
            'name-only selector must stay inert when inventory has duplicate names')
        assertEqual(evaluateAudio({ type: 'Audio', band: 0, min: 0.2, max: 1, name: 'USB Interface', channel: 1 }, audioState), 0.2,
            'evaluateAudio must return min for ambiguous name-only selector')

        const byId = audioState.getDeviceChannelState({ id: 'dev-1', channel: 1 })
        assert(byId, 'exact id selector must still resolve when duplicate names exist')
        assertApprox(evaluateAudio({ type: 'Audio', band: 0, min: 0.2, max: 1, id: 'dev-1', name: 'USB Interface', channel: 1 }, audioState),
            0.92, 0.0001, 'exact id selector must evaluate live channel values')

        // Removing the duplicate restores unique name resolution on the next sync.
        devices = [{ kind: 'audioinput', deviceId: 'dev-1', label: 'USB Interface' }]
        await manager._syncCaptures()
        assertEqual(manager._lastUnmetWarning, '', 'clearing the duplicate must clear the ambiguity warning')
        assert(audioState.getDeviceChannelState({ name: 'USB Interface', channel: 1 }),
            'unique name should resolve once the duplicate disconnects')
        assertApprox(evaluateAudio({ type: 'Audio', band: 0, min: 0.2, max: 1, name: 'USB Interface', channel: 1 }, audioState),
            0.92, 0.0001, 'unique name should evaluate live channel values after recovery')

        // Teardown clears device inventory on AudioState.
        manager.disable()
        assertEqual(audioState._deviceInventory, null, 'disable must clear AudioState device inventory')
    })
})

await asyncTest('AudioInputManager does not emit channel shortfall for an ambiguous browser-selected name', async () => {
    const audioState = new AudioState()
    const requirements = {
        needsLegacy: true,
        needsLegacyRaw: false,
        selected: [
            { id: null, name: 'USB Interface', channel: 3, needsRaw: false }
        ]
    }
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: { getAudioInputRequirements: () => requirements }
    })
    const warnings = []
    await withAudioManagerEnvironment({
        warnings,
        enumerateDevices: async () => [
            { kind: 'audioinput', deviceId: 'dev-1', label: 'USB Interface' },
            { kind: 'audioinput', deviceId: 'dev-2', label: 'USB Interface' }
        ],
        getUserMedia: async () => {
            const track = {
                label: 'USB Interface',
                getSettings: () => ({ deviceId: 'dev-1', channelCount: 2 }),
                stop: () => {}
            }
            return { getAudioTracks: () => [track], getTracks: () => [track] }
        }
    }, async () => {
        assertEqual(await manager.enable(), true, 'manager should enable')
        const combined = warnings.join('\n')
        assert(combined.includes('USB Interface channel 3 (name matches multiple devices)'),
            'ambiguous name must emit multiple-devices warning')
        assert(!combined.includes('only exposes 2'),
            'ambiguous name must not also report channel shortfall against the browser-selected capture')
        manager.disable()
    })
})

await asyncTest('AudioInputManager resolves browser-selected pseudo-device capture by name when unique', async () => {
    const audioState = new AudioState()
    let selected = [
        { id: null, name: 'Default - Mic', channel: 1, needsRaw: false }
    ]
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: {
            getAudioInputRequirements: () => ({
                needsLegacy: true,
                needsLegacyRaw: false,
                selected
            })
        }
    })
    let devices = [
        { kind: 'audioinput', deviceId: 'default', label: 'Default - Mic' },
        { kind: 'audioinput', deviceId: 'dev-1', label: 'Mic' }
    ]
    let getUserMediaCalls = 0
    const warnings = []
    await withAudioManagerEnvironment({
        warnings,
        enumerateDevices: async () => devices,
        getUserMedia: async () => {
            getUserMediaCalls++
            const track = {
                label: 'Default - Mic',
                getSettings: () => ({ deviceId: 'default', channelCount: 1 }),
                stop: () => {}
            }
            return { getAudioTracks: () => [track], getTracks: () => [track] }
        }
    }, async ({ rafCallbacks }) => {
        assertEqual(await manager.enable(), true, 'manager should enable with Chrome default pseudo-device capture')
        tick(rafCallbacks)
        audioState.setChannelValues('default', 1, { low: 0.75, mid: 0.4, high: 0.2, vol: 0.5 })

        assertEqual(getUserMediaCalls, 1, 'pseudo-device default capture must not open a redundant stream')
        assertEqual(warnings.length, 0, 'unique browser-selected pseudo-device name must not emit unmet warnings')
        assert(audioState.getDeviceChannelState({ name: 'Default - Mic', channel: 1 }),
            'AudioState name lookup must resolve browser-selected pseudo-device capture')
        assertApprox(
            evaluateAudio({ type: 'Audio', band: 0, min: 0.2, max: 1, name: 'Default - Mic', channel: 1 }, audioState),
            0.8, 0.0001, 'evaluateAudio must read live channel values from pseudo-device capture'
        )

        // Channel shortfall still warns against the pseudo-device capture.
        selected = [{ id: null, name: 'Default - Mic', channel: 2, needsRaw: false }]
        await manager._syncCaptures()
        assert(warnings.some(message => message.includes('Default - Mic channel 2 (captured device only exposes 1 channel(s))')),
            'pseudo-device capture must still report channel shortfall')

        // Duplicate physical devices sharing the label stay ambiguous and inert.
        warnings.length = 0
        selected = [{ id: null, name: 'Default - Mic', channel: 1, needsRaw: false }]
        devices = [
            { kind: 'audioinput', deviceId: 'default', label: 'Default - Mic' },
            { kind: 'audioinput', deviceId: 'dev-1', label: 'Default - Mic' },
            { kind: 'audioinput', deviceId: 'dev-2', label: 'Default - Mic' }
        ]
        await manager._syncCaptures()
        assert(warnings.some(message => message.includes('Default - Mic channel 1 (name matches multiple devices)')),
            'duplicate enumerated devices sharing the default capture label must stay ambiguous')
        assertEqual(audioState.getDeviceChannelState({ name: 'Default - Mic', channel: 1 }), null,
            'ambiguous name must stay inert even when default pseudo-device capture shares the label')

        manager.disable()
    })
})

await asyncTest('AudioInputManager warns when an already-captured device lacks the requested channel', async () => {
    const audioState = new AudioState()
    // Every fixture capture exposes 2 channels, so channel-3 requirements
    // against devices that are already captured would silently evaluate to
    // `min` without a warning.
    const requirements = {
        needsLegacy: true,
        needsLegacyRaw: false,
        selected: [
            { id: null, name: null, channel: 3, needsRaw: false },
            { id: 'other-device', name: 'Other Interface', channel: 3, needsRaw: true },
            { id: 'other-device', name: 'Other Interface', channel: 2, needsRaw: true },
            { name: 'Fixture Microphone', channel: 3, needsRaw: false },
            { name: 'Fixture Microphone', channel: 2, needsRaw: false }
        ]
    }
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: { getAudioInputRequirements: () => requirements }
    })
    const warnings = []
    await withAudioManagerEnvironment({ warnings }, async ({ rafCallbacks }) => {
        assertEqual(await manager.enable(), true, 'manager should enable')
        tick(rafCallbacks)
        assert(warnings.some(message => message.includes('default input channel 3') &&
            message.includes('only exposes 2')),
            'a default-channel requirement beyond the captured channel count should warn')
        assert(warnings.some(message => message.includes('Other Interface channel 3') &&
            message.includes('only exposes 2')),
            'an id-selected requirement beyond the captured channel count should warn')
        assert(warnings.some(message => message.includes('Fixture Microphone channel 3') &&
            message.includes('only exposes 2')),
            'a name-selected requirement beyond the captured channel count should warn')
        const shortfallText = warnings.join('\n')
        assertEqual((shortfallText.match(/only exposes 2/g) || []).length, 3,
            'exactly the three beyond-range requirements should be named as unmet')
        assert(audioState.getDeviceChannelState({ id: 'other-device', channel: 2 }),
            'the in-range captured channel should still resolve')
        assertEqual(audioState.getDeviceChannelState({ id: 'other-device', channel: 3 }), null,
            'the beyond-range channel must not resolve')
    })
})

await asyncTest('AudioInputManager name-only binding without an enumerable deviceId warns', async () => {
    const audioState = new AudioState()
    // The default track reports a label but no deviceId in its settings, so
    // the manager cannot register it; a matching name-only requirement must
    // warn rather than be treated as captured.
    const warnings = []
    await withAudioManagerEnvironment({
        warnings,
        enumerateDevices: async () => [],
        getUserMedia: async () => {
            const track = { label: 'Fixture Microphone', getSettings: () => ({}), stop() {} }
            const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
            return stream
        }
    }, async ({ rafCallbacks }) => {
        const requirements = { needsLegacy: true, needsLegacyRaw: false, selected: [] }
        const piped = new AudioInputManager({
            setAudioState: () => audioState,
            pipeline: {
                getAudioInputRequirements: () => ({
                    ...requirements,
                    selected: [{ id: null, name: 'Fixture Microphone', channel: 1, needsRaw: true }]
                })
            }
        })
        assertEqual(await piped.enable(), true, 'manager should enable')
        tick(rafCallbacks)
        assert(warnings.some(message => message.includes('Fixture Microphone')),
            'a name-only requirement without a capturable deviceId should be warned about')
        assertEqual(audioState.getDeviceChannelState({ name: 'Fixture Microphone', channel: 1 }), null,
            'without a registered device the name-only binding must not resolve')
    })
})

await asyncTest('AudioInputManager warns when the deviceless selected capture lacks a requested default channel', async () => {
    const audioState = new AudioState()
    // The selected track reports no deviceId, so its capture is stored under
    // the null key; a default-channel requirement beyond the capture's single
    // channel must still warn rather than silently evaluate to `min`.
    const requirements = {
        needsLegacy: true,
        needsLegacyRaw: false,
        selected: [
            { id: null, name: null, channel: 2, needsRaw: false },
            { id: null, name: null, channel: 1, needsRaw: false }
        ]
    }
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: { getAudioInputRequirements: () => requirements }
    })
    const warnings = []
    await withAudioManagerEnvironment({
        warnings,
        getUserMedia: async () => {
            const track = { label: 'Fixture Microphone', getSettings: () => ({}), stop() {} }
            const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
            return stream
        }
    }, async ({ rafCallbacks }) => {
        assertEqual(await manager.enable(), true, 'manager should enable')
        tick(rafCallbacks)
        const shortfallText = warnings.join('\n')
        assert(shortfallText.includes('default input channel 2 (captured device only exposes 1 channel(s))'),
            'a default-channel requirement beyond the deviceless capture should warn')
        assert(!shortfallText.includes('channel 1 (captured device'),
            'the in-range default channel must not warn')
        assert(audioState.getDefaultChannelState(1), 'the in-range default channel should resolve')
        assertEqual(audioState.getDefaultChannelState(2), null,
            'the beyond-range default channel must not resolve')
    })
})

await asyncTest('AudioInputManager disable clears default channels, devices, and raw readiness', async () => {
    const audioState = new AudioState()
    const requirements = { needsLegacy: true, needsLegacyRaw: false, selected: [] }
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: { getAudioInputRequirements: () => requirements }
    })
    await withAudioManagerEnvironment({}, async ({ rafCallbacks, cancelled }) => {
        assertEqual(await manager.enable(), true, 'manager should enable')
        tick(rafCallbacks)
        assert(audioState.getDefaultChannelState(1).rawReady, 'raw should be ready before disable')

        manager.disable()
        assertEqual(audioState.getDefaultChannelState(1), null,
            'disable should clear default-channel availability')
        assertEqual(audioState.getDeviceChannelState({ id: 'fixture-device', channel: 1 }), null,
            'disable should mark the captured device unavailable')
        assertEqual(audioState.rawReady, false, 'disable should clear aggregate raw readiness')
        assertEqual(cancelled.length, 1, 'disable should cancel the update loop')
        assertEqual(manager.enabled, false, 'manager should report disabled')
    })
})

await asyncTest('AudioInputManager cleans up stream tracks and AudioContext when enable fails mid-setup', async () => {
    const audioState = new AudioState()
    const manager = new AudioInputManager({ setAudioState: () => audioState })
    const statuses = []
    manager.onStatusChange(status => statuses.push(status))
    let trackStops = 0
    let contextCloses = 0
    let shouldFailSource = true

    const previousError = console.error
    console.error = () => {}
    try {
        await withAudioManagerEnvironment({
            getUserMedia: async () => {
                const track = {
                    label: 'Fixture Microphone',
                    getSettings: () => ({ deviceId: 'fixture-device', channelCount: 2 }),
                    stop: () => { trackStops++ }
                }
                return { getAudioTracks: () => [track], getTracks: () => [track] }
            }
        }, async ({ rafCallbacks }) => {
            const BaseAudioContext = globalThis.AudioContext
            globalThis.AudioContext = class FailingSourceAudioContext extends BaseAudioContext {
                createMediaStreamSource(stream) {
                    if (shouldFailSource) throw new Error('source creation failed')
                    return super.createMediaStreamSource(stream)
                }

                close() {
                    contextCloses++
                    super.close()
                    return Promise.reject(new Error('already closing'))
                }
            }

            assertEqual(await manager.enable(), false, 'failed setup should return false')
            assertEqual(manager.enabled, false, 'manager must remain disabled after setup failure')
            assertEqual(trackStops, 1, 'setup failure must stop acquired MediaStream tracks')
            assertEqual(contextCloses, 1, 'setup failure must close created AudioContext')
            assertEqual(manager._stream, null, 'setup failure must clear _stream')
            assertEqual(manager._audioContext, null, 'setup failure must clear _audioContext')
            assertEqual(rafCallbacks.length, 0, 'setup failure must not start update loop')
            assertEqual(statuses[statuses.length - 1], 'Audio access denied',
                'setup failure should preserve existing denied status notification')

            shouldFailSource = false
            assertEqual(await manager.enable(), true, 'manager should recover on subsequent enable')
            assertEqual(manager.enabled, true, 'manager should report enabled after recovery')
            manager.disable()
            assertEqual(trackStops, 2, 'disable after recovery should stop the new stream tracks')
            assertEqual(contextCloses, 2, 'disable after recovery should close the new AudioContext')
        })
    } finally {
        console.error = previousError
    }
})

await asyncTest('AudioInputManager disable cancels a pending getUserMedia request and stops late tracks', async () => {
    let resolveMedia
    const mediaPromise = new Promise(resolve => { resolveMedia = resolve })
    let trackStops = 0
    let contextConstructs = 0
    let stateCalls = 0
    const statuses = []
    const manager = new AudioInputManager({
        setAudioState: () => { stateCalls++; return new AudioState() }
    })
    manager.onStatusChange(status => statuses.push(status))

    await withAudioManagerEnvironment({
        getUserMedia: () => mediaPromise
    }, async ({ rafCallbacks }) => {
        const BaseAudioContext = globalThis.AudioContext
        globalThis.AudioContext = class CountingAudioContext extends BaseAudioContext {
            constructor() {
                super()
                contextConstructs++
            }
        }

        const enabling = manager.enable()
        manager.disable()

        const track = {
            label: 'Late Microphone',
            getSettings: () => ({ deviceId: 'late-device', channelCount: 1 }),
            stop: () => { trackStops++ }
        }
        resolveMedia({ getAudioTracks: () => [track], getTracks: () => [track] })

        assertEqual(await enabling, false, 'cancelled enable should resolve to false')
        assertEqual(manager.enabled, false, 'manager must remain disabled')
        assertEqual(trackStops, 1, 'late-resolved MediaStream tracks must be stopped immediately')
        assertEqual(contextConstructs, 0, 'cancelled request must not construct AudioContext')
        assertEqual(stateCalls, 0, 'cancelled request must not install renderer audio state')
        assertEqual(rafCallbacks.length, 0, 'cancelled request must not start update loop')
        assertEqual(statuses.length, 0, 'cancelling a pending enable must not emit status notifications')
    })
})

await asyncTest('AudioInputManager disable cancels an in-flight enable during capture sync', async () => {
    let resolveDevices
    const devicesPromise = new Promise(resolve => { resolveDevices = resolve })
    let trackStops = 0
    let contextCloses = 0
    const statuses = []
    const audioState = new AudioState()
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: {
            getAudioInputRequirements: () => ({
                needsLegacy: true,
                needsLegacyRaw: false,
                selected: []
            })
        }
    })
    manager.onStatusChange(status => statuses.push(status))

    await withAudioManagerEnvironment({
        getUserMedia: async () => {
            const track = {
                label: 'Fixture Microphone',
                getSettings: () => ({ deviceId: 'fixture-device', channelCount: 2 }),
                stop: () => { trackStops++ }
            }
            return { getAudioTracks: () => [track], getTracks: () => [track] }
        },
        enumerateDevices: () => devicesPromise
    }, async ({ rafCallbacks }) => {
        const BaseAudioContext = globalThis.AudioContext
        globalThis.AudioContext = class TrackingAudioContext extends BaseAudioContext {
            close() {
                contextCloses++
                super.close()
            }
        }

        const enabling = manager.enable()
        await Promise.resolve()
        await Promise.resolve()
        manager.disable()
        resolveDevices([])

        assertEqual(await enabling, false, 'enable cancelled during _syncCaptures should resolve to false')
        assertEqual(manager.enabled, false, 'manager must remain disabled')
        assertEqual(trackStops, 1, 'disable during _syncCaptures must stop stream tracks')
        assertEqual(contextCloses, 1, 'disable during _syncCaptures must close AudioContext')
        assertEqual(audioState.getDefaultChannelState(1), null,
            'disable during _syncCaptures must clear default-channel availability')
        assertEqual(audioState.getDeviceChannelState({ id: 'fixture-device', channel: 1 }), null,
            'disable during _syncCaptures must disconnect the registered device')
        assertEqual(rafCallbacks.length, 0, 'cancelled enable must not start the update loop')
        assertEqual(statuses.length, 1, 'disable during capture sync should emit only disabled status')
        assertEqual(statuses[0], 'Audio input disabled',
            'disable during capture sync should preserve baseline disabled status notification')
    })
})

await asyncTest('AudioInputManager toggle disables an in-flight enable during capture sync', async () => {
    let resolveDevices
    const devicesPromise = new Promise(resolve => { resolveDevices = resolve })
    let trackStops = 0
    let contextCloses = 0
    const statuses = []
    const audioState = new AudioState()
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: {
            getAudioInputRequirements: () => ({
                needsLegacy: true,
                needsLegacyRaw: false,
                selected: []
            })
        }
    })
    manager.onStatusChange(status => statuses.push(status))

    await withAudioManagerEnvironment({
        getUserMedia: async () => {
            const track = {
                label: 'Fixture Microphone',
                getSettings: () => ({ deviceId: 'fixture-device', channelCount: 2 }),
                stop: () => { trackStops++ }
            }
            return { getAudioTracks: () => [track], getTracks: () => [track] }
        },
        enumerateDevices: () => devicesPromise
    }, async ({ rafCallbacks }) => {
        const BaseAudioContext = globalThis.AudioContext
        globalThis.AudioContext = class TrackingAudioContext extends BaseAudioContext {
            close() {
                contextCloses++
                super.close()
            }
        }

        const enabling = manager.enable()
        await Promise.resolve()
        await Promise.resolve()
        const toggled = await manager.toggle()
        resolveDevices([])

        assertEqual(toggled, false, 'toggle during capture sync must disable and return false')
        assertEqual(await enabling, false, 'enable cancelled by toggle must resolve to false')
        assertEqual(manager.enabled, false, 'manager must remain disabled after toggle off')
        assertEqual(trackStops, 1, 'toggle off during capture sync must stop stream tracks')
        assertEqual(contextCloses, 1, 'toggle off during capture sync must close AudioContext')
        assertEqual(rafCallbacks.length, 0, 'toggle off during capture sync must not start update loop')
        assertEqual(statuses.length, 1, 'toggle off during capture sync should emit only disabled status')
        assertEqual(statuses[0], 'Audio input disabled',
            'toggle off during capture sync should preserve baseline disabled status notification')
    })
})

await asyncTest('AudioInputManager coalesces concurrent enable requests and isolates superseded generations', async () => {
    let mediaCalls = 0
    const pendingResolvers = []
    const stopCounts = []
    let contextConstructs = 0
    const manager = new AudioInputManager({ setAudioState: () => new AudioState() })

    await withAudioManagerEnvironment({
        getUserMedia: () => {
            const index = mediaCalls++
            stopCounts.push(0)
            return new Promise(resolve => {
                pendingResolvers.push(() => {
                    const track = {
                        label: `Mic ${index}`,
                        getSettings: () => ({ deviceId: `dev-${index}`, channelCount: 1 }),
                        stop: () => { stopCounts[index]++ }
                    }
                    resolve({ getAudioTracks: () => [track], getTracks: () => [track] })
                })
            })
        }
    }, async ({ rafCallbacks }) => {
        const BaseAudioContext = globalThis.AudioContext
        globalThis.AudioContext = class CountingAudioContext extends BaseAudioContext {
            constructor() {
                super()
                contextConstructs++
            }
        }

        const first = manager.enable()
        const second = manager.enable()
        assertEqual(mediaCalls, 1, 'concurrent callers should share one getUserMedia request')

        manager.disable()
        const third = manager.enable()
        assertEqual(mediaCalls, 2, 'enable after disable should start a fresh generation')

        // Resolve the newer generation first, then the superseded first stream.
        pendingResolvers[1]()
        assertEqual(await third, true, 'newer generation should enable cleanly')
        pendingResolvers[0]()
        assertEqual(await first, false, 'cancelled first caller should resolve to false')
        assertEqual(await second, false, 'coalesced cancelled caller should resolve to false')

        assertEqual(stopCounts[0], 1, 'superseded stream must be stopped when it resolves late')
        assertEqual(stopCounts[1], 0, 'active newer generation stream must remain live')
        assertEqual(contextConstructs, 1, 'only the active generation should construct AudioContext')
        assertEqual(manager.enabled, true, 'superseded resolution must not disturb active generation')
        assertEqual(rafCallbacks.length, 1, 'active generation should have one update loop scheduled')

        manager.disable()
        assertEqual(stopCounts[1], 1, 'final disable should stop the active generation stream')
    })
})

await asyncTest('AudioInputManager keeps active selected captures open across _syncCaptures ticks and propagates smoothing', async () => {
    const events = []
    let selectedRequirements = [{ id: 'dev-usb', name: null, channel: 1 }]
    const audioState = new AudioState()
    const manager = new AudioInputManager({
        setAudioState: () => audioState,
        pipeline: {
            getAudioInputRequirements: () => ({
                needsLegacy: false,
                needsLegacyRaw: false,
                selected: selectedRequirements
            })
        }
    })

    const makeStream = (deviceId, label) => {
        const track = {
            label,
            getSettings: () => ({ deviceId, channelCount: 2 }),
            stop: () => { events.push(`stop:${deviceId}`) }
        }
        return { getAudioTracks: () => [track], getTracks: () => [track] }
    }

    await withAudioManagerEnvironment({
        enumerateDevices: async () => [
            { kind: 'audioinput', deviceId: 'dev-default', label: 'Built-in Mic' },
            { kind: 'audioinput', deviceId: 'dev-usb', label: 'USB Interface' },
            { kind: 'audioinput', deviceId: 'dev-aux', label: 'Aux Interface' }
        ],
        getUserMedia: async (constraints) => {
            const exact = constraints?.audio?.deviceId?.exact
            if (exact === 'dev-usb') {
                events.push('open:dev-usb')
                return makeStream('dev-usb', 'USB Interface')
            }
            if (exact === 'dev-aux') {
                events.push('open:dev-aux')
                return makeStream('dev-aux', 'Aux Interface')
            }
            events.push('open:dev-default')
            return makeStream('dev-default', 'Built-in Mic')
        }
    }, async () => {
        assertEqual(await manager.enable(), true, 'manager should enable cleanly')
        assertEqual(JSON.stringify(events), JSON.stringify(['open:dev-default', 'open:dev-usb']),
            'initial enable should open default and required id-selected capture once')

        // Subsequent _syncCaptures ticks with the same id requirement must keep dev-usb open.
        assertEqual((await manager._syncCaptures()).length, 0, 'second sync tick should have zero unmet requirements')
        assertEqual((await manager._syncCaptures()).length, 0, 'third sync tick should have zero unmet requirements')
        assertEqual(JSON.stringify(events), JSON.stringify(['open:dev-default', 'open:dev-usb']),
            'repeated _syncCaptures ticks must not stop or reopen an already-open id-selected capture')
        assert(manager._captures.has('dev-usb'), 'dev-usb capture must remain active')

        // Propagate smoothing to aggregate analyser and all per-channel analysers across captures.
        manager.smoothing = 0.25
        assertEqual(manager._analyser.smoothingTimeConstant, 0.25, 'aggregate analyser smoothing must update')
        for (const [deviceId, capture] of manager._captures) {
            assert(capture.channels.length === 2, `${deviceId} capture should have 2 channel analysers`)
            for (const channel of capture.channels) {
                assertEqual(channel.analyser.smoothingTimeConstant, 0.25,
                    `${deviceId} per-channel analyser smoothing must update`)
            }
        }

        // Switch requirement to a name-selected device: dev-usb tears down, dev-aux opens once and stays open.
        selectedRequirements = [{ id: null, name: 'Aux Interface', channel: 2 }]
        assertEqual((await manager._syncCaptures()).length, 0, 'name-selected sync should open dev-aux cleanly')
        assert(!manager._captures.has('dev-usb'), 'unneeded dev-usb capture must be torn down')
        assert(manager._captures.has('dev-aux'), 'name-selected dev-aux capture must be open')
        assertEqual((await manager._syncCaptures()).length, 0, 'second name-selected tick must keep dev-aux open')
        assertEqual(JSON.stringify(events), JSON.stringify([
            'open:dev-default', 'open:dev-usb', 'stop:dev-usb', 'open:dev-aux'
        ]), 'name-selected capture must open once and stay open across repeated ticks')

        // Clearing requirements tears down dev-aux while keeping the default capture open.
        selectedRequirements = []
        assertEqual((await manager._syncCaptures()).length, 0, 'clearing requirements should succeed')
        assert(!manager._captures.has('dev-aux'), 'cleared dev-aux capture must be torn down')
        assert(manager._captures.has('dev-default'), 'default capture must remain open')
        assertEqual(JSON.stringify(events), JSON.stringify([
            'open:dev-default', 'open:dev-usb', 'stop:dev-usb', 'open:dev-aux', 'stop:dev-aux'
        ]), 'clearing requirements must tear down non-default capture cleanly')

        manager.disable()
    })
})

test('evaluateMidi modes 3 and 4 clamp decay to [0, 1] on negative elapsed, negative sensitivity, and non-finite inputs', () => {
    const midi = new MidiState()
    midi.channels[1].noteOn(64, 100, { time: 5000 })

    // Negative elapsed time (currentTime < note.time) must not overshoot [min, max]
    assertApprox(evaluateMidi({ channel: 1, mode: 4, min: 0, max: 1, sensitivity: 1 }, midi, 3000), 100 / 127, 1e-12,
        'mode 4 negative elapsed clamps decay to 0')
    assertApprox(evaluateMidi({ channel: 1, mode: 3, min: 0, max: 1, sensitivity: 2 }, midi, 4000), 64 / 127, 1e-12,
        'mode 3 negative elapsed clamps decay to 0')

    // Negative sensitivity must not amplify output past [min, max]
    assertApprox(evaluateMidi({ channel: 1, mode: 4, min: 0, max: 1, sensitivity: -1 }, midi, 7000), 100 / 127, 1e-12,
        'mode 4 negative sensitivity clamps decay to 0')
    assertApprox(evaluateMidi({ channel: 1, mode: 3, min: 10, max: 20, sensitivity: -5 }, midi, 7000), 10 + (64 / 127) * 10, 1e-12,
        'mode 3 negative sensitivity stays within [min, max]')

    // Non-finite sensitivity or timestamps must stay finite and within [min, max]
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        for (const mode of [3, 4]) {
            const vBadSens = evaluateMidi({ channel: 1, mode, min: 0, max: 1, sensitivity: bad }, midi, 6000)
            assert(Number.isFinite(vBadSens) && vBadSens >= 0 && vBadSens <= 1,
                `mode ${mode} sensitivity=${bad} must stay finite in [0, 1], got ${vBadSens}`)
            const vBadTime = evaluateMidi({ channel: 1, mode, min: 0, max: 1, sensitivity: 1 }, midi, bad)
            assert(Number.isFinite(vBadTime) && vBadTime >= 0 && vBadTime <= 1,
                `mode ${mode} currentTime=${bad} must stay finite in [0, 1], got ${vBadTime}`)
        }
    }

    // Normal positive decay behavior is preserved
    assertApprox(evaluateMidi({ channel: 1, mode: 4, min: 0, max: 1, sensitivity: 1 }, midi, 5500), (100 / 127) * 0.5, 1e-12,
        'mode 4 normal positive decay unchanged')
    assertApprox(evaluateMidi({ channel: 1, mode: 3, min: 0, max: 1, sensitivity: 1 }, midi, 5500), (64 / 127) * 0.5, 1e-12,
        'mode 3 normal positive decay unchanged')
    assertEqual(evaluateMidi({ channel: 1, mode: 4, min: 0, max: 1, sensitivity: 1 }, midi, 7000), 0,
        'mode 4 full decay clamps at min')
})

test('evaluateAudio guards non-finite and undefined band fields to 0 before mapping to [min, max]', () => {
    for (const [band, field] of [[0, 'low'], [1, 'mid'], [2, 'high'], [3, 'vol']]) {
        for (const bad of [Number.NaN, undefined, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            const audio = new AudioState()
            audio[field] = bad
            const val = evaluateAudio({ band, min: 2, max: 10 }, audio)
            assertEqual(val, 2, `band ${band} (${field}=${String(bad)}) must guard to 0 -> min`)
        }
    }

    // Bipolar raw band guards non-finite raw to 0 -> midpoint of [min, max]
    for (const bad of [Number.NaN, undefined, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const audio = new AudioState()
        audio.rawReady = true
        audio.raw = bad
        const val = evaluateAudio({ band: 4, min: 2, max: 10 }, audio)
        assertEqual(val, 6, `band 4 (raw=${String(bad)}) must guard raw to 0 -> midpoint`)
    }
})

test('AudioInputManager releases remaining resources after host cleanup errors', () => {
    const original = globalThis.cancelAnimationFrame
    globalThis.cancelAnimationFrame = () => { throw new Error('cancel failed') }
    try {
        for (const failure of ['cancel', 'read', 'stop']) {
            const manager = new AudioInputManager(null)
            let stopped = 0, closed = 0
            manager._enabled = true
            if (failure === 'cancel') manager._animationId = 0
            manager._stream = {
                getTracks() {
                    if (failure === 'read') throw new Error('stream unavailable')
                    return [
                        { stop() { if (failure === 'stop') throw new Error('stop failed') } },
                        { stop() { stopped++ } }
                    ]
                }
            }
            manager._audioContext = { close() { closed++ } }
            manager.disable()
            manager.disable()
            assertEqual(stopped, failure === 'read' ? 0 : 1)
            assertEqual(closed, 1)
            assertEqual(manager._enabled, false)
            assertEqual(manager._stream, null)
            assertEqual(manager._animationId, null)
        }
    } finally {
        if (original === undefined) delete globalThis.cancelAnimationFrame
        else globalThis.cancelAnimationFrame = original
    }
})

test('AudioInputManager cancels a pending animation frame with ID zero once', () => {
    const original = globalThis.cancelAnimationFrame
    const cancelled = []
    globalThis.cancelAnimationFrame = id => cancelled.push(id)
    try {
        const manager = new AudioInputManager(null)
        manager._enabled = true
        manager._animationId = 0
        manager.disable()
        manager.disable()
        assertEqual(cancelled.length, 1)
        assertEqual(cancelled[0], 0)
        assertEqual(manager._animationId, null)
    } finally {
        if (original === undefined) delete globalThis.cancelAnimationFrame
        else globalThis.cancelAnimationFrame = original
    }
})

test('MidiState.getChannel rejects prototype keys and AudioState/AudioInputManager reject non-finite and short-FFT inputs', () => {
    const midi = new MidiState()
    const ch1 = midi.getChannel(1)
    assertEqual(midi.getChannel('toString'), ch1, 'prototype key toString must fall back to channel 1')
    assertEqual(midi.getChannel('constructor'), ch1, 'prototype key constructor must fall back to channel 1')
    assertEqual(midi.getChannel('__proto__'), ch1, 'prototype key __proto__ must fall back to channel 1')
    assertEqual(midi.getChannel(0), ch1, 'channel 0 must fall back to channel 1')
    assertEqual(midi.getChannel(17), ch1, 'channel 17 must fall back to channel 1')
    assertEqual(midi.getChannel(1.5), ch1, 'non-integer channel must fall back to channel 1')
    assertEqual(midi.getChannel(NaN), ch1, 'NaN channel must fall back to channel 1')
    assertEqual(midi.getChannel(2), midi.channels[2], 'valid integer channel 2 must resolve')

    const audio = new AudioState()
    audio.setBands(NaN, 0.5, 0.25)
    assertEqual(audio.low, 0, 'NaN low band must coerce to 0')
    assertEqual(audio.mid, 0.5, 'finite mid band must be preserved')
    assertEqual(audio.high, 0.25, 'finite high band must be preserved')
    assert(Math.abs(audio.vol - 0.25) < 1e-6, 'vol must remain finite after NaN band input')
    audio.setBands(Infinity, -Infinity, undefined)
    assertEqual(audio.low, 0, 'Infinity low band must coerce to 0')
    assertEqual(audio.mid, 0, '-Infinity mid band must coerce to 0')
    assertEqual(audio.high, 0, 'undefined high band must coerce to 0')
    assertEqual(audio.vol, 0, 'vol must remain 0 after non-finite band inputs')

    const audio2 = new AudioState()
    const shortAnalyser = { frequencyBinCount: 8, getByteFrequencyData(b) { b.fill(128) } }
    audio2.updateFromAnalyser(shortAnalyser, NaN)
    assertEqual(audio2._maxBufferLength, 5, 'non-finite smoothing must fall back to default 5')
    assert(Math.abs(audio2.fft[0] - 128 / 255) < 1e-6, 'populated FFT bin must match analyser byte')
    assertEqual(audio2.fft[8], 0, 'FFT bins beyond short frequencyBinCount must be 0')
    assertEqual(audio2.fft[15], 0, 'last FFT bin beyond short frequencyBinCount must be 0')
    assert(Number.isFinite(audio2.vol) && audio2.vol > 0, 'vol must be finite for short FFT analyser')
    for (let i = 0; i < 15; i++) {
        audio2.updateFromAnalyser(shortAnalyser, NaN)
    }
    assertEqual(audio2._smoothingBuffers.low.length, 5, 'smoothing buffer must remain capped at 5 across repeated NaN calls')
    audio2.updateFromAnalyser(shortAnalyser, 2)
    assertEqual(audio2._smoothingBuffers.low.length, 2, 'reducing smoothing window must shrink rolling buffer to new cap')

    const mgr = new AudioInputManager(null)
    const mockAnalyser = { smoothingTimeConstant: 0.4 }
    mgr._analyser = mockAnalyser
    mgr.smoothing = 0.4
    mgr.smoothing = NaN
    assertEqual(mgr._smoothing, 0.4, 'AudioInputManager.smoothing must ignore NaN')
    assertEqual(mockAnalyser.smoothingTimeConstant, 0.4, 'analyser smoothingTimeConstant must stay finite on NaN')
    mgr.smoothing = Infinity
    assertEqual(mgr._smoothing, 0.4, 'AudioInputManager.smoothing must ignore Infinity')
})

test('MidiState, MidiChannelState, and AudioState guard null inputs, noteOn bounds, and 32-channel cap', () => {
    // Constructors normalize null / non-object options
    const midi = new MidiState(null)
    assert(midi._ports instanceof Map, 'new MidiState(null) should default portRegistry to true')
    const audio = new AudioState(null)
    assert(audio._devices instanceof Map, 'new AudioState(null) should default deviceRegistry to true')

    // Selector lookups and inventory setters guard null inputs and null elements
    assertEqual(midi.getPortState(null), midi, 'midi.getPortState(null) should return aggregate state')
    assertEqual(midi.getZoneVoice(null), null, 'midi.getZoneVoice(null) should return null')
    midi.setPortInventory([null, undefined, { id: 'p1', name: 'Ctrl', connected: true }])
    midi.registerPort({ id: 'p1', name: 'Ctrl' })
    assert(midi.getPortState({ name: 'Ctrl' }) !== null, 'valid port alongside null inventory entries should resolve')
    midi.setPortInventory(null)
    assert(midi.getPortState({ name: 'Ctrl' }) !== null,
        'setPortInventory(null) must clear inventory and restore _portsByName lookup')

    // AudioInputManager._registerCapture rolls back AudioState device registration and splitter on graph wiring throw
    const rollbackAudio = new AudioState()
    const rollbackMgr = new AudioInputManager({ setAudioState: () => rollbackAudio })
    rollbackMgr._audioState = rollbackAudio
    let splitterDisconnected = false
    let sourceDisconnected = false
    let trackStopped = false
    rollbackMgr._audioContext = {
        createMediaStreamSource: () => ({
            connect() {},
            disconnect() { sourceDisconnected = true },
        }),
        createChannelSplitter: () => ({
            connect() { throw new Error('splitter wiring failure') },
            disconnect() { splitterDisconnected = true },
        }),
        createAnalyser: () => ({
            fftSize: 256,
            frequencyBinCount: 128,
            smoothingTimeConstant: 0.8,
        }),
    }
    const fakeStream = {
        getAudioTracks: () => [{
            label: 'Broken Interface',
            getSettings: () => ({ channelCount: 2 }),
            stop() { trackStopped = true },
        }],
        getTracks: () => [{ stop() { trackStopped = true } }],
    }
    let openThrew = false
    try {
        rollbackMgr._openDeviceCapture(fakeStream, 'bad-dev', 'Broken Interface')
    } catch (err) {
        openThrew = /splitter wiring failure/.test(err.message)
    }
    assertEqual(openThrew, true, '_openDeviceCapture must rethrow splitter wiring error')
    assertEqual(splitterDisconnected, true, '_registerCapture must disconnect splitter on failure')
    assertEqual(sourceDisconnected, true, '_openDeviceCapture must disconnect source on failure')
    assertEqual(trackStopped, true, '_openDeviceCapture must stop stream tracks on failure')
    assertEqual(rollbackAudio.getDeviceChannelState({ id: 'bad-dev', channel: 1 }), null,
        'failed _openDeviceCapture must not leave device connected in AudioState')
    assertEqual(rollbackAudio.getDevices().find(d => d.id === 'bad-dev')?.connected, false,
        'failed _openDeviceCapture must mark device disconnected in AudioState')

    audio.setDeviceInventory([null, undefined, { id: 'd1', name: 'Mic', connected: true }])
    audio.registerDevice({ id: 'd1', name: 'Mic', channelCount: 1 })
    assert(audio.getDeviceChannelState({ name: 'Mic', channel: 1 }) !== null,
        'valid device alongside null inventory entries should resolve')
    assertEqual(audio.getDeviceChannelState(null), audio,
        'audio.getDeviceChannelState(null) should return aggregate state')
    assertEqual(audio.setChannelValues('d1', 1, null), true,
        'audio.setChannelValues with null values should not throw')
    audio.setSpectrum(null)
    audio.setWaveform(null)
    assertEqual(audio.spectrum[0], 0, 'setSpectrum(null) must leave spectrum intact')
    assertEqual(audio.waveform[0], 0.5, 'setWaveform(null) must leave waveform intact')

    // MidiChannelState.noteOn enforces 0..127 integer bounds on key and velocity
    const ch = new MidiChannelState()
    for (const [k, v] of [[999, 100], [-1, 100], [60.5, 100], [NaN, 100], [60, -1], [60, 128], [60, NaN]]) {
        ch.noteOn(k, v)
        assertEqual(ch.heldNotes.size, 0, `invalid noteOn(${String(k)}, ${String(v)}) must not add to heldNotes`)
        assertEqual(ch.gate, 0, `invalid noteOn(${String(k)}, ${String(v)}) must not open gate`)
        assertEqual(ch.key, 0, `invalid noteOn(${String(k)}, ${String(v)}) must not overwrite key`)
    }
    ch.noteOn(60, 100)
    assertEqual(ch.heldNotes.size, 1, 'valid noteOn(60, 100) must add to heldNotes')
    assertEqual(ch.keys[60], 100, 'valid noteOn(60, 100) must record velocity in keys[60]')

    // AudioState.registerDevice clamps channelCount to 1..32 matching getDeviceChannelState
    const audioCap = new AudioState()
    const dev = audioCap.registerDevice({ id: 'big', name: 'BigInterface', channelCount: 64 })
    assertEqual(dev.channelCount, 32, 'registerDevice channelCount must cap at 32')
    assertEqual(dev.channels.size, 32, 'registerDevice must allocate at most 32 channels')
    assert(audioCap.getDeviceChannelState({ id: 'big', channel: 32 }) !== null, 'channel 32 must be reachable')
    assertEqual(audioCap.getDeviceChannelState({ id: 'big', channel: 33 }), null, 'channel 33 must stay unreachable')

    // GAP-327: MidiChannelState.noteOff validates integer 0..127 keys without polluting keys or clearing gate
    const chOff = new MidiChannelState()
    chOff.noteOn(60, 100)
    for (const badKey of ['toString', '__proto__', null, -1, 128, 60.5, NaN, Infinity]) {
        chOff.noteOff(badKey)
        assertEqual(chOff.gate, 1, `invalid noteOff(${String(badKey)}) must keep gate active`)
        assertEqual(chOff.keys[60], 100, `invalid noteOff(${String(badKey)}) must keep held note 60`)
        assertEqual(typeof chOff.keys.toString, 'function', 'keys.toString must remain Uint8Array.prototype.toString')
        assertEqual(Object.hasOwn(chOff.keys, 'toString'), false, 'keys must not acquire own toString property')
        assertEqual(Object.hasOwn(chOff.polyPressure, 'toString'), false, 'polyPressure must not acquire own toString property')
    }
    chOff.noteOff(60)
    assertEqual(chOff.gate, 0, 'valid noteOff(60) clears gate')
    assertEqual(chOff.keys[60], 0, 'valid noteOff(60) clears key 60')
    chOff.noteOn(64, 90)
    chOff.noteOff()
    assertEqual(chOff.gate, 0, 'noteOff() with undefined clears gate')
    assertEqual(chOff.keys[64], 0, 'noteOff() with undefined clears all keys')

    // GAP-327: AudioState.updateFromAnalyser guards callable getByteFrequencyData, and setSpectrum/setWaveform clamp and sanitize
    const audioGuard = new AudioState()
    audioGuard.updateFromAnalyser({ frequencyBinCount: 16 })
    audioGuard.updateFromAnalyser(null)
    audioGuard.updateFromAnalyser(42)
    assertEqual(audioGuard.vol, 0, 'invalid analyser leaves volume untouched')

    audioGuard.setSpectrum([NaN, 1000, -50, Infinity, -Infinity, 127.5, 'bad'])
    assertEqual(audioGuard.spectrum[0], 0, 'NaN spectrum entry becomes 0')
    assertEqual(audioGuard.spectrum[1], 1, 'out-of-range high spectrum entry clamps to 1')
    assertEqual(audioGuard.spectrum[2], 0, 'negative spectrum entry clamps to 0')
    assertEqual(audioGuard.spectrum[3], 0, 'Infinity spectrum entry becomes 0')
    assertEqual(audioGuard.spectrum[4], 0, '-Infinity spectrum entry becomes 0')
    assert(Math.abs(audioGuard.spectrum[5] - 0.5) < 1e-6, 'valid spectrum byte preserves exact ratio')
    assertEqual(audioGuard.spectrum[6], 0, 'non-numeric spectrum entry becomes 0')

    audioGuard.setWaveform([NaN, 1000, -50, Infinity, -Infinity, 128, 'bad'])
    assertEqual(audioGuard.waveform[0], 0.5, 'NaN waveform entry becomes 0.5')
    assertEqual(audioGuard.waveform[1], 1, 'out-of-range high waveform entry clamps to 1')
    assertEqual(audioGuard.waveform[2], 0, 'negative waveform entry clamps to 0')
    assertEqual(audioGuard.waveform[3], 0.5, 'Infinity waveform entry becomes 0.5')
    assertEqual(audioGuard.waveform[4], 0.5, '-Infinity waveform entry becomes 0.5')
    assert(Math.abs(audioGuard.waveform[5] - 128 / 255) < 1e-6, 'valid waveform byte preserves exact ratio')
    assertEqual(audioGuard.waveform[6], 0.5, 'non-numeric waveform entry becomes 0.5')
})

await asyncTest('GAP-343: MidiInputManager._openInput reports null-prototype/Symbol rejections and AudioInputManager._updateLoop handles short FFT buffers', async () => {
    const unformattable = Object.create(null)
    Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('no tag') } })

    for (const [reason, expected] of [
        [Object.create(null), '[object Object]'],
        [Symbol('open-fail'), 'Symbol(open-fail)'],
        [unformattable, '[unformattable]'],
    ]) {
        const mgr = new MidiInputManager({ setMidiState: () => null })
        const fakeInput = {
            id: 'p1',
            name: 'Port 1',
            state: 'connected',
            connection: 'closed',
            open: () => Promise.reject(reason)
        }
        mgr._midiAccess = { inputs: new Map([['p1', fakeInput]]) }
        const statusEvents = []
        mgr.onStatusChange((msg, detail) => statusEvents.push({ msg, detail }))
        const ok = await mgr._connectInput(fakeInput)
        assertEqual(ok, false, 'failed open returns false')
        assertEqual(statusEvents.length, 1, 'failed open emits error status notification')
        assertEqual(statusEvents[0].detail.state, 'error', 'status state is error')
        assertEqual(statusEvents[0].detail.error, expected, 'formatted error matches rejection reason')
    }

    const origRAF = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 1
    try {
        for (const [fftLen, timeLen] of [[16, 32], [20, 32], [0, 0]]) {
            const amgr = new AudioInputManager({})
            amgr._enabled = true
            amgr._audioState = new AudioState()
            amgr._fftData = new Uint8Array(fftLen).fill(128)
            amgr._timeDomainData = new Uint8Array(timeLen).fill(128)
            amgr._analyser = { getByteFrequencyData() {}, getByteTimeDomainData() {} }
            const chState = new AudioState()
            amgr._captures.set('dev', {
                channels: [{
                    analyser: { getByteFrequencyData() {}, getByteTimeDomainData() {} },
                    fftData: new Uint8Array(fftLen).fill(128),
                    timeDomainData: new Uint8Array(timeLen).fill(128),
                    defaultState: chState,
                    deviceState: null,
                }]
            })
            amgr._updateLoop()
            for (const [label, val] of [
                ['low', amgr._audioState.low],
                ['mid', amgr._audioState.mid],
                ['high', amgr._audioState.high],
                ['vol', amgr._audioState.vol],
                ['raw', amgr._audioState.raw],
                ['ch.low', chState.low],
                ['ch.mid', chState.mid],
                ['ch.high', chState.high],
                ['ch.vol', chState.vol],
                ['ch.raw', chState.raw],
            ]) {
                assert(Number.isFinite(val), `fftLen=${fftLen} ${label} must be finite, got ${val}`)
            }
            if (fftLen === 16) {
                assertApprox(amgr._audioState.low, 128 / 255, 1e-6, 'fft16 low')
                assertApprox(amgr._audioState.mid, 128 / 255, 1e-6, 'fft16 mid')
                assertEqual(amgr._audioState.high, 0, 'fft16 high defaults to 0 when bins >= 16 absent')
            }
        }
    } finally {
        globalThis.requestAnimationFrame = origRAF
    }
})

await asyncTest('GAP-636: MidiState, AudioState, MidiInputManager, and AudioInputManager guard malformed inputs and callbacks', async () => {
    const midi = new MidiState()
    midi.handleMessage([0x90n, 60, 100])
    midi.handleMessage([Symbol('s'), 60, 100])
    midi.handleMessage(new BigUint64Array([0x90n, 60n, 100n]))
    midi.handleMessage('abc')
    assertEqual(midi.getChannel(1).gate, 0, 'malformed status bytes do not alter channel state')
    assertEqual(midi.clockCount, 0, 'malformed status bytes do not increment clockCount')

    const audio = new AudioState()
    audio.spectrum[0] = 0.75
    audio.waveform[0] = 0.25
    audio.setSpectrum('hello')
    audio.setSpectrum(new BigInt64Array(4))
    audio.setWaveform('hello')
    audio.setWaveform(new BigUint64Array(4))
    assertApprox(audio.spectrum[0], 0.75, 1e-6, 'string/BigInt setSpectrum leaves buffer untouched')
    assertApprox(audio.waveform[0], 0.25, 1e-6, 'string/BigInt setWaveform leaves buffer untouched')

    const mm = new MidiInputManager({ setMidiState: () => new MidiState() })
    mm.onStatusChange(123)
    mm.onPortsChange('bad')
    mm.disable()
    mm._midiState = new MidiState()
    mm._handleMidiMessage(null, { id: 'p1', name: 'P1' })
    mm._handleMidiMessage(undefined, { id: 'p1', name: 'P1' })

    const am = new AudioInputManager({ setAudioState: () => new AudioState() })
    am.onStatusChange(123)
    am._notifyStatus('safe')
    am._stopCapture({ stream: { getTracks: () => null } })
    const origNav = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', {
        value: {
            mediaDevices: {
                enumerateDevices: async () => [null, { kind: 'audioinput', deviceId: 'mic-1', label: 'Mic 1' }]
            }
        },
        configurable: true
    })
    try {
        const listed = await am._enumerateInputDevices()
        assertEqual(listed.length, 1, 'null entry in enumerateDevices does not discard valid devices')
        assertEqual(listed[0].id, 'mic-1', 'valid audioinput device is retained')
    } finally {
        Object.defineProperty(globalThis, 'navigator', { value: origNav, configurable: true })
    }
})

test('MIDI status validation, analyser bin cap, and manager callback guards', () => {
    const midi = new MidiState()
    midi.handleMessage([Symbol('s'), 60, 100])
    midi.handleMessage([Object.create(null), 60, 100])
    midi.handleMessage([-1, 60, 100])
    midi.handleMessage([256, 60, 100])
    assertEqual(midi.clockCount, 0, 'invalid status bytes are ignored')
    assertEqual(midi.getChannel(1).gate, 0, 'invalid status bytes do not mutate channel state')

    const audio = new AudioState()
    let seenLen = -1
    audio.updateFromAnalyser({
        frequencyBinCount: Number.MAX_SAFE_INTEGER,
        getByteFrequencyData(buf) { seenLen = buf.length },
    })
    assert(seenLen > 0 && seenLen <= 65536, `huge frequencyBinCount is capped safely, got ${seenLen}`)

    const midiMgr = new MidiInputManager({})
    midiMgr.onStatusChange(123)
    midiMgr.onPortsChange('not-a-fn')
    midiMgr.disable()
    midiMgr._onStatusChange = 123
    midiMgr._onPortsChange = {}
    midiMgr.disable()

    const audioMgr = new AudioInputManager({})
    audioMgr.onStatusChange(123)
    audioMgr._notifyStatus('ignored')
    audioMgr._onStatusChange = 123
    audioMgr._notifyStatus('ignored')
})

test('GAP-768: MidiState.registerPort, MidiState.getZoneVoice, and AudioState.registerDevice require own properties', () => {
    const ms = new MidiState()
    assertEqual(ms.registerPort(Object.create({ id: 'p-inh', name: 'protoKeys' })), null)
    assertEqual(ms.getPorts().length, 0)
    const ownPort = ms.registerPort({ id: 'p-own', name: 'ownKeys' })
    assertEqual(ownPort !== null, true)
    assertEqual(ms.getPorts().length, 1)
    ms.registerPort(Object.assign(Object.create({ name: 'protoName' }), { id: 'p-own2' }))
    assertEqual(ms.getPorts().find(p => p.id === 'p-own2').name, '')

    ms.handleMessage([0x91, 60, 100])
    assertEqual(ms.getZoneVoice(Object.create({ zone: 0, members: 2 })), null)
    assertEqual(ms.getZoneVoice({ zone: 0, members: 2 })?.key, 60)
    assertEqual(ms.getZoneVoice(Object.assign(Object.create({ members: 1 }), { zone: 0 }))?.key, 60)

    const as = new AudioState()
    assertEqual(as.registerDevice(Object.create({ id: 'd-inh', name: 'protoMic', channelCount: 3 })), null)
    assertEqual(as.getDeviceChannelState({ id: 'd-inh', channel: 1 }), null)
    const ownDev = as.registerDevice({ id: 'd-own', name: 'ownMic', channelCount: 3 })
    assertEqual(ownDev !== null, true)
    assertEqual(as.getDeviceChannelState({ id: 'd-own', channel: 3 }) !== null, true)
    const inhCountDev = as.registerDevice(Object.assign(Object.create({ name: 'protoName', channelCount: 4 }), { id: 'd-own2' }))
    assertEqual(inhCountDev.name, '')
    assertEqual(inhCountDev.channelCount, 1)
})

test('GAP-767: MidiState.getPortState, AudioState.setChannelValues, and AudioState.getDeviceChannelState require own properties', () => {
    const ms = new MidiState()
    ms.registerPort({ id: 'port1', name: 'keys', connected: true })
    assertEqual(ms.getPortState(Object.create({ id: 'port1' })), ms)
    assertEqual(ms.getPortState(Object.create({ name: 'keys' })), ms)
    assertEqual(ms.getPortState({ id: 'port1' }) !== ms, true)
    assertEqual(ms.getPortState({ name: 'keys' }) !== ms, true)

    const as = new AudioState()
    as.registerDevice({ id: 'dev1', name: 'mic', connected: true, channelCount: 2 })
    as.setChannelValues('dev1', 1, Object.create({ low: 0.9, mid: 0.8, high: 0.7, vol: 0.6, raw: 0.5 }))
    const ch1 = as.getDeviceChannelState({ id: 'dev1', channel: 1 })
    assertEqual(ch1.low, 0)
    assertEqual(ch1.mid, 0)
    assertEqual(ch1.high, 0)
    assertEqual(ch1.vol, 0)
    assertEqual(ch1.raw, 0)
    as.setChannelValues('dev1', 1, { low: 0.4 })
    assertEqual(ch1.low, 0.4)
    assertEqual(as.getDeviceChannelState(Object.create({ id: 'dev1', channel: 1 })), as)
    assertEqual(as.getDeviceChannelState(Object.create({ name: 'mic', channel: 1 })), as)
    assertEqual(as.getDeviceChannelState({ id: 'dev1', channel: 1 }), ch1)
    assertEqual(as.getDeviceChannelState({ name: 'mic', channel: 1 }), ch1)
})

test('GAP-769: MidiState.setPortInventory and AudioState.setDeviceInventory require own properties', () => {
    const ms = new MidiState()
    ms.registerPort({ id: 'p1', name: 'keys' })
    ms.setPortInventory([Object.create({ id: 'p1', name: 'keys', connected: true })])
    assertEqual(ms.getPortState({ name: 'keys' }), null)
    ms.setPortInventory([Object.assign(Object.create({ connected: false }), { id: 'p1', name: 'keys' })])
    assertEqual(ms.getPortState({ name: 'keys' }) !== null, true)
    ms.setPortInventory([{ id: 'p1', name: 'keys', connected: false }])
    assertEqual(ms.getPortState({ name: 'keys' }), null)

    const as = new AudioState()
    as.registerDevice({ id: 'd1', name: 'mic', channelCount: 1 })
    as.setDeviceInventory([Object.create({ id: 'd1', name: 'mic', connected: true })])
    assertEqual(as.getDeviceChannelState({ name: 'mic', channel: 1 }), null)
    as.setDeviceInventory([Object.assign(Object.create({ connected: false }), { id: 'd1', name: 'mic' })])
    assertEqual(as.getDeviceChannelState({ name: 'mic', channel: 1 }) !== null, true)
    as.setDeviceInventory([{ id: 'd1', name: 'mic', connected: false }])
    assertEqual(as.getDeviceChannelState({ name: 'mic', channel: 1 }), null)
})

test('GAP-790: MidiState and AudioState constructors require own registry options', () => {
    const inheritedMidi = new MidiState(Object.create({ portRegistry: false }))
    assertEqual(inheritedMidi._ports instanceof Map, true)
    assertEqual(inheritedMidi._portsByName instanceof Map, true)
    assertEqual(inheritedMidi._unscopedState instanceof MidiState, true)

    const undefinedMidi = new MidiState({ portRegistry: undefined })
    assertEqual(undefinedMidi._ports instanceof Map, true)
    assertEqual(undefinedMidi._portsByName instanceof Map, true)
    assertEqual(undefinedMidi._unscopedState instanceof MidiState, true)

    const disabledMidi = new MidiState({ portRegistry: false })
    assertEqual(disabledMidi._ports, null)
    assertEqual(disabledMidi._portsByName, null)
    assertEqual(disabledMidi._unscopedState, null)

    const inheritedAudio = new AudioState(Object.create({ deviceRegistry: false }))
    assertEqual(inheritedAudio._devices instanceof Map, true)
    assertEqual(inheritedAudio._devicesByName instanceof Map, true)
    assertEqual(inheritedAudio._defaultChannels instanceof Map, true)

    const undefinedAudio = new AudioState({ deviceRegistry: undefined })
    assertEqual(undefinedAudio._devices instanceof Map, true)
    assertEqual(undefinedAudio._devicesByName instanceof Map, true)
    assertEqual(undefinedAudio._defaultChannels instanceof Map, true)

    const disabledAudio = new AudioState({ deviceRegistry: false })
    assertEqual(disabledAudio._devices, null)
    assertEqual(disabledAudio._devicesByName, null)
    assertEqual(disabledAudio._defaultChannels, null)
})

// ============================================================================
// Summary
// ============================================================================

console.log('\n=== Test Summary ===')
console.log(`Passed: ${passCount}`)
console.log(`Failed: ${failCount}`)

if (failCount > 0) {
    process.exit(1)
}
