import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { timelineTimes, TIMELINE_DEFAULT_LOOP_SECONDS } from '../../scripts/lib/shader-parity-attestation.mjs'

export const CATALOG_LOADING_MODES = ['native', 'modules', 'bundles']
export const CATALOG_BACKENDS = ['webgl2', 'webgpu']
export const DELIVERY_LINES = ['1.x', '2.x']

/** Extra simulation observations are separate from the frozen first-frame pins. */
export function presentedFramePlan(renderCase) {
    const timeline = renderCase.timeline ?? { frames: [0, 1, 2, 12] }
    return {
        frames: [...timeline.frames],
        times: timelineTimes(timeline),
        loopSeconds: timeline.loopSeconds ?? TIMELINE_DEFAULT_LOOP_SECONDS,
    }
}

export function validatePresentedFrame(frame, resolution) {
    assert.equal(frame?.presented, true, 'the frame must be read from the presented canvas')
    assert.ok(Number.isInteger(frame.presentCount) && frame.presentCount > 0, 'no presentation was observed')
    assert.ok(Number.isInteger(frame.targetPassCount) && frame.targetPassCount > 0, 'the target did not execute')
    assert.deepEqual([frame.width, frame.height], resolution, 'presented dimensions differ from the case')
    const [width, height] = resolution
    assert.ok(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0, 'invalid frame dimensions')
    assert.equal(frame.data?.length, width * height * 4, 'presented readback length differs from its dimensions')
    assert.ok(frame.data.every(value => Number.isFinite(value)), 'presented pixels must be finite')
    assert.ok(frame.data.every(value => Number.isInteger(value) && value >= 0 && value <= 255), 'canvas pixels must be RGBA bytes')
    let nonzeroRgbPixels = 0
    const colors = new Set()
    for (let i = 0; i < frame.data.length; i += 4) {
        if (frame.data[i] || frame.data[i + 1] || frame.data[i + 2]) nonzeroRgbPixels++
        colors.add(`${frame.data[i]},${frame.data[i + 1]},${frame.data[i + 2]},${frame.data[i + 3]}`)
    }
    assert.ok(nonzeroRgbPixels > 0, 'presented frame is empty')
    return {
        width, height, nonzeroRgbPixels, uniqueColors: colors.size,
        sha256: crypto.createHash('sha256').update(Buffer.from(frame.data)).digest('hex'),
        presentCount: frame.presentCount, targetPassCount: frame.targetPassCount,
    }
}

/** Validate real presented-frame evidence independently of the loading matrix. */
export function validatePresentedObservation(observation) {
    const { effectId, frames } = observation
    assert.ok(Array.isArray(frames) && frames.length >= 2 && frames[0] === 0 &&
        frames.every((frame, index) => Number.isInteger(frame) && (index === 0 || frame > frames[index - 1])),
    `${effectId}: advancing simulation frames are missing`)
    assert.equal(observation.presentedFrames, frames.length, `${effectId}: a frame was not presented and read`)
    assert.ok(Number.isInteger(observation.targetPasses) && observation.targetPasses >= frames.length,
        `${effectId}: target execution is missing`)
    assert.ok(Array.isArray(observation.captures) && observation.captures.length === frames.length,
        `${effectId}: captured-frame evidence is missing`)
    for (const [index, capture] of observation.captures.entries()) {
        assert.equal(capture.frame, frames[index], `${effectId}: captured frame does not match the timeline`)
        assert.ok(Number.isFinite(capture.time) && capture.time >= 0, `${effectId}: invalid captured time`)
        assert.ok(Number.isInteger(capture.width) && capture.width > 0 && Number.isInteger(capture.height) && capture.height > 0,
            `${effectId}: invalid capture dimensions`)
        assert.ok(Number.isInteger(capture.finiteSamples) && capture.finiteSamples >= capture.width * capture.height * 4,
            `${effectId}: raw finite-sample evidence is missing`)
        assert.ok(Number.isInteger(capture.presentCount) && capture.presentCount > 0, `${effectId}: frame was not presented`)
        assert.ok(Number.isInteger(capture.targetPassCount) && capture.targetPassCount > 0, `${effectId}: target did not execute for a frame`)
        assert.ok(Number.isInteger(capture.nonzeroRgbPixels) && capture.nonzeroRgbPixels > 0 && capture.nonzeroRgbPixels <= capture.width * capture.height,
            `${effectId}: captured frame is empty or invalid`)
        assert.ok(/^[0-9a-f]{64}$/.test(capture.sha256 ?? ''), `${effectId}: captured pixel digest is missing`)
    }
    assert.equal(observation.captures.reduce((sum, frame) => sum + frame.targetPassCount, 0), observation.targetPasses,
        `${effectId}: target execution total differs from captured frames`)
    assert.ok(typeof observation.gpu === 'string' && observation.gpu.trim(), `${effectId}: GPU identity is missing`)
}

/** Every loading/backend group must prove the complete identity set itself. */
export function validatePresentedCoverage(report, expectedIds) {
    assert.ok(Array.isArray(expectedIds) && expectedIds.length > 0, 'expected IDs must be non-empty')
    const ids = [...expectedIds].sort()
    assert.equal(new Set(ids).size, ids.length, 'expected IDs contain duplicates')
    assert.deepEqual(report.expectedEffectIds, expectedIds, 'the report names a different expected ID set')
    assert.deepEqual(report.skipped, [], 'the report contains skipped cases')
    assert.deepEqual(report.failed, [], 'the report contains failed cases')
    assert.ok(Array.isArray(report.observations), 'observations are missing')
    const groups = new Map()
    const gpus = new Map()
    for (const observation of report.observations) {
        const { mode, backend, effectId, scenario } = observation
        assert.ok(CATALOG_LOADING_MODES.includes(mode), `unknown loading mode ${mode}`)
        assert.ok(CATALOG_BACKENDS.includes(backend), `unknown backend ${backend}`)
        assert.equal(scenario, 'catalog', 'unexpected catalog scenario')
        assert.equal(observation.status, 'passed', `${mode}/${backend}/${effectId} did not pass as passed evidence`)
        validatePresentedObservation(observation)
        if (gpus.has(backend)) assert.equal(observation.gpu, gpus.get(backend), `${backend}: GPU changed between loading modes`)
        else gpus.set(backend, observation.gpu)
        const key = `${mode}/${backend}`
        if (!groups.has(key)) groups.set(key, [])
        const seen = groups.get(key)
        assert.ok(!seen.includes(effectId), `${key}: duplicate effect ${effectId}`)
        seen.push(effectId)
    }
    for (const mode of CATALOG_LOADING_MODES) for (const backend of CATALOG_BACKENDS) {
        assert.deepEqual((groups.get(`${mode}/${backend}`) ?? []).sort(), ids, `${mode}/${backend}: ID set differs from baseline`)
    }
}

/** Each supported core/effect pairing must independently cover the whole catalog. */
export function validateDeliveryCoverage(report, expectedIds, requiredRefusals = {}) {
    assert.ok(Array.isArray(expectedIds) && expectedIds.length > 0, 'expected IDs must be non-empty')
    const ids = [...expectedIds].sort()
    for (const id of Object.keys(requiredRefusals)) assert.ok(ids.includes(id), `${id}: refusal policy names an unknown ID`)
    assert.equal(new Set(ids).size, ids.length, 'expected IDs contain duplicates')
    assert.deepEqual(report.expectedEffectIds, expectedIds, 'the report names a different expected ID set')
    assert.deepEqual(report.skipped, [], 'the report contains skipped cases')
    assert.deepEqual(report.failed, [], 'the report contains failed cases')
    for (const line of DELIVERY_LINES) {
        const delivery = report.deliveries?.[line]
        assert.match(delivery?.source ?? '', /^[0-9a-f]{40}$/, `${line}: source identity is missing`)
        assert.match(delivery.coreSha256 ?? '', /^[0-9a-f]{64}$/, `${line}: core digest is missing`)
        assert.deepEqual(Object.keys(delivery.effectSha256 ?? {}).sort(), ids, `${line}: effect ID set differs from baseline`)
        for (const digest of Object.values(delivery.effectSha256)) assert.match(digest, /^[0-9a-f]{64}$/, `${line}: effect digest is invalid`)
    }
    assert.match(report.deliveries['1.x'].version ?? '', /^1\.\d+\.\d+$/, 'the reference must be a stable 1.x delivery')
    assert.ok(Array.isArray(report.observations), 'observations are missing')
    const groups = new Map(), gpus = new Map(), timelines = new Map()
    for (const observation of report.observations) {
        const { coreLine, effectLine, backend, effectId } = observation
        assert.ok(DELIVERY_LINES.includes(coreLine) && DELIVERY_LINES.includes(effectLine), 'unknown delivery line')
        assert.ok(CATALOG_BACKENDS.includes(backend), `unknown backend ${backend}`)
        assert.equal(observation.mode, 'bundles', 'delivery observations must use bundles')
        assert.equal(observation.scenario, 'catalog', 'unexpected delivery scenario')
        const requiredRefusal = coreLine === '1.x' && effectLine === '2.x' ? requiredRefusals[effectId] : null
        assert.equal(observation.status, requiredRefusal ? 'refused' : 'passed', `${effectId}: delivery case did not match its required outcome`)
        assert.equal(observation.coreSha256, report.deliveries[coreLine].coreSha256, `${effectId}: observed core digest differs from the delivery`)
        assert.ok(observation.effectSha256?.[effectId], `${effectId}: target bundle was not observed`)
        for (const [id, digest] of Object.entries(observation.effectSha256)) {
            assert.equal(digest, report.deliveries[effectLine].effectSha256[id], `${id}: observed effect digest differs from the delivery`)
        }
        if (requiredRefusal) validateExecutionRefusal(observation, requiredRefusal)
        else validatePresentedObservation(observation)
        if (gpus.has(backend)) assert.equal(observation.gpu, gpus.get(backend), `${backend}: GPU changed between delivery pairings`)
        else gpus.set(backend, observation.gpu)
        const key = `${coreLine}/${effectLine}/${backend}`
        if (!groups.has(key)) groups.set(key, [])
        assert.ok(!groups.get(key).includes(effectId), `${key}: duplicate effect ${effectId}`)
        groups.get(key).push(effectId)
        if (requiredRefusal) continue
        // Qualify each pairing independently. Core simulation clocks and effect
        // algorithms can intentionally differ between release lines. The input
        // timeline and dimensions must still be the same across all pairings.
        const comparison = `${backend}/${effectId}`
        const timeline = observation.captures.map(({ frame, time, width, height }) => ({ frame, time, width, height }))
        if (timelines.has(comparison)) assert.deepEqual(timeline, timelines.get(comparison), `${comparison}: delivery timeline or dimensions changed`)
        else timelines.set(comparison, timeline)
    }
    for (const core of DELIVERY_LINES) for (const effects of DELIVERY_LINES) for (const backend of CATALOG_BACKENDS) {
        const key = `${core}/${effects}/${backend}`
        assert.deepEqual((groups.get(key) ?? []).sort(), ids, `${key}: ID set differs from baseline`)
    }
}

/** An expected incompatibility must execute and refuse before any GPU pass. */
export function validateExecutionRefusal(observation, required) {
    assert.equal(observation.status, 'refused', 'the required capability was not refused')
    assert.equal(observation.refusal?.code, 'ERR_PORTABLE_EXECUTION_CAPABILITY', 'not an execution capability refusal')
    assert.equal(observation.refusal.capability, required.capability, 'wrong refused capability')
    assert.equal(observation.refusal.version, required.version, 'wrong refused capability version')
    assert.ok(['viewMatrix', 'projectionMatrix', 'inverseViewProjection', 'viewPosition',
        'viewNear', 'viewFar', 'viewTanHalfFov', 'viewOrthoHeight'].includes(observation.refusal.uniform), 'missing camera global was not observed')
    assert.equal(observation.renderAttempts, 1, 'the refusal must follow a real render attempt')
    assert.equal(observation.targetPasses, 0, 'the refused target executed')
    assert.equal(observation.executedPasses, 0, 'a pass executed before the refusal')
    assert.equal(observation.presentations, 0, 'the refused program presented a frame')
    assert.equal(observation.presentedFrames, 0, 'the refused program claims presented frames')
    assert.deepEqual(observation.captures, [], 'the refused program claims captures')
    assert.deepEqual(observation.frames, [], 'the refused program claims a timeline')
    assert.ok(typeof observation.gpu === 'string' && observation.gpu.trim(), 'refusal GPU identity is missing')
}
