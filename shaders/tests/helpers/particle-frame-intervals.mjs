function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

// A paced WebGPU draw can still be queued when the next callback fires.
export async function measureParticleFrameIntervals(renderFrame, requestFrame = requestAnimationFrame) {
    if (typeof renderFrame !== 'function') {
        throw new TypeError('measureParticleFrameIntervals requires a renderFrame function')
    }
    if (typeof requestFrame !== 'function') {
        throw new TypeError('measureParticleFrameIntervals requires a requestFrame function')
    }
    const nextFrame = () => new Promise(resolve => requestFrame(resolve))
    const intervals = []
    let previous = await nextFrame()
    if (typeof previous !== 'number' || !Number.isFinite(previous)) {
        throw new RangeError(`measureParticleFrameIntervals received non-finite timestamp: ${formatVal(previous)}`)
    }
    for (let frame = 1; frame <= 150; frame++) {
        await renderFrame(frame)
        const time = await nextFrame()
        if (typeof time !== 'number' || !Number.isFinite(time)) {
            throw new RangeError(`measureParticleFrameIntervals received non-finite timestamp: ${formatVal(time)}`)
        }
        const delta = time - previous
        if (delta < 0) {
            throw new RangeError(`measureParticleFrameIntervals received decreasing timestamp (${time} < ${previous})`)
        }
        if (!Number.isFinite(delta)) {
            throw new RangeError('measureParticleFrameIntervals timestamp delta overflowed finite range')
        }
        if (frame > 30) intervals.push(delta)
        previous = time
    }
    return intervals
}
