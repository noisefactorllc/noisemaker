import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { EmitterSet } from '../src/rendering/gi-emitters.js'
import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'
import { mat4 } from '../src/scene/linalg.js'

function detachTypedArray(Ctor, values, spoofLength) {
    const view = new Ctor(values)
    view.buffer.transfer()
    if (spoofLength !== undefined) {
        Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
    }
    return view
}

function makeShrunkRabTypedArray(Ctor, values, spoofLength) {
    const bpe = Ctor.BYTES_PER_ELEMENT
    const rab = new ArrayBuffer(bpe + values.length * bpe, { maxByteLength: bpe + values.length * bpe })
    const view = new Ctor(rab, bpe, values.length)
    view.set(values)
    rab.resize(0)
    if (spoofLength !== undefined) {
        Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
    }
    return view
}

test('gi-emitters.js caches loop lengths, guards detached/OOB/spoofed vectors, and snapshots instances & origin', () => {
    const world = mat4.create()
    const baseMat = {
        emission: 2,
        baseColor: new Float32Array([0.5, 0.25, 0.125]),
    }
    const makeBox = (id, materialId = 'm') => ({
        id,
        meshType: 'box',
        meshParams: { size: [2, 2, 2] },
        materialId,
        getWorldMatrix: () => world,
    })

    // 1. Growing meshNodes array during getter read must stop at initial length.
    const node0 = makeBox('b0')
    const meshNodes = [node0]
    Object.defineProperty(meshNodes, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (meshNodes.length < 3) meshNodes.push(makeBox('extra'))
            return node0
        },
    })
    const set = new EmitterSet()
    set.collect(meshNodes, { m: baseMat }, [0, 0, 0])
    assert.equal(set.count, 1)

    // 2. Growing node.instances array during getter read must stop at initial length and read node.instances once.
    const inst0 = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
    const instances = [inst0]
    Object.defineProperty(instances, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (instances.length < 3) instances.push({ position: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })
            return inst0
        },
    })
    let instancesReads = 0
    const instancedNode = {
        id: 'inst',
        meshType: 'box',
        meshParams: { size: [2, 2, 2] },
        materialId: 'm',
        getWorldMatrix: () => world,
        get instances() {
            instancesReads++
            return instancesReads === 1 ? instances : []
        },
    }
    set.collect([instancedNode], { m: baseMat }, [0, 0, 0])
    assert.equal(instancesReads, 1)
    assert.equal(set.count, 1)
    assert.equal(set.copies(instancedNode).length, 1)
    assert.equal(set.copies(instancedNode)[0], 1)

    // 3. Detached / shrunk-RAB OOB / spoofed-length Float32Array baseColor falls back to WHITE [1, 1, 1] cleanly.
    const badColors = [
        detachTypedArray(Float32Array, [0.2, 0.3, 0.4], 3),
        makeShrunkRabTypedArray(Float32Array, [0.2, 0.3, 0.4], 3),
        Object.defineProperty(new Float32Array([0.2, 0.3]), 'length', { value: 3, configurable: true }),
    ]
    for (const badColor of badColors) {
        const s = new EmitterSet()
        s.collect([makeBox('b')], { m: { emission: 1, baseColor: badColor } }, [0, 0, 0])
        assert.equal(s.count, 1)
        // Row 1 holds color * strength (strength = 1 for unit box emission 1) -> fallback WHITE [1, 1, 1]
        assert.deepEqual([...s.data.subarray(64 * 4, 64 * 4 + 3)], [1, 1, 1])
    }

    // 4. Valid SharedArrayBuffer + throwing own length getter Float32Array baseColor still works.
    const sabColor = new Float32Array(new SharedArrayBuffer(12))
    sabColor.set([0.25, 0.5, 0.75])
    Object.defineProperty(sabColor, 'length', {
        get() {
            throw new Error('length getter should not run on TypedArray')
        },
        configurable: true,
    })
    const s2 = new EmitterSet()
    s2.collect([makeBox('b')], { m: { emission: 1, baseColor: sabColor } }, [0, 0, 0])
    assert.deepEqual([...s2.data.subarray(64 * 4, 64 * 4 + 3)], [0.25, 0.5, 0.75])

    // 5. relativeTo snapshots origin once even across multiple emitters.
    const originReads = [0, 0, 0]
    const origin = [1, 2, 3]
    for (let k = 0; k < 3; k++) {
        const v = origin[k]
        Object.defineProperty(origin, k, {
            enumerable: true,
            configurable: true,
            get() {
                originReads[k]++
                return originReads[k] === 1 ? v : Number.NaN
            },
        })
    }
    const s3 = new EmitterSet()
    s3.collect([makeBox('b1'), makeBox('b2')], { m: baseMat }, [0, 0, 0])
    const out = new Float32Array(s3.data.length)
    s3.relativeTo(origin, out)
    assert.deepEqual(originReads, [1, 1, 1])
    assert.deepEqual([...out.subarray(0, 3)], [-1, -2, -3])
    assert.deepEqual([...out.subarray(4, 7)], [-1, -2, -3])
})

test('binding-specs.js caches loop lengths, guards detached/shrunk-RAB/spoofed views, and reads dir/world once', () => {
    // 1. Growing bindings array stops at initial length.
    const badBinding = { target: { _position: [Number.NaN, 0, 0] }, kind: 'transform', channel: 'position', index: 0 }
    const okBinding = { target: { _position: [1, 2, 3] }, kind: 'transform', channel: 'position', index: 0 }
    const bindings = [okBinding]
    Object.defineProperty(bindings, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (bindings.length < 2) bindings.push(badBinding)
            return okBinding
        },
    })
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(null, bindings))

    // 2. Growing vector channel array stops at initial length.
    const vec = [1, 2]
    Object.defineProperty(vec, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (vec.length < 3) vec.push(Number.NaN)
            return 1
        },
    })
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(null, [{
        target: { uvScale: vec },
        kind: 'vector',
        channel: 'uvScale',
        index: 0,
    }]))

    // 3. Shrunk-RAB OOB, detached, and spoofed-length TypedArray parent world matrices fail cleanly with RangeError.
    const identity = Array.from(mat4.create())
    const badWorlds = [
        detachTypedArray(Float32Array, identity, 16),
        makeShrunkRabTypedArray(Float32Array, identity, 16),
        Object.defineProperty(new Float32Array(15), 'length', { value: 16, configurable: true }),
        runInNewContext('(() => { const rab = new ArrayBuffer(68, { maxByteLength: 68 }); const v = new Float32Array(rab, 4, 16); rab.resize(0); return v })()'),
    ]
    for (const badWorld of badWorlds) {
        const target = { _scale: [1, 1, 1], children: [{}], getWorldMatrix: () => badWorld }
        assert.throws(() => validateEvaluatedSceneBindings(null, [{
            target,
            kind: 'transform',
            channel: 'scale',
            index: 0,
        }]), RangeError)
    }

    // 4. SharedArrayBuffer + throwing own buffer/length getter TypedArray parent world matrix succeeds cleanly.
    const sabWorld = new Float32Array(new SharedArrayBuffer(64))
    sabWorld.set(identity)
    Object.defineProperty(sabWorld, 'buffer', {
        get() {
            throw new Error('buffer getter must not run')
        },
        configurable: true,
    })
    Object.defineProperty(sabWorld, 'length', {
        get() {
            throw new Error('length getter must not run')
        },
        configurable: true,
    })
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(null, [{
        target: { _scale: [1, 1, 1], children: [{}], getWorldMatrix: () => sabWorld },
        kind: 'transform',
        channel: 'scale',
        index: 0,
    }]))

    // 5. assertNonZeroDirection reads dir elements once (including the bound index itself!).
    let dir0Reads = 0
    const flappyDir = [1, 0, 0]
    Object.defineProperty(flappyDir, 0, {
        enumerable: true,
        configurable: true,
        get() {
            dir0Reads++
            return dir0Reads === 1 ? 1 : 0
        },
    })
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(null, [{
        target: { direction: flappyDir },
        kind: 'light-vector',
        channel: 'direction',
        index: 0,
    }]))
    assert.equal(dir0Reads, 1)

    // 6. assertNonSingularParent snapshots Array world matrix once (flappy getter cannot make invert see NaN/0).
    let w0Reads = 0
    const flappyWorld = Array.from(identity)
    Object.defineProperty(flappyWorld, 0, {
        enumerable: true,
        configurable: true,
        get() {
            w0Reads++
            return w0Reads === 1 ? 1 : 0
        },
    })
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(null, [{
        target: { _scale: [1, 1, 1], children: [{}], getWorldMatrix: () => flappyWorld },
        kind: 'transform',
        channel: 'scale',
        index: 0,
    }]))
    assert.equal(w0Reads, 1)

    // 7. Multiple light-vector direction bindings on one target reuse the validated direction snapshot
    //    (each component and target.direction are read at most once per validateEvaluatedSceneBindings call).
    let multiDir1Reads = 0
    const multiDir = [1, 0, 0]
    Object.defineProperty(multiDir, 1, {
        enumerable: true,
        configurable: true,
        get() {
            multiDir1Reads++
            return multiDir1Reads === 1 ? 0 : Number.NaN
        },
    })
    const multiTarget = { direction: multiDir }
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(
        null,
        [0, 1].map(index => ({ target: multiTarget, kind: 'light-vector', channel: 'direction', index }))
    ))
    assert.equal(multiDir1Reads, 1)

    let targetDirReads = 0
    const compReads = [0, 0, 0, 0]
    const fullDir = [1, 0, 0, 5]
    for (let k = 0; k < 4; k++) {
        const val = fullDir[k]
        Object.defineProperty(fullDir, k, {
            enumerable: true,
            configurable: true,
            get() {
                compReads[k]++
                return compReads[k] === 1 ? val : Number.NaN
            },
        })
    }
    const getterTarget = {
        get direction() {
            targetDirReads++
            return targetDirReads === 1 ? fullDir : [Number.NaN, 0, 0]
        },
    }
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(
        null,
        [3, 1, 0, 2, 1, 3].map(index => ({ target: getterTarget, kind: 'light-vector', channel: 'direction', index }))
    ))
    assert.equal(targetDirReads, 1)
    assert.deepEqual(compReads, [1, 1, 1, 1])

    // Invalid component on first read still throws RangeError.
    assert.throws(() => validateEvaluatedSceneBindings(
        null,
        [0, 1].map(index => ({ target: { direction: [1, Number.NaN, 0] }, kind: 'light-vector', channel: 'direction', index }))
    ), RangeError)
})
