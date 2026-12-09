import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractEffectNamesFromDsl, UIController } from '../demo/shaders/lib/demo-ui.js'

class Element extends EventTarget {
  children = []
  classList = { remove() {}, toggle() {} }
  dataset = {}

  appendChild(child) { this.children.push(child) }
  replaceChildren(...children) { this.children = children }
  contains() { return false }
  querySelector() { return null }
  querySelectorAll() { return [] }
  setAttribute() {}
}

const ownerDocument = new EventTarget()
ownerDocument.head = new Element()
ownerDocument.createElement = () => new Element()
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
