import assert from 'node:assert/strict'
import { correctiveBaselines } from './corrective_baselines.js'

const gpu = (renderer, model) => ({ renderer, vendor: 'apple', architecture: 'metal-3', device: '0x0000', description: model, hostGpus: [{ model, vendor: 'sppci_vendor_Apple' }] })
const m4 = correctiveBaselines(gpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)', 'Apple M4'))
assert.equal(m4.mosaic, '61509a17ea7fedb5dee2635c00417080940d1b4af564f70e0070c7756fa220f4')
assert.equal(m4.plasticDefault, 'a2553a928da58a3a8513306d6c2b9420bf31eef4fdb51687e8dc1b9c6e2f3ccc')
assert.equal(m4.halftoneLine, 'fb86bd7a3899400c8b3fc7017a53ded8ae4efe784ac43bd0fed8ad0717ebc152')
assert.equal(m4.paperWebGPU, '1f6509f7670feec141e058ce8aea51b977df26793875c7a1df3f7cd35aa15318')
for (const unknown of [
    gpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)'),
    gpu('unknown'),
    { ...gpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'Apple M2'), vendor: 'unknown' },
    { ...gpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'Apple M2'), architecture: 'metal-4' },
    { ...gpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'Apple M2'), device: 'unverified-other-device' },
    { ...gpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'Apple M2'), description: 'unverified-other-device' },
    { ...gpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'Apple M2'), hostGpus: [] },
    { ...gpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'Apple M2'), hostGpus: [{ model: 'Apple M4', vendor: 'sppci_vendor_Apple' }] },
    { ...gpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'Apple M2'), hostGpus: [{ model: 'Apple M2', vendor: 'sppci_vendor_Apple' }, { model: 'Other', vendor: 'other' }] },
    {}, null
]) {
    assert.throws(() => correctiveBaselines(unknown), /Unsupported GPU/, 'unknown hardware fails closed')
}
console.log('Corrective pixel baseline selection passed')
