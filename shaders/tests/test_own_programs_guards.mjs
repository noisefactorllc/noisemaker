import assert from 'node:assert/strict'
import test from 'node:test'

import { GiLightingPrograms, OwnPrograms } from '../src/rendering/own-programs.js'

test('OwnPrograms reads backend.programs and programs.get once per call and snapshots release against reentrancy', () => {
    const map = new Map()
    let programsReads = 0
    let getReads = 0
    const trackedPrograms = {
        get get() {
            getReads += 1
            return (id) => map.get(id)
        }
    }
    const backend = {
        get programs() {
            programsReads += 1
            return trackedPrograms
        }
    }

    const own = new OwnPrograms(backend)
    for (const id of ['p0', 'p1', 'p2']) {
        const batch = { specs: new Map(), accept: [] }
        own.plan(batch, id, {}, 1)
        map.set(id, { id })
        batch.accept[0]()
    }
    assert.equal(programsReads, 3)
    assert.equal(getReads, 3)

    programsReads = 0
    getReads = 0
    assert.equal(own.has('p0', 1), true)
    assert.equal(programsReads, 1)
    assert.equal(getReads, 1)

    programsReads = 0
    getReads = 0
    const released = []
    own.release((id) => {
        released.push(id)
        map.delete(id)
        if (id === 'p0') {
            own.release((dup) => released.push(`reentrant:${dup}`))
            const freshBatch = { specs: new Map(), accept: [] }
            own.plan(freshBatch, 'fresh', {}, 2)
            map.set('fresh', { id: 'fresh' })
            freshBatch.accept[0]()
        }
    })
    assert.deepEqual(released, ['p0', 'p1', 'p2'])
    assert.equal(programsReads, 2, 'release reads backend.programs once plus once for reentrant plan accept')
    assert.equal(getReads, 2, 'release reads programs.get once plus once for reentrant plan accept')
    assert.equal(own.has('fresh', 2), true, 'reentrantly installed program survives outer release')
})

test('OwnPrograms ignores non-function programs.get and inherited Object.prototype.programs', () => {
    const ownBadGet = new OwnPrograms({ programs: { get: 42 } })
    const batch = { specs: new Map(), accept: [] }
    ownBadGet.plan(batch, 'p0', {}, 1)
    assert.doesNotThrow(() => batch.accept[0]())
    assert.equal(ownBadGet.has('p0', 1), true)

    Object.prototype.programs = new Map([['p0', { foreign: true }]])
    try {
        const ownPlain = new OwnPrograms({})
        const b = { specs: new Map(), accept: [] }
        ownPlain.plan(b, 'p0', {}, 1)
        b.accept[0]()
        assert.equal(ownPlain.has('p0', 1), true)
    } finally {
        delete Object.prototype.programs
    }
})

test('GiLightingPrograms reads backend.programs, programs.get, programs.delete, and releaseProgram at most once per operation', () => {
    const map = new Map()
    let programsReads = 0
    let getReads = 0
    let deleteReads = 0
    let releasePropReads = 0
    const releasedPrograms = []
    const trackedPrograms = {
        get get() {
            getReads += 1
            return (id) => map.get(id)
        },
        get delete() {
            deleteReads += 1
            return (id) => map.delete(id)
        }
    }
    const backend = {
        get programs() {
            programsReads += 1
            return trackedPrograms
        },
        get releaseProgram() {
            releasePropReads += 1
            return (program) => {
                releasedPrograms.push(program)
            }
        }
    }

    const gi = new GiLightingPrograms(backend, 'gi_guard', GiLightingPrograms.nextGeneration())
    const runBatch = (counts, shadowed) => {
        const batch = { specs: new Map(), accept: [] }
        for (const count of counts) {
            gi.plan(batch, count, shadowed, () => `src ${count}`, [])
        }
        for (const [id, spec] of batch.specs) map.set(id, spec)
        for (const accept of batch.accept) accept()
    }

    runBatch([1, 2, 3], false)
    assert.equal(programsReads, 1, 'miss plan reads 0 times; install reads backend.programs once')
    assert.equal(getReads, 1, 'install reads programs.get once across all pending entries')
    assert.equal(deleteReads, 0, 'no evictions should not read programs.delete')
    assert.equal(releasePropReads, 0, 'no evictions should not read backend.releaseProgram')

    programsReads = 0
    getReads = 0
    const hitBatch = { specs: new Map(), accept: [] }
    assert.equal(gi.plan(hitBatch, 1, false, () => assert.fail('should hit cache'), []), false)
    assert.equal(programsReads, 1)
    assert.equal(getReads, 1)

    programsReads = 0
    getReads = 0
    deleteReads = 0
    releasePropReads = 0
    runBatch([4, 5], true)
    assert.equal(releasedPrograms.length, 3)
    assert.equal(programsReads, 1)
    assert.equal(getReads, 1)
    assert.equal(deleteReads, 1)
    assert.equal(releasePropReads, 1)

    programsReads = 0
    getReads = 0
    const releasedIds = []
    gi.release((id) => {
        releasedIds.push(id)
        map.delete(id)
        if (releasedIds.length === 1) {
            gi.release((dup) => releasedIds.push(`reentrant:${dup}`))
        }
    })
    assert.equal(releasedIds.length, 2)
    assert.equal(programsReads, 1)
    assert.equal(getReads, 1)
})

test('GiLightingPrograms tolerates non-function programs.get/delete/releaseProgram and bounded eviction under reentrancy', () => {
    const badBackend = { programs: { get: 7, delete: 9 }, releaseProgram: 11 }
    const giBad = new GiLightingPrograms(badBackend, 'gi_bad', GiLightingPrograms.nextGeneration())
    const b1 = { specs: new Map(), accept: [] }
    giBad.plan(b1, 1, false, () => 's1', [])
    assert.doesNotThrow(() => b1.accept[0]())
    assert.doesNotThrow(() => giBad.release(() => {}))

    const map = new Map()
    let releaseCalls = 0
    const giRe = new GiLightingPrograms({
        programs: map,
        releaseProgram() {
            releaseCalls += 1
            if (releaseCalls === 1) {
                // Reentrantly grow _variants during eviction; eviction must remain bounded
                giRe._variants.set(999, { id: 'reentrant', program: { id: 'reentrant' } })
            }
        }
    }, 'gi_re', GiLightingPrograms.nextGeneration())

    const first = { specs: new Map(), accept: [] }
    giRe.plan(first, 1, false, () => 's1', [])
    giRe.plan(first, 2, false, () => 's2', [])
    for (const [id, spec] of first.specs) map.set(id, spec)
    first.accept[0]()

    const second = { specs: new Map(), accept: [] }
    giRe.plan(second, 3, true, () => 's3', [])
    for (const [id, spec] of second.specs) map.set(id, spec)
    assert.doesNotThrow(() => second.accept[0]())
    assert.equal(releaseCalls, 2)
    assert.equal(giRe._variants.has(3), true)
    assert.equal(giRe._variants.has(999), true)

    // Subclass prototype getters/methods remain supported while plain-object Object.prototype pollution is ignored.
    class MockBackend {
        constructor() {
            this._map = new Map()
            this.released = []
        }
        get programs() {
            return this._map
        }
        releaseProgram(program) {
            this.released.push(program)
        }
    }
    const subBackend = new MockBackend()
    const giSub = new GiLightingPrograms(subBackend, 'gi_sub', GiLightingPrograms.nextGeneration())
    const s1 = { specs: new Map(), accept: [] }
    giSub.plan(s1, 1, false, () => 'a', [])
    for (const [id, spec] of s1.specs) subBackend._map.set(id, spec)
    s1.accept[0]()
    const s2 = { specs: new Map(), accept: [] }
    giSub.plan(s2, 2, true, () => 'b', [])
    for (const [id, spec] of s2.specs) subBackend._map.set(id, spec)
    s2.accept[0]()
    assert.equal(subBackend.released.length, 1)

    let pollutedReleases = 0
    let pollutedGets = 0
    class BareBackend {
        constructor() {
            this.programs = new Map()
        }
    }
    Object.prototype.programs = new Map([['gi_plain@1', { foreign: true }]])
    Object.prototype.releaseProgram = () => { pollutedReleases += 1 }
    Object.prototype.get = () => { pollutedGets += 1; return { foreign: true } }
    try {
        const giPlain = new GiLightingPrograms({}, 'gi_plain', 1)
        const p1 = { specs: new Map(), accept: [] }
        giPlain.plan(p1, 1, false, () => 'a', [])
        p1.accept[0]()
        const p2 = { specs: new Map(), accept: [] }
        giPlain.plan(p2, 2, true, () => 'b', [])
        p2.accept[0]()
        assert.equal(pollutedReleases, 0)

        const bare = new BareBackend()
        const giBare = new GiLightingPrograms(bare, 'gi_bare', GiLightingPrograms.nextGeneration())
        const b1 = { specs: new Map(), accept: [] }
        giBare.plan(b1, 1, false, () => 'a', [])
        for (const [id, spec] of b1.specs) bare.programs.set(id, spec)
        b1.accept[0]()
        const b2 = { specs: new Map(), accept: [] }
        giBare.plan(b2, 2, true, () => 'b', [])
        for (const [id, spec] of b2.specs) bare.programs.set(id, spec)
        b2.accept[0]()
        assert.equal(pollutedReleases, 0)

        const ownEmptyPrograms = new OwnPrograms({ programs: {} })
        const ob = { specs: new Map(), accept: [] }
        ownEmptyPrograms.plan(ob, 'p0', {}, 1)
        ob.accept[0]()
        assert.equal(ownEmptyPrograms.has('p0', 1), true)
        assert.equal(pollutedGets, 0)
    } finally {
        delete Object.prototype.programs
        delete Object.prototype.releaseProgram
        delete Object.prototype.get
    }
})
