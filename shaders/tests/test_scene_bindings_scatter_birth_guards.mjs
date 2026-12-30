import assert from 'node:assert/strict'
import test from 'node:test'
import { bindScatterSources, collectBindings, evaluateBindings, keepBindingValues, sampleScatter } from '../src/scene/bindings.js'
import { scatterBirth, seedScatterField } from '../src/scene/scatter-birth.js'

const time = { type: 'SceneSignal', op: 'time', args: [] }

test('point sampling bounds the original float view without calling subclass constructors', async () => {
  class Stream extends Float32Array {
    static get [Symbol.species]() { throw new Error('unexpected species lookup') }
  }
  const data = new Stream([9, 9, 9, 9, 0.25, 0.5, 0, 1, 0.75, 0.5, 0, 1])
  const view = new Stream(data.buffer, 16, 8)
  for (const key of ['length', 'buffer', 'byteOffset']) {
    Object.defineProperty(view, key, { get() { throw new Error('unexpected ' + key) } })
  }
  const spec = { layout: 'points', count: 1, source: 'points' }
  const sample = data => bindScatterSources([spec], { readScatterSurface: () => ({ data }) })
  const expected = await sample(new Float32Array([0.25, 0.5, 0, 1]))
  const result = await sample(view)
  assert.equal(result.samples.get(spec).length, 1)
  assert.deepEqual(result.samples.get(spec), expected.samples.get(spec))
  await assert.rejects(sample(new DataView(data.buffer)), TypeError)
  await assert.rejects(sample(new Uint32Array(data.buffer)), TypeError)
})

test('collection hoists the checked descriptor once per original slot', () => {
  let ids = 0, slots = 0, thresholds = 0
  const root = {
    get id() { ids++; return 'root' },
    _position: [],
    get threshold() { thresholds++; return time },
    set threshold(value) { assert.equal(value, 0) },
  }
  Object.defineProperty(root._position, 0, {
    get() {
      if (++slots === 1) root._position.push(time)
      return time
    },
    set(value) { assert.equal(value, 0) },
  })
  const bindings = collectBindings({ root })
  assert.deepEqual([ids, slots, thresholds], [1, 1, 1])
  assert.deepEqual(bindings.map(b => b.channel), ['position', 'threshold'])
})

test('evaluating or saving bindings does not visit appended entries', () => {
  const target = { _position: [41, 42, 0] }
  const binding = { target, descriptor: time, channel: 'position', kind: 'transform', index: 0 }
  function growing() {
    const list = []
    Object.defineProperty(list, 0, { get() {
      list.push({ ...binding, index: 1 })
      return binding
    } })
    return list
  }
  evaluateBindings(growing(), 0.5)
  assert.deepEqual(target._position, [0.5, 42, 0])
  const restore = keepBindingValues(growing())
  target._position[1] = 9
  restore()
  assert.deepEqual(target._position, [0.5, 9, 0])
})

test('scatter source identity is stable through async readback and diagnostics', async () => {
  let reads = 0
  const spec = { layout: 'points', count: 1, get source() { return ++reads === 1 ? 'first' : 'later' } }
  const specs = [spec]
  const result = await bindScatterSources(specs, {
    async readScatterSurface(name) {
      if (specs.length === 1) specs.push({ layout: 'points', count: 1, source: 'appended' })
      assert.equal(name, 'first')
      return null
    },
  })
  assert.equal(reads, 1)
  assert.deepEqual(result.diagnostics.map(d => d.source), ['first'])
  assert.deepEqual([...result.samples.keys()], [spec])
})

test('binding clock and sampler must belong to the binding list', () => {
  const prototype = Object.create(Array.prototype)
  Object.assign(prototype, {
    sampleSignals() { throw Error('inherited sample') },
    signalClock: { keep() { throw Error('inherited clock') } },
  })
  const bindings = Object.setPrototypeOf([], prototype)
  evaluateBindings(bindings, 0)
  keepBindingValues(bindings)()
})

test('dirty and MIDI method getters are read once and keep their receiver', () => {
  let dirty = 0, ports = 0
  const target = {
    _position: [0, 0, 0],
    get _markDirty() {
      dirty++
      return function () { assert.equal(this, target) }
    },
  }
  const midi = {
    get getPortState() {
      ports++
      return function () {
        assert.equal(this, midi)
        return null
      }
    },
  }
  const descriptor = { type: 'Midi', channel: 1, min: 0, max: 1 }
  evaluateBindings([{ target, descriptor, channel: 'position', kind: 'transform', index: 0 }], 0, { midi })
  assert.deepEqual([dirty, ports], [1, 1])
})

test('collection reads a child iterator getter once before scanning its members', () => {
  let reads = 0
  const children = {
    get [Symbol.iterator]() {
      reads++
      return function * () { yield { _position: [time, 0, 0] } }
    },
  }
  assert.equal(collectBindings({ root: { children } }).length, 1)
  assert.equal(reads, 1)
})

test('a sparse scatter list cannot read an inherited source', async () => {
  const prototype = Object.create(Array.prototype)
  Object.defineProperty(prototype, 0, { get() { throw Error('inherited spec') } })
  const specs = Object.setPrototypeOf(new Array(1), prototype)
  const result = await bindScatterSources(specs, {})
  assert.equal(result.samples.size, 0)
})

test('evaluating a binding uses one destination and the same checked descriptor', () => {
  let targets = 0, descriptors = 0
  const first = { _position: [42, 0, 0] }
  const other = { _position: [NaN, 0, 0] }
  evaluateBindings([{
    get target() { return ++targets === 1 ? first : other },
    get descriptor() { descriptors++; return time },
    channel: 'position', kind: 'transform', index: 0,
  }], 0.25)
  assert.deepEqual([targets, descriptors], [1, 1])
  assert.equal(first._position[0], 0.25)
})

test('birth uses one original source count and intrinsic channel lengths', () => {
  const options = { space: 'world', boundary: 'open' }
  let reads = 0
  const source = new Proxy([{ position: [1, 0, 0] }], {
    get(target, key) {
      if (key === 'length') reads++
      return target[key]
    },
  })
  const previous = scatterBirth({ ...options, source })
  assert.equal(reads, 1)
  for (const channel of Object.values(previous)) {
    Object.defineProperty(channel, 'length', { get() { throw Error('shadow length') } })
  }
  assert.deepEqual([...scatterBirth({ ...options, previous }).position], [1, 0, 0])
})

test('a short volume cannot masquerade as a complete field', () => {
  const data = new Uint8Array([1])
  Object.defineProperty(data, 'length', { value: 2 })
  assert.throws(() => seedScatterField({ recipe: 'volume', width: 2, height: 1, data }), TypeError)
})

test('birth launches from the same emitter transform used for placement', () => {
  const emitterMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let reads = 0
  Object.defineProperty(emitterMatrix, 12, { get() { return ++reads === 1 ? 0 : 9 } })
  const state = scatterBirth({ space: 'object', boundary: 'open', speed: 1, emitterMatrix,
    source: [{ position: [1, 0, 0] }] })
  assert.deepEqual([...state.position], [1, 0, 0])
  assert.deepEqual([...state.velocity], [1, 0, 0])
  assert.equal(reads, 1)
})

test('birth retains emitter matrix precision before combining translation and scale', () => {
  const emitterMatrix = new Float64Array([1 + 2 ** -25, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1])
  Object.defineProperty(emitterMatrix, 'length', { get() { throw Error('shadow length') } })
  const state = scatterBirth({ space: 'object', boundary: 'open', emitterMatrix, source: [{ position: [1, 0, 0] }] })
  assert.equal(state.position[0], 2 ** -25)
})

function withInheritedArraySetter(fn) {
  const length = Array.prototype.length
  const original = Object.getOwnPropertyDescriptor(Array.prototype, '0')
  try {
    Object.defineProperty(Array.prototype, '0', {
      configurable: true,
      set() { throw new Error('inherited slot') },
    })
    return fn()
  } finally {
    if (original) Object.defineProperty(Array.prototype, '0', original)
    else delete Array.prototype[0]
    Array.prototype.length = length
  }
}

test('binding snapshots and saved values own their slots despite inherited setters', () => {
  const target = { _position: [41, 0, 0] }
  const binding = { target, descriptor: time, channel: 'position', kind: 'transform', index: 0 }
  const bindings = [binding]
  bindings[Symbol.iterator] = () => { throw new Error('binding iterator') }
  const restore = withInheritedArraySetter(() => keepBindingValues(bindings))
  withInheritedArraySetter(() => evaluateBindings(bindings, 0.5))
  assert.equal(target._position[0], 0.5)
  restore()
  assert.equal(target._position[0], 41)
})

test('scatter appends a missing source warning to an owned slot', () => {
  const diagnostics = []
  const spec = { layout: 'points', count: 1, source: 'points' }
  withInheritedArraySetter(() => sampleScatter(spec, null, diagnostics))
  assert.deepEqual(diagnostics[0], { severity: 'warning', code: 'missing-source', source: 'points' })
})

test('binding collection retains a vector slot removed by its own getter', () => {
  const position = [time, 0, 0]
  const proto = Object.create(Array.prototype)
  Object.defineProperty(proto, 0, { set() { throw new Error('inherited vector slot') } })
  Object.setPrototypeOf(position, proto)
  Object.defineProperty(position, 0, {
    configurable: true,
    get() { delete position[0]; return time },
  })
  const root = { _position: position }
  const bindings = collectBindings({ root })
  assert.equal(bindings.length, 1)
  assert.equal(Object.hasOwn(position, 0), true)
  assert.equal(position[0], 0)
})

test('binding collection installs scalar and vector descriptors in order', () => {
  const root = { threshold: time, _position: [time, 0, 0] }
  const bindings = withInheritedArraySetter(() => collectBindings({ root }))
  assert.deepEqual(bindings.map(binding => binding.channel), ['position', 'threshold'])
})

test('scene bindings collect and evaluate without inherited array methods or iterators', () => {
  const root = { _position: [time, 0, 0] }
  const proto = Array.prototype
  const { map, includes, [Symbol.iterator]: iterator } = proto
  const fail = () => { throw new Error('inherited binding operation') }
  try {
    proto.map = proto.includes = proto[Symbol.iterator] = fail
    const bindings = collectBindings({ root, settings: {}, materials: {} })
    evaluateBindings(bindings, 0.5)
  } finally {
    proto.map = map
    proto.includes = includes
    proto[Symbol.iterator] = iterator
  }
  assert.deepEqual(root._position, [0.5, 0, 0])
})

test('invalid binding list lengths do not probe any slots', () => {
  const bindings = new Proxy([], {
    get(target, key, receiver) { return key === 'length' ? Infinity : Reflect.get(target, key, receiver) },
    getOwnPropertyDescriptor(target, key) {
      if (key !== 'sampleSignals' && key !== 'signalClock') assert.fail('invalid binding slot was traversed')
      return Reflect.getOwnPropertyDescriptor(target, key)
    }
  })
  evaluateBindings(bindings, 0)
})
