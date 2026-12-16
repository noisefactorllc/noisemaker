import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractEffectNamesFromDsl, UIController } from '../demo/shaders/lib/demo-ui.js'
import { ProgramState } from '../demo/shaders/lib/program-state.js'
import { defaultControlFactory } from '../demo/shaders/lib/control-factory.js'
import { Effect } from '../shaders/src/runtime/effect.js'
import { getEffect, registerEffect, unregisterEffect } from '../shaders/src/runtime/registry.js'
import { ops, registerOp } from '../shaders/src/lang/ops.js'
import {
  createLegacyEdition,
  registerLegacyEffectInEdition,
  registerLegacyManifestStarterOps,
} from '../shaders/src/runtime/shaders-pragma.js'

class ClassList {
  constructor() { this._set = new Set() }
  add(...names) { for (const n of names) this._set.add(n) }
  remove(...names) { for (const n of names) this._set.delete(n) }
  contains(name) { return this._set.has(name) }
  toggle(name, force) {
    const next = force === undefined ? !this._set.has(name) : Boolean(force)
    if (next) this._set.add(name)
    else this._set.delete(name)
    return next
  }
}

class Element extends EventTarget {
  constructor(tagName = 'div') {
    super()
    this.tagName = tagName.toUpperCase()
    this.children = []
    this.classList = new ClassList()
    this.dataset = {}
    this.style = {}
    this.attributes = {}
    this.className = ''
    this.textContent = ''
    this.id = ''
  }

  set innerHTML(val) {
    if (val === '') this.children = []
  }

  get innerHTML() { return '' }

  appendChild(child) {
    this.children.push(child)
    return child
  }

  replaceChildren(...children) { this.children = children }
  contains() { return false }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }

  querySelectorAll(selector) {
    const out = []
    const walk = (node) => {
      for (const child of node.children || []) {
        if (matchesSimpleSelector(child, selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  setAttribute(k, v) { this.attributes[k] = String(v) }
  getAttribute(k) { return this.attributes[k] ?? null }
}

function matchesSimpleSelector(el, selector) {
  if (!el || typeof selector !== 'string') return false
  if (selector.startsWith('#')) return el.id === selector.slice(1)
  const attrMatch = selector.match(/^(\.[A-Za-z0-9_-]+)?\[data-([a-z-]+)(?:="([^"]*)")?\]$/)
  if (attrMatch) {
    const [, cls, rawAttr, expected] = attrMatch
    if (cls && !hasClass(el, cls.slice(1))) return false
    const camel = rawAttr.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
    if (!(camel in el.dataset)) return false
    return expected === undefined ? true : String(el.dataset[camel]) === expected
  }
  if (selector.startsWith('.')) return hasClass(el, selector.slice(1))
  return el.tagName === selector.toUpperCase()
}

function hasClass(el, name) {
  return el.classList?.contains?.(name) || String(el.className || '').split(/\s+/).includes(name)
}

const ownerDocument = new EventTarget()
ownerDocument.head = new Element('head')
ownerDocument.createElement = (tag) => new Element(tag)
globalThis.document = ownerDocument
globalThis.HTMLElement = class extends Element {
  ownerDocument = ownerDocument
}
globalThis.customElements = { define() {} }

const { EffectSelect } = await import('../demo/shaders/lib/effect-select.js')
const ui = Object.create(UIController.prototype)
const effects = [
  { namespace: 'constructor', name: 'first' },
  { namespace: 'toString', name: 'second' },
]
const expectedOptions = ['constructor/first', 'toString/second']

test('the custom selector accepts built-in property names as namespaces', () => {
  const selector = new EffectSelect()
  selector.setEffects(effects)
  assert.deepEqual(selector.options.map(({ value }) => value), expectedOptions)
})

test('the selected effect label displays text with punctuation', () => {
  const selector = new EffectSelect()
  const label = new Element()
  selector.querySelector = (name) => name === '.es-trigger-text' ? label : null
  selector.setEffects([
    { namespace: 'synth', name: 'waveMix', description: 'A < B & C' },
    { namespace: 'synth', name: 'wave', description: '' },
  ])
  selector.value = 'synth/waveMix'
  assert.deepEqual(label.children.map(({ className, textContent }) => [className, textContent]), [
    ['es-trigger-name', 'wave mix'],
    ['es-trigger-description', ': A < B & C'],
  ])
  selector.value = 'synth/wave'
  assert.deepEqual(label.children.map(({ textContent }) => textContent), ['wave'])
})

test('the custom selector can close before it connects', () => {
  new EffectSelect()._closeDropdown()
})

test('the selector handles outside clicks once per connection and releases its listener', () => {
  const selector = new EffectSelect()
  const trigger = new Element()
  const dropdown = new Element()
  selector.querySelector = (name) => ({ '.es-trigger': trigger, '.es-dropdown': dropdown })[name] ?? null
  let closes = 0
  selector._closeDropdown = () => { closes++ }

  selector.connectedCallback()
  selector.connectedCallback()
  ownerDocument.dispatchEvent(new Event('click'))
  assert.equal(closes, 1)
  selector.disconnectedCallback()
  const afterDisconnect = closes
  ownerDocument.dispatchEvent(new Event('click'))
  assert.equal(closes, afterDisconnect)
  selector.connectedCallback()
  ownerDocument.dispatchEvent(new Event('click'))
  assert.equal(closes, afterDisconnect + 1)
  selector.disconnectedCallback()
})

test('the native selector accepts built-in property names as namespaces', () => {
  ui._effectSelect = new Element()
  ui.populateEffectSelector(effects)
  const values = ui._effectSelect.children.flatMap((group) => group.children.map(({ value }) => value))
  assert.deepEqual(values, expectedOptions)
})

test('effect lookup handles a missing manifest', () => {
  const dsl = 'search synth\nnoise().write(o0)'
  assert.deepEqual(extractEffectNamesFromDsl(dsl, null), [])
  assert.deepEqual(extractEffectNamesFromDsl(dsl, undefined), [])
})

test('effect lookup only uses manifest entries owned by the manifest', () => {
  const dsl = 'search synth\nnoise().write(o0)'
  const entries = { 'synth/noise': {} }
  assert.deepEqual(extractEffectNamesFromDsl(dsl, Object.create(entries)), [])
  assert.deepEqual(extractEffectNamesFromDsl(dsl, entries), [
    { effectId: 'synth/noise', namespace: 'synth', name: 'noise' },
  ])
})

test('the text color parser defaults to white for unsupported inputs', () => {
  assert.deepEqual(ui._hexToRgb(Symbol('color')), [1, 1, 1])
  assert.deepEqual(ui._hexToRgb(Object.create(null)), [1, 1, 1])
  assert.deepEqual(ui._hexToRgb('#ff00ff'), [1, 0, 1])
})

function buildLegacyEditionWithCaustic() {
  const causticDef = new Effect({
    name: 'Caustic',
    namespace: 'classicNoisedeck',
    func: 'caustic',
    starter: true,
    globals: {
      scale: { type: 'float', default: 40, min: 1, max: 100, uniform: 'scale' },
      intensity: { type: 'float', default: 1, min: 0, max: 2, uniform: 'intensity' },
    },
    passes: [{ name: 'main', program: 'caustic', outputs: { fragColor: 'outputTex' } }],
  })
  const edition = createLegacyEdition('1', 'https://example.test/1')
  edition.manifest = { 'classicNoisedeck/caustic': { func: 'caustic', starter: true } }
  registerLegacyManifestStarterOps(edition)
  registerLegacyEffectInEdition(edition, {
    namespace: 'classicNoisedeck',
    name: 'Caustic',
    instance: causticDef,
  })
  return { edition, causticDef }
}

function makeTestUi(renderer, programState) {
  const controlsContainer = new Element('div')
  const controller = Object.assign(Object.create(UIController.prototype), {
    _renderer: renderer,
    _programState: programState,
    _controlsContainer: controlsContainer,
    _controlFactory: defaultControlFactory,
    _dependentControls: [],
    _parsedDslStructure: [],
    _mediaInputs: new Map(),
    _textCanvases: new Map(),
    _meshInputs: new Map(),
    _shaderOverrides: {},
    _preserveMediaState: () => ({}),
    stopAllMedia: () => {},
    stopAllText: () => {},
    _updateDependentControls: () => {},
    _followBoundTextureIds: () => {},
    _onControlChange: () => {},
  })
  return { controller, controlsContainer }
}

for (const [storeLabel, wrapEdition] of [
  ['Map', (ed) => new Map([['1', ed]])],
  ['plain object', (ed) => ({ 1: ed })],
]) {
  test(`UIController resolves retired shaders 1 effects and automation changes (${storeLabel} store)`, () => {
    const { edition } = buildLegacyEditionWithCaustic()
    const dslScalar = 'search classicNoisedeck\nshaders 1\n\ncaustic(scale: 40).write(o0)\n\nrender(o0)'
    const dslScalar2 = 'search classicNoisedeck\nshaders 1\n\ncaustic(scale: 55).write(o0)\n\nrender(o0)'
    const dslOsc = 'search classicNoisedeck\nshaders 1\n\ncaustic(scale: osc(min: 10, max: 80)).write(o0)\n\nrender(o0)'
    const dslOsc2 = 'search classicNoisedeck\nshaders 1\n\ncaustic(scale: osc(min: 5, max: 90)).write(o0)\n\nrender(o0)'
    const dslMidi = 'search classicNoisedeck\nshaders 1\n\ncaustic(scale: midi(channel: 1, min: 10, max: 80)).write(o0)\n\nrender(o0)'
    const dslAudio = 'search classicNoisedeck\nshaders 1\n\ncaustic(scale: audio(band: low, min: 10, max: 80)).write(o0)\n\nrender(o0)'

    const renderer = {
      _legacyEditions: wrapEdition(edition),
      _loadedEffects: new Map(),
      currentDsl: dslScalar,
      enums: {},
    }
    const programState = new ProgramState({ renderer })
    programState.fromDsl(dslScalar)
    assert.equal(programState.getEffectDef('step_0')?.func, 'caustic')
    assert.equal(getEffect('classicNoisedeck/caustic'), undefined)
    assert.equal(getEffect('caustic'), undefined)

    const { controller, controlsContainer } = makeTestUi(renderer, programState)
    controller.createEffectControlsFromState()

    const cards = controlsContainer.querySelectorAll('.shader-effect[data-effect-name="caustic"]')
    assert.equal(cards.length, 1, 'retired shaders 1 effect must build a control card')
    assert.equal(String(cards[0].dataset.stepIndex), '0')
    const scaleGroups = cards[0].querySelectorAll('.control-group[data-param-key="scale"]')
    assert.equal(scaleGroups.length, 1, 'caustic card must include its scale control')

    // Scalar -> automated and scalar -> scalar
    assert.equal(controller._automationBindingsChanged(dslScalar), false)
    assert.equal(controller._automationBindingsChanged(dslScalar2), false)
    assert.equal(controller._automationBindingsChanged(dslOsc), true)
    assert.equal(controller._automationBindingsChanged(dslMidi), true)
    assert.equal(controller._automationBindingsChanged(dslAudio), true)
    assert.equal(controller.checkStructureAndApplyState(dslOsc), false, 'adding osc() must request control rebuild')
    assert.equal(controller.checkStructureAndApplyState(dslScalar2), true, 'scalar update must keep existing controls')

    // Automated -> scalar and automated -> automated
    renderer.currentDsl = dslOsc
    programState.fromDsl(dslOsc)
    controller.createEffectControlsFromState()
    assert.equal(controller._automationBindingsChanged(dslOsc), false)
    assert.equal(controller._automationBindingsChanged(dslOsc2), false)
    assert.equal(controller._automationBindingsChanged(dslScalar), true)
    assert.equal(controller.checkStructureAndApplyState(dslScalar), false, 'removing osc() must request control rebuild')

    // 2.x globals must remain completely clean
    assert.equal(getEffect('classicNoisedeck/caustic'), undefined)
    assert.equal(getEffect('classicNoisedeck.caustic'), undefined)
    assert.equal(getEffect('caustic'), undefined)
  })
}

test('UIController prefers active shaders 1 edition definition over a same-named 2.x global effect', () => {
  const v2Def = new Effect({
    name: 'ShadowCheck',
    namespace: 'synth',
    func: 'shadowCheck',
    starter: true,
    globals: {
      v2Param: { type: 'float', default: 2, min: 0, max: 10, uniform: 'v2Param' },
    },
    passes: [{ name: 'main', program: 'shadowCheck', outputs: { fragColor: 'outputTex' } }],
  })
  const v1Def = new Effect({
    name: 'ShadowCheck',
    namespace: 'synth',
    func: 'shadowCheck',
    starter: true,
    globals: {
      v1Param: { type: 'float', default: 1, min: 0, max: 10, uniform: 'v1Param' },
    },
    passes: [{ name: 'main', program: 'shadowCheck', outputs: { fragColor: 'outputTex' } }],
  })

  registerEffect('synth/shadowCheck', v2Def)
  registerEffect('synth.shadowCheck', v2Def)
  registerEffect('shadowCheck', v2Def)
  registerOp('synth.shadowCheck', {
    args: [{ name: 'v2Param', type: 'float', default: 2 }],
    func: 'shadowCheck',
  })
  try {
    const edition = createLegacyEdition('1', 'https://example.test/1')
    edition.manifest = { 'synth/shadowCheck': { func: 'shadowCheck', starter: true } }
    registerLegacyManifestStarterOps(edition)
    registerLegacyEffectInEdition(edition, {
      namespace: 'synth',
      name: 'ShadowCheck',
      instance: v1Def,
    })

    const dsl = 'search synth\nshaders 1\n\nshadowCheck(v1Param: 3).write(o0)\n\nrender(o0)'
    const renderer = {
      _legacyEditions: new Map([['1', edition]]),
      _loadedEffects: new Map(),
      currentDsl: dsl,
      enums: {},
    }
    const programState = new ProgramState({ renderer })
    programState.fromDsl(dsl)
    const { controller, controlsContainer } = makeTestUi(renderer, programState)
    controller.createEffectControlsFromState()

    const cards = controlsContainer.querySelectorAll('.shader-effect[data-effect-name="shadowCheck"]')
    assert.equal(cards.length, 1)
    assert.equal(cards[0].querySelectorAll('.control-group[data-param-key="v1Param"]').length, 1)
    assert.equal(cards[0].querySelectorAll('.control-group[data-param-key="v2Param"]').length, 0)
    assert.equal(getEffect('synth/shadowCheck'), v2Def)
  } finally {
    unregisterEffect('synth/shadowCheck')
    unregisterEffect('synth.shadowCheck')
    unregisterEffect('shadowCheck')
    delete ops['synth.shadowCheck']
  }
})

test('UIController legacy edition fallback works with stubbed ProgramState and tolerates invalid pragmas', () => {
  const { edition } = buildLegacyEditionWithCaustic()
  const dslScalar = 'search classicNoisedeck\nshaders 1\n\ncaustic(scale: 40).write(o0)\n\nrender(o0)'
  const dslOsc = 'search classicNoisedeck\nshaders 1\n\ncaustic(scale: osc(min: 10, max: 80)).write(o0)\n\nrender(o0)'
  const renderer = {
    _legacyEditions: new Map([['1', edition]]),
    _loadedEffects: new Map(),
    currentDsl: dslScalar,
    enums: {},
  }
  const realState = new ProgramState({ renderer })
  realState.fromDsl(dslScalar)

  const stubState = {
    getStructure: () => realState.getStructure(),
    getCompiled: () => realState.getCompiled(),
    getValue: (k, p) => realState.getValue(k, p),
    setValue: (k, p, v) => realState.setValue(k, p, v),
    clearRoutingOverrides: () => {},
  }
  const { controller, controlsContainer } = makeTestUi(renderer, stubState)
  controller.createEffectControlsFromState()

  const cards = controlsContainer.querySelectorAll('.shader-effect[data-effect-name="caustic"]')
  assert.equal(cards.length, 1, 'fallback edition lookup must still build card when stub lacks getEffectDef')
  assert.equal(controller._automationBindingsChanged(dslOsc), true)
  assert.equal(controller._automationBindingsChanged('shaders 999\ncaustic().write(o0)'), false)
  assert.equal(controller._automationBindingsChanged('search classicNoisedeck\nshaders 999\ncaustic().write(o0)\nrender(o0)'), false)

  // ProgramState constructed without a renderer still uses UIController._renderer._legacyEditions
  const detachedState = new ProgramState()
  const { controller: detachedUi } = makeTestUi(renderer, detachedState)
  detachedUi._parsedDslStructure = realState.getStructure()
  assert.equal(detachedUi._automationBindingsChanged(dslOsc), true)
  assert.equal(detachedUi._automationBindingsChanged(dslScalar), false)
  assert.equal(getEffect('classicNoisedeck/caustic'), undefined)
})
