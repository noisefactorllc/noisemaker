import { execFileSync } from 'node:child_process'

// Both backends use the same Metal device on these verified Apple GPUs.
const BASELINES = new Map([
    ['ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', {
        plasticDefault: 'c2dd9c18ec53919f94c921968dc3af3f0127acb5dd9bf817bb7975aaecccd8c3',
        halftoneLine: 'fb86bd7a3899400c8b3fc7017a53ded8ae4efe784ac43bd0fed8ad0717ebc152',
        mosaic: '61509a17ea7fedb5dee2635c00417080940d1b4af564f70e0070c7756fa220f4',
        paperWebGPU: '1f6509f7670feec141e058ce8aea51b977df26793875c7a1df3f7cd35aa15318'
    }],
    ['ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)', {
        plasticDefault: 'a2553a928da58a3a8513306d6c2b9420bf31eef4fdb51687e8dc1b9c6e2f3ccc',
        halftoneLine: 'fb86bd7a3899400c8b3fc7017a53ded8ae4efe784ac43bd0fed8ad0717ebc152',
        mosaic: '61509a17ea7fedb5dee2635c00417080940d1b4af564f70e0070c7756fa220f4',
        paperWebGPU: '1f6509f7670feec141e058ce8aea51b977df26793875c7a1df3f7cd35aa15318'
    }]
])

export function hostGpuInventory() {
    if (process.platform !== 'darwin') return []
    const report = JSON.parse(execFileSync('system_profiler', ['SPDisplaysDataType', '-json'], {
        encoding: 'utf8', timeout: 10000
    }))
    return (report.SPDisplaysDataType ?? []).map(device => ({
        model: device.sppci_model, vendor: device.spdisplays_vendor
    }))
}

function formatIdentity(identity) {
    if (typeof identity === 'symbol') return identity.toString()
    try {
        const serialized = JSON.stringify(identity, (_, value) => (typeof value === 'bigint' ? `${value}n` : value))
        if (serialized !== undefined) return serialized
    } catch {
        // Fall through for circular objects or throwing getters
    }
    try {
        return Object.prototype.toString.call(identity)
    } catch {
        return '[unformattable]'
    }
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function correctiveBaselines(identity) {
    if (!isPlainRecord(identity)) {
        throw new TypeError(`Unsupported GPU for exact corrective pixel baselines: ${formatIdentity(identity)}`)
    }
    const renderer = ownProp(identity, 'renderer')
    const vendor = ownProp(identity, 'vendor')
    const architecture = ownProp(identity, 'architecture')
    const device = ownProp(identity, 'device')
    const description = ownProp(identity, 'description')
    const model = renderer === 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)'
        ? 'Apple M2' : renderer === 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)'
            ? 'Apple M4' : undefined
    const host = ownProp(identity, 'hostGpus')
    const firstHost = Array.isArray(host) && host.length === 1 && Object.hasOwn(host, 0) ? host[0] : null
    if (vendor !== 'apple' || architecture !== 'metal-3' ||
        device !== '0x0000' || description !== model || !BASELINES.has(renderer) ||
        ownProp(firstHost, 'model') !== model ||
        ownProp(firstHost, 'vendor') !== 'sppci_vendor_Apple') {
        throw new Error(`Unsupported GPU for exact corrective pixel baselines: ${formatIdentity(identity)}`)
    }
    return { ...BASELINES.get(renderer) }
}
