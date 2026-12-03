/** Renderer-main-thread CPU time, excluding time asleep at GPU fences. */
export async function measureRendererCpu(client, measuredFrames, run) {
    if (!Number.isInteger(measuredFrames) || measuredFrames < 1) throw new Error('A positive frame count is required')
    const read = async () => {
        const { metrics } = await client.send('Performance.getMetrics')
        const duration = metrics.find(metric => metric.name === 'TaskDuration')?.value
        if (!Number.isFinite(duration) || duration < 0) throw new Error('Renderer CPU duration is unavailable')
        return duration
    }
    await client.send('Performance.enable', { timeDomain: 'threadTicks' })
    try {
        const before = await read()
        const result = await run()
        const after = await read()
        if (after < before) throw new Error('Renderer CPU duration counter reset')
        return { result, frameCpuMs: (after - before) * 1000 / measuredFrames, cpuTimeDomain: 'threadTicks' }
    } finally { await client.send('Performance.disable') }
}
