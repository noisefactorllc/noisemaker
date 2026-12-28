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

test('effect lookup resolves let aliases at the call site and respects explicit namespaces', () => {
  const manifest = { 'synth/a': {}, 'synth/b': {}, 'other/b': {}, 'other/c': {}, 'synth/from': {} }
  const dsl = 'search synth\na()\nlet a = b\nfrom(other, a())\na()\nlet image = from(other, c())\nimage()'
  assert.deepEqual(extractEffectNamesFromDsl(dsl, manifest).map(f => f.effectId),
    ['synth/a', 'other/b', 'synth/b', 'other/c'])
})

test('quoted enum labels preserve escapes and line breaks', () => {
  for (const label of ['a"b', 'a\\b', 'line\nbreak', 'a\r\nb']) {
    assert.equal(formatEnumName(label), JSON.stringify(label))
  }
})

test('ProgramState keeps edited let arguments and routes through structural edits', () => {
  registerOp('synth.editDot', { name: 'editDot', args: [{ name: 'power', type: 'float', default: 0 }] })
  registerOp('filter.editBlur', { name: 'editBlur', args: [{ name: 'amount', type: 'float', default: 0 }] })
  try {
    withStarterOps(new Set(['synth.editDot', 'editDot']), () => {
      const renderer = { currentDsl: 'search synth, filter\nlet v = 0.2\neditDot(power: v).editBlur(amount: v).write(o0)' }
      const ps = new ProgramState({ renderer })
      ps.fromDsl(renderer.currentDsl)
      ps.setValue('step_0', 'power', 0.7)
      ps.setWriteTarget(0, 'o2')
      ps.setRenderTarget('o2')
      const check = dsl => {
        assert.match(dsl, /power: 0\.7/)
        assert.match(dsl, /amount: v/)
        assert.match(dsl, /\.write\(o2\)/)
        assert.match(dsl, /render\(o2\)/)
      }
      check(ps.toDsl())
      const inserted = ps.insertStep(0, 'filter/editBlur')
      assert.equal(inserted.newStepIndex, 1)
      check(inserted.newDsl)
      renderer.currentDsl = inserted.newDsl
      ps.setValue('step_0', 'power', 0.8)
      ps.setWriteTarget(0, 'o3')
      ps.setRenderTarget('o3')
      const deleted = ps.deleteStep(1)
      assert.equal(deleted.success, true)
      assert.match(deleted.newDsl, /power: 0\.8/)
      assert.match(deleted.newDsl, /amount: v/)
      assert.match(deleted.newDsl, /\.write\(o3\)\s+render\(o3\)/)
      renderer.currentDsl = 'search synth, filter\nif (true) {editDot().write(o0)} elif (false) {editDot().write(o1)} else {editDot().write(o2)}'
      ps.fromDsl(renderer.currentDsl)
      ps.setValue('step_4', 'power', 0.4)
      const inBranch = ps.insertStep(2, 'filter/editBlur')
      assert.equal(inBranch.newStepIndex, 3)
      assert.match(inBranch.newDsl, /elif .*\.editBlur\(\)\s*\.write\(o1\).*else .*editDot\(power: 0\.4\)/s)
    })
  } finally {
    delete ops['synth.editDot']
    delete ops['filter.editBlur']
  }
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

test('UIController guards media/camera/mesh/text lifecycle, headless _preserveMediaState, prototype occurrence counts, and hex/array colors', async () => {
  const ctrl = Object.create(UIController.prototype)
  ctrl._mediaInputs = new Map()
  ctrl._meshInputs = new Map()
  ctrl._textInputs = new Map()
  ctrl._programState = new ProgramState()
  ctrl._boundTextureId = () => 'textTex_0'
  ctrl._updateMediaTexture = () => {}
  ctrl._applyStepParams = () => {}
  ctrl._renderer = {
    _pipeline: {},
    _width: NaN,
    updateTextureFromSource: () => null,
    loadOBJFromString: async () => null,
    loadOBJFromURL: async () => null,
  }

  // _preserveMediaState works without global HTMLVideoElement and with prototype-named effects
  const prevVideoCtor = globalThis.HTMLVideoElement
  delete globalThis.HTMLVideoElement
  try {
    const fakeVideoEl = { src: 'blob:vid-1' }
    ctrl._parsedDslStructure = [
      { stepIndex: 0, effectKey: 'toString', name: 'toString' },
      { stepIndex: 1, effectKey: 'toString', name: 'toString' },
    ]
    ctrl._mediaInputs.set(0, { source: fakeVideoEl, videoEl: fakeVideoEl, imageEl: {}, objectUrl: 'blob:vid-1', stream: null })
    ctrl._mediaInputs.set(1, { source: {}, videoEl: {}, imageEl: { src: 'blob:img-1' }, objectUrl: 'blob:img-1', stream: null })

    const preserved = ctrl._preserveMediaState()
    assert.equal(Object.getPrototypeOf(preserved), null)
    assert.equal(preserved['toString#0'].isVideo, true)
    assert.equal(preserved['toString#0'].objectUrl, 'blob:vid-1')
    assert.equal(preserved['toString#1'].isVideo, false)
    assert.equal(preserved['toString#1'].objectUrl, 'blob:img-1')
  } finally {
    if (prevVideoCtor !== undefined) globalThis.HTMLVideoElement = prevVideoCtor
  }

  // _handleMediaFileChange ignores non-media files before createObjectURL and revokes replaced/stopped blob URLs
  const createdUrls = []
  const revokedUrls = []
  const origCreate = URL.createObjectURL
  const origRevoke = URL.revokeObjectURL
  URL.createObjectURL = (f) => {
    const u = `blob:mock-${createdUrls.length + 1}-${f.name || 'file'}`
    createdUrls.push(u)
    return u
  }
  URL.revokeObjectURL = (u) => { revokedUrls.push(u) }
  try {
    const mediaEntry = {
      videoEl: { src: '', load() {}, play() {} },
      imageEl: { src: '' },
      statusEl: { textContent: '' },
      objectUrl: null,
      stream: null,
    }
    ctrl._mediaInputs.clear()
    ctrl._mediaInputs.set(2, mediaEntry)

    assert.doesNotThrow(() => ctrl._handleMediaFileChange(null, 2))
    assert.doesNotThrow(() => ctrl._handleMediaFileChange({ target: { files: [{ type: null }] } }, 2))
    assert.doesNotThrow(() => ctrl._handleMediaFileChange({ target: { files: [{ type: 'text/plain' }] } }, 2))
    assert.equal(createdUrls.length, 0)

    ctrl._handleMediaFileChange({ target: { files: [{ name: 'a.png', type: 'image/png' }] } }, 2)
    assert.equal(mediaEntry.objectUrl, 'blob:mock-1-a.png')
    ctrl._handleMediaFileChange({ target: { files: [{ name: 'b.png', type: 'image/png' }] } }, 2)
    assert.equal(mediaEntry.objectUrl, 'blob:mock-2-b.png')
    assert.deepEqual(revokedUrls, ['blob:mock-1-a.png'])

    ctrl.stopAllMedia(false, new Set(['blob:mock-2-b.png']))
    assert.deepEqual(revokedUrls, ['blob:mock-1-a.png'])

    ctrl._mediaInputs.set(2, { ...mediaEntry, objectUrl: 'blob:mock-2-b.png' })
    ctrl.stopAllMedia()
    assert.deepEqual(revokedUrls, ['blob:mock-1-a.png', 'blob:mock-2-b.png'])
  } finally {
    URL.createObjectURL = origCreate
    URL.revokeObjectURL = origRevoke
  }

  // _startCamera stops existing tracks before starting and cleans up newly acquired tracks when videoEl.play() rejects
  let prevTracksStopped = 0
  let newTracksStopped = 0
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() { newTracksStopped++ } }] }),
      },
    },
  })
  try {
    const camEntry = {
      stream: { getTracks: () => [{ stop() { prevTracksStopped++ } }] },
      videoEl: { srcObject: null, play: async () => { throw new Error('play blocked') } },
      statusEl: { textContent: '' },
    }
    ctrl._mediaInputs.set(3, camEntry)
    await ctrl._startCamera(3, 'cam-1')
    assert.equal(prevTracksStopped, 1)
    assert.equal(newTracksStopped, 1)
    assert.equal(camEntry.stream, null)
    assert.equal(camEntry.videoEl.srcObject, null)
    assert.match(camEntry.statusEl.textContent, /play blocked/)
  } finally {
    if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc)
    else delete globalThis.navigator
  }

  // _handleMeshFileChange and _loadBuiltinMesh guard null results, missing statusEl, and non-Error rejections
  ctrl._meshInputs.set(0, { meshId: 'm0', statusEl: { textContent: '' } })
  await ctrl._loadBuiltinMesh(0, 'cube', 'cube.obj')
  assert.equal(ctrl._meshInputs.get(0).statusEl.textContent, 'error: unknown')
  ctrl._meshInputs.set(1, { meshId: 'm1', statusEl: null })
  ctrl._renderer.loadOBJFromString = async () => { throw Object.create(null) }
  await assert.doesNotReject(() => ctrl._handleMeshFileChange({ target: { files: [{ name: 'a.obj', text: async () => 'v 0 0 0' }] } }, 1))

  // _hexToRgb and _createColorControl expand 3-digit hex and sanitize short/non-finite/Symbol arrays
  assert.deepEqual(ctrl._hexToRgb('#f0a'), [1, 0, 0xaa / 255])
  assert.deepEqual(ctrl._hexToRgb([1]), [1, 1, 1])
  assert.deepEqual(ctrl._hexToRgb([NaN, 0.5, Symbol('b')]), [1, 0.5, 1])

  let picked = null
  ctrl._controlFactory = {
    createColorPicker: (opts) => {
      picked = opts.value
      return { element: new Element('input'), getValue: () => opts.value, setValue() {} }
    },
  }
  ctrl._createColorControl(new Element('div'), 'tint', '#f0a', 'step_0', { type: 'vec3' })
  assert.deepEqual(picked, [1, 0, 0xaa / 255])
  ctrl._createColorControl(new Element('div'), 'tint', '#zzz', 'step_0', { type: 'vec3' })
  assert.deepEqual(picked, [0, 0, 0])
  ctrl._createColorControl(new Element('div'), 'tint', [NaN, 0.25, Symbol('x')], 'step_0', { type: 'vec4' })
  assert.deepEqual(picked, [0, 0.25, 0, 1])

  // _renderTextToCanvas, _updateTextTexture, and stopAllText guard null results, null-proto text, and canvas/timer cleanup
  let removedCanvas = false
  let renderedText = null
  const timer = setTimeout(() => { throw new Error('stale text render timer fired') }, 50)
  ctrl._textInputs.set(0, {
    canvas: {
      width: 0,
      height: 0,
      remove() { removedCanvas = true },
      getContext: () => ({
        clearRect() {},
        save() {},
        translate() {},
        rotate() {},
        fillText(line) { renderedText = line },
        restore() {},
      }),
    },
    textureId: 'textTex_0',
    textContent: Object.create(null),
    size: 0.1,
    color: [NaN, 0.5, 1],
    rotation: 0,
    font: 'sans-serif',
    justify: 'center',
    posX: 0.5,
    posY: 0.5,
    renderTimer: timer,
  })
  assert.doesNotThrow(() => ctrl._renderTextToCanvas(0))
  assert.equal(renderedText, '[object Object]')
  assert.doesNotThrow(() => ctrl._updateTextTexture(0))
  ctrl.stopAllText()
  assert.equal(removedCanvas, true)
  assert.equal(ctrl._textInputs.size, 0)
})

test('UIController guards volume/geometry null setValue, hex color arrays, BigInt choices, slider/enum-int NaN/Symbol, vectors, and shader override races', async () => {
  const ctrl = Object.create(UIController.prototype)
  ctrl._shaderOverrides = {}
  ctrl._programState = new ProgramState()
  ctrl._onControlChange = () => {}
  ctrl._updateDslFromEffectParams = () => {}
  ctrl._recompilePipeline = async () => {}
  ctrl._syncTextInputsFromParams = () => {}
  ctrl._resolveActiveEnums = () => ({})
  ctrl.getDsl = () => 'noise().write(o0)\nrender(o0)'
  const statuses = []
  ctrl.showStatus = (msg, kind) => statuses.push({ msg, kind })

  const pendingCompiles = []
  ctrl._renderer = {
    backend: 'glsl',
    compile: () => new Promise((resolve, reject) => pendingCompiles.push({ resolve, reject })),
  }

  let lastSelectVal = null
  let lastSliderOpts = null
  let lastDisplayVal = null
  let lastVec2 = null
  let lastVec3 = null
  const sliderListeners = new Map()
  const setCalls = []
  ctrl._programState.setValue = (ek, k, v) => setCalls.push({ ek, k, v })
  ctrl._controlFactory = {
    createSelect: (opts) => ({
      element: new Element('select'),
      getValue: () => opts.value,
      setValue: (v) => { lastSelectVal = v },
    }),
    createSlider: (opts) => {
      lastSliderOpts = opts
      const el = new Element('input')
      el.addEventListener = (type, fn) => sliderListeners.set(type, fn)
      return {
        element: el,
        getValue: () => opts.value,
        setValue: () => {},
      }
    },
    createValueDisplay: (opts) => {
      lastDisplayVal = opts.value
      return { element: new Element('span'), setValue: (v) => { lastDisplayVal = v } }
    },
    createVector2dPicker: (opts) => {
      lastVec2 = opts.value
      return { element: new Element('div'), getValue: () => opts.value, setValue() {} }
    },
    createVector3dPicker: (opts) => {
      lastVec3 = opts.value
      return { element: new Element('div'), getValue: () => opts.value, setValue() {} }
    },
  }

  // _createVolumeControl & _createGeometryControl handle setValue(null)
  const volC = new Element('div')
  ctrl._createVolumeControl(volC, 'vol', { default: 'vol0' }, 'vol0', 'step_0')
  assert.doesNotThrow(() => volC._controlHandle.setValue(null))
  assert.equal(lastSelectVal, 'none')

  const geoC = new Element('div')
  ctrl._createGeometryControl(geoC, 'geo', { default: 'geo0' }, 'geo0', 'step_0')
  assert.doesNotThrow(() => geoC._controlHandle.setValue(null))
  assert.equal(lastSelectVal, 'none')

  // _createHexColorControl sanitizes NaN arrays and converts RGB arrays in setValue
  const prevDoc = globalThis.document
  globalThis.document = { createElement: () => new Element('input') }
  try {
    const hexC = new Element('div')
    ctrl._createHexColorControl(hexC, 'col', { default: '#ffffff' }, [NaN, 0.5, 1], 'step_0')
    assert.equal(hexC._controlHandle.getValue(), '#0080ff')
    hexC._controlHandle.setValue([0.5, 0.25, 1])
    assert.equal(hexC._controlHandle.getValue(), '#8040ff')
    hexC._controlHandle.setValue('#f0a')
    assert.equal(hexC._controlHandle.getValue(), '#ff00aa')
  } finally {
    if (prevDoc !== undefined) globalThis.document = prevDoc
    else delete globalThis.document
  }

  // _createChoicesControl handles BigInt choice values
  const chC = new Element('div')
  assert.doesNotThrow(() => ctrl._createChoicesControl(chC, 'mode', { choices: { big: 1n } }, 1n, 'step_0'))

  // _createSliderControl handles Symbol setValue and preserves non-NaN state; _createEnumIntControl preserves max: 0
  const slC = new Element('div')
  ctrl._createSliderControl(slC, 'amt', { type: 'float', min: 0, max: 1 }, 0.5, 'step_0')
  assert.doesNotThrow(() => slC._controlHandle.setValue(Symbol('s')))
  assert.equal(lastDisplayVal, '')

  const enumC = new Element('div')
  ctrl._createEnumIntControl(enumC, 'idx', { enum: 'missing.path', min: -5, max: 0 }, -1, 'step_0')
  assert.equal(lastSliderOpts.min, -5)
  assert.equal(lastSliderOpts.max, 0)

  // _createVector2dControl & _createVector3dControl sanitize short/non-finite arrays
  ctrl._createVector2dControl(new Element('div'), 'pos', [NaN], 'step_0', {})
  assert.deepEqual(lastVec2, [0, 0])
  ctrl._createVector3dControl(new Element('div'), 'dir', [1, Symbol('y')], 'step_0', {})
  assert.deepEqual(lastVec3, [1, 0, 0])

  // _applyShaderOverride guards missing effectDef.shaders & overlapping _recompileWithShaderOverrides ignores stale failure
  assert.doesNotThrow(() => ctrl._applyShaderOverride(0, 'main', 'glsl', 'void main(){}', {}))
  assert.equal(Object.getPrototypeOf(ctrl._shaderOverrides[0]), null)
  const firstRecompile = ctrl._recompileWithShaderOverrides()
  const secondRecompile = ctrl._recompileWithShaderOverrides()
  assert.equal(pendingCompiles.length, 3)

  pendingCompiles[2].resolve()
  await secondRecompile
  assert.equal(statuses.at(-1).kind, 'success')

  // Rejecting the older compile must not overwrite the newer success status
  pendingCompiles[1].reject(new Error('stale compile error'))
  await firstRecompile
  assert.equal(statuses.at(-1).kind, 'success')
  assert.equal(setCalls.length, 0)
})

test('UIController _updateAllMediaTextures and _updateMediaTexture work without global HTMLVideoElement and on null texture results', () => {
  const prevVideoCtor = globalThis.HTMLVideoElement
  delete globalThis.HTMLVideoElement
  try {
    const ctrl = Object.create(UIController.prototype)
    const videoEl = { paused: false, videoWidth: 128 }
    let uploadCalls = 0
    let applyCalls = 0
    ctrl._mediaInputs = new Map([[0, { source: videoEl, videoEl, textureId: 'imageTex_step_0' }]])
    ctrl._renderer = {
      _pipeline: {},
      updateTextureFromSource: () => {
        uploadCalls++
        return null
      },
    }
    ctrl._boundTextureId = () => 'imageTex_step_0'
    ctrl._applyStepParams = () => { applyCalls++ }

    assert.doesNotThrow(() => ctrl._updateAllMediaTextures())
    assert.equal(uploadCalls, 1)
    assert.equal(applyCalls, 1)

    ctrl._renderer = null
    assert.doesNotThrow(() => ctrl._updateMediaTexture(0))
  } finally {
    if (prevVideoCtor !== undefined) globalThis.HTMLVideoElement = prevVideoCtor
  }
})

test('UIController guards loading dialog open state and null targets/args/shaders/deleteStep results in step effect builders', async () => {
  const prevDoc = globalThis.document
  globalThis.document = { createElement: (tag) => new Element(tag) }
  try {
    const ctrl = Object.create(UIController.prototype)
    const selectValues = []
    ctrl._controlFactory = {
      createSelect: (opts) => {
        selectValues.push(opts.value)
        return { element: new Element('select'), getValue: () => opts.value }
      },
    }
    const statuses = []
    ctrl.showStatus = (msg, kind) => statuses.push({ msg, kind })
    ctrl._programState = { deleteStep: () => null }
    ctrl._renderer = null

    // showLoadingDialog / hideLoadingDialog must not throw when dialog is already open or closed
    let showModalCalls = 0
    let closeCalls = 0
    ctrl._loadingDialog = {
      open: true,
      showModal() {
        showModalCalls++
        if (this.open) throw new Error('InvalidStateError: already open')
        this.open = true
      },
      close() {
        closeCalls++
        this.open = false
      },
    }
    assert.doesNotThrow(() => ctrl.showLoadingDialog('loading'))
    assert.equal(showModalCalls, 0)
    assert.doesNotThrow(() => ctrl.hideLoadingDialog())
    assert.equal(closeCalls, 1)
    assert.doesNotThrow(() => ctrl.hideLoadingDialog())
    assert.equal(closeCalls, 1)

    // Write/render/read/read3d/write3d/shader-editor handle null/missing inputs without throwing
    assert.doesNotThrow(() => ctrl._createWriteEffect(0, 0, null))
    assert.doesNotThrow(() => ctrl._createRenderEffect(null))
    assert.doesNotThrow(() => ctrl._createReadEffect(0, null))
    assert.doesNotThrow(() => ctrl._createRead3dEffect(0, null))
    assert.doesNotThrow(() => ctrl._createWrite3dEffect(0, 0, null))
    assert.doesNotThrow(() => ctrl._createShaderEditorSection({ stepIndex: 0 }, {}, new Element('button')))
    assert.deepEqual(selectValues, ['none', 'o0', 'none', 'vol0', 'geo0', 'vol0', 'geo0'])

    // _deleteStepAtIndex handles null deleteStep result cleanly
    await assert.doesNotReject(() => ctrl._deleteStepAtIndex(0))
    assert.equal(statuses.at(-1).kind, 'error')
  } finally {
    if (prevDoc !== undefined) globalThis.document = prevDoc
    else delete globalThis.document
  }
})

test('UIController stops leaked camera tracks on stop/restart races, drops stale mesh/media callbacks, and guards _populateCameraList null errors', async () => {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const prevCreateUrl = URL.createObjectURL
  const prevRevokeUrl = URL.revokeObjectURL
  try {
    const ctrl = Object.create(UIController.prototype)
    ctrl._mediaInputs = new Map()
    ctrl._meshInputs = new Map()
    ctrl._renderer = {
      applyStepParameterValues() {},
      updateTextureFromSource() { return null },
    }
    ctrl._programState = { getAllStepValues() { return {} } }

    // 1. _startCamera race with stopAllMedia stops newly acquired stream tracks instead of leaking
    const media = {
      videoEl: { srcObject: null, play: async () => {}, videoWidth: 640, videoHeight: 480 },
      statusEl: { textContent: '' },
      stream: null,
      cameraGroup: {},
    }
    ctrl._mediaInputs.set(0, media)
    let tracksStopped = 0
    let resolveGum
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getUserMedia: () => new Promise((r) => { resolveGum = r }) } },
    })
    const startPromise = ctrl._startCamera(0, 'cam1')
    ctrl.stopAllMedia()
    resolveGum({ getTracks: () => [{ stop() { tracksStopped++ } }] })
    await startPromise
    assert.equal(tracksStopped, 1)
    assert.equal(media.stream, null)

    // 2. _startCamera race with _stopCamera during videoEl.play() also stops tracks cleanly
    let resolvePlay
    const media2 = {
      videoEl: { srcObject: null, play: () => new Promise((r) => { resolvePlay = r }), videoWidth: 320, videoHeight: 240 },
      statusEl: { textContent: '' },
      stream: null,
      cameraGroup: {},
    }
    ctrl._mediaInputs.set(1, media2)
    let tracksStopped2 = 0
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { tracksStopped2++ } }] }) } },
    })
    const startPromise2 = ctrl._startCamera(1, 'cam2')
    await Promise.resolve()
    ctrl._stopCamera(1)
    resolvePlay()
    await startPromise2
    assert.equal(tracksStopped2 >= 1, true)
    assert.equal(media2.stream, null)
    assert.equal(media2.videoEl.srcObject, null)

    // 3. _populateCameraList handles null rejection and null selectHandle cleanly
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getUserMedia: () => Promise.reject(null) } },
    })
    await assert.doesNotReject(() => ctrl._populateCameraList(1, null))
    assert.ok(media2.statusEl.textContent.startsWith('camera error:'))

    // 4. Stale _loadBuiltinMesh resolution does not overwrite newer selection
    const meshState = { meshId: 'mesh0', loaded: false, vertexCount: 0, statusEl: { textContent: '' } }
    ctrl._meshInputs.set(0, meshState)
    const meshResolvers = []
    ctrl._renderer.loadOBJFromURL = () => new Promise((r) => meshResolvers.push(r))
    const loadOld = ctrl._loadBuiltinMesh(0, 'cube', 'cube.obj')
    const loadNew = ctrl._loadBuiltinMesh(0, 'sphere', 'sphere.obj')
    meshResolvers[1]({ success: true, vertexCount: 200 })
    await loadNew
    meshResolvers[0]({ success: true, vertexCount: 24 })
    await loadOld
    assert.equal(meshState.vertexCount, 200)
    assert.equal(meshState.statusEl.textContent, 'sphere: 200 vertices')

    // 5. _handleMediaFileChange ignores stale image onload and catches rejected video.play()
    let urlIdx = 0
    URL.createObjectURL = () => `blob:test-${++urlIdx}`
    URL.revokeObjectURL = () => {}
    const fileMedia = {
      imageEl: { src: '', naturalWidth: 100, naturalHeight: 100, onload: null },
      videoEl: { src: '', load() {}, play: () => Promise.reject(new Error('autoplay blocked')), videoWidth: 160, videoHeight: 90, onloadedmetadata: null },
      statusEl: { textContent: '' },
      objectUrl: null,
      source: null,
    }
    ctrl._mediaInputs.set(2, fileMedia)
    ctrl._handleMediaFileChange({ target: { files: [{ type: 'image/png' }] } }, 2)
    const staleOnload = fileMedia.imageEl.onload
    ctrl._handleMediaFileChange({ target: { files: [{ type: 'video/mp4' }] } }, 2)
    staleOnload()
    assert.notEqual(fileMedia.source, fileMedia.imageEl)
    assert.doesNotThrow(() => fileMedia.videoEl.onloadedmetadata())
    await Promise.resolve()
    assert.equal(fileMedia.statusEl.textContent, 'video: 160x90')
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav)
    URL.createObjectURL = prevCreateUrl
    URL.revokeObjectURL = prevRevokeUrl
  }
})

test('EffectSelect guards fractional selectedIndex, headless CSS/window, and non-string input, and _createMeshInputSection checks own builtinMeshes keys', () => {
  const prevDoc = globalThis.document
  const prevWindow = globalThis.window
  const prevCSS = globalThis.CSS
  const docListeners = new Map()
  const doc = {
    head: new Element('head'),
    createElement: (tag) => new Element(tag),
    getElementById: () => null,
    addEventListener: (t, fn) => docListeners.set(t, fn),
    removeEventListener: (t) => docListeners.delete(t),
  }
  globalThis.document = doc
  delete globalThis.window
  delete globalThis.CSS
  try {
    const sel = new EffectSelect()
    sel.ownerDocument = doc
    const trigger = new Element('button')
    trigger.className = 'es-trigger'
    trigger.getBoundingClientRect = () => ({ top: 10, bottom: 30, height: 20 })
    const triggerText = new Element('span')
    triggerText.className = 'es-trigger-text'
    trigger.appendChild(triggerText)
    const dropdown = new Element('div')
    dropdown.className = 'es-dropdown'
    dropdown.scrollTop = 0
    dropdown.getBoundingClientRect = () => ({ top: 30, bottom: 230, height: 200 })
    sel._render = () => {
      sel.children = [trigger, dropdown]
    }
    sel.connectedCallback()
    sel.setEffects([
      { namespace: 'synth', name: 'noise', description: 'Noise' },
      { namespace: 'filter', name: 'bloom', description: 'Bloom' },
    ])
    for (const opt of dropdown.querySelectorAll('.es-option')) {
      opt.getBoundingClientRect = () => ({ top: 40, bottom: 60, height: 20 })
    }

    // Fractional selectedIndex must not throw TypeError reading undefined.value
    assert.doesNotThrow(() => { sel.selectedIndex = 0.5 })
    assert.equal(sel.value, '')
    sel.selectedIndex = 0
    assert.equal(sel.value, 'filter/bloom')

    // Headless _openDropdown and _updateFocusedOption work without global window or CSS.escape
    assert.doesNotThrow(() => sel._openDropdown())
    assert.equal(sel._isOpen, true)
    assert.doesNotThrow(() => sel._updateFocusedOption())
    assert.ok(dropdown.querySelectorAll('.es-option').some((opt) => opt.classList.contains('focused')))

    // Non-string type-ahead and missing e.key / text-node click target do not throw
    assert.doesNotThrow(() => sel._handleTypeAhead(null))
    assert.doesNotThrow(() => sel._handleTypeAhead(''))
    assert.doesNotThrow(() => dropdown.dispatchEvent(new Event('click')))
    const badKeyEvent = new Event('keydown')
    assert.doesNotThrow(() => trigger.dispatchEvent(badKeyEvent))
    assert.doesNotThrow(() => dropdown.dispatchEvent(badKeyEvent))
    sel.disconnectedCallback()

    // UIController._createMeshInputSection must only load own builtinMeshes keys
    const ctrl = Object.create(UIController.prototype)
    ctrl._meshInputs = new Map()
    const loadedMeshes = []
    ctrl._loadBuiltinMesh = (stepIdx, name, url) => loadedMeshes.push({ stepIdx, name, url })
    const section = ctrl._createMeshInputSection(0, 'mesh0', { cube: 'cube.obj' })
    loadedMeshes.length = 0
    const shapeSelect = section.querySelector('.mesh-shape-select')
    shapeSelect.value = 'toString'
    shapeSelect.dispatchEvent(new Event('change'))
    assert.equal(loadedMeshes.length, 0)
    shapeSelect.value = 'cube'
    shapeSelect.dispatchEvent(new Event('change'))
    assert.deepEqual(loadedMeshes, [{ stepIdx: 0, name: 'cube', url: 'cube.obj' }])
  } finally {
    if (prevDoc !== undefined) globalThis.document = prevDoc
    else delete globalThis.document
    if (prevWindow !== undefined) globalThis.window = prevWindow
    else delete globalThis.window
    if (prevCSS !== undefined) globalThis.CSS = prevCSS
    else delete globalThis.CSS
  }
})

test('UIController guards _createButtonControl headless/null pipeline, empty string/enum defaults, and own args/values lookups', async () => {
  const prevDoc = globalThis.document
  const prevRaf = globalThis.requestAnimationFrame
  globalThis.document = { createElement: (tag) => new Element(tag) }
  delete globalThis.requestAnimationFrame
  try {
    const ctrl = Object.create(UIController.prototype)
    ctrl._dependentControls = []
    const setValueCalls = []
    ctrl._programState = {
      getValue: () => undefined,
      setValue: (k, p, v) => setValueCalls.push({ k, p, v }),
      getStepValues: () => ({ scale: 2 }),
    }
    const selectInitValues = []
    ctrl._controlFactory = {
      createButton: () => ({ element: new Element('button'), getValue: () => false, setValue() {} }),
      createSelect: (opts) => {
        selectInitValues.push(opts.value)
        return { element: new Element('select'), getValue: () => opts.value, setValue() {} }
      },
    }

    // 1. _createButtonControl handles null _renderer and missing requestAnimationFrame cleanly
    const btnGroup = new Element('div')
    ctrl._renderer = null
    ctrl._createButtonControl(btnGroup, 'reset', { uniform: 'uReset' })
    assert.doesNotThrow(() => btnGroup.children[0].dispatchEvent(new Event('click')))

    const pass = { uniforms: { uReset: false } }
    const other = { uniforms: {} }
    ctrl._renderer = { pipeline: { globalUniforms: {}, graph: { passes: [pass, other] } } }
    assert.doesNotThrow(() => btnGroup.children[0].dispatchEvent(new Event('click')))
    assert.equal(ctrl._renderer.pipeline.globalUniforms.uReset, true)
    assert.equal(pass.uniforms.uReset, true)
    assert.deepEqual(other.uniforms, {})
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(ctrl._renderer.pipeline.globalUniforms.uReset, false)
    assert.equal(pass.uniforms.uReset, false)
    assert.deepEqual(other.uniforms, {})

    // 2. An explicitly empty string overrides the default.
    const strGroup = new Element('div')
    ctrl._createStringControl(strGroup, 'label', { default: 'fallback' }, '', 'step_0')
    assert.equal(strGroup.children[0].value, '')
    strGroup._controlHandle.setValue('')
    assert.equal(strGroup.children[0].value, '')

    // 3. _createEnumControl preserves empty/zero values and handles non-array spec.options
    const enumGroup = new Element('div')
    ctrl._createEnumControl(enumGroup, 'mode', { options: ['', 'a'], default: 'a' }, '', 'step_0')
    assert.equal(selectInitValues.at(-1), '')
    assert.doesNotThrow(() => ctrl._createEnumControl(new Element('div'), 'mode', { options: 'not-an-array' }, undefined, 'step_0'))

    // 4. _createControlGroup guards null effectInfo.args and checks own properties (no Object.prototype.toString leak)
    setValueCalls.length = 0
    assert.doesNotThrow(() => ctrl._createControlGroup('x', { type: 'string', default: 'hi' }, { args: null }, 'step_0'))
    assert.equal(setValueCalls.at(-1).v, 'hi')
    ctrl._createControlGroup('toString', { type: 'string', default: 'ok' }, { args: {} }, 'step_0')
    assert.equal(setValueCalls.at(-1).v, 'ok')

    // 5. _syncControlValuesFromState ignores prototype keys when syncing handles
    const protoSynced = []
    const scaleSynced = []
    const effectDiv = new Element('div')
    effectDiv.className = 'shader-effect'
    effectDiv.dataset.stepIndex = '0'
    const protoCg = new Element('div')
    protoCg.className = 'control-group'
    protoCg.dataset.paramKey = 'toString'
    protoCg._controlHandle = { setValue: (v) => protoSynced.push(v) }
    const scaleCg = new Element('div')
    scaleCg.className = 'control-group'
    scaleCg.dataset.paramKey = 'scale'
    scaleCg._controlHandle = { setValue: (v) => scaleSynced.push(v) }
    effectDiv.appendChild(protoCg)
    effectDiv.appendChild(scaleCg)
    ctrl._controlsContainer = new Element('div')
    ctrl._controlsContainer.appendChild(effectDiv)
    ctrl._parsedDslStructure = [{ stepIndex: 0 }]
    ctrl._updateDependentControls = () => {}
    ctrl._syncControlValuesFromState()
    assert.deepEqual(protoSynced, [])
    assert.deepEqual(scaleSynced, [2])
  } finally {
    if (prevDoc !== undefined) globalThis.document = prevDoc
    else delete globalThis.document
    if (prevRaf !== undefined) globalThis.requestAnimationFrame = prevRaf
    else delete globalThis.requestAnimationFrame
  }
})

test('UIController resets multi-program shader overrides via programHandle, prunes dependent controls on reset, and guards starter DSL, error getters, getDsl, and enum controls', async () => {
  const prevDoc = globalThis.document
  const doc = new EventTarget()
  doc.head = new Element('head')
  doc.createElement = (tag) => {
    const el = new Element(tag)
    if (tag === 'select') el.options = []
    if (tag === 'select') {
      const origAppend = el.appendChild.bind(el)
      el.appendChild = (child) => {
        el.options.push(child)
        return origAppend(child)
      }
    }
    return el
  }
  globalThis.document = doc
  try {
    // 1. Multi-program shader editor reset resolves active program via programHandle (both default ControlFactory and custom factory)
    for (const customFactory of [false, true]) {
      const compiledCalls = []
      const factory = customFactory
        ? {
            createSelect: (opts) => {
              let current = opts.value
              const el = new Element('select-dropdown')
              return {
                element: el,
                getValue: () => current,
                setValue: (v) => { current = v },
              }
            },
          }
        : defaultControlFactory
      const ctrl = new UIController(
        { backend: 'glsl', enums: {}, compile: async (dsl, opts) => compiledCalls.push({ dsl, opts }) },
        { dslEditor: { value: 'noise().write(o0)\nrender(o0)' }, controlFactory: factory }
      )
      const effectDef = {
        shaders: {
          passA: { glsl: '// passA orig' },
          passB: { glsl: '// passB orig' },
        },
      }
      const section = ctrl._createShaderEditorSection({ stepIndex: 0 }, effectDef, null)
      const textarea = section.querySelector('textarea')
      const buttons = section.querySelectorAll('button')
      const [applyBtn, resetBtn] = buttons

      textarea.value = '// edited passA'
      applyBtn.dispatchEvent(new Event('click'))
      assert.equal(ctrl.shaderOverrides[0]?.passA?.glsl, '// edited passA')

      resetBtn.dispatchEvent(new Event('click'))
      assert.equal(ctrl.shaderOverrides[0], undefined)
      assert.equal(textarea.value, '// passA orig')
      assert.equal(compiledCalls.length, 2)
    }

    // 2. Effect parameter reset prunes stale _dependentControls, syncs rebuilt dependent controls, and skips null global specs
    const origSpec = {
      globals: {
        mode: { type: 'int', default: 0, min: 0, max: 2 },
        detail: { type: 'float', default: 0.5, min: 0, max: 1, ui: { enabledBy: { param: 'mode', eq: 1 } } },
        badNull: null,
      },
    }
    const container = new Element('div')
    const ctrl2 = new UIController({ enums: {} }, { controlsContainer: container })
    ctrl2._programState = {
      getStructure: () => [{ stepIndex: 0, effectKey: 'filter.demo', name: 'demo', namespace: 'filter', args: { mode: 1, detail: 0.8 }, rawKwargs: {} }],
      getCompiled: () => ({ plans: [{ chain: [{ op: 'filter.demo' }] }] }),
      clearRoutingOverrides: () => {},
      getEffectDef: () => origSpec,
      _state: { mode: 1, detail: 0.8 },
      getValue(_k, p) { return this._state[p] },
      setValue(_k, p, v) { this._state[p] = v },
      getAllStepValues() { return { step_0: { ...this._state } } },
      batch(fn) { fn() },
      toDsl: () => '',
    }
    ctrl2.createEffectControlsFromState()
    assert.equal(ctrl2._dependentControls.length, 1)
    assert.equal(ctrl2._dependentControls[0].element.inert, false)

    const effectResetBtn = container.querySelectorAll('button').find(b => b.textContent === 'reset')
    assert.ok(effectResetBtn)
    effectResetBtn.dispatchEvent(new Event('click'))
    assert.equal(ctrl2._dependentControls.length, 1)
    assert.equal(ctrl2._dependentControls[0].element.inert, true)
    assert.equal(ctrl2._dependentControls[0].element.getAttribute('aria-disabled'), 'true')

    effectResetBtn.dispatchEvent(new Event('click'))
    assert.equal(ctrl2._dependentControls.length, 1)

    // 3. _buildStarterSource inline globals loops guard Object.prototype leaks, null specs, and __proto__ keys
    const ctrl3 = new UIController({ enums: {} }, {})
    const fxHasTex = {
      namespace: 'filter',
      name: 'blend',
      instance: {
        func: 'blend',
        passes: [{ inputs: { inputTex: 'inputTex' } }],
        globals: {
          tex: { type: 'surface', default: 'inputTex' },
          toString: { type: 'float', default: 1 },
          badNull: null,
        },
      },
    }
    const starterDsl = ctrl3._buildStarterSource(fxHasTex)
    assert.ok(!starterDsl.includes('function toString'), `unexpected prototype leak in DSL:\n${starterDsl}`)
    assert.ok(starterDsl.includes('.blend(tex: read(o0))'))

    // 4. getDsl handles non-string editor values
    const ctrl4 = new UIController({ enums: {} }, { dslEditor: { value: undefined } })
    assert.equal(ctrl4.getDsl(), '')
    ctrl4._dslEditor.value = null
    assert.equal(ctrl4.getDsl(), '')
    ctrl4._dslEditor.value = '  noise().write(o0)  '
    assert.equal(ctrl4.getDsl(), 'noise().write(o0)')

    // 5. formatCompilationError handles throwing getters on error, code, diagnostics, and location
    const throwingMsgErr = {}
    Object.defineProperty(throwingMsgErr, 'message', { get() { throw new Error('boom-msg') } })
    Object.defineProperty(throwingMsgErr, 'detail', { get() { throw new Error('boom-detail') } })
    Object.defineProperty(throwingMsgErr, 'code', { get() { throw new Error('boom-code') } })
    assert.equal(typeof ctrl4.formatCompilationError(throwingMsgErr), 'string')

    const throwingDiag = {
      severity: 'error',
      get message() { throw new Error('boom-dmsg') },
      get location() { return { get line() { throw new Error('boom-line') }, column: Symbol('c') } },
    }
    const diagErr = { code: 'ERR_COMPILATION_FAILED', diagnostics: [throwingDiag] }
    assert.equal(ctrl4.formatCompilationError(diagErr), 'Unknown error (line undefined, col Symbol(c))')

    // 6. _createEnumIntControl and _createMemberControl guard non-string spec.enum / spec.enumPath
    const enumIntContainer = new Element('div')
    assert.doesNotThrow(() => ctrl4._createEnumIntControl(enumIntContainer, 'k', { enum: 123, type: 'int', min: 0, max: 5 }, 2, 'step_0'))
    assert.ok(enumIntContainer._controlHandle)

    const memberContainer = new Element('div')
    assert.doesNotThrow(() => ctrl4._createMemberControl(memberContainer, 'k', { enum: 123, enumPath: 456, type: 'member' }, 0, 'step_0'))

    // 7. _automationBindingsChanged uses own properties on args (ignores inherited Object.prototype keys)
    const ctrl7 = new UIController({ enums: {} }, {})
    ctrl7._parsedDslStructure = [{ name: 'noise', args: {} }]
    ctrl7._withLegacyEditionForDsl = () => [{ name: 'noise', args: { toString: 1 } }]
    assert.equal(ctrl7._automationBindingsChanged('noise()'), false)
  } finally {
    if (prevDoc !== undefined) globalThis.document = prevDoc
    else delete globalThis.document
  }
})

test('UIController supports TypedArray colors in _hexToRgb and guards _renderTextToCanvas, _updateTextTexture, _loadDefaultMediaImage, and _restoreMediaFromPreviousState', async () => {
  const updatedTextSizes = []
  let resolveUpload = null
  const renderer = {
    _pipeline: {},
    _width: 200,
    updateTextureFromSource() {
      return new Promise((resolve) => { resolveUpload = resolve })
    },
  }
  const ui = new UIController(renderer, {})
  ui._programState.setValue = (effectKey, param, value) => {
    updatedTextSizes.push({ effectKey, param, value })
  }

  // TypedArray RGB input is preserved rather than falling back to white
  const rgb = ui._hexToRgb(new Float32Array([0.2, 0.4, 0.6]))
  assert.ok(Math.abs(rgb[0] - 0.2) < 1e-5 && Math.abs(rgb[1] - 0.4) < 1e-5 && Math.abs(rgb[2] - 0.6) < 1e-5)

  // _renderTextToCanvas handles Symbol font, non-finite size/pos/rotation, and stub 2D contexts without throwing
  const drawn = []
  const goodCtx = {
    font: '',
    textAlign: '',
    textBaseline: '',
    fillStyle: '',
    clearRect() {},
    save() {},
    translate(x, y) { drawn.push(['translate', x, y]) },
    rotate(r) { drawn.push(['rotate', r]) },
    fillText(t) { drawn.push(['fillText', t]) },
    restore() {},
  }
  ui._textInputs.set(0, {
    canvas: { getContext: () => goodCtx },
    textureId: 'textTex_step_0',
    textContent: 'hello',
    font: Symbol('sans'),
    size: Number.NaN,
    posX: Number.NaN,
    posY: Number.POSITIVE_INFINITY,
    color: new Float32Array([0.5, 0.25, 0]),
    rotation: Number.NaN,
    justify: null,
  })
  assert.doesNotThrow(() => ui._renderTextToCanvas(0))
  assert.equal(goodCtx.font, '20px sans-serif')
  assert.equal(goodCtx.textAlign, 'center')
  assert.deepEqual(drawn, [['translate', 100, 100], ['rotate', 0], ['fillText', 'hello']])

  // Async Promise return from updateTextureFromSource updates textSize once resolved
  resolveUpload({ width: 200, height: 200 })
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(updatedTextSizes, [{ effectKey: 'step_0', param: 'textSize', value: [200, 200] }])

  // Stub 2D context missing canvas methods does not throw
  ui._textInputs.set(1, {
    canvas: { getContext: () => ({}) },
    textureId: 'textTex_step_1',
    textContent: 'stub',
  })
  assert.doesNotThrow(() => ui._renderTextToCanvas(1))

  // Missing renderer.updateTextureFromSource does not throw
  const noUploadUi = new UIController({ _pipeline: {} }, {})
  noUploadUi._textInputs.set(0, { canvas: {}, textureId: 'textTex_step_0' })
  assert.doesNotThrow(() => noUploadUi._updateTextTexture(0))

  // Headless _loadDefaultMediaImage and _restoreMediaFromPreviousState do not throw when Image/document are unavailable
  const prevImage = globalThis.Image
  const prevDoc = globalThis.document
  delete globalThis.Image
  delete globalThis.document
  try {
    ui._mediaInputs.set(0, { source: null, imageEl: null, videoEl: null, statusEl: null })
    await assert.doesNotReject(() => ui._loadDefaultMediaImage(0))
    assert.doesNotThrow(() => ui._restoreMediaFromPreviousState(0, { sourceType: 'file', source: {}, imageSrc: 'x.png' }))
    assert.doesNotThrow(() => ui._restoreMediaFromPreviousState(0, { sourceType: 'file', source: {}, isVideo: true, videoSrc: 'x.mp4' }))
    assert.doesNotThrow(() => ui._restoreMediaFromPreviousState(0, { sourceType: 'camera' }))

    // Stale async Image onload after stopAllMedia must not mutate detached media state
    let createdImg = null
    globalThis.Image = class FakeImage {
      constructor() { createdImg = this }
      set src(v) { this._src = v }
      get src() { return this._src }
    }
    const staleMedia = { source: null, imageEl: { src: '' }, statusEl: { textContent: 'init' } }
    ui._mediaInputs.set(2, staleMedia)
    await ui._loadDefaultMediaImage(2)
    ui.stopAllMedia()
    createdImg.onload()
    assert.equal(staleMedia.source, null)
    assert.equal(staleMedia.statusEl.textContent, 'init')
  } finally {
    if (prevImage !== undefined) globalThis.Image = prevImage
    else delete globalThis.Image
    if (prevDoc !== undefined) globalThis.document = prevDoc
    else delete globalThis.document
  }
})

test('GAP-647: UIController preserves TypedArrays across color/vector/hex controls and enabledBy helpers and guards throwing diagnostics and button pass lists', () => {
  const captured = []
  let colorInputHandler = null
  let colorReturnVal = null
  let buttonClickHandler = null
  const setCalls = []

  const fakeFactory = {
    createColorPicker(opts) {
      captured.push(['color', opts.value])
      return {
        element: { addEventListener(t, fn) { if (t === 'input') colorInputHandler = fn } },
        getValue: () => colorReturnVal,
        setValue() {},
      }
    },
    createVector2dPicker(opts) {
      captured.push(['vec2', opts.value])
      return { element: { addEventListener() {} }, getValue: () => [0, 0], setValue() {} }
    },
    createVector3dPicker(opts) {
      captured.push(['vec3', opts.value])
      return { element: { addEventListener() {} }, getValue: () => [0, 0, 0], setValue() {} }
    },
    createButton() {
      return {
        element: {
          dataset: {},
          addEventListener(t, fn) { if (t === 'click') buttonClickHandler = fn },
        },
      }
    },
  }

  const ui = new UIController({ enums: {}, pipeline: { globalUniforms: {}, graph: { passes: [null, { uniforms: {} }] } } }, { controlFactory: fakeFactory })
  ui._programState.setValue = (ek, k, v) => setCalls.push([ek, k, v])
  ui._programState.getValue = () => new Float32Array([0.1, 0.2, 0.3, 0.5])

  // TypedArray equality and enabledBy neutral checks
  assert.equal(ui._valuesEqual(new Float32Array([0.5, 0.25, 0]), [0.5, 0.25, 0]), true)
  assert.equal(ui._valuesEqual(new Float32Array([0.5, 0.25, 0]), new Float32Array([0.5, 0.25, 0])), true)
  assert.equal(ui._isControlEnabled(new Float32Array([0.5, 0.5, 0.5])), false)
  assert.equal(ui._isControlEnabled(new Float32Array([0.5, 0.5, 0.5, 1])), false)
  assert.equal(ui._isControlEnabled(new Float32Array([0.8, 0.5, 0.5])), true)

  // TypedArrays preserved in color, vec2, vec3, and hex color controls
  const container = { appendChild() {} }
  ui._createColorControl(container, 'col', new Float32Array([0.2, 0.4, 0.6, 0.8]), 'step_0', { type: 'vec4' })
  ui._createVector2dControl(container, 'v2', new Float32Array([0.25, 0.75]), 'step_0', {})
  ui._createVector3dControl(container, 'v3', new Float32Array([1, 2, 3]), 'step_0', {})
  assert.ok(Math.abs(captured[0][1][0] - 0.2) < 1e-5 && Math.abs(captured[0][1][3] - 0.8) < 1e-5)
  assert.deepEqual(captured[1][1], [0.25, 0.75])
  assert.deepEqual(captured[2][1], [1, 2, 3])

  // Color input handler guards null getValue() and preserves TypedArray alpha
  colorReturnVal = null
  assert.doesNotThrow(() => colorInputHandler())
  assert.equal(setCalls.length, 0)
  colorReturnVal = [0.9, 0.8, 0.7]
  colorInputHandler()
  assert.deepEqual(setCalls[0], ['step_0', 'col', [0.9, 0.8, 0.7, 0.5]])

  // _createHexColorControl supports TypedArray RGB
  const prevDoc = globalThis.document
  globalThis.document = {
    createElement: () => ({ style: {}, value: '', addEventListener() {} }),
  }
  try {
    const hexContainer = { appendChild() {} }
    ui._createHexColorControl(hexContainer, 'hc', {}, new Float32Array([1, 0, 0.5]), 'step_0')
    assert.equal(hexContainer._controlHandle.getValue(), '#ff0080')
  } finally {
    if (prevDoc !== undefined) globalThis.document = prevDoc
    else delete globalThis.document
  }

  // _createButtonControl tolerates null click event and null pass entries
  ui._createButtonControl(container, 'trigger', { uniform: 'uTrig' })
  assert.doesNotThrow(() => buttonClickHandler(null))

  // formatCompilationError tolerates throwing diagnostic array element getter
  const badDiags = []
  Object.defineProperty(badDiags, 0, { enumerable: true, get() { throw new Error('diag elem boom') } })
  badDiags[1] = { severity: 'error', message: 'second err' }
  assert.equal(ui.formatCompilationError({ code: 'ERR_COMPILATION_FAILED', diagnostics: badDiags }), 'second err')
})

test('GAP-663: UIController guards undefined slider defaults, media/camera/mesh/text async races, prototype shader overrides, and condition/equality evaluators', async () => {
  // 1. _createMeshInputSection updates meshId on rebuild, skips non-string/array builtinMeshes, and _loadBuiltinMesh guards non-string paths
  {
    const ui = Object.create(UIController.prototype)
    ui._meshInputs = new Map([[0, { meshId: 'mesh0', loaded: false, vertexCount: 0 }]])
    const loadedUrls = []
    ui._renderer = {
      loadOBJFromURL: async (url) => { loadedUrls.push(url); return { success: true, vertexCount: 3 } },
    }
    const sec = ui._createMeshInputSection(0, 'mesh1', { bad: null, good: 'share/meshes/cube.obj' })
    assert.equal(ui._meshInputs.get(0).meshId, 'mesh1')
    const shapeSelect = sec.querySelector('.mesh-shape-select')
    assert.deepEqual(shapeSelect.children.map(o => o.value), ['', 'good'])
    assert.equal(loadedUrls.length, 1)
    assert.ok(loadedUrls[0].endsWith('/share/meshes/cube.obj'))
    await ui._loadBuiltinMesh(0, Symbol('bad'), null)
    assert.match(ui._meshInputs.get(0).statusEl.textContent, /invalid mesh path/)
  }

  // 2. _createSliderControl falls back to spec.min when value is undefined
  {
    const ui = Object.create(UIController.prototype)
    ui._programState = { setValue() {} }
    ui._controlFactory = defaultControlFactory
    const container = new Element('div')
    ui._createSliderControl(container, 'gain', { type: 'float', min: 5, max: 10 }, undefined, 'step_0')
    assert.equal(container._controlHandle.getValue(), 5)
  }

  // 3. _createMemberControl ignores primitive enum leaf nodes and _createEnumIntControl ignores Symbol getValue()
  {
    const ui = Object.create(UIController.prototype)
    ui._programState = { setValue() {}, getCompiled: () => null }
    ui._renderer = { enums: { foo: { bar: 'primitive' }, g: { a: 1 } } }
    ui._controlFactory = defaultControlFactory
    const memberContainer = new Element('div')
    ui._createMemberControl(memberContainer, 'm', { type: 'member', enum: 'foo.bar' }, 'x', 'step_0')
    assert.equal(memberContainer.children.length, 0)

    let changeHandler = null
    ui._controlFactory = {
      createSelect: () => ({
        element: { addEventListener(t, fn) { if (t === 'change') changeHandler = fn } },
        getValue: () => Symbol('s'),
        setValue() {},
      }),
    }
    const enumContainer = new Element('div')
    ui._createEnumIntControl(enumContainer, 'm', { type: 'int', enum: 'g' }, 1, 'step_0')
    assert.doesNotThrow(() => changeHandler())
  }

  // 4. _initTextCanvas tolerates missing document.body and _renderTextToCanvas tolerates Symbol _width
  {
    const ui = Object.create(UIController.prototype)
    ui._renderer = { _pipeline: {}, _width: Symbol('w'), getMediaSteps: () => [] }
    ui._programState = { getStepValues: () => ({}) }
    ui._textInputs = new Map()
    assert.doesNotThrow(() => ui._initTextCanvas(0, 'step_0', { externalTexture: 'textTex' }))
    clearTimeout(ui._textInputs.get(0).renderTimer)
    ui._textInputs.set(1, { canvas: { getContext: () => null } })
    assert.doesNotThrow(() => ui._renderTextToCanvas(1))
  }

  // 5. _updateMediaTexture ignores stale async upload completions and non-finite dimensions
  {
    const ui = Object.create(UIController.prototype)
    let resolveUpload
    const setCalls = []
    ui._renderer = {
      _pipeline: {},
      getMediaSteps: () => [],
      updateTextureFromSource: () => new Promise(r => { resolveUpload = r }),
    }
    ui._programState = { setValue: (...args) => setCalls.push(args) }
    ui._mediaInputs = new Map([[0, { source: {}, textureId: 't0' }]])
    ui._updateMediaTexture(0)
    ui._mediaInputs.clear()
    resolveUpload({ width: 100, height: 100 })
    await Promise.resolve()
    assert.deepEqual(setCalls, [])

    // Also ignores missing updateTextureFromSource without throwing
    ui._renderer = { _pipeline: {}, getMediaSteps: () => [] }
    ui._mediaInputs = new Map([[0, { source: {}, textureId: 't0' }]])
    assert.doesNotThrow(() => ui._updateMediaTexture(0))
  }

  // 6. _loadDefaultMediaImage does not overwrite a user-chosen file/camera
  {
    const prevImage = globalThis.Image
    let createdImg
    globalThis.Image = class {
      constructor() { createdImg = this }
    }
    try {
      const ui = Object.create(UIController.prototype)
      ui._renderer = { _pipeline: null }
      ui._applyStepParams = () => {}
      const userSource = { user: true }
      const media = { source: null, imageEl: {}, statusEl: { textContent: 'user loaded' } }
      ui._mediaInputs = new Map([[0, media]])
      await ui._loadDefaultMediaImage(0)
      media.source = userSource
      media.objectUrl = 'blob:user-file'
      createdImg.naturalWidth = 256
      createdImg.naturalHeight = 256
      createdImg.onload()
      assert.equal(media.source, userSource)
      assert.equal(media.statusEl.textContent, 'user loaded')
    } finally {
      if (prevImage === undefined) delete globalThis.Image
      else globalThis.Image = prevImage
    }
  }

  // 7. _populateCameraList ignores stale async resolutions after step teardown
  {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    let resolveDevices
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          async getUserMedia() { return { getTracks: () => [{ stop() {} }] } },
          enumerateDevices() { return new Promise(r => { resolveDevices = r }) },
        },
      },
    })
    try {
      const ui = Object.create(UIController.prototype)
      const media = { statusEl: { textContent: 'init' } }
      ui._mediaInputs = new Map([[0, media]])
      let setChoicesCalls = 0
      const pending = ui._populateCameraList(0, { setChoices() { setChoicesCalls++ } })
      await Promise.resolve()
      await Promise.resolve()
      ui._mediaInputs.clear()
      resolveDevices([{ kind: 'videoinput', deviceId: 'cam1', label: 'Cam 1' }])
      await pending
      assert.equal(setChoicesCalls, 0)
      assert.equal(media.statusEl.textContent, 'init')
    } finally {
      if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav)
      else delete globalThis.navigator
    }
  }

  // 8. buildDslSource works on prototype-only UIController instances and guards non-string defaultProgram
  {
    const ui = Object.create(UIController.prototype)
    ui._parameterValues = { scale: 2 }
    const dsl = ui.buildDslSource({
      namespace: 'synth',
      instance: { func: 'noise', starter: true, globals: { scale: { type: 'float', default: 1 } } },
    })
    assert.ok(dsl.includes('noise('))
    const dslNonStringDefault = ui.buildDslSource({
      namespace: 'synth',
      instance: { defaultProgram: 123, func: 'noise', starter: true, globals: {} },
    })
    assert.ok(dslNonStringDefault.includes('noise()'))
  }

  // 9. _applyShaderOverride rejects prototype-polluting stepIndex and primitive shader entries
  {
    const ui = Object.create(UIController.prototype)
    ui._shaderOverrides = {}
    ui._recompileWithShaderOverrides = () => {}
    assert.doesNotThrow(() => ui._applyShaderOverride('__proto__', 'main', 'glsl', 'void main(){}', { shaders: { main: 'bad' } }))
    assert.equal(Object.getPrototypeOf(ui._shaderOverrides), Object.prototype)
    assert.doesNotThrow(() => ui._applyShaderOverride(0, 'main', 'glsl', 'void main(){}', { shaders: { main: 'bad' } }))
    assert.equal(ui._shaderOverrides[0].main.glsl, 'void main(){}')
  }

  // 10. _createButtonControl tolerates missing dataset and rejects prototype-polluting uniform names
  {
    const ui = Object.create(UIController.prototype)
    let clickHandler = null
    const btn = { addEventListener(t, fn) { if (t === 'click') clickHandler = fn } }
    ui._controlFactory = { createButton: () => ({ element: btn, getValue: () => false, setValue() {} }) }
    const globalUniforms = {}
    ui._renderer = { pipeline: { globalUniforms, graph: { passes: [{ uniforms: 'not-an-object' }] } } }
    assert.doesNotThrow(() => ui._createButtonControl(new Element('div'), 'reset', { uniform: '__proto__', ui: { control: 'button' } }))
    assert.doesNotThrow(() => clickHandler(null))
    assert.equal(Object.getPrototypeOf(globalUniforms), Object.prototype)
  }

  // 11. _updateDependentControls, _evaluateCondition, and _valuesEqual guard null maps, inherited operators, and throwing getters/Proxies
  {
    const ui = Object.create(UIController.prototype)
    ui._programState = { getAllStepValues: () => null }
    ui._dependentControls = [{ element: new Element('div'), effectKey: 'step_0', enabledBy: 'x' }]
    assert.doesNotThrow(() => ui._updateDependentControls())

    const inheritedCond = Object.assign(Object.create({ eq: 999 }), { param: 'a' })
    assert.equal(ui._evaluateCondition(inheritedCond, { a: 1 }), true)

    const throwingCond = { param: 'a' }
    Object.defineProperty(throwingCond, 'eq', { enumerable: true, get() { throw new Error('boom') } })
    assert.equal(ui._evaluateCondition(throwingCond, { a: 1 }), true)

    const throwingArr = new Proxy([1], { get(t, p) { if (p === '0') throw new Error('boom'); return t[p] } })
    assert.equal(ui._valuesEqual(throwingArr, [1]), false)
  }
})

test('UIController guards isVectorSequence, _valuesEqual, _isAutomationValue, _isControlEnabled, and _evaluateCondition against BigInt/detached views, sparse holes, inherited props, and throwing getters', () => {
  const ui = Object.create(UIController.prototype)

  // 1. Detached TypedArrays and BigInt TypedArrays are not numeric vector sequences
  const ab = new ArrayBuffer(12)
  const detached = new Float32Array(ab)
  ab.transfer()
  assert.equal(ui._valuesEqual(detached, []), false)
  assert.deepEqual(ui._hexToRgb(detached), [1, 1, 1])

  const bi64 = new BigInt64Array([1n, 0n, 0n])
  const bu64 = new BigUint64Array([1n, 0n, 0n])
  assert.equal(ui._valuesEqual(bi64, new BigInt64Array([1n, 0n, 0n])), false)
  assert.equal(ui._valuesEqual(bu64, new BigUint64Array([1n, 0n, 0n])), false)
  assert.equal(ui._valuesEqual(bi64, bi64), true)
  // Valid Float32Array still equals plain Array with matching values
  assert.equal(ui._valuesEqual(new Float32Array([0.5, 0.25, 0]), [0.5, 0.25, 0]), true)

  // 2. _valuesEqual, _isControlEnabled, _hexToRgb, and _evaluateCondition ignore Array.prototype index pollution across sparse holes
  const prevIdx0 = Object.getOwnPropertyDescriptor(Array.prototype, 0)
  const prevIdx1 = Object.getOwnPropertyDescriptor(Array.prototype, 1)
  try {
    Object.defineProperty(Array.prototype, 0, { value: 0.9, configurable: true, writable: true })
    Object.defineProperty(Array.prototype, 1, { value: 99, configurable: true, writable: true })

    // eslint-disable-next-line no-sparse-arrays
    const sparse1 = [1, , 3]
    // eslint-disable-next-line no-sparse-arrays
    const sparse2 = [1, , 3]
    assert.equal(ui._valuesEqual(sparse1, sparse2), true)
    assert.equal(ui._valuesEqual(sparse1, [1, 99, 3]), false)
    assert.equal(ui._valuesEqual(sparse1, [1, undefined, 3]), false)

    // eslint-disable-next-line no-sparse-arrays
    assert.equal(ui._isControlEnabled([, 0.5, 0.5]), false)
    // eslint-disable-next-line no-sparse-arrays
    assert.deepEqual(ui._hexToRgb([, 0.5, 0.25]), [1, 0.5, 0.25])

    // eslint-disable-next-line no-sparse-arrays
    const sparseOr = [, { param: 'a', eq: 2 }]
    assert.equal(ui._evaluateCondition({ or: sparseOr }, { a: 1 }), false)
    // eslint-disable-next-line no-sparse-arrays
    const sparseAnd = [, { param: 'a', eq: 1 }]
    Object.defineProperty(Array.prototype, 0, { value: { param: 'a', eq: 999 }, configurable: true, writable: true })
    assert.equal(ui._evaluateCondition({ and: sparseAnd }, { a: 1 }), true)
    Object.defineProperty(Array.prototype, 0, { value: 0.9, configurable: true, writable: true })
    // eslint-disable-next-line no-sparse-arrays
    const sparseIn = [, 2]
    assert.equal(ui._evaluateCondition({ param: 'a', in: sparseIn }, { a: 0.9 }), false)
    // eslint-disable-next-line no-sparse-arrays
    const sparseNotIn = [, 2]
    assert.equal(ui._evaluateCondition({ param: 'a', notIn: sparseNotIn }, { a: 0.9 }), true)
  } finally {
    if (prevIdx0) Object.defineProperty(Array.prototype, 0, prevIdx0)
    else delete Array.prototype[0]
    if (prevIdx1) Object.defineProperty(Array.prototype, 1, prevIdx1)
    else delete Array.prototype[1]
  }

  // 3. _isAutomationValue requires own properties and catches throwing getters
  const inheritedType = Object.create({ type: 'Oscillator' })
  const inheritedVarRef = Object.create({ _varRef: 'x' })
  const inheritedAst = { _ast: Object.create({ type: 'Midi' }) }
  assert.equal(ui._isAutomationValue(inheritedType), false)
  assert.equal(ui._isAutomationValue(inheritedVarRef), false)
  assert.equal(ui._isAutomationValue(inheritedAst), false)
  assert.equal(ui._isAutomationValue({ type: 'Oscillator' }), true)
  assert.equal(ui._isAutomationValue({ _ast: { type: 'Audio' } }), true)
  assert.equal(ui._isAutomationValue({ _varRef: 'foo' }), true)

  const throwingAuto = {}
  Object.defineProperty(throwingAuto, '_varRef', {
    enumerable: true,
    get() { throw new Error('getter boom') }
  })
  assert.equal(ui._isAutomationValue(throwingAuto), false)

  // 4. Legacy string condition catches throwing param getters and throwing vector Proxies
  const throwingParams = {}
  Object.defineProperty(throwingParams, 'flag', {
    enumerable: true,
    get() { throw new Error('param boom') }
  })
  assert.equal(ui._evaluateCondition('flag', throwingParams), true)

  const throwingVec = new Proxy([0.5, 0.5, 0.5], {
    get(target, prop) {
      if (prop === '0') throw new Error('vec boom')
      return target[prop]
    }
  })
  assert.equal(ui._isControlEnabled(throwingVec), false)
  assert.equal(ui._evaluateCondition('vec', { vec: throwingVec }), false)
})

test('UIController enforces own-property and sparse-array guards in enum controls, initParameterValues, and formatCompilationError', () => {
  const withProto = (proto, entries, fn) => {
    const saved = new Map()
    for (const [k, v] of Object.entries(entries)) {
      saved.set(k, Object.getOwnPropertyDescriptor(proto, k))
      Object.defineProperty(proto, k, { value: v, writable: true, configurable: true, enumerable: false })
    }
    try {
      return fn()
    } finally {
      for (const [k, desc] of saved) {
        if (desc === undefined) delete proto[k]
        else Object.defineProperty(proto, k, desc)
      }
    }
  }

  const controls = []
  const stateWrites = []
  const makeUi = (enums) => {
    const ctrl = Object.create(UIController.prototype)
    ctrl._renderer = { enums }
    ctrl._programState = { setValue(effectKey, key, val) { stateWrites.push({ effectKey, key, val }) } }
    ctrl._onControlChange = () => {}
    ctrl._controlFactory = {
      createSelect(opts) {
        controls.push({ kind: 'select', choices: opts.choices, value: opts.value })
        return { element: new Element('select'), getValue: () => opts.value, setValue() {} }
      },
      createSlider(opts) {
        controls.push({ kind: 'slider', min: opts.min, max: opts.max, value: opts.value })
        return { element: new Element('input'), getValue: () => opts.value, setValue() {} }
      },
    }
    return ctrl
  }

  // 1. _createEnumIntControl: ignore inherited spec.enum/min/max, array enum nodes, and inherited entry.value
  const enumUi = makeUi({
    oscType: { bare: { tag: 1 }, wrapped: { value: 2 } },
    arrEnum: [{ value: 1 }],
  })
  withProto(Object.prototype, { enum: 'oscType', min: 50, max: 99, value: 999 }, () => {
    enumUi._createEnumIntControl(new Element('div'), 'mode', {}, 0, 'step_0')
    assert.equal(controls.at(-1).kind, 'slider')
    assert.equal(controls.at(-1).min, 0)
    assert.equal(controls.at(-1).max, 10)

    enumUi._createEnumIntControl(new Element('div'), 'modeNull', null, 0, 'step_0')
    assert.equal(controls.at(-1).kind, 'slider')

    enumUi._createEnumIntControl(new Element('div'), 'modeArr', { enum: 'arrEnum' }, 0, 'step_0')
    assert.equal(controls.at(-1).kind, 'slider')

    enumUi._createEnumIntControl(new Element('div'), 'modeArrChild', { enum: 'arrEnum.0' }, 0, 'step_0')
    assert.equal(controls.at(-1).kind, 'slider')

    enumUi._createEnumIntControl(new Element('div'), 'modeOwn', { enum: 'oscType' }, 2, 'step_0')
    assert.equal(controls.at(-1).kind, 'select')
    assert.deepEqual(controls.at(-1).choices, [
      { value: { tag: 1 }, label: 'bare' },
      { value: 2, label: 'wrapped' },
    ])
  })

  // 2. _createMemberControl: ignore inherited spec.enum/enumPath/default, array enum nodes, and inherited entry.value
  for (const polluted of [{ enum: 'oscType' }, { enumPath: 'oscType' }, { default: 'oscType.wrapped' }]) {
    const beforeControls = controls.length
    const beforeWrites = stateWrites.length
    withProto(Object.prototype, polluted, () => {
      enumUi._createMemberControl(new Element('div'), 'mem', {}, 0, 'step_0')
      enumUi._createMemberControl(new Element('div'), 'memNull', null, 0, 'step_0')
    })
    assert.equal(controls.length, beforeControls)
    assert.equal(stateWrites.length, beforeWrites)
  }
  {
    const beforeControls = controls.length
    enumUi._createMemberControl(new Element('div'), 'memArr', { enum: 'arrEnum' }, 0, 'step_0')
    enumUi._createMemberControl(new Element('div'), 'memArrChild', { enum: 'arrEnum.0' }, 0, 'step_0')
    assert.equal(controls.length, beforeControls)
  }
  withProto(Object.prototype, { value: 999 }, () => {
    enumUi._createMemberControl(new Element('div'), 'memOwn', { enum: 'oscType' }, 2, 'step_0')
    assert.equal(controls.at(-1).kind, 'select')
    assert.deepEqual(controls.at(-1).choices, [
      { value: 'oscType.bare', label: 'bare', data: { enumValue: { tag: 1 } } },
      { value: 'oscType.wrapped', label: 'wrapped', data: { enumValue: 2 } },
    ])
    assert.deepEqual(stateWrites.at(-1), { effectKey: 'step_0', key: 'memOwn', val: 'oscType.wrapped' })
  })

  // 3. initParameterValues: ignore inherited instance/globals/default and array globals, while keeping real Effect defaults
  const initUi = Object.create(UIController.prototype)
  const realEffect = new Effect({ globals: { gain: { type: 'float', default: 0.75 } } })
  withProto(Object.prototype, {
    instance: { globals: { leakedInst: { default: 1 } } },
    globals: { leakedGlob: { default: 2 } },
    default: 99,
  }, () => {
    initUi.initParameterValues({})
    assert.deepEqual(initUi._parameterValues, {})

    initUi.initParameterValues({ instance: {} })
    assert.deepEqual(initUi._parameterValues, {})

    initUi.initParameterValues({ instance: { globals: [{ default: 3 }] } })
    assert.deepEqual(initUi._parameterValues, {})

    initUi.initParameterValues({ instance: { globals: { bare: {}, ok: { default: 5 } } } })
    assert.deepEqual(initUi._parameterValues, { ok: 5 })

    initUi.initParameterValues({ instance: realEffect })
    assert.deepEqual(initUi._parameterValues, { gain: 0.75 })
  })

  // 4. formatCompilationError: ignore Array.prototype entries at sparse diagnostic holes
  const errUi = Object.create(UIController.prototype)
  errUi.getDsl = () => ''
  withProto(Array.prototype, { 0: { severity: 'error', message: 'leaked-diag' } }, () => {
    const sparse = new Array(2)
    sparse[1] = { severity: 'error', message: 'real-diag' }
    assert.equal(
      errUi.formatCompilationError({ code: 'ERR_COMPILATION_FAILED', diagnostics: sparse }),
      'real-diag',
    )
  })
})
