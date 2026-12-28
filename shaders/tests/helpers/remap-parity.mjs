export function reportRemapParity(cases, frames, failures) {
    if (cases.length === 0) failures.push('parity/no rendered cases')
    for (const c of cases) {
        // A case that already failed is not parity evidence, even when both
        // backends failed it the same way: do not print a PASS line for it.
        if (failures.includes(`WebGL2/${c.name}`) || failures.includes(`WebGPU/${c.name}`)) {
            console.log(`SKIP parity  ${c.name}: the case failed on at least one backend`)
            continue
        }
        const a = frames.WebGL2.get(c.name), b = frames.WebGPU.get(c.name)
        if (!a?.length || a.length !== b?.length) {
            console.log(`FAIL parity  ${c.name}: capture counts WebGL2=${a?.length ?? 'missing'} WebGPU=${b?.length ?? 'missing'}`)
            failures.push(`parity/${c.name}`)
            continue
        }
        let max = 0
        let invalidFrame
        for (let i = 0; i < a.length; i++) {
            if (!a[i]?.length || a[i].length !== b[i]?.length) {
                invalidFrame = i
                break
            }
            for (let j = 0; j < a[i].length; j++) max = Math.max(max, Math.abs(a[i][j] - b[i][j]))
        }
        const passed = invalidFrame === undefined && max === 0
        const detail = invalidFrame === undefined ? `GLSL/WGSL maxDiff=${max}` : `empty or unequal frame at index ${invalidFrame}`
        console.log(`${passed ? 'PASS' : 'FAIL'} parity  ${c.name}: ${detail}`)
        if (!passed) failures.push(`parity/${c.name}`)
    }

    if (failures.length) {
        console.error(`\n${failures.length} failure(s): ${failures.join(', ')}`)
        return 1
    }
    console.log(`\nsynth/remap: ${cases.length} rendered cases on both backends; exact GLSL/WGSL parity`)
    return 0
}
