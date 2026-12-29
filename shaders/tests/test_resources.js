import { analyzeLiveness, allocateResources } from '../src/runtime/resources.js'

let failed = 0

function test(name, fn) {
    try {
        console.log(`Running test: ${name}`)
        fn()
        console.log(`PASS: ${name}`)
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e)
        failed++
    }
}

process.on('exit', () => { if (failed > 0) process.exitCode = 1 })

test('Liveness Analysis - Simple Chain', () => {
    // A -> B -> C
    const passes = [
        { outputs: { out: 'A' } },          // 0: Write A
        { inputs: { in: 'A' }, outputs: { out: 'B' } }, // 1: Read A, Write B
        { inputs: { in: 'B' }, outputs: { out: 'C' } }, // 2: Read B, Write C
        { inputs: { in: 'C' } }             // 3: Read C
    ]

    const lifetime = analyzeLiveness(passes)

    const lA = lifetime.get('A')
    if (lA.start !== 0 || lA.end !== 1) throw new Error(`A lifetime mismatch: ${JSON.stringify(lA)}`)

    const lB = lifetime.get('B')
    if (lB.start !== 1 || lB.end !== 2) throw new Error(`B lifetime mismatch: ${JSON.stringify(lB)}`)

    const lC = lifetime.get('C')
    if (lC.start !== 2 || lC.end !== 3) throw new Error(`C lifetime mismatch: ${JSON.stringify(lC)}`)
})

test('repeated state input aliases keep each reader distinct from its output', () => {
    const passes = [
        { nodeId: 'node_0', outputs: { color: 'node_0_out' } },
        { nodeId: 'node_1', stateId: 'shared', inputs: { color: 'shared_inputColor' }, outputs: { color: 'node_1_out' } },
        { nodeId: 'node_2', stateId: 'shared', inputs: { color: 'shared_inputColor' }, outputs: { color: 'node_2_out' } },
    ]
    const live = analyzeLiveness(passes)
    const slots = allocateResources(passes)
    if (slots.get('node_1_out') === slots.get('node_2_out')) {
        throw new Error('The second reader overwrote its live input slot')
    }
    if (live.get('node_0_out').end !== 1 || live.get('node_1_out').end !== 2 ||
        slots.get('node_0_out') !== slots.get('node_2_out')) {
        throw new Error('A shared input alias must release the previous texture after its own read')
    }
})

test('input aliases do not extend the previous chain across a surface write', () => {
    const producer = { nodeId: 'node_0', outputs: { color: 'node_0_out' } }
    const consumer = { nodeId: 'node_2', inputs: { color: 'node_2_inputColor' }, outputs: { color: 'node_2_out' } }
    for (const boundary of [
        { id: 'final_blit_o0', program: 'blit', outputs: { color: 'global_o0' } },
        { nodeId: 'node_1', outputs: { color: 'global_o7' } },
        { nodeId: 'node_1', storageTextures: { out: 'global_o2' } },
    ]) {
        const passes = [producer, { ...boundary, inputs: { src: 'node_0_out' } }, consumer]
        const live = analyzeLiveness(passes)
        if (live.get('node_0_out').end !== 1 || !live.has('node_2_inputColor')) {
            throw new Error('The next chain reused a prior chain input alias')
        }
    }
    const inline = { id: 'node_1_write_blit', program: 'blit', outputs: { color: 'global_o0' } }
    if (analyzeLiveness([producer, inline, consumer]).get('node_0_out').end !== 2) {
        throw new Error('An inline write broke the chain')
    }
    const scratch = { nodeId: 'node_1', outputs: { state: 'global_state_chain_0' } }
    const live = analyzeLiveness([producer, scratch, consumer])
    if (live.get('node_0_out').end !== 2) throw new Error('An internal state write broke the chain')
})

test('Resource Allocation - Reuse', () => {
    // A -> B -> C
    // A and C should share a slot.
    const passes = [
        { outputs: { out: 'A' } },          // 0
        { inputs: { in: 'A' }, outputs: { out: 'B' } }, // 1
        { inputs: { in: 'B' }, outputs: { out: 'C' } }, // 2
        { inputs: { in: 'C' } }             // 3
    ]

    const alloc = allocateResources(passes)

    const physA = alloc.get('A')
    const physB = alloc.get('B')
    const physC = alloc.get('C')

    if (physA === physB) throw new Error('A and B should not share slot (overlap at pass 1)')
    if (physB === physC) throw new Error('B and C should not share slot (overlap at pass 2)')
    if (physA !== physC) throw new Error(`A and C should share slot. A=${physA}, C=${physC}`)
})

test('Resource Allocation - Branching', () => {
    // A -> B
    // A -> C
    // B + C -> D

    // 0: Write A
    // 1: Read A, Write B
    // 2: Read A, Write C
    // 3: Read B, Read C, Write D

    const passes = [
        { outputs: { out: 'A' } }, // 0
        { inputs: { in: 'A' }, outputs: { out: 'B' } }, // 1
        { inputs: { in: 'A' }, outputs: { out: 'C' } }, // 2
        { inputs: { in1: 'B', in2: 'C' }, outputs: { out: 'D' } } // 3
    ]

    // Liveness:
    // A: 0..2 (Read at 1, Read at 2)
    // B: 1..3
    // C: 2..3
    // D: 3..3

    // Alloc:
    // 0: Alloc A (phys_0)
    // 1: Alloc B (phys_1). A is alive.
    // 2: Alloc C (phys_2). A is alive (last use). B is alive.
    //    Release A after 2.
    // 3: Alloc D (phys_0?). B is alive (last use). C is alive (last use).
    //    A was released after 2. So D can use phys_0.

    const alloc = allocateResources(passes)

    const physA = alloc.get('A')
    const physB = alloc.get('B')
    const physC = alloc.get('C')
    const physD = alloc.get('D')

    if (physA === physB) throw new Error('A/B overlap')
    if (physA === physC) throw new Error('A/C overlap')
    if (physB === physC) throw new Error('B/C overlap')

    // D can reuse A?
    // A released after 2. D starts at 3. Yes.
    if (physD !== physA) throw new Error(`D should reuse A. D=${physD}, A=${physA}`)
})

function assertNoOverlappingAliasing(passes, alloc) {
    const lifetime = analyzeLiveness(passes)
    const entries = [...alloc.entries()]
    for (let i = 0; i < entries.length; i++) {
        const [aId, aPhys] = entries[i]
        const lA = lifetime.get(aId)
        for (let j = i + 1; j < entries.length; j++) {
            const [bId, bPhys] = entries[j]
            if (aPhys !== bPhys) continue
            const lB = lifetime.get(bId)
            if (lA.start <= lB.end && lB.start <= lA.end) {
                throw new Error(`Live textures ${aId} (${lA.start}..${lA.end}) and ${bId} (${lB.start}..${lB.end}) aliased to ${aPhys}`)
            }
        }
    }
}

test('Resource Allocation - Dead/Unread Outputs Reuse Slots', () => {
    const passes = []
    for (let i = 0; i < 6; i++) {
        passes.push({
            id: `p${i}`,
            inputs: i > 0 ? { src: `live_${i - 1}` } : {},
            outputs: { dead: `dead_${i}`, live: `live_${i}` }
        })
    }

    const alloc = allocateResources(passes)
    const uniquePhys = new Set(alloc.values()).size
    if (uniquePhys !== 3) {
        throw new Error(`Expected 3 physical slots for 6-pass dead+live chain, got ${uniquePhys}: ${JSON.stringify(Object.fromEntries(alloc))}`)
    }
    assertNoOverlappingAliasing(passes, alloc)
})

test('Resource Allocation - Write-Last Texture Releases After Final Write', () => {
    const passes = [
        { id: 'p0', outputs: { out: 'A' } },
        { id: 'p1', inputs: { src: 'A' }, outputs: { out: 'B' } },
        { id: 'p2', inputs: { src: 'B' }, outputs: { out: 'A' } },
        { id: 'p3', outputs: { out: 'C' } },
        { id: 'p4', inputs: { src: 'C' } }
    ]

    const alloc = allocateResources(passes)
    if (alloc.get('C') !== alloc.get('A') && alloc.get('C') !== alloc.get('B')) {
        throw new Error(`Expected C to reuse a freed slot, got ${JSON.stringify(Object.fromEntries(alloc))}`)
    }
    // Both A and B end at pass 2, so pass 3 and pass 4 should need at most 2 physical slots total.
    const uniquePhys = new Set(alloc.values()).size
    if (uniquePhys !== 2) {
        throw new Error(`Expected 2 physical slots total, got ${uniquePhys}: ${JSON.stringify(Object.fromEntries(alloc))}`)
    }
    assertNoOverlappingAliasing(passes, alloc)
})

test('Resource Allocation - Texture Read and Written at l.end Released Only Once', () => {
    const passes = [
        { id: 'p0', outputs: { out: 'A' } },
        { id: 'p1', inputs: { src1: 'A', src2: 'A' }, storageTextures: { dst: 'A' } },
        { id: 'p2', outputs: { out1: 'B', out2: 'C' } },
        { id: 'p3', inputs: { b: 'B', c: 'C' } }
    ]

    const alloc = allocateResources(passes)
    if (alloc.get('B') === alloc.get('C')) {
        throw new Error(`Concurrently live B and C aliased to ${alloc.get('B')} due to duplicate release of A`)
    }
    if (alloc.get('B') !== alloc.get('A') && alloc.get('C') !== alloc.get('A')) {
        throw new Error(`Expected one of B/C to reuse A's freed slot: ${JSON.stringify(Object.fromEntries(alloc))}`)
    }
    assertNoOverlappingAliasing(passes, alloc)
})

test('Resource Allocation - Write-Only Compute Storage Target Releases Slot', () => {
    const passes = [
        { id: 'p0', storageTextures: { out: 'S0' } },
        { id: 'p1', storageTextures: { out: 'S1' } },
        { id: 'p2', storageTextures: { out: 'S2' } }
    ]

    const alloc = allocateResources(passes)
    const uniquePhys = new Set(alloc.values()).size
    if (uniquePhys !== 1) {
        throw new Error(`Expected 1 physical slot across sequential write-only storage targets, got ${uniquePhys}: ${JSON.stringify(Object.fromEntries(alloc))}`)
    }
    assertNoOverlappingAliasing(passes, alloc)
})

test('Liveness and Resource Allocation - Guard Null Pass Lists, Null Entries, and Primitive Texture Maps', () => {
    for (const badPasses of [null, undefined, 'not-an-array', 123, {}]) {
        const liveness = analyzeLiveness(badPasses)
        if (!(liveness instanceof Map) || liveness.size !== 0) {
            throw new Error(`analyzeLiveness(${String(badPasses)}) should return empty Map, got ${JSON.stringify([...liveness.entries()])}`)
        }
        const alloc = allocateResources(badPasses)
        if (!(alloc instanceof Map) || alloc.size !== 0) {
            throw new Error(`allocateResources(${String(badPasses)}) should return empty Map, got ${JSON.stringify([...alloc.entries()])}`)
        }
    }

    const nullEntries = [null, undefined, 42, 'pass']
    if (analyzeLiveness(nullEntries).size !== 0) {
        throw new Error('analyzeLiveness should ignore null/non-object pass entries')
    }
    if (allocateResources(nullEntries).size !== 0) {
        throw new Error('allocateResources should ignore null/non-object pass entries')
    }

    const stringFieldPasses = [
        { nodeId: 'node_0', outputs: 'ab', storageTextures: 'cd', inputs: 'ef' }
    ]
    const stringLiveness = analyzeLiveness(stringFieldPasses)
    if (stringLiveness.size !== 0) {
        throw new Error(`Primitive string outputs/storageTextures/inputs must not register virtual texture IDs, got ${JSON.stringify([...stringLiveness.entries()])}`)
    }
    const stringAlloc = allocateResources(stringFieldPasses)
    if (stringAlloc.size !== 0) {
        throw new Error(`allocateResources should ignore primitive string outputs/storageTextures/inputs, got ${JSON.stringify([...stringAlloc.entries()])}`)
    }

    // Valid passes mixed with null entries and primitive string fields still allocate cleanly
    const mixed = [
        null,
        { outputs: { out: 'A' }, inputs: 'bad' },
        { inputs: { in: 'A' }, outputs: 'bad' },
        { outputs: { out: 'B' } },
        { inputs: { in: 'B' } }
    ]
    const mixedLiveness = analyzeLiveness(mixed)
    const lA = mixedLiveness.get('A')
    const lB = mixedLiveness.get('B')
    if (!lA || lA.start !== 1 || lA.end !== 2) {
        throw new Error(`Mixed A liveness mismatch: ${JSON.stringify(lA)}`)
    }
    if (!lB || lB.start !== 3 || lB.end !== 4) {
        throw new Error(`Mixed B liveness mismatch: ${JSON.stringify(lB)}`)
    }
    if (mixedLiveness.has('b') || mixedLiveness.has('a') || mixedLiveness.has('d')) {
        throw new Error(`String field leaked char texture IDs in mixed passes: ${JSON.stringify([...mixedLiveness.keys()])}`)
    }
    const mixedAlloc = allocateResources(mixed)
    if (mixedAlloc.get('A') !== mixedAlloc.get('B')) {
        throw new Error(`Expected B to reuse A's freed slot in mixed passes: ${JSON.stringify(Object.fromEntries(mixedAlloc))}`)
    }
})

test('Non-string nodeId and stateId values are ignored without template coercion crashes', () => {
    const nullProto = Object.create(null)
    const passes = [
        { nodeId: 'node_0', outputs: { out: 'node_0_out' } },
        { nodeId: Symbol('n'), inputs: { a: 'x' }, outputs: { o: 'y' } },
        { nodeId: nullProto, inputs: { a: 'node_0_inputColor' }, outputs: { o: 'z' } },
        { nodeId: 'node_1', stateId: nullProto, inputs: { a: 'x' }, outputs: { o: 'w' } },
        { nodeId: 'node_2', stateId: Symbol('s'), inputs: { a: 'node_2_inputColor' }, outputs: { o: 'v' } },
        { nodeId: 'node_3', inputs: { inputColor: 'node_3_inputColor' }, outputs: { out: 'node_3_out' } }
    ]

    const liveness = analyzeLiveness(passes)
    if (!liveness.has('x') || !liveness.has('y') || !liveness.has('w')) {
        throw new Error(`Expected valid string textures to be analyzed, got ${JSON.stringify([...liveness.keys()])}`)
    }
    const n0 = liveness.get('node_0_out')
    if (!n0 || n0.start !== 0 || n0.end !== 5) {
        throw new Error(`Expected valid string node_3 alias to still extend node_0_out liveness to 5, got ${JSON.stringify(n0)}`)
    }

    const alloc = allocateResources(passes)
    for (const tex of ['node_0_out', 'y', 'z', 'w', 'v', 'node_3_out']) {
        if (!alloc.has(tex)) {
            throw new Error(`Expected ${tex} to receive a physical allocation`)
        }
    }
})

test('GAP-775: resources.js ignores prototype-inherited pass fields', () => {
    const inhPass = Object.create({
        inputs: { a: 'inh_in' },
        outputs: { o: 'inh_out' },
        storageTextures: { s: 'inh_st' }
    })
    const inhLive = analyzeLiveness([inhPass])
    if (inhLive.size !== 0) {
        throw new Error(`Inherited pass fields leaked lifetimes: ${JSON.stringify([...inhLive.entries()])}`)
    }
    const inhAlloc = allocateResources([inhPass])
    if (inhAlloc.size !== 0) {
        throw new Error(`Inherited pass fields leaked allocations: ${JSON.stringify([...inhAlloc.entries()])}`)
    }

    const aliasInh = [
        { nodeId: 'node_0', outputs: { color: 'node_0_out' } },
        Object.assign(
            Object.create({ nodeId: 'node_1', stateId: 'node_1' }),
            { inputs: { inputColor: 'node_1_inputColor' }, outputs: { color: 'node_1_out' } }
        )
    ]
    const aliasLive = analyzeLiveness(aliasInh)
    const n0 = aliasLive.get('node_0_out')
    if (!n0 || n0.end !== 0) {
        throw new Error(`Inherited nodeId/stateId aliased node_0_out: ${JSON.stringify(n0)}`)
    }

    const inhStateId = [
        { nodeId: 'node_0', outputs: { color: 'node_0_out' } },
        Object.assign(
            Object.create({ stateId: 'alias_1' }),
            { nodeId: 'node_1', inputs: { inputColor: 'alias_1_inputColor' }, outputs: { color: 'node_1_out' } }
        )
    ]
    const inhStateLive = analyzeLiveness(inhStateId)
    if (inhStateLive.get('node_0_out')?.end !== 0) {
        throw new Error(`Inherited stateId aliased node_0_out: ${JSON.stringify(inhStateLive.get('node_0_out'))}`)
    }

    const ownPass = {
        nodeId: 'node_0',
        inputs: { a: 'own_in' },
        outputs: { o: 'node_0_out' },
        storageTextures: { s: 'own_st' }
    }
    const ownAlloc = allocateResources([ownPass])
    if (!ownAlloc.has('node_0_out') || !ownAlloc.has('own_st')) {
        throw new Error(`Own pass allocations broken: ${JSON.stringify([...ownAlloc.entries()])}`)
    }
})
