import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import { VolumeNode } from '../src/scene/volume-node.js'
import { EmitterSet, meanSurfaceKey } from '../src/rendering/gi-emitters.js'
import { mat4 } from '../src/scene/linalg.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(proto, key)])
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const desc = descriptors[key]
        const isPropDesc = desc && typeof desc === 'object' && !ArrayBuffer.isView(desc) &&
            (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set') || Object.hasOwn(desc, 'value'))
        Object.defineProperty(proto, key, isPropDesc
            ? { configurable: true, ...desc }
            : { value: desc, writable: true, enumerable: false, configurable: true })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const entry = saved[i]
            const key = entry[0]
            const prev = entry[1]
            if (prev === undefined) {
                delete proto[key]
            } else {
                Object.defineProperty(proto, key, prev)
            }
        }
    }
}

function makeStubCam() {
    return {
        _position: [0, 0, 5],
        getViewMatrix: () => mat4.create(),
        getProjectionMatrix: () => mat4.create(),
    }
}

function makeStubMeshRenderer() {
    return {
        getGeometry: () => ({ meshId: 'box_0', vertexCount: 36, texWidth: 6 }),
    }
}

test('volume-renderer.js: rejects cross-realm ArrayBuffer views as meshRenderer, camera, geometry, node, materials, pbr, and opts', () => {
    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.getGeometry = () => ({ meshId: "box_0", vertexCount: 36, texWidth: 6 });
        a.getViewMatrix = () => new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
        a.getProjectionMatrix = () => new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
        a.getWorldMatrix = () => new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
        a.meshId = "box_0"; a.vertexCount = 36; a.texWidth = 6;
        a.materialId = "m"; a.surface = "vol0";
        a.m = a; a.baseColor = [0.2, 0.3, 0.4]; a.emission = 5; a.pbr = a; a.metallic = 0.8; a.roughness = 0.2;
        a.passId = "spoof"; a.firstClear = true;
        a;
    `)
    const node = new VolumeNode({ surface: 'vol0', material: 'm' })
    const vrBadMesh = new VolumeRenderer(foreignView)
    assert.throws(() => vrBadMesh.buildVolumePasses([node], {}, makeStubCam(), 64, 64), TypeError)

    const vr = new VolumeRenderer(makeStubMeshRenderer())
    assert.throws(() => vr.buildVolumePasses([node], {}, foreignView, 64, 64), TypeError)

    const vrBadGeom = new VolumeRenderer({ getGeometry: () => foreignView })
    assert.throws(() => vrBadGeom.buildVolumePasses([node], {}, makeStubCam(), 64, 64), TypeError)

    const passesNodeView = vr.buildVolumePasses([foreignView], {}, makeStubCam(), 64, 64)
    assert.equal(passesNodeView.length, 0)

    const passesMatView = vr.buildVolumePasses([node], foreignView, makeStubCam(), 64, 64, foreignView)
    assert.equal(passesMatView.length, 1)
    assert.equal(passesMatView[0].id, 'scene_gbuf_pass')
    assert.equal(passesMatView[0].clear, false)
    assert.equal(passesMatView[0].uniforms.u_hasMaterial, 0)
    assert.equal(passesMatView[0].uniforms.u_emissionStrength, 0)

    const passesPbrView = vr.buildVolumePasses([node], { m: { pbr: foreignView, emission: 2 } }, makeStubCam(), 64, 64)
    assert.equal(passesPbrView[0].uniforms.u_metallic, 0)
    assert.equal(passesPbrView[0].uniforms.u_roughness, 1)
})

test('gi-emitters.js: rejects cross-realm ArrayBuffer views, ignores Object.prototype node/material fields, and survives Array.prototype[0] setter pollution', () => {
    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.albedoSurface = "o1";
        a.emission = 5;
        a.materialId = "m";
        a.meshType = "box";
        a.meshParams = { size: [2, 2, 2] };
        a.getWorldMatrix = () => new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
        a.m = a;
        a;
    `)
    assert.equal(meanSurfaceKey(foreignView, foreignView), null)

    const set1 = new EmitterSet()
    set1.collect([foreignView], { m: { emission: 5 } }, [0, 0, 0])
    assert.equal(set1.count, 0)

    const boxNode = {
        id: 'b0',
        materialId: 'm',
        meshType: 'box',
        meshParams: { size: [2, 2, 2] },
        getWorldMatrix: () => mat4.create(),
    }
    set1.collect([boxNode], foreignView, [0, 0, 0])
    assert.equal(set1.count, 0)
    set1.collect([boxNode], { m: foreignView }, [0, 0, 0])
    assert.equal(set1.count, 0)

    let protoCount = -1
    withPrototypePollutionSync(Object.prototype, {
        materialId: 'm',
        meshType: 'box',
        meshParams: { size: [2, 2, 2] },
        getWorldMatrix: () => mat4.create(),
        deform: true,
    }, () => {
        const s = new EmitterSet()
        s.collect([{}], { m: { emission: 2 } }, [0, 0, 0])
        protoCount = s.count
    })
    assert.equal(protoCount, 0)

    let pollutedCount = -1
    withPrototypePollutionSync(Array.prototype, {
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 999 } },
    }, () => {
        const s = new EmitterSet()
        s.collect([boxNode], { m: { emission: 2, baseColor: [0.25, 0.5, 0.75] } }, [0, 0, 0])
        pollutedCount = s.count
    })
    assert.equal(pollutedCount, 1)
})

test('gi-emitters.js: handles sparse/missing/detached origin and invalid/detached world matrices safely', () => {
    const boxNode = {
        id: 'b0',
        materialId: 'm',
        meshType: 'box',
        meshParams: { size: [2, 2, 2] },
        getWorldMatrix: () => mat4.create(),
    }
    const set = new EmitterSet()
    const detachedWorld = new Float32Array(16)
    detachedWorld.buffer.transfer()
    set.collect([{ ...boxNode, getWorldMatrix: () => detachedWorld }], { m: { emission: 2 } }, [0, 0, 0])
    assert.equal(set.count, 0)

    set.collect([{ id: 'b1', materialId: 'm', meshType: 'box' }], { m: { emission: 2 } }, [0, 0, 0])
    assert.equal(set.count, 0)

    let centreX = NaN
    withPrototypePollutionSync(Array.prototype, {
        0: 999,
    }, () => {
        const sparseOrigin = new Array(3)
        sparseOrigin[1] = 0
        sparseOrigin[2] = 0
        set.collect([boxNode], { m: { emission: 2 } }, sparseOrigin)
        centreX = set.data[0]
    })
    assert.equal(set.count, 1)
    assert.equal(centreX, 0)
})
