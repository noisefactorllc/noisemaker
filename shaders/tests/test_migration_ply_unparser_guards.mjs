import assert from 'node:assert/strict'
import test from 'node:test'

import { migrate } from '../src/lang/migration.js'
import { encodeGaussianPly, GAUSSIAN_PLY_PROPERTIES } from '../src/runtime/gaussian-ply.js'
import { unparse } from '../src/lang/unparser.js'

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('migrate skips sparse/Array/inherited entries while supporting ES6 class-instance custom rules', () => {
    const src = 'search synth\nnoise().write(o0)\n'
    const sparseEntries = new Array(1)
    withArrayPrototypePollution({
        0: { revision: 1, kind: 'rule', name: 'bad', apply: () => ({ source: 'mutated' }) },
    }, () => {
        const res = migrate(src, { entries: sparseEntries })
        assert.equal(res.changed, false)
        assert.equal(res.source, src)
    })

    const arrayRule = Object.assign([], {
        revision: 1,
        kind: 'rule',
        name: 'arr',
        apply: () => ({ source: 'mutated' }),
    })
    assert.equal(migrate(src, { entries: [arrayRule] }).changed, false)

    const inheritedRule = Object.create({
        revision: 1,
        kind: 'rule',
        name: 'inh',
        apply: () => ({ source: 'mutated' }),
    })
    assert.equal(migrate(src, { entries: [inheritedRule] }).changed, false)

    class ClassMigrationRule {
        constructor() {
            this.revision = 1
            this.kind = 'rule'
            this.name = 'classRule'
            this.suffix = '// class-applied\n'
        }
        apply(text) {
            return { source: text + this.suffix, report: [] }
        }
    }
    const classRes = migrate(src, { entries: [new ClassMigrationRule()] })
    assert.equal(classRes.changed, true)
    assert.equal(classRes.revision.to, 1)
    assert.match(classRes.source, /\/\/ class-applied/)
})

test('encodeGaussianPly rejects sparse propertyOrder holes under Array.prototype pollution', () => {
    const vertex = Object.fromEntries(GAUSSIAN_PLY_PROPERTIES.map((k) => [k, 0]))
    const sparseOrder = new Array(GAUSSIAN_PLY_PROPERTIES.length)
    for (let i = 1; i < GAUSSIAN_PLY_PROPERTIES.length; i++) {
        sparseOrder[i] = GAUSSIAN_PLY_PROPERTIES[i]
    }
    withArrayPrototypePollution({ 0: GAUSSIAN_PLY_PROPERTIES[0] }, () => {
        assert.throws(
            () => encodeGaussianPly([vertex], { propertyOrder: sparseOrder }),
            (err) => err && err.code === 'invalid-property-order'
        )
    })
})

test('unparse rejects Array compiled input and ignores Array options/overrides', () => {
    const arrayCompiled = Object.assign([], {
        searchNamespaces: ['synth'],
        plans: [],
    })
    assert.equal(unparse(arrayCompiled), '')

    const arrayOptions = Object.assign([], { omitSearchDirective: true })
    const out = unparse({ searchNamespaces: ['synth'], plans: [] }, [], arrayOptions)
    assert.match(out, /^search synth/)
})
