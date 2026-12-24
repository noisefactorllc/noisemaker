import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { DELIVERY_VERSION } from './portable-delivery-reference.mjs'
import { timelineTimes, TIMELINE_DEFAULT_LOOP_SECONDS } from '../../scripts/lib/shader-parity-attestation.mjs'

export const CATALOG_LOADING_MODES = ['native', 'modules', 'bundles']
export const CATALOG_BACKENDS = ['webgl2', 'webgpu']
export const DELIVERY_LINES = ['reference', 'candidate']
export const PARTICLE_DEPOSIT_RENDERERS = ['render/pointsRender', 'render/pointsBillboardRender']

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function isDenseArray(value) {
    if (!Array.isArray(value)) return false
    for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) return false
    }
    return true
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

function assertNotDetachedView(value, label) {
    if (ArrayBuffer.isView(value) && value.buffer?.detached) {
        throw new TypeError(`${label} must not use a detached ArrayBuffer`)
    }
}

export function hasParticleDeposits(renderCase) {
    const effects = ownProp(renderCase, 'effects')
    if (!Array.isArray(effects)) return false
    for (let i = 0; i < effects.length; i++) {
        if (Object.hasOwn(effects, i) && PARTICLE_DEPOSIT_RENDERERS.includes(effects[i])) return true
    }
    return false
}

export function particleDepositCaseIds(cases) {
    if (!cases || typeof cases !== 'object' || Array.isArray(cases)) {
        throw new TypeError('particleDepositCaseIds requires a plain cases object')
    }
    return Object.keys(cases).filter(id => hasParticleDeposits(cases[id])).sort()
}

function replaceTopLevelDensity(args) {
    let depth = 0, out = '', i = 0, replaced = false
    while (i < args.length) {
        const ch = args[i]
        if (ch === '(' || ch === '[') { depth++; out += ch; i++; continue }
        if (ch === ')' || ch === ']') { depth--; out += ch; i++; continue }
        if (depth === 0 && (i === 0 || /[\s,]/.test(args[i - 1])) && args.slice(i).startsWith('density')) {
            const match = /^density\s*:\s*/.exec(args.slice(i))
            if (match) {
                let end = i + match[0].length, inner = 0
                while (end < args.length) {
                    const c = args[end]
                    if (c === '(' || c === '[') inner++
                    else if (c === ')' || c === ']') inner--
                    else if (c === ',' && inner === 0) break
                    end++
                }
                out += 'density: 0'
                i = end
                replaced = true
                continue
            }
        }
        out += ch
        i++
    }
    if (replaced) return out
    return args.trim() ? `${args}, density: 0` : 'density: 0'
}

/** Derive the zero-density control program without altering any other stage. */
export function zeroDensityParticleDsl(dsl) {
    assert.equal(typeof dsl, 'string', 'particle DSL must be a string')
    if (dsl.includes('\0')) {
        throw new TypeError('particle DSL must not contain NUL bytes')
    }
    let out = '', i = 0, calls = 0
    const re = /\.(pointsRender|pointsBillboardRender)\(/g
    let match
    while ((match = re.exec(dsl)) !== null) {
        out += dsl.slice(i, match.index + match[0].length)
        let depth = 1, j = match.index + match[0].length
        while (j < dsl.length && depth > 0) {
            if (dsl[j] === '(') depth++
            else if (dsl[j] === ')') depth--
            j++
        }
        assert.equal(depth, 0, 'unterminated particle renderer call in DSL')
        const args = dsl.slice(match.index + match[0].length, j - 1)
        out += `${replaceTopLevelDensity(args)})`
        i = j
        re.lastIndex = j
        calls++
    }
    out += dsl.slice(i)
    assert.ok(calls > 0, 'particle DSL must invoke pointsRender or pointsBillboardRender')
    assert.notEqual(out, dsl, 'zero-density control DSL must differ from the input program')
    return out
}

function isRgbaBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array) &&
        !value.buffer?.detached
    )
}

export function countDifferentPixels(left, right) {
    assertNotDetachedView(left, 'countDifferentPixels left buffer')
    assertNotDetachedView(right, 'countDifferentPixels right buffer')
    if (!isRgbaBuffer(left) || !isRgbaBuffer(right)) {
        throw new TypeError('countDifferentPixels requires typed array or array RGBA buffers')
    }
    assert.equal(left.length, right.length, 'control frame length differs from presented frame')
    assert.equal(left.length % 4, 0, 'RGBA buffer length must be a multiple of 4')
    const leftArr = Array.isArray(left)
    const rightArr = Array.isArray(right)
    let different = 0
    for (let i = 0; i < left.length; i += 4) {
        let pixelDiff = false
        for (let c = 0; c < 4; c++) {
            const idx = i + c
            if ((leftArr && !Object.hasOwn(left, idx)) || (rightArr && !Object.hasOwn(right, idx))) {
                throw new RangeError(`Sparse RGBA pixel slot at index ${idx}`)
            }
            const lv = left[idx]
            const rv = right[idx]
            if (typeof lv !== 'number' || !Number.isFinite(lv) || typeof rv !== 'number' || !Number.isFinite(rv)) {
                throw new RangeError(`Non-finite RGBA pixel value at index ${idx}`)
            }
            if (lv !== rv) pixelDiff = true
        }
        if (pixelDiff) different++
    }
    return different
}

/** Extra simulation observations are separate from the frozen first-frame pins. */
export function presentedFramePlan(renderCase) {
    if (!isPlainRecord(renderCase)) {
        throw new TypeError('presentedFramePlan requires a plain renderCase object')
    }
    const rawTimeline = ownProp(renderCase, 'timeline')
    const timeline = rawTimeline === undefined || rawTimeline === null ? { frames: [0, 1, 2, 12] } : rawTimeline
    const timelineFrames = ownProp(timeline, 'frames')
    if (!isPlainRecord(timeline) || !isDenseArray(timelineFrames)) {
        throw new TypeError('presentedFramePlan requires timeline.frames to be a dense array')
    }
    const loopSeconds = ownProp(timeline, 'loopSeconds')
    if (loopSeconds !== undefined && (typeof loopSeconds !== 'number' || !Number.isFinite(loopSeconds) || loopSeconds <= 0)) {
        throw new RangeError(`presentedFramePlan requires positive finite loopSeconds (got ${formatVal(loopSeconds)})`)
    }
    return {
        frames: [...timelineFrames],
        times: timelineTimes(timeline),
        loopSeconds: loopSeconds ?? TIMELINE_DEFAULT_LOOP_SECONDS,
    }
}

export function validatePresentedFrame(frame, resolution, options = {}) {
    if (!isPlainRecord(options)) {
        throw new TypeError('validatePresentedFrame requires a plain options object')
    }
    const allowEmpty = ownOr(options, 'allowEmpty', false)
    const control = ownOr(options, 'control', null)
    assert.equal(ownProp(frame, 'presented'), true, 'the frame must be read from the presented canvas')
    const presentCount = ownProp(frame, 'presentCount')
    const targetPassCount = ownProp(frame, 'targetPassCount')
    assert.ok(Number.isInteger(presentCount) && presentCount > 0, 'no presentation was observed')
    assert.ok(Number.isInteger(targetPassCount) && targetPassCount > 0, 'the target did not execute')
    assert.ok(isDenseArray(resolution) && resolution.length === 2, 'invalid frame dimensions')
    const frameWidth = ownProp(frame, 'width')
    const frameHeight = ownProp(frame, 'height')
    const frameData = ownProp(frame, 'data')
    assert.deepEqual([frameWidth, frameHeight], resolution, 'presented dimensions differ from the case')
    const [width, height] = resolution
    assert.ok(
        Number.isSafeInteger(width) && width > 0 &&
        Number.isSafeInteger(height) && height > 0 &&
        Number.isSafeInteger(width * height * 4),
        'invalid frame dimensions',
    )
    assertNotDetachedView(frameData, 'presented readback data')
    assert.ok(isRgbaBuffer(frameData), 'presented readback data must be an RGBA buffer')
    assert.equal(frameData.length, width * height * 4, 'presented readback length differs from its dimensions')
    const isArrData = Array.isArray(frameData)
    for (let i = 0; i < frameData.length; i++) {
        if (isArrData && !Object.hasOwn(frameData, i)) {
            throw new RangeError(`presented frame data has sparse hole at index ${i}`)
        }
        const value = frameData[i]
        assert.ok(Number.isFinite(value), 'presented pixels must be finite')
        assert.ok(Number.isInteger(value) && value >= 0 && value <= 255, 'canvas pixels must be RGBA bytes')
    }
    let nonzeroRgbPixels = 0
    const colors = new Set()
    for (let i = 0; i < frameData.length; i += 4) {
        if (frameData[i] || frameData[i + 1] || frameData[i + 2]) nonzeroRgbPixels++
        colors.add(`${frameData[i]},${frameData[i + 1]},${frameData[i + 2]},${frameData[i + 3]}`)
    }
    if (!allowEmpty) assert.ok(nonzeroRgbPixels > 0, 'presented frame is empty')
    const sha256 = crypto.createHash('sha256').update(Buffer.from(frameData)).digest('hex')
    let controlSummary
    if (control) {
        assertPlainObject(control, 'validatePresentedFrame control')
        const controlData = ownProp(control, 'data')
        if (controlData !== undefined) {
            const cWidth = ownProp(control, 'width') ?? width
            const cHeight = ownProp(control, 'height') ?? height
            assert.deepEqual([cWidth, cHeight], resolution, 'control dimensions differ from the case')
            const diffPixels = countDifferentPixels(frameData, controlData)
            const controlSha256 = crypto.createHash('sha256').update(Buffer.from(controlData)).digest('hex')
            assert.notEqual(sha256, controlSha256, 'presented frame equals its zero-density control (missing particle deposits)')
            assert.ok(diffPixels > 1, `presented frame differs from its zero-density control by ${diffPixels} pixel(s) (missing or collapsed particle deposits)`)
            controlSummary = { controlSha256, controlDiffPixels: diffPixels }
        } else {
            const controlSha = ownProp(control, 'sha256')
            const controlDiff = ownProp(control, 'diffPixels')
            assert.match(controlSha ?? '', /^[0-9a-f]{64}$/, 'zero-density control digest is missing')
            assert.notEqual(sha256, controlSha, 'presented frame equals its zero-density control (missing particle deposits)')
            if (controlDiff !== undefined) {
                assert.ok(Number.isInteger(controlDiff) && controlDiff > 1,
                    `presented frame differs from its zero-density control by ${formatVal(controlDiff)} pixel(s) (missing or collapsed particle deposits)`)
            }
            controlSummary = { controlSha256: controlSha, ...(controlDiff !== undefined ? { controlDiffPixels: controlDiff } : {}) }
        }
    }
    return {
        width, height, nonzeroRgbPixels, uniqueColors: colors.size,
        sha256, presentCount, targetPassCount,
        ...(controlSummary ?? {}),
    }
}

function assertPlainObject(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(`${label} must be a plain object`)
    }
}

export function buildParticleDepositControl(input) {
    assertPlainObject(input, 'buildParticleDepositControl input')
    const dsl = ownProp(input, 'dsl')
    const control = ownProp(input, 'control')
    const rawCaptures = ownProp(input, 'rawCaptures')
    const controlPixels = ownProp(input, 'controlPixels')
    assertPlainObject(control, 'buildParticleDepositControl control')
    const controlCaptures = ownProp(control, 'captures')
    const controlFrames = ownProp(control, 'frames')
    assert.ok(isDenseArray(controlCaptures), 'control captures must be a dense array')
    assert.ok(isDenseArray(controlFrames), 'control frames must be a dense array')
    assert.ok(isDenseArray(rawCaptures) && isDenseArray(controlPixels), 'raw pixel buffers are required to build a particle deposit control')
    assert.equal(rawCaptures.length, controlCaptures.length, 'raw capture count differs from control captures')
    assert.equal(controlPixels.length, controlCaptures.length, 'control pixel count differs from control captures')
    const coreSha256 = ownProp(control, 'coreSha256')
    const effectSha256 = ownProp(control, 'effectSha256')
    return {
        kind: 'zero-density',
        dsl,
        frames: [...controlFrames],
        presentedFrames: ownProp(control, 'presentedFrames'),
        targetPasses: ownProp(control, 'targetPasses'),
        gpu: ownProp(control, 'gpu'),
        ...(coreSha256 ? { coreSha256 } : {}),
        ...(isPlainRecord(effectSha256) ? { effectSha256: { ...effectSha256 } } : {}),
        captures: controlCaptures.map((capture, index) => ({
            ...capture,
            diffPixels: countDifferentPixels(rawCaptures[index], controlPixels[index]),
        })),
    }
}

/** Reject particle observations whose frames match or collapse onto their zero-density control. */
export function validateParticleDepositControl(observation) {
    assertPlainObject(observation, 'validateParticleDepositControl observation')
    const { effectId, frames, captures } = observation
    const idLabel = formatVal(effectId)
    const control = observation.particleDepositControl
    assert.ok(control && typeof control === 'object', `${idLabel}: zero-density particle deposit control is missing`)
    assert.equal(control.kind, 'zero-density', `${idLabel}: unexpected particle deposit control kind`)
    assert.ok(typeof control.dsl === 'string' && /\bdensity\s*:\s*0\b/.test(control.dsl),
        `${idLabel}: zero-density control DSL is missing density: 0`)
    if (typeof observation.inputDsl === 'string') {
        assert.equal(control.dsl, zeroDensityParticleDsl(observation.inputDsl),
            `${idLabel}: zero-density control DSL does not match derived input program`)
    }
    assert.deepEqual(control.frames, frames, `${idLabel}: zero-density control frames differ from observation`)
    assert.equal(control.presentedFrames, frames.length, `${idLabel}: a zero-density control frame was not presented`)
    assert.ok(Number.isInteger(control.targetPasses) && control.targetPasses >= frames.length,
        `${idLabel}: zero-density control target execution is missing`)
    assert.ok(isDenseArray(control.captures) && control.captures.length === captures.length,
        `${idLabel}: zero-density control captures are missing`)
    assert.equal(control.gpu, observation.gpu, `${idLabel}: zero-density control ran on a different GPU`)
    if (observation.coreSha256) assert.equal(control.coreSha256, observation.coreSha256, `${idLabel}: zero-density control core digest differs`)
    if (observation.effectSha256) assert.deepEqual(control.effectSha256, observation.effectSha256, `${idLabel}: zero-density control effect digests differ`)
    for (let index = 0; index < captures.length; index++) {
        assert.ok(Object.hasOwn(captures, index) && isPlainRecord(captures[index]), `${idLabel}: captured-frame evidence is missing`)
        assert.ok(isPlainRecord(control.captures[index]), `${idLabel}: zero-density control capture entry is missing`)
        const capture = captures[index]
        const controlCapture = control.captures[index]
        assert.equal(controlCapture.frame, capture.frame, `${idLabel}: control capture frame does not match observation`)
        assert.equal(controlCapture.time, capture.time, `${idLabel}: control capture time does not match observation`)
        assert.equal(controlCapture.width, capture.width, `${idLabel}: control capture width does not match observation`)
        assert.equal(controlCapture.height, capture.height, `${idLabel}: control capture height does not match observation`)
        assert.ok(Number.isInteger(controlCapture.finiteSamples) && controlCapture.finiteSamples >= controlCapture.width * controlCapture.height * 4,
            `${idLabel}: control finite-sample evidence is missing`)
        assert.ok(Number.isInteger(controlCapture.presentCount) && controlCapture.presentCount > 0,
            `${idLabel}: control frame was not presented`)
        assert.ok(Number.isInteger(controlCapture.targetPassCount) && controlCapture.targetPassCount > 0,
            `${idLabel}: control target did not execute for a frame`)
        assert.ok(Number.isInteger(controlCapture.nonzeroRgbPixels) && controlCapture.nonzeroRgbPixels >= 0 &&
            controlCapture.nonzeroRgbPixels <= controlCapture.width * controlCapture.height,
        `${idLabel}: control frame nonzero pixel count is invalid`)
        assert.match(controlCapture.sha256 ?? '', /^[0-9a-f]{64}$/, `${idLabel}: control pixel digest is missing`)
        assert.notEqual(capture.sha256, controlCapture.sha256,
            `${idLabel}: frame ${capture.frame} equals its zero-density control (missing particle deposits)`)
        assert.ok(Number.isInteger(controlCapture.diffPixels) && controlCapture.diffPixels > 1,
            `${idLabel}: frame ${capture.frame} differs from its zero-density control by ${formatVal(controlCapture.diffPixels)} pixel(s) (missing or collapsed particle deposits)`)
    }
    assert.equal(control.captures.reduce((sum, frame) => sum + frame.targetPassCount, 0), control.targetPasses,
        `${idLabel}: control target execution total differs from captured frames`)
}

/** Validate real presented-frame evidence independently of the loading matrix. */
export function validatePresentedObservation(observation, options = {}) {
    assertPlainObject(observation, 'validatePresentedObservation observation')
    assertPlainObject(options, 'validatePresentedObservation options')
    const requireParticleDepositControl = ownOr(options, 'requireParticleDepositControl', false)
    const effectId = ownProp(observation, 'effectId')
    const idLabel = formatVal(effectId)
    const frames = ownProp(observation, 'frames')
    const presentedFrames = ownProp(observation, 'presentedFrames')
    const targetPasses = ownProp(observation, 'targetPasses')
    const captures = ownProp(observation, 'captures')
    const gpu = ownProp(observation, 'gpu')
    const particleDepositControl = ownProp(observation, 'particleDepositControl')
    const validFrames = Array.isArray(frames) && frames.length >= 2 && Object.hasOwn(frames, 0) && frames[0] === 0 && (() => {
        for (let i = 0; i < frames.length; i++) {
            if (!Object.hasOwn(frames, i) || !Number.isInteger(frames[i]) || (i > 0 && frames[i] <= frames[i - 1])) {
                return false
            }
        }
        return true
    })()
    assert.ok(validFrames, `${idLabel}: advancing simulation frames are missing`)
    assert.equal(presentedFrames, frames.length, `${idLabel}: a frame was not presented and read`)
    assert.ok(Number.isInteger(targetPasses) && targetPasses >= frames.length,
        `${idLabel}: target execution is missing`)
    assert.ok(Array.isArray(captures) && captures.length === frames.length,
        `${idLabel}: captured-frame evidence is missing`)
    for (let index = 0; index < captures.length; index++) {
        assert.ok(Object.hasOwn(captures, index) && isPlainRecord(captures[index]), `${idLabel}: captured-frame evidence is missing`)
        const capture = captures[index]
        assert.equal(capture.frame, frames[index], `${idLabel}: captured frame does not match the timeline`)
        assert.ok(Number.isFinite(capture.time) && capture.time >= 0, `${idLabel}: invalid captured time`)
        assert.ok(Number.isInteger(capture.width) && capture.width > 0 && Number.isInteger(capture.height) && capture.height > 0,
            `${idLabel}: invalid capture dimensions`)
        assert.ok(Number.isInteger(capture.finiteSamples) && capture.finiteSamples >= capture.width * capture.height * 4,
            `${idLabel}: raw finite-sample evidence is missing`)
        assert.ok(Number.isInteger(capture.presentCount) && capture.presentCount > 0, `${idLabel}: frame was not presented`)
        assert.ok(Number.isInteger(capture.targetPassCount) && capture.targetPassCount > 0, `${idLabel}: target did not execute for a frame`)
        assert.ok(Number.isInteger(capture.nonzeroRgbPixels) && capture.nonzeroRgbPixels > 0 && capture.nonzeroRgbPixels <= capture.width * capture.height,
            `${idLabel}: captured frame is empty or invalid`)
        assert.ok(/^[0-9a-f]{64}$/.test(capture.sha256 ?? ''), `${idLabel}: captured pixel digest is missing`)
    }
    assert.equal(captures.reduce((sum, frame) => sum + frame.targetPassCount, 0), targetPasses,
        `${idLabel}: target execution total differs from captured frames`)
    assert.ok(typeof gpu === 'string' && gpu.trim(), `${idLabel}: GPU identity is missing`)
    if (requireParticleDepositControl || particleDepositControl !== undefined) {
        validateParticleDepositControl(observation)
    }
}

/** Every loading/backend group must prove the complete identity set itself. */
export function validatePresentedCoverage(report, expectedIds) {
    assertPlainObject(report, 'validatePresentedCoverage report')
    if (!isDenseArray(expectedIds)) {
        throw new TypeError('validatePresentedCoverage expectedIds must be a dense array')
    }
    assert.ok(expectedIds.length > 0, 'expected IDs must be non-empty')
    const ids = [...expectedIds].sort()
    assert.equal(new Set(ids).size, ids.length, 'expected IDs contain duplicates')
    assert.deepEqual(report.expectedEffectIds, expectedIds, 'the report names a different expected ID set')
    assert.deepEqual(report.skipped, [], 'the report contains skipped cases')
    assert.deepEqual(report.failed, [], 'the report contains failed cases')
    assert.ok(isDenseArray(report.observations), 'observations are missing')
    const groups = new Map()
    const gpus = new Map()
    for (const observation of report.observations) {
        assertPlainObject(observation, 'validatePresentedCoverage observation')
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

// A new effect can belong to a collection already built into the reference core.
export function deliveryExtensionNamespace(coreLine, effectId, introduced, referenceIds) {
    if (coreLine !== 'reference' || !introduced.has(effectId)) return undefined
    const namespace = effectId.split('/')[0]
    return referenceIds.some(id => id.startsWith(namespace + '/')) ? undefined : namespace
}

/** Each supported core/effect pairing must independently cover the whole catalog. */
export function validateDeliveryCoverage(report, expectedIds, requiredRefusals = {}, options = {}) {
    assertPlainObject(report, 'validateDeliveryCoverage report')
    assertPlainObject(requiredRefusals, 'validateDeliveryCoverage requiredRefusals')
    assertPlainObject(options, 'validateDeliveryCoverage options')
    assert.ok(Array.isArray(expectedIds) && expectedIds.length > 0, 'expected IDs must be non-empty')
    const ids = [...expectedIds].sort()
    for (const id of Object.keys(requiredRefusals)) assert.ok(ids.includes(id), `${id}: refusal policy names an unknown ID`)
    const particleDepositIds = options.particleDepositIds ?? report.casePolicy?.particleDepositCaseIds ?? []
    assert.ok(Array.isArray(particleDepositIds), 'particleDepositIds must be an array')
    for (const id of particleDepositIds) assert.ok(ids.includes(id), `${id}: particle deposit policy names an unknown ID`)
    assert.equal(new Set(particleDepositIds).size, particleDepositIds.length, 'particle deposit IDs contain duplicates')
    const particleDepositSet = new Set(particleDepositIds)
    assert.equal(new Set(ids).size, ids.length, 'expected IDs contain duplicates')
    // A moved effect has its reference ID in the reference effect delivery.
    const movedIds = options.movedEffectIds ?? report.casePolicy?.movedEffectIds ?? {}
    for (const [id, referenceId] of Object.entries(movedIds)) {
        assert.ok(ids.includes(id), `${id}: moved-effect policy names an unknown ID`)
        assert.ok(!ids.includes(referenceId), `${referenceId}: a moved effect's reference ID is also a catalog ID`)
    }
    const retiredIds = options.retiredReferenceIds ?? report.casePolicy?.retiredReferenceIds ?? []
    assert.ok(Array.isArray(retiredIds), 'retiredReferenceIds must be an array')
    assert.equal(new Set(retiredIds).size, retiredIds.length, 'retired reference IDs contain duplicates')
    const movedTargets = new Set(Object.values(movedIds))
    for (const id of retiredIds) {
        assert.ok(!ids.includes(id), `${id}: a retired reference ID is also a catalog ID`)
        assert.ok(!movedTargets.has(id), `${id}: a retired reference ID is also a moved effect target`)
    }
    const introduced = options.introducedEffectIds ?? report.casePolicy?.introducedEffectIds ?? []
    assert.ok(Array.isArray(introduced), 'introducedEffectIds must be an array')
    const introducedSet = new Set(introduced)
    assert.equal(introducedSet.size, introduced.length, 'duplicate introduced effects')
    for (const id of introduced) {
        assert.ok(ids.includes(id) && !Object.hasOwn(movedIds, id), `${id}: invalid introduced effect`)
    }
    const caseIds = { 'reference': ids.filter(id => !introducedSet.has(id)), 'candidate': ids }
    const targetFor = (effectLine, effectId) => effectLine === 'reference' && Object.hasOwn(movedIds, effectId) ? movedIds[effectId] : effectId
    const lineIds = {
        'reference': [...caseIds['reference'].map(id => targetFor('reference', id)), ...retiredIds].sort(),
        'candidate': [...ids].sort(),
    }
    assert.equal(new Set(lineIds['reference']).size, caseIds['reference'].length + retiredIds.length, 'moved effects share a reference ID')
    assert.deepEqual(report.expectedEffectIds, expectedIds, 'the report names a different expected ID set')
    assert.deepEqual(report.skipped, [], 'the report contains skipped cases')
    assert.deepEqual(report.failed, [], 'the report contains failed cases')
    for (const line of DELIVERY_LINES) {
        const delivery = report.deliveries?.[line]
        assert.match(delivery?.source ?? '', /^[0-9a-f]{40}$/, `${line}: source identity is missing`)
        assert.match(delivery.coreSha256 ?? '', /^[0-9a-f]{64}$/, `${line}: core digest is missing`)
        assert.deepEqual(Object.keys(delivery.effectSha256 ?? {}).sort(), lineIds[line], `${line}: effect ID set differs from baseline`)
        for (const digest of Object.values(delivery.effectSha256)) assert.match(digest, /^[0-9a-f]{64}$/, `${line}: effect digest is invalid`)
    }
    assert.match(report.deliveries['reference'].version ?? '', DELIVERY_VERSION, 'the reference must be a 2.x release')
    assert.ok(isDenseArray(report.observations), 'observations are missing')
    const groups = new Map(), gpus = new Map(), timelines = new Map()
    for (const observation of report.observations) {
        assertPlainObject(observation, 'validateDeliveryCoverage observation')
        const { coreLine, effectLine, backend, effectId } = observation
        assert.ok(DELIVERY_LINES.includes(coreLine) && DELIVERY_LINES.includes(effectLine), 'unknown delivery line')
        assert.ok(CATALOG_BACKENDS.includes(backend), `unknown backend ${backend}`)
        assert.equal(observation.mode, 'bundles', 'delivery observations must use bundles')
        assert.equal(observation.scenario, 'catalog', 'unexpected delivery scenario')
        const extension = deliveryExtensionNamespace(coreLine, effectId, introducedSet, lineIds.reference)
        assert.equal(observation.registeredNamespace, extension, `${effectId}: wrong extension namespace`)
        const requiredRefusal = coreLine === 'reference' && effectLine === 'candidate' ? requiredRefusals[effectId] : null
        assert.equal(observation.status, requiredRefusal ? 'refused' : 'passed', `${effectId}: delivery case did not match its required outcome`)
        assert.equal(observation.coreSha256, report.deliveries[coreLine].coreSha256, `${effectId}: observed core digest differs from the delivery`)
        assert.ok(ownProp(observation.effectSha256, targetFor(effectLine, effectId)), `${effectId}: target bundle was not observed`)
        for (const [id, digest] of Object.entries(observation.effectSha256)) {
            assert.equal(digest, ownProp(report.deliveries[effectLine].effectSha256, id), `${id}: observed effect digest differs from the delivery`)
        }
        if (requiredRefusal) validateExecutionRefusal(observation, requiredRefusal)
        else validatePresentedObservation(observation, { requireParticleDepositControl: particleDepositSet.has(effectId) })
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
        assert.deepEqual((groups.get(key) ?? []).sort(), caseIds[effects], `${key}: ID set differs from baseline`)
    }
}

/** An expected incompatibility must execute and refuse before any GPU pass. */
export function validateExecutionRefusal(observation, required) {
    assertPlainObject(observation, 'validateExecutionRefusal observation')
    assertPlainObject(required, 'validateExecutionRefusal required')
    assert.equal(ownProp(observation, 'status'), 'refused', 'the required capability was not refused')
    const refusal = ownProp(observation, 'refusal')
    assert.equal(ownProp(refusal, 'code'), 'ERR_PORTABLE_EXECUTION_CAPABILITY', 'not an execution capability refusal')
    assert.equal(ownProp(refusal, 'capability'), ownProp(required, 'capability'), 'wrong refused capability')
    assert.equal(ownProp(refusal, 'version'), ownProp(required, 'version'), 'wrong refused capability version')
    assert.ok(['viewMatrix', 'projectionMatrix', 'inverseViewProjection', 'viewPosition',
        'viewNear', 'viewFar', 'viewTanHalfFov', 'viewOrthoHeight'].includes(ownProp(refusal, 'uniform')), 'missing camera global was not observed')
    assert.equal(ownProp(observation, 'renderAttempts'), 1, 'the refusal must follow a real render attempt')
    assert.equal(ownProp(observation, 'targetPasses'), 0, 'the refused target executed')
    assert.equal(ownProp(observation, 'executedPasses'), 0, 'a pass executed before the refusal')
    assert.equal(ownProp(observation, 'presentations'), 0, 'the refused program presented a frame')
    assert.equal(ownProp(observation, 'presentedFrames'), 0, 'the refused program claims presented frames')
    assert.deepEqual(ownProp(observation, 'captures'), [], 'the refused program claims captures')
    assert.deepEqual(ownProp(observation, 'frames'), [], 'the refused program claims a timeline')
    const gpu = ownProp(observation, 'gpu')
    assert.ok(typeof gpu === 'string' && gpu.trim(), 'refusal GPU identity is missing')
}
