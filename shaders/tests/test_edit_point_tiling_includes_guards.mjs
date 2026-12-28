import assert from 'node:assert/strict'
import test from 'node:test'

import { EditHistory } from '../src/renderer/edit-history.js'
import { createPointView } from '../src/renderer/point-view.js'
import { validateSamplingRadius } from '../src/portable/tiling-spec.js'
import { resolveStageIncludes, validateDeclaredIncludes } from '../src/portable/includes.js'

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

test('EditHistory rejects array renderer, ignores array options, and rejects array replay entries', async () => {
    const arrayRenderer = Object.assign([], {
        currentDsl: 'a',
        compile: async () => ({}),
    })
    assert.throws(() => new EditHistory(arrayRenderer), /Expected a renderer object/)

    let current = 'a'
    const renderer = {
        get currentDsl() { return current },
        async compile(dsl) { current = dsl; return {} },
    }
    const arrayOpts = Object.assign([], { maxEntries: 1 })
    const history = new EditHistory(renderer, arrayOpts)
    await history.commit('b', 'dsl')
    await history.commit('c', 'dsl')
    assert.equal(history.entries.length, 2, 'array options must not clamp maxEntries to 1')

    const freshRenderer = {
        currentDsl: 'a',
        async compile(dsl) { freshRenderer.currentDsl = dsl; return {} },
    }
    const replayHistory = new EditHistory(freshRenderer)
    const arrayEntry = Object.assign([], { revision: 1, route: 'dsl', before: 'a', after: 'b' })
    await assert.rejects(() => replayHistory.replay([arrayEntry]), /Invalid edit history chain/)
})

test('createPointView rejects array pipeline/resource and ignores inherited or sparse consumer entries', () => {
    const resource = {
        id: 'p0',
        disposed: false,
        ownerStep: 0,
        consumers: [],
        budget: {
            assertCanAdmit() {},
            transaction() {},
            updateHandle() {},
            releaseOwner() {},
        },
        _views: new Set(),
    }
    const arrayPipeline = Object.assign([], {
        getPointResource: () => resource,
    })
    assert.throws(
        () => createPointView(arrayPipeline, resource),
        /Expected an attached point resource/
    )

    const arrayResource = Object.assign([], resource)
    const pipeline = {
        getPointResource: (id) => (id === arrayResource.id ? arrayResource : null),
        graph: { stepStateKeys: {} },
    }
    assert.throws(
        () => createPointView(pipeline, arrayResource),
        /Expected an attached point resource/
    )

    const consumerProto = { op: 'render.pointsBillboardRender', step: 1 }
    const inheritedConsumerResource = {
        ...resource,
        consumers: [Object.create(consumerProto)],
    }
    const pipeline2 = {
        getPointResource: () => inheritedConsumerResource,
        graph: {
            stepStateKeys: {
                1: {
                    shared: {
                        s: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' },
                    },
                },
            },
        },
    }
    assert.throws(
        () => createPointView(pipeline2, inheritedConsumerResource),
        /Select one pointsBillboardRender consumer step/
    )

    withArrayPrototypePollution('0', consumerProto, () => {
        const sparseConsumers = new Array(1)
        const sparseResource = { ...resource, consumers: sparseConsumers }
        const pipeline3 = {
            getPointResource: () => sparseResource,
            graph: pipeline2.graph,
        }
        assert.throws(
            () => createPointView(pipeline3, sparseResource),
            /Select one pointsBillboardRender consumer step/
        )
    })
})

test('sampling radius needs a declared binding even when globals are omitted', () => {
    assert.equal(validateSamplingRadius({ param: 'radius' })[0]?.code, 'unknown-binding')
    assert.deepEqual(validateSamplingRadius({ param: 'radius' }, { radius: {} }), [])
})

test('stage includes report unterminated comments in stages and shared files', () => {
    for (const language of ['glsl', 'wgsl']) {
        const stagePath = 'stage.' + language
        const file = 'shared/common.' + language
        const open = language === 'wgsl' ? '/* outer /* inner */' : '/* open'
        const source = '// /* ignored\n' + open
        const direct = resolveStageIncludes({ stagePath, source, language })
        assert.equal(direct.diagnostics[0]?.code, 'unterminated-comment')
        assert.equal(direct.diagnostics[0]?.path, stagePath)
        const nested = resolveStageIncludes({
            stagePath, language, source: '#include "' + file + '"',
            declaredIncludes: [file], fileMap: new Map([[file, new TextEncoder().encode(source)]])
        })
        assert.equal(nested.diagnostics[0]?.code, 'unterminated-comment')
        assert.equal(nested.diagnostics[0]?.path, file)
        assert.deepEqual(resolveStageIncludes({ stagePath, source: source + ' */', language }).diagnostics, [])
    }
})

test('validateSamplingRadius ignores inherited fields and rejects sparse combine arrays under prototype pollution', () => {
    const pxWithInheritedRenderScale = Object.assign(
        Object.create({ renderScale: 'not-a-boolean' }),
        { px: 4 }
    )
    assert.deepEqual(validateSamplingRadius(pxWithInheritedRenderScale), [])

    const paramWithInheritedBounds = Object.assign(
        Object.create({ min: -5, max: 'bad', abs: 'bad', scale: 'bad' }),
        { param: 'radius' }
    )
    assert.deepEqual(validateSamplingRadius(paramWithInheritedBounds, { radius: {} }), [])

    withArrayPrototypePollution('1', { px: 2 }, () => {
        const sparseMax = [{ px: 1 }]
        sparseMax.length = 2
        const diags = validateSamplingRadius({ max: sparseMax })
        assert.ok(
            diags.some((d) => d.path === 'samplingRadius.max.1' && d.code === 'invalid-value'),
            `expected invalid-value at samplingRadius.max.1, got ${JSON.stringify(diags)}`
        )
    })
})

test('validateDeclaredIncludes rejects sparse include array holes under prototype pollution', () => {
    withArrayPrototypePollution('1', 'shared/b.glsl', () => {
        const sparseIncludes = ['shared/a.glsl']
        sparseIncludes.length = 2
        const diagnostics = []
        const valid = validateDeclaredIncludes(sparseIncludes, diagnostics)
        assert.deepEqual(valid, ['shared/a.glsl'])
        assert.ok(
            diagnostics.some((d) => d.path === 'includes.1' && d.code === 'invalid-value'),
            `expected invalid-value at includes.1, got ${JSON.stringify(diagnostics)}`
        )
    })
})
