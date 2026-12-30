/**
 * Effect preflight — static, side-effect-free analysis of an effect definition
 * against device capabilities.
 *
 * Impossible cases (a program with no GLSL source on WebGL2, no WGSL on
 * WebGPU) and device-specific format changes (MRT attachments demoted by the
 * color-attachment byte budget, textures clamped by MAX_TEXTURE_SIZE) would
 * otherwise surface only during pipeline initialization and compilation.
 * preflightEffect() consumes a definition plus a capabilities object — the
 * same shape Pipeline.getCapabilities() returns — and predicts both before
 * anything is compiled:
 *
 *   {
 *     backends: {
 *       webgl2: { authorable: boolean, reasons: string[] },
 *       webgpu: { authorable: boolean, reasons: string[] }
 *     },
 *     formatChanges: [{ texture, pass, from, to, budget }],
 *     clamps: [{ texture, field, requested, limit }]
 *   }
 *
 * Authorability mirrors what the backends actually accept:
 *  - WebGL2 compileProgram() reads spec.source || spec.glsl || spec.fragment
 *    (GLSL); WGSL-only programs cannot run there.
 *  - WebGPU resolveWGSLSource() reads spec.wgsl, then non-GLSL
 *    source/fragment; GLSL-only programs cannot run there.
 *
 * The predicted MRT demotion replicates Pipeline.applyMrtFormatBudget()
 * exactly (trailing rgba32f attachments demoted to rgba16f until the group
 * fits maxColorBytesPerSample), and texture clamps mirror the
 * maxTextureSize enforcement applied at allocation time.
 */

import { alignBytes } from './gpu-memory-budget.js'

const GLSL_VERSION_DIRECTIVE = /^[ \t]*#[ \t]*version\b/m
const GLSL_MAIN_SIGNATURE = /\bvoid\s+main\s*\(/
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_FOR_EACH = Map.prototype.forEach

/**
 * Strip `//` line comments and `/* ... *\/` block comments (supporting WGSL
 * nested block comments) while preserving line breaks and token separation.
 * @param {string} text
 * @returns {string}
 */
export function stripShaderComments(text, nested = true) {
    if (typeof text !== 'string') return ''
    let out = ''
    let blockDepth = 0
    for (let i = 0; i < text.length;) {
        const ch = text[i]
        const next = text[i + 1]
        if (blockDepth > 0) {
            if (nested && ch === '/' && next === '*') {
                out += '  '
                blockDepth++
                i += 2
            } else if (ch === '*' && next === '/') {
                out += '  '
                blockDepth--
                i += 2
            } else {
                out += ch === '\n' ? '\n' : ' '
                i++
            }
        } else if (ch === '/' && next === '/') {
            out += '  '
            i += 2
            while (i < text.length && text[i] !== '\n' && text[i] !== '\r') {
                out += ' '
                i++
            }
        } else if (ch === '/' && next === '*') {
            out += '  '
            blockDepth = 1
            i += 2
        } else {
            out += ch
            i++
        }
    }
    // A literal /* inside a GLSL block is ordinary text. Retry only if
    // nesting left a block open, so balanced WGSL comments stay hidden.
    if (nested && blockDepth > 0) return stripShaderComments(text, false)
    return out
}

/**
 * Byte cost per sample of a color attachment format, for the MRT
 * attachment budget. Unlisted formats (including defaulted rgba16f
 * surfaces) cost 8.
 * @param {string|undefined} format - Texture format name
 * @param {string} [backend] - Active backend name
 * @returns {number} Bytes per sample
 */
export function mrtFormatBytes(format, backend) {
    switch (format) {
        case 'rgba32f':
        case 'rgba32float':
            return 16
        case 'rgba8':
        case 'rgba8unorm':
            return backend === 'WebGPU' ? 8 : 4
        case 'rg16f':
        case 'rg16float':
        case 'r32f':
        case 'r32float':
            return 4
        case 'rg8':
        case 'rg8unorm':
        case 'r16f':
        case 'r16float':
            return 2
        case 'r8':
        case 'r8unorm':
            return 1
        default:
            return 8
    }
}

// WebGPU aligns each attachment in output order, before adding its cost.
export function mrtAttachmentBytes(formats, backend) {
    if (!Array.isArray(formats)) return 0
    let total = 0
    const length = formats.length
    for (let i = 0; i < length; i++) {
        const format = Object.hasOwn(formats, i) ? formats[i] : undefined
        if (backend === 'WebGPU') {
            switch (format) {
                case 'r32f': case 'r32float':
                case 'rg32f': case 'rg32float':
                case 'rgba32f': case 'rgba32float':
                    total = alignBytes(total, 4)
                    break
                case 'r16f': case 'r16float':
                case 'rg16f': case 'rg16float':
                case 'rgba16f': case 'rgba16float':
                case undefined:
                    total = alignBytes(total, 2)
                    break
            }
        }
        total += mrtFormatBytes(format, backend)
    }
    return total
}

export function isGLSLSource(text) {
    if (typeof text !== 'string') return false
    const stripped = stripShaderComments(text)
    return GLSL_VERSION_DIRECTIVE.test(stripped) || GLSL_MAIN_SIGNATURE.test(stripped)
}

// Each predicate selects the source exactly as its backend's compileProgram
// does, then asks whether that source is in the backend's language: a
// backend that selects source in the other language fails to compile it.

function ownShaderSource(bucket, key) {
    if (!Object.hasOwn(bucket, key)) return null
    const value = bucket[key]
    return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function isWGSLBucket(bucket) {
    if (!isPlainRecord(bucket)) return false
    // WebGPU resolveWGSLSource(): wgsl, then non-GLSL source, then non-GLSL fragment.
    if (ownShaderSource(bucket, 'wgsl')) return true
    const source = ownShaderSource(bucket, 'source')
    if (source && !isGLSLSource(source)) return true
    const fragment = ownShaderSource(bucket, 'fragment')
    return Boolean(fragment && !isGLSLSource(fragment))
}

function isGLSLBucket(bucket) {
    if (!isPlainRecord(bucket)) return false
    // WebGL2 compileProgram(): source, then glsl, then fragment. A vertex
    // shader alone is not a program source.
    const source = ownShaderSource(bucket, 'source')
    if (source) return isGLSLSource(source)
    if (ownShaderSource(bucket, 'glsl')) return true
    const fragment = ownShaderSource(bucket, 'fragment')
    return Boolean(fragment && isGLSLSource(fragment))
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isPositiveFinite(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function formatIdentifier(value) {
    if (typeof value === 'string') return value
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function definitionPasses(definition) {
    if (!isPlainRecord(definition)) return []
    const rawPasses = ownProp(definition, 'passes')
    if (Array.isArray(rawPasses)) {
        const out = []
        for (let i = 0; i < rawPasses.length; i++) {
            if (Object.hasOwn(rawPasses, i)) out.push(rawPasses[i])
        }
        return out
    }
    if (isPlainRecord(rawPasses)) {
        return Object.entries(rawPasses).map(([name, pass]) => (
            isPlainRecord(pass) && !ownProp(pass, 'name') ? { name, ...pass } : pass
        ))
    }
    return []
}

function isNativeMap(value) {
    try {
        MAP_HAS.call(value, undefined)
        return true
    } catch {
        return false
    }
}

function copyTextureEntries(value, target) {
    if (!isPlainRecord(value)) return
    if (isNativeMap(value)) {
        if (Object.hasOwn(value, Symbol.iterator)) {
            try {
                for (const [texId, spec] of value) MAP_SET.call(target, texId, spec)
            } catch {
                // Malformed iterable Map
            }
        } else {
            MAP_FOR_EACH.call(value, (spec, texId) => {
                MAP_SET.call(target, texId, spec)
            })
        }
        return
    }
    for (const [texId, spec] of Object.entries(value)) {
        MAP_SET.call(target, texId, spec)
    }
}

function definitionTextures(definition) {
    if (!isPlainRecord(definition)) return null
    const raw2d = ownProp(definition, 'textures')
    const raw3d = ownProp(definition, 'textures3d')
    if (!isPlainRecord(raw2d) && !isPlainRecord(raw3d)) return null
    const combined = new Map()
    copyTextureEntries(raw2d, combined)
    // The expander registers textures3d last, overriding a matching 2D id.
    copyTextureEntries(raw3d, combined)
    return combined
}

/**
 * Predict per-backend authorability and device-limit-driven format changes
 * for an effect definition.
 *
 * @param {object} definition - Effect definition (plain object or Effect instance)
 * @param {object} capabilities - Device capabilities
 *   ({ maxDrawBuffers, maxTextureSize, maxColorBytesPerSample, ... });
 *   omitted or partial capabilities are simply not checked.
 * @param {Object<string, object>} [shaders] - Per-program shader buckets as
 *   produced by loadEffectShaders() ({ program: { glsl|fragment|vertex|wgsl } });
 *   defaults to definition.shaders. When absent, source availability is
 *   unknown and only structural/limit checks are reported.
 * @param {string} [backend] - Active backend name for color attachment accounting.
 * @returns {{ backends: {webgl2: {authorable: boolean, reasons: string[]}, webgpu: {authorable: boolean, reasons: string[]}}, formatChanges: Array, clamps: Array }}
 */
export function preflightEffect(definition, capabilities, shaders, backend) {
    const caps = isPlainRecord(capabilities) ? capabilities : {}
    const shadersArg = shaders || ownProp(definition, 'shaders')
    const hasShaderInfo = isPlainRecord(shadersArg) && Object.keys(shadersArg).length > 0
    const buckets = hasShaderInfo ? shadersArg : {}
    const passes = definitionPasses(definition)
    const textures = definitionTextures(definition)

    const webgl2Reasons = []
    const webgpuReasons = []
    const formatChanges = []
    const clamps = []
    const rawBudget = ownProp(caps, 'maxColorBytesPerSample')
    const rawMaxDrawBuffers = ownProp(caps, 'maxDrawBuffers')
    const rawMaxTextureSize = ownProp(caps, 'maxTextureSize')
    const budget = isPositiveFinite(rawBudget) ? rawBudget : null
    const maxDrawBuffers = isPositiveFinite(rawMaxDrawBuffers) ? rawMaxDrawBuffers : null
    const maxTextureSize = isPositiveFinite(rawMaxTextureSize) ? rawMaxTextureSize : null
    const effectiveFormats = new Map()
    const formatOf = (texId, spec) => (
        MAP_HAS.call(effectiveFormats, texId) ? MAP_GET.call(effectiveFormats, texId) : ownProp(spec, 'format')
    )

    for (const pass of passes) {
        if (!isPlainRecord(pass)) continue
        const program = ownProp(pass, 'program')
        if (!program) continue
        const passName = ownProp(pass, 'name')
        const passId = ownProp(pass, 'id')
        const programLabel = formatIdentifier(program)
        const passLabel = formatIdentifier(passName || program)
        const bucket = typeof program === 'string' && Object.hasOwn(buckets, program) ? buckets[program] : undefined

        // Source availability per backend (only when shader info is provided).
        if (hasShaderInfo) {
            if (!isGLSLBucket(bucket)) {
                webgl2Reasons.push(`program '${programLabel}' has no GLSL source (pass '${passLabel}')`)
            }
            if (!isWGSLBucket(bucket)) {
                webgpuReasons.push(`program '${programLabel}' has no WGSL source (pass '${passLabel}')`)
            }
        }

        // MRT draw-buffer limit.
        const rawOutputs = ownProp(pass, 'outputs')
        const outputs = isPlainRecord(rawOutputs) ? rawOutputs : null
        const outputCount = outputs ? Object.keys(outputs).length : 0
        if (maxDrawBuffers !== null && outputCount > maxDrawBuffers) {
            const reason = `pass '${passLabel}' writes ${outputCount} color attachments, device allows ${maxDrawBuffers}`
            webgl2Reasons.push(reason)
            webgpuReasons.push(reason)
        }

        // Predict the applyMrtFormatBudget() demotion for this pass, tracking
        // earlier-pass demotions locally so shared attachments stay in lockstep
        // with Pipeline.applyMrtFormatBudget() without mutating definitions.
        if (budget !== null && outputCount > 1) {
            const entries = Object.values(outputs).map((texId) => ({
                texId,
                spec: textures ? MAP_GET.call(textures, texId) : undefined
            }))
            const sampleBytes = () => mrtAttachmentBytes(entries.map(entry => formatOf(entry.texId, entry.spec)), backend)
            let total = sampleBytes()
            if (total > budget) {
                for (let i = entries.length - 1; i >= 0 && total > budget; i--) {
                    const spec = entries[i].spec
                    if (!isPlainRecord(spec)) continue
                    const currentFormat = formatOf(entries[i].texId, spec)
                    if (currentFormat === 'rgba32f' || currentFormat === 'rgba32float') {
                        formatChanges.push({
                            texture: entries[i].texId,
                            pass: passName || passId || program,
                            from: currentFormat,
                            to: 'rgba16f',
                            budget
                        })
                        MAP_SET.call(effectiveFormats, entries[i].texId, 'rgba16f')
                        total = sampleBytes()
                    }
                }
                if (total > budget) {
                    const reason = `pass '${passLabel}' needs ${total} bytes/sample after format demotion, device allows ${budget}`
                    webgl2Reasons.push(reason)
                    webgpuReasons.push(reason)
                }
            }
        }
    }

    // Predict maxTextureSize clamps for explicit texture dimensions.
    if (textures && maxTextureSize !== null) {
        MAP_FOR_EACH.call(textures, (spec, texId) => {
            if (!isPlainRecord(spec)) return
            for (const field of ['width', 'height', 'depth']) {
                const value = ownProp(spec, field)
                if (typeof value === 'number' && Number.isFinite(value) && value > maxTextureSize) {
                    clamps.push({ texture: texId, field, requested: value, limit: maxTextureSize })
                }
            }
        })
    }

    return {
        backends: {
            webgl2: { authorable: webgl2Reasons.length === 0, reasons: webgl2Reasons },
            webgpu: { authorable: webgpuReasons.length === 0, reasons: webgpuReasons }
        },
        formatChanges,
        clamps
    }
}
