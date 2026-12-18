import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractEffectNamesFromDsl, UIController, setToastProvider, formatEnumName, createEffectDefCallback } from '../demo/shaders/lib/demo-ui.js'
import { ProgramState } from '../demo/shaders/lib/program-state.js'
import { defaultControlFactory } from '../demo/shaders/lib/control-factory.js'
import { Effect } from '../shaders/src/runtime/effect.js'
import { getEffect, registerEffect, unregisterEffect } from '../shaders/src/runtime/registry.js'
import { ops, registerOp } from '../shaders/src/lang/ops.js'
import { withStarterOps } from '../shaders/src/lang/validator.js'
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

function buildLegacyEditionWithEnums() {
  const legacyEnumDef = new Effect({
    name: 'LegacyEnumFx',
    namespace: 'classicNoisedeck',
    func: 'legacyEnumFx',
    starter: true,
    globals: {
      paletteMode: { type: 'int', choices: { alpha: 0, beta: 1 }, default: 1, uniform: 'paletteMode' },
      modeInt: { type: 'int', enum: 'classicNoisedeck.legacyEnumFx.paletteMode', default: 1, uniform: 'modeInt' },
      modeMember: {
        type: 'member',
        enum: 'classicNoisedeck.legacyEnumFx.paletteMode',
        default: 'classicNoisedeck.legacyEnumFx.paletteMode.beta',
        uniform: 'modeMember',
      },
    },
    passes: [{ name: 'main', program: 'legacyEnumFx', outputs: { fragColor: 'outputTex' } }],
  })
  const edition = createLegacyEdition('1', 'https://example.test/1')
  edition.manifest = { 'classicNoisedeck/legacyEnumFx': { func: 'legacyEnumFx', starter: true } }
  registerLegacyManifestStarterOps(edition)
  registerLegacyEffectInEdition(edition, {
    namespace: 'classicNoisedeck',
    name: 'LegacyEnumFx',
    instance: legacyEnumDef,
  })
  return { edition, legacyEnumDef }
}

function withRafStub(fn) {
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancel = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = () => 1
  globalThis.cancelAnimationFrame = () => {}
  try {
    return fn()
  } finally {
    if (prevRaf === undefined) delete globalThis.requestAnimationFrame
    else globalThis.requestAnimationFrame = prevRaf
    if (prevCancel === undefined) delete globalThis.cancelAnimationFrame
    else globalThis.cancelAnimationFrame = prevCancel
  }
}

for (const [storeLabel, wrapEdition] of [
  ['Map', (ed) => new Map([['1', ed]])],
  ['plain object', (ed) => ({ 1: ed })],
]) {
  test(`UIController resolves shaders 1 edition enumStore in enum controls and _boundFormatValue (${storeLabel} store)`, () => {
    withRafStub(() => {
      const { edition, legacyEnumDef } = buildLegacyEditionWithEnums()
      const dsl = [
        'search classicNoisedeck',
        'shaders 1',
        '',
        'legacyEnumFx(paletteMode: 1, modeInt: 1, modeMember: classicNoisedeck.legacyEnumFx.paletteMode.beta).write(o0)',
        '',
        'render(o0)',
      ].join('\n')
      const renderer = {
        _legacyEditions: wrapEdition(edition),
        _loadedEffects: new Map(),
        currentDsl: dsl,
        enums: {},
        applyStepParameterValues: () => {},
      }
      const controlsContainer = new Element('div')
      const controller = new UIController(renderer, { controlsContainer })
      try {
        controller.programState.fromDsl(dsl)
        controller.createEffectControlsFromState()

        const modeIntGroup = controlsContainer.querySelector('.control-group[data-param-key="modeInt"]')
        assert.ok(modeIntGroup, 'modeInt control group must exist')
        const modeIntSelect = modeIntGroup.querySelector('select')
        assert.ok(modeIntSelect, '_createEnumIntControl must render a select for legacy-only enum')
        assert.deepEqual(modeIntSelect.children.map((opt) => opt.textContent), ['alpha', 'beta'])
        assert.equal(modeIntGroup.querySelector('input'), null)

        const modeMemberGroup = controlsContainer.querySelector('.control-group[data-param-key="modeMember"]')
        assert.ok(modeMemberGroup, 'modeMember control group must exist')
        const modeMemberSelect = modeMemberGroup.querySelector('select')
        assert.ok(modeMemberSelect, '_createMemberControl must render a select for legacy-only enum')
        assert.deepEqual(modeMemberSelect.children.map((opt) => opt.textContent), ['alpha', 'beta'])
        assert.ok(modeMemberGroup._controlHandle, '_createMemberControl must attach _controlHandle')
        assert.equal(modeMemberGroup._controlHandle.getValue(), 'classicNoisedeck.legacyEnumFx.paletteMode.beta')
        modeMemberGroup._controlHandle.setValue(0)
        assert.equal(modeMemberGroup._controlHandle.getValue(), 'classicNoisedeck.legacyEnumFx.paletteMode.alpha')

        assert.equal(controller._boundFormatValue(1, legacyEnumDef.globals.modeInt), 'beta')
        assert.equal(controller._boundFormatValue(0, legacyEnumDef.globals.modeInt), 'alpha')
        assert.deepEqual(renderer.enums, {}, '2.x renderer.enums must remain unmutated')
      } finally {
        controller._stopMediaUpdateLoop()
      }
    })
  })
}

test('UIController prefers active shaders 1 enumStore over shadowed 2.x enums and restores 2.x path', () => {
  withRafStub(() => {
    const { edition, legacyEnumDef } = buildLegacyEditionWithEnums()
    const v2ShadowDef = new Effect({
      name: 'ShadowEnumFx',
      namespace: 'synth',
      func: 'shadowEnumFx',
      starter: true,
      globals: {
        modeInt: { type: 'int', enum: 'classicNoisedeck.legacyEnumFx.paletteMode', default: 1, uniform: 'modeInt' },
        modeMember: {
          type: 'member',
          enum: 'classicNoisedeck.legacyEnumFx.paletteMode',
          default: 'classicNoisedeck.legacyEnumFx.paletteMode.delta',
          uniform: 'modeMember',
        },
      },
      passes: [{ name: 'main', program: 'shadowEnumFx', outputs: { fragColor: 'outputTex' } }],
    })
    registerEffect('synth/shadowEnumFx', v2ShadowDef)
    registerEffect('synth.shadowEnumFx', v2ShadowDef)
    registerEffect('shadowEnumFx', v2ShadowDef)
    registerOp('synth.shadowEnumFx', {
      args: [
        { name: 'modeInt', type: 'int', default: 1 },
        { name: 'modeMember', type: 'member', default: 'classicNoisedeck.legacyEnumFx.paletteMode.delta' },
      ],
      func: 'shadowEnumFx',
    })
    try {
      const dsl1x = [
        'search classicNoisedeck',
        'shaders 1',
        '',
        'legacyEnumFx(paletteMode: 1, modeInt: 1, modeMember: classicNoisedeck.legacyEnumFx.paletteMode.beta).write(o0)',
        '',
        'render(o0)',
      ].join('\n')
      const dsl2x = 'search synth\n\nshadowEnumFx(modeInt: 1).write(o0)\n\nrender(o0)'
      const renderer = {
        _legacyEditions: new Map([['1', edition]]),
        _loadedEffects: new Map(),
        currentDsl: dsl1x,
        enums: {
          classicNoisedeck: {
            legacyEnumFx: {
              paletteMode: {
                gamma: { type: 'Number', value: 0 },
                delta: { type: 'Number', value: 1 },
              },
            },
          },
          user: {
            customFx: {
              style: {
                sharp: { type: 'Number', value: 0 },
                soft: { type: 'Number', value: 1 },
              },
            },
          },
        },
        applyStepParameterValues: () => {},
      }
      const controlsContainer = new Element('div')
      const controller = new UIController(renderer, { controlsContainer })
      try {
        controller.programState.fromDsl(dsl1x)
        controller.createEffectControlsFromState()

        const modeIntSelect1x = controlsContainer
          .querySelector('.control-group[data-param-key="modeInt"]')
          .querySelector('select')
        const modeMemberSelect1x = controlsContainer
          .querySelector('.control-group[data-param-key="modeMember"]')
          .querySelector('select')
        assert.deepEqual(modeIntSelect1x.children.map((opt) => opt.textContent), ['alpha', 'beta'])
        assert.deepEqual(modeMemberSelect1x.children.map((opt) => opt.textContent), ['alpha', 'beta'])
        assert.equal(controller._boundFormatValue(1, legacyEnumDef.globals.modeInt), 'beta')

        // Portable user.* enums remain available alongside shaders 1 without mutating edition.enumStore.frozen
        const userSpec = { type: 'int', enum: 'user.customFx.style', default: 1 }
        const userGroup = new Element('div')
        controller._createEnumIntControl(userGroup, 'style', userSpec, 1, 'step_0')
        assert.deepEqual(userGroup.querySelector('select').children.map((opt) => opt.textContent), ['sharp', 'soft'])
        assert.equal(Object.hasOwn(edition.enumStore.frozen, 'user'), false)

        // Prototype-chain keys remain rejected on shaders 1
        const protoIntGroup = new Element('div')
        controller._createEnumIntControl(protoIntGroup, 'badInt', { type: 'int', enum: 'toString', default: 0 }, 0, 'step_0')
        assert.equal(protoIntGroup.querySelector('select'), null)
        assert.ok(protoIntGroup.querySelector('input'), 'prototype enum path must still fall back to slider')
        const protoMemberGroup = new Element('div')
        controller._createMemberControl(protoMemberGroup, 'badMember', { type: 'member', enum: 'constructor', default: 'constructor.name' }, 'constructor.name', 'step_0')
        assert.equal(protoMemberGroup.children.length, 0)

        // Switching to a 2.x program uses renderer.enums even if renderer.currentDsl has not caught up yet
        withStarterOps(new Set(['synth.shadowEnumFx', 'shadowEnumFx']), () => {
          controller.programState.fromDsl(dsl2x)
        })
        controller.createEffectControlsFromState()
        const modeIntSelect2x = controlsContainer
          .querySelector('.control-group[data-param-key="modeInt"]')
          .querySelector('select')
        const modeMemberSelect2x = controlsContainer
          .querySelector('.control-group[data-param-key="modeMember"]')
          .querySelector('select')
        assert.deepEqual(modeIntSelect2x.children.map((opt) => opt.textContent), ['gamma', 'delta'])
        assert.deepEqual(modeMemberSelect2x.children.map((opt) => opt.textContent), ['gamma', 'delta'])
        assert.equal(controller._boundFormatValue(1, legacyEnumDef.globals.modeInt), 'delta')
      } finally {
        controller._stopMediaUpdateLoop()
      }
    } finally {
      unregisterEffect('synth/shadowEnumFx')
      unregisterEffect('synth.shadowEnumFx')
      unregisterEffect('shadowEnumFx')
      delete ops['synth.shadowEnumFx']
    }
  })
})

test('UIController enum resolution falls back to renderer.currentDsl when ProgramState has no compiled AST', () => {
  withRafStub(() => {
    const { edition, legacyEnumDef } = buildLegacyEditionWithEnums()
    const dsl1x = [
      'search classicNoisedeck',
      'shaders 1',
      '',
      'legacyEnumFx(paletteMode: 1, modeInt: 1).write(o0)',
      '',
      'render(o0)',
    ].join('\n')
    const renderer = {
      _legacyEditions: new Map([['1', edition]]),
      _loadedEffects: new Map(),
      currentDsl: dsl1x,
      enums: {},
      applyStepParameterValues: () => {},
    }
    const controller = new UIController(renderer, { controlsContainer: new Element('div') })
    try {
      assert.equal(controller.programState.getCompiled(), null)
      const intGroup = new Element('div')
      controller._createEnumIntControl(intGroup, 'modeInt', legacyEnumDef.globals.modeInt, 1, 'step_0')
      assert.deepEqual(intGroup.querySelector('select').children.map((opt) => opt.textContent), ['alpha', 'beta'])

      const memberGroup = new Element('div')
      controller._createMemberControl(
        memberGroup,
        'modeMember',
        { type: 'member', default: 'classicNoisedeck.legacyEnumFx.paletteMode.beta' },
        'classicNoisedeck.legacyEnumFx.paletteMode.beta',
        'step_0',
      )
      assert.deepEqual(memberGroup.querySelector('select').children.map((opt) => opt.textContent), ['alpha', 'beta'])
      assert.equal(controller._boundFormatValue(1, legacyEnumDef.globals.modeInt), 'beta')

      // Missing edition.enumStore falls back cleanly to renderer.enums
      renderer._legacyEditions = new Map([['1', { enumStore: null }]])
      renderer.enums = {
        classicNoisedeck: {
          legacyEnumFx: {
            paletteMode: { fallbackChoice: { type: 'Number', value: 1 } },
          },
        },
      }
      assert.equal(controller._boundFormatValue(1, legacyEnumDef.globals.modeInt), 'fallbackChoice')
    } finally {
      controller._stopMediaUpdateLoop()
    }
  })
})

test('UIController treats vec3 parameters with osc, midi, audio, or let automation components as automatic', () => {
  withRafStub(() => {
    const vecDef = new Effect({
      name: 'VecAutoFx',
      namespace: 'synth',
      func: 'vecAutoFx',
      starter: true,
      globals: {
        dir: { type: 'vec3', default: [0, 1, 0], uniform: 'dir' },
      },
      passes: [{ name: 'main', program: 'vecAutoFx', outputs: { fragColor: 'outputTex' } }],
    })
    registerEffect('synth/vecAutoFx', vecDef)
    registerEffect('synth.vecAutoFx', vecDef)
    registerEffect('vecAutoFx', vecDef)
    registerOp('synth.vecAutoFx', {
      name: 'vecAutoFx',
      args: [{ name: 'dir', type: 'vec3', default: [0, 1, 0] }],
    })
    try {
      const starters = new Set(['synth.vecAutoFx', 'vecAutoFx'])
      const dslStatic1 = 'search synth\n\nvecAutoFx(dir: vec3(0, 0.5, 0)).write(o0)\n\nrender(o0)'
      const dslStatic2 = 'search synth\n\nvecAutoFx(dir: vec3(0, 0.8, 0)).write(o0)\n\nrender(o0)'
      const dslOsc = 'search synth\n\nvecAutoFx(dir: vec3(0, osc(), 0)).write(o0)\n\nrender(o0)'
      const dslOsc2 = 'search synth\n\nvecAutoFx(dir: vec3(0, osc(min: 0.2, max: 0.9), 0)).write(o0)\n\nrender(o0)'
      const dslMidi = 'search synth\n\nvecAutoFx(dir: vec3(0, midi(channel: 1), 0)).write(o0)\n\nrender(o0)'
      const dslAudio = 'search synth\n\nvecAutoFx(dir: vec3(0, audio(band: low), 0)).write(o0)\n\nrender(o0)'
      const dslLetOsc = 'search synth\nlet o = osc()\n\nvecAutoFx(dir: vec3(0, o, 0)).write(o0)\n\nrender(o0)'

      for (const [label, dslAuto] of [
        ['osc()', dslOsc],
        ['midi()', dslMidi],
        ['audio()', dslAudio],
        ['let osc()', dslLetOsc],
      ]) {
        const pickerCalls = []
        const syncedValues = []
        const factory = Object.assign(Object.create(defaultControlFactory), {
          createVector3dPicker: (opts) => {
            pickerCalls.push(opts.value)
            return {
              element: new Element('div'),
              getValue: () => opts.value,
              setValue: (v) => syncedValues.push(v),
            }
          },
        })
        const renderer = {
          currentDsl: dslAuto,
          enums: {},
          applyStepParameterValues: () => {},
        }
        const controlsContainer = new Element('div')
        const controller = new UIController(renderer, { controlsContainer, controlFactory: factory })
        try {
          withStarterOps(starters, () => controller.programState.fromDsl(dslAuto))
          controller.createEffectControlsFromState()

          const dirGroup = controlsContainer.querySelector('.control-group[data-param-key="dir"]')
          assert.ok(dirGroup, `${label}: dir control group must exist`)
          assert.equal(pickerCalls.length, 0, `${label}: bound vec3 must not create a vector picker`)
          assert.equal(dirGroup.querySelector('.control-value')?.textContent, ' automatic')

          // Switching bound vec3 -> static vec3 must trigger rebuild; bound -> bound must not
          assert.equal(withStarterOps(starters, () => controller._automationBindingsChanged(dslStatic1)), true)
          assert.equal(withStarterOps(starters, () => controller._automationBindingsChanged(dslOsc2)), false)
          assert.equal(withStarterOps(starters, () => controller.checkStructureAndApplyState(dslStatic1)), false)
        } finally {
          controller._stopMediaUpdateLoop()
        }
      }

      // Static vec3 keeps existing vector picker, detects static -> bound transitions, and skips bound vectors during sync
      const syncedValues = []
      const factory = Object.assign(Object.create(defaultControlFactory), {
        createVector3dPicker: (opts) => ({
          element: new Element('div'),
          getValue: () => opts.value,
          setValue: (v) => syncedValues.push(v),
        }),
      })
      const renderer = {
        currentDsl: dslStatic1,
        enums: {},
        applyStepParameterValues: () => {},
      }
      const controlsContainer = new Element('div')
      const controller = new UIController(renderer, { controlsContainer, controlFactory: factory })
      try {
        withStarterOps(starters, () => controller.programState.fromDsl(dslStatic1))
        controller.createEffectControlsFromState()

        const dirGroup = controlsContainer.querySelector('.control-group[data-param-key="dir"]')
        assert.ok(dirGroup._controlHandle, 'unbound vec3 must still create a vector picker handle')
        assert.equal(dirGroup.querySelector('.control-value'), null)

        assert.equal(withStarterOps(starters, () => controller._automationBindingsChanged(dslStatic2)), false)
        assert.equal(withStarterOps(starters, () => controller._automationBindingsChanged(dslOsc)), true)
        assert.equal(withStarterOps(starters, () => controller._automationBindingsChanged(dslMidi)), true)
        assert.equal(withStarterOps(starters, () => controller._automationBindingsChanged(dslAudio)), true)
        assert.equal(withStarterOps(starters, () => controller.checkStructureAndApplyState(dslStatic2)), true)
        assert.deepEqual(syncedValues.at(-1), [0, 0.8, 0])
        assert.equal(withStarterOps(starters, () => controller.checkStructureAndApplyState(dslOsc)), false)

        // _syncControlValuesFromState skips a bound vector and handles cyclic arrays safely
        const countBefore = syncedValues.length
        controller.programState._stepStates.get('step_0').values.dir = [0, { type: 'Oscillator' }, 0]
        controller._syncControlValuesFromState()
        assert.equal(syncedValues.length, countBefore, '_syncControlValuesFromState must skip bound vectors')

        const cyclic = [0]
        cyclic.push(cyclic)
        controller.programState._stepStates.get('step_0').values.dir = cyclic
        controller._syncControlValuesFromState()
        assert.equal(syncedValues.length, countBefore + 1, 'cyclic unbound array must not overflow stack')
      } finally {
        controller._stopMediaUpdateLoop()
      }
    } finally {
      unregisterEffect('synth/vecAutoFx')
      unregisterEffect('synth.vecAutoFx')
      unregisterEffect('vecAutoFx')
      delete ops['synth.vecAutoFx']
    }
  })

  test('setToastProvider, formatEnumName, and createEffectDefCallback guard non-object/non-string inputs', () => {
    assert.doesNotThrow(() => setToastProvider(null))
    assert.doesNotThrow(() => setToastProvider(undefined))
    assert.doesNotThrow(() => setToastProvider(42))

    assert.equal(formatEnumName(42), '"42"')
    assert.equal(formatEnumName(null), '""')
    assert.equal(formatEnumName('validName'), 'validName')
    assert.doesNotThrow(() => formatEnumName(Object.create(null)))
    assert.doesNotThrow(() => formatEnumName(Symbol('enumSym')))

    const cb = createEffectDefCallback((name) => ({ name }))
    assert.equal(cb(null), null)
    assert.equal(cb(undefined), null)
    assert.equal(cb(''), null)
    assert.equal(cb(123), null)
    assert.deepEqual(cb('filter.grade'), { name: 'filter.grade' })
  })

  test('UIController guards formatCompilationError, condition/equality helpers, loading queue progress, parameter/selector helpers, and headless rAF', () => {
    // Headless construction without requestAnimationFrame and with null options must not throw
    const prevRaf = globalThis.requestAnimationFrame
    const prevCancel = globalThis.cancelAnimationFrame
    delete globalThis.requestAnimationFrame
    delete globalThis.cancelAnimationFrame
    try {
      const headless = new UIController(null, null)
      assert.doesNotThrow(() => headless._stopMediaUpdateLoop())
    } finally {
      if (prevRaf !== undefined) globalThis.requestAnimationFrame = prevRaf
      if (prevCancel !== undefined) globalThis.cancelAnimationFrame = prevCancel
    }

    const progressEl = { style: { width: '' } }
    const ctrl = Object.create(UIController.prototype)
    ctrl._loadingDialogProgress = progressEl
    ctrl._loadingState = { queue: [], completed: 0, total: 0 }
    ctrl._boundFormatValue = (v) => String(v)
    ctrl._programState = new ProgramState()

    // formatCompilationError handles null, null diagnostics, cyclic objects, BigInt, and null-prototype inputs
    assert.equal(ctrl.formatCompilationError(null), 'Unknown compilation error')
    assert.equal(
      ctrl.formatCompilationError({
        code: 'ERR_COMPILATION_FAILED',
        diagnostics: [null, { severity: 'error', message: 'bad syntax', location: { line: 2, column: 4 } }],
      }),
      'bad syntax (line 2, col 4)'
    )
    const cyclic = {}
    cyclic.self = cyclic
    assert.equal(ctrl.formatCompilationError(cyclic), '[object Object]')
    assert.equal(ctrl.formatCompilationError({ big: 1n }), '[object Object]')
    assert.equal(ctrl.formatCompilationError(Object.create(null)), '{}')

    // _evaluateCondition rejects non-numeric thresholds; _valuesEqual compares string arrays and guards Symbols; _isControlEnabled guards Symbols
    assert.equal(ctrl._evaluateCondition({ param: 'a', gt: Symbol('s') }, { a: 5 }), false)
    assert.equal(ctrl._evaluateCondition({ param: 'a', gt: null }, { a: 5 }), false)
    assert.equal(ctrl._evaluateCondition({ param: 'a', gt: 3 }, { a: 5 }), true)
    assert.equal(ctrl._valuesEqual(['foo', 'bar'], ['foo', 'bar']), true)
    assert.equal(ctrl._valuesEqual(['foo'], ['bar']), false)
    assert.equal(ctrl._valuesEqual([Symbol('a')], [1]), false)
    assert.equal(ctrl._isControlEnabled([Symbol('a'), 0.5, 0.5]), false)
    assert.equal(ctrl._isControlEnabled([0.9, 0.5, 0.5]), true)

    // updateLoadingQueueItem does not overcount repeated terminal transitions
    ctrl.addToLoadingQueue('fx1', 'Effect 1')
    ctrl.updateLoadingQueueItem('fx1', 'done')
    ctrl.updateLoadingQueueItem('fx1', 'done')
    ctrl.updateLoadingQueueItem('fx1', 'error')
    assert.equal(ctrl._loadingState.completed, 1)
    assert.equal(progressEl.style.width, '100%')

    // initParameterValues and _buildKwargs guard null inputs, null specs, prototype properties, and __proto__
    assert.doesNotThrow(() => ctrl.initParameterValues(null))
    assert.doesNotThrow(() => ctrl.initParameterValues({ instance: { globals: { a: null, __proto__: { default: { x: 1 } } } } }))
    assert.equal(Object.getPrototypeOf(ctrl._parameterValues), Object.prototype)
    assert.deepEqual(ctrl._buildKwargs({ a: { type: 'float' } }, null), {})
    assert.deepEqual(ctrl._buildKwargs({ a: null, toString: { type: 'string' } }, {}), {})

    // Native populateEffectSelector and setSelectedEffect guard null/malformed inputs and Symbol descriptions
    const nativeSel = new Element('select')
    ctrl._effectSelect = nativeSel
    assert.doesNotThrow(() => ctrl.populateEffectSelector(null))
    assert.doesNotThrow(() => ctrl.populateEffectSelector([
      null,
      { namespace: 'synth', name: 'noise', description: Symbol('d') },
      { namespace: 'synth', name: 'wave', description: Object.create(null) },
    ]))
    assert.equal(nativeSel.children.length, 1)
    assert.doesNotThrow(() => ctrl.setSelectedEffect('synth/noise'))
  })
})
