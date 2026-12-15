// A paced WebGPU draw can still be queued when the next callback fires.
export async function measureParticleFrameIntervals(renderFrame, requestFrame = requestAnimationFrame) {
    const nextFrame = () => new Promise(resolve => requestFrame(resolve))
    const intervals = []
    let previous = await nextFrame()
    for (let frame = 1; frame <= 150; frame++) {
        await renderFrame(frame)
        const time = await nextFrame()
        if (frame > 30) intervals.push(time - previous)
        previous = time
    }
    return intervals
}
