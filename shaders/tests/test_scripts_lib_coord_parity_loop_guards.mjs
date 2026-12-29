import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    classifyOrientation,
    cropImage,
    featureSimilarity,
    imageFeatures,
    meanAbsDiffRgb,
    orientationScores,
    remapCpuImage,
    remapOrientationScores,
    resizeImage,
    transformImage,
    wrapOverrideForDefinition,
} from '../../scripts/lib/w25-coordinates.mjs'
import {
    affectedParityEffectIds,
    computeParitySourceHash,
} from '../../scripts/lib/shader-parity.mjs'
import { computeDirectoryGitTreeId } from '../../scripts/lib/effects-tree.mjs'

function makeSolidImageWithGetters(width, height, rgb) {
    let widthReads = 0
    let heightReads = 0
    let dataReads = 0
    let elem0Reads = 0
    const rawData = new Array(width * height * 4).fill(0)
    for (let i = 0; i < rawData.length; i += 4) {
        rawData[i] = rgb[0]
        rawData[i + 1] = rgb[1]
        rawData[i + 2] = rgb[2]
        rawData[i + 3] = 255
    }
    Object.defineProperty(rawData, 0, {
        enumerable: true,
        configurable: true,
        get() {
            elem0Reads += 1
            return elem0Reads === 1 ? rgb[0] : Number.NaN
        },
    })
    const image = {
        get width() {
            widthReads += 1
            return widthReads === 1 ? width : -1
        },
        get height() {
            heightReads += 1
            return heightReads === 1 ? height : -1
        },
        get data() {
            dataReads += 1
            return dataReads === 1 ? rawData : null
        },
    }
    return {
        image,
        counts: () => ({ widthReads, heightReads, dataReads, elem0Reads }),
    }
}

test('w25-coordinates image helpers snapshot validated width, height, data, and array samples once', () => {
    {
        const { image, counts } = makeSolidImageWithGetters(2, 2, [40, 80, 120])
        const out = transformImage(image, 'authored')
        assert.equal(out.data[0], 40)
        assert.deepEqual(counts(), { widthReads: 1, heightReads: 1, dataReads: 1, elem0Reads: 1 })
    }
    {
        const { image, counts } = makeSolidImageWithGetters(2, 2, [50, 90, 130])
        const out = cropImage(image, 0, 0, 1, 1)
        assert.equal(out.data[0], 50)
        assert.deepEqual(counts(), { widthReads: 1, heightReads: 1, dataReads: 1, elem0Reads: 1 })
    }
    {
        const { image, counts } = makeSolidImageWithGetters(2, 2, [60, 100, 140])
        const out = resizeImage(image, 1, 1)
        assert.equal(out.data[0], 60)
        assert.deepEqual(counts(), { widthReads: 1, heightReads: 1, dataReads: 1, elem0Reads: 1 })
    }
    {
        const { image: a, counts: countsA } = makeSolidImageWithGetters(2, 2, [10, 20, 30])
        const { image: b, counts: countsB } = makeSolidImageWithGetters(2, 2, [10, 20, 30])
        assert.equal(meanAbsDiffRgb(a, b), 0)
        assert.deepEqual(countsA(), { widthReads: 1, heightReads: 1, dataReads: 1, elem0Reads: 1 })
        assert.deepEqual(countsB(), { widthReads: 1, heightReads: 1, dataReads: 1, elem0Reads: 1 })
    }
    {
        const { image, counts } = makeSolidImageWithGetters(2, 2, [70, 110, 150])
        const feat = imageFeatures(image)
        assert.equal(feat.channels[0][0], 70)
        assert.deepEqual(counts(), { widthReads: 1, heightReads: 1, dataReads: 1, elem0Reads: 1 })
    }
})

test('w25-coordinates remapCpuImage validates callback and own mapped fields and reads srcImage once', () => {
    const validSrc = { width: 2, height: 2, data: new Uint8Array(16).fill(255) }
    assert.throws(() => remapCpuImage(validSrc, 'not-a-fn'), TypeError)
    assert.throws(
        () => remapCpuImage(validSrc, () => Object.create({ u: 0.5, v: 0.5, whiteMix: 0 })),
        RangeError
    )
    const { image, counts } = makeSolidImageWithGetters(2, 2, [80, 120, 160])
    const remapped = remapCpuImage(image, (u, v) => ({ u, v }))
    assert.equal(remapped.data[0], 80)
    assert.deepEqual(counts(), { widthReads: 1, heightReads: 1, dataReads: 1, elem0Reads: 1 })
})

test('w25-coordinates featureSimilarity, orientationScores, remapOrientationScores, classifyOrientation, and wrapOverrideForDefinition read getters once', () => {
    let ch0Reads = 0
    const chArr = [1, 2, 3, 4]
    Object.defineProperty(chArr, 0, {
        enumerable: true,
        configurable: true,
        get() {
            ch0Reads += 1
            return ch0Reads === 1 ? 1 : Number.NaN
        },
    })
    let channelsPropReads = 0
    let edgePropReads = 0
    const featA = {
        width: 2,
        height: 2,
        get channels() {
            channelsPropReads += 1
            return channelsPropReads === 1 ? [chArr] : null
        },
        get edge() {
            edgePropReads += 1
            return edgePropReads === 1 ? new Float32Array([0, 1, 2, 3]) : null
        },
    }
    const featB = {
        width: 2,
        height: 2,
        channels: [new Float32Array([1, 2, 3, 4])],
        edge: new Float32Array([0, 1, 2, 3]),
    }
    assert.equal(featureSimilarity(featA, featB), 1)
    assert.equal(ch0Reads, 1)
    assert.equal(channelsPropReads, 1)
    assert.equal(edgePropReads, 1)

    let obsChannelsReads = 0
    const obsFeat = {
        width: 2,
        height: 2,
        get channels() {
            obsChannelsReads += 1
            return obsChannelsReads === 1 ? [new Float32Array([1, 2, 3, 4])] : null
        },
        edge: new Float32Array([0, 1, 2, 3]),
    }
    const scores = orientationScores(obsFeat, featB)
    assert.equal(scores.authored, 1)
    assert.equal(obsChannelsReads, 1)

    const { image: refImg, counts: refCounts } = makeSolidImageWithGetters(2, 2, [20, 40, 60])
    const remapScores = remapOrientationScores(featB, refImg, img => img)
    assert.equal(typeof remapScores.authored, 'number')
    assert.deepEqual(refCounts(), { widthReads: 1, heightReads: 1, dataReads: 1, elem0Reads: 1 })

    let authoredReads = 0
    let mirrorReads = 0
    const scoreObj = {
        get authored() {
            authoredReads += 1
            return authoredReads === 1 ? 0.9 : 0.0
        },
        get mirrorX() {
            mirrorReads += 1
            return mirrorReads === 1 ? 0.1 : 1.0
        },
    }
    assert.equal(classifyOrientation(scoreObj), 'upright')
    assert.equal(authoredReads, 1)
    assert.equal(mirrorReads, 1)

    assert.equal(
        wrapOverrideForDefinition({
            namespace: 'filter',
            func: 'demo',
            globals: { wrap: { choices: { mirror: 0, clamp: undefined, repeat: 1 } } },
        }),
        'repeat'
    )
})

test('shader-parity ignores sparse files under Array.prototype pollution and reads parityCase.effects and options.effectsRoot once', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-shader-parity-guard-'))
    try {
        const effectsRoot = path.join(tmpRoot, 'effects')
        const effDir = path.join(effectsRoot, 'synth/demo')
        fs.mkdirSync(path.join(effDir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(effDir, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(effDir, 'definition.js'), 'export default {}\n')
        fs.writeFileSync(path.join(effDir, 'glsl/main.glsl'), 'void main() {}\n')
        fs.writeFileSync(path.join(effDir, 'wgsl/main.wgsl'), '@fragment fn main() -> @location(0) vec4f { return vec4f(0.0); }\n')
        fs.writeFileSync(path.join(effDir, 'parity-case.json'), JSON.stringify({
            schemaVersion: 1,
            effects: ['synth/demo'],
            dsl: 'search synth\ndemo().write(o0)\nrender(o0)',
            surface: 'o0',
            resolution: [16, 16],
            epsilon: 0,
            requireColorVariation: false,
        }))

        const effectsTreeId = computeDirectoryGitTreeId(effectsRoot).treeId
        const sparseFiles = new Array(2)
        sparseFiles[1] = 'unrelated.txt'
        const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0')
        Object.defineProperty(Array.prototype, '0', {
            value: 'shaders/shared/fake.glsl',
            configurable: true,
            writable: true,
        })
        let affected
        try {
            affected = affectedParityEffectIds(tmpRoot, sparseFiles, { effectsRoot, effectsTreeId })
        } finally {
            if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
            else delete Array.prototype[0]
        }
        assert.deepEqual(affected, [])

        let effectsReads = 0
        const parityCase = {
            schemaVersion: 1,
            get effects() {
                effectsReads += 1
                return effectsReads === 1 ? ['synth/demo'] : []
            },
            dsl: 'search synth\ndemo().write(o0)\nrender(o0)',
            surface: 'o0',
            resolution: [16, 16],
            epsilon: 0,
            requireColorVariation: false,
        }
        let effectsRootReads = 0
        const opts = {
            get effectsRoot() {
                effectsRootReads += 1
                return effectsRootReads === 1 ? effectsRoot : '/nonexistent'
            },
            effectsTreeId,
        }
        const hash = computeParitySourceHash(tmpRoot, parityCase, opts)
        assert.match(hash, /^[0-9a-f]{64}$/)
        assert.equal(effectsReads, 1)
        assert.equal(effectsRootReads, 1)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
