/**
 * Noisemaker Rendering Pipeline - Main Export
 *
 * This is the main entry point for the Noisemaker Rendering Pipeline.
 * It exports all the key APIs for compilation, execution, and effect management.
 */

// Language & Compiler
export { lex, parse, validate, compile, unparse, applyParameterUpdates, formatValue, unparseCall, replaceEffect, listSteps, getCompatibleReplacements, predictReplacement } from './lang/index.js'
export { registerOp } from './lang/ops.js'
export { migrate, writeMigrationDirective, MIGRATION_ENTRIES, MIGRATION_REVISION, drawKeyEffectName, drawKeyParamName } from './lang/migration.js'
export { registerStarterOps, registerValidatorHook } from './lang/validator.js'
export { mergeIntoEnums } from './lang/enums.js'
export { default as stdEnums } from './lang/enums.js'

// Runtime Core
import { Effect, groupGlobalsByCategory, getUniformCategory, getCategories, DEFAULT_CATEGORY } from './runtime/effect.js'
export { Effect, groupGlobalsByCategory, getUniformCategory, getCategories, DEFAULT_CATEGORY }
export { registerEffect, unregisterEffect, getEffect, getAllEffects } from './runtime/registry.js'
export { expand } from './runtime/expander.js'
export {
    TILING_MODES,
    validateSamplingRadius,
    validateTilingDeclaration,
    evaluateSamplingRadius,
    inferEffectTilingRestrictions,
    computeProgramOverlap,
    computeClampedTileLayout
} from './runtime/tiling.js'
export { analyzeLiveness, allocateResources } from './runtime/resources.js'

// Tags & Namespaces
export {
    TAG_DEFINITIONS,
    NAMESPACE_DESCRIPTIONS,
    VALID_TAGS,
    VALID_NAMESPACES,
    BUILTIN_NAMESPACE,
    IO_FUNCTIONS,
    isValidTag,
    isValidNamespace,
    isIOFunction,
    getTagDefinition,
    getNamespaceDescription,
    validateTags,
    registerNamespace,
    unregisterNamespace
} from './runtime/tags.js'

// Backend & Pipeline
export { Backend } from './runtime/backend.js'
export { WebGL2Backend } from './runtime/backends/webgl2.js'
export { WebGPUBackend } from './runtime/backends/webgpu.js'
export { CanvasSink, SinkManager } from './runtime/sink.js'
export { FrameExportQueue } from './runtime/frame-export.js'
export {
    GPU_MEMORY_CATEGORIES,
    TEXTURE_FORMAT_BYTES_PER_PIXEL,
    GpuMemoryBudget,
    GpuMemoryBudgetError,
    safeAddBytes,
    safeMultiplyBytes,
    alignBytes,
    bytesPerPixelForFormat,
    computeTextureBytes,
    computeStagingBufferBytes,
    computeBufferBytes,
    measurePipelineBytes,
} from './runtime/gpu-memory-budget.js'
export {
    OBJECT_ID_LO_RADIX,
    BIRTH_ID_LO_RADIX,
    MAX_POINT_OBJECT_ID,
    MAX_POINT_BIRTH_ID,
    ALLOWED_POINT_TEXTURE_FORMATS,
    POINT_TOPOLOGY_CHANGES,
    POINT_RESOURCE_KINDS,
    GAUSSIAN_ATTRIBUTE_NAMES,
    GLSL_DECODE_LEGACY_PREMUL_RGBA8_TO_LINEAR,
    WGSL_DECODE_LEGACY_PREMUL_RGBA8_TO_LINEAR,
    GLSL_COMPARE_POINT_ID_LIMBS,
    WGSL_COMPARE_POINT_ID_LIMBS,
    PointResourceError,
    PointIdExhaustedError,
    PointOperatorContractError,
    PointIdAllocator,
    PointResource,
    assertRgbaPointFormat,
    assertValidObjectId,
    assertValidBirthId,
    encodePointIdLimbs,
    decodePointIdLimbs,
    comparePointIdLimbs,
    pointIdKey,
    decodeLegacyPremulRgba8ToLinear,
    assertGaussianRenderable,
    validatePointOperator,
    writeRawRgbaTexture,
    readRawRgbaTexture,
    runLegacyRgba8ToLinearGpuPass,
    runUnfilteredRgba32fCopyGpuPass,
    runPointIdCompareGpuPass,
} from './runtime/point-resource.js'
import { Pipeline, createPipeline } from './runtime/pipeline.js'
export { Pipeline, createPipeline }

// External Input (MIDI & Audio)
export { MidiState, MidiChannelState, AudioState, MidiInputManager, AudioInputManager, ExternalInputManager } from './runtime/external-input.js'

// Integration
import { compileGraph, createRuntime, recompile } from './runtime/compiler.js'
export { compileGraph, createRuntime, recompile }

// Renderer
export {
    CanvasRenderer,
    cloneParamValue,
    isValidIdentifier,
    sanitizeEnumName,
    getPrimarySurfaceParam,
    hasTexSurfaceParam,
    hasExplicitTexParam,
    getVolGeoParams,
    needsInputTex3d,
    is3dGenerator,
    is3dProcessor,
    isStarterEffect
} from './renderer/canvas.js'
export { EditHistory } from './renderer/edit-history.js'
export { detectSoftwareRendering, classifySoftwareRendering } from './renderer/software-rendering.js'

// Program camera contract
export { CAMERA_FIELDS, defaultProgramCamera, validateProgramCamera } from './scene/camera-contract.js'

// Stability registry
export { featureStability, listFeatures } from './stability.js'

// 1.x `shaders` pragma resolution and isolated edition loader
export {
    SHADERS_PRAGMA_PATTERN,
    DEFAULT_SHADERS_CDN_ORIGIN,
    isLegacy1xEdition,
    parseShadersPragma,
    resolveShadersPragmaSource,
    extractShadersPragma,
    createLegacyEdition,
    registerLegacyEffectInEdition,
    withLegacyEdition,
} from './runtime/shaders-pragma.js'

// Portable effect packages and capability providers. The engine registers
// its own providers (noisemaker/worm-overlay, noisemaker/media-dimensions)
// in the engine's registry when this module loads.
export { normalizePortableDefinition, toPortablePackage } from './portable/definition.js'
export { loadPortablePackage, packageFiles, fileMapFromZip, readFileMap, normalizePackagePath } from './portable/package.js'
export {
    POINT_ATTRIBUTE_LAYOUT_VERSION,
    POINT_ATTRIBUTE_LAYOUT_KEYS,
    POINT_ATTRIBUTE_ENTRY_KEYS,
    POINT_ATTRIBUTE_FORMATS,
    POINT_ATTRIBUTE_KINDS,
    POINT_ATTRIBUTE_ROLES,
} from './portable/grammar.js'
export {
    BUILTIN_POINT_ATTRIBUTE_SPECS,
    CORE_REQUIRED_POINT_ATTRIBUTES,
    GAUSSIAN_REQUIRED_POINT_ATTRIBUTES,
    PointAttributeLayoutError,
    expectedPointAttributePayloadBytes,
    normalizePointAttributeLayout,
    validatePackagePointAttributePayloads,
    checkPointAttributeLayoutCompatibility,
    encodePointAttributePayload,
    decodePointAttributePayload,
} from './portable/point-attribute-layout.js'
export {
    SHARED_DIRECTORY,
    INCLUDE_DIGEST_DOMAIN,
    compareUtf8Bytes,
    validateDeclaredIncludes,
    scanIncludeDirectives,
    resolveStageIncludes,
    resolvePackageIncludes,
    computeStageIncludeDigest,
} from './portable/includes.js'
export { normalizeCapabilityDescriptor, checkCapabilityDeclarations } from './portable/descriptor.js'
export {
    registerPortableCapability,
    getPortableCapability,
    createCapabilityRegistry,
    resolvePortableCapabilities,
    defaultCapabilityRegistry,
    usesProgramCamera
} from './portable/capabilities.js'
export { instantiatePortableEffect } from './portable/instantiate.js'
export { wormOverlayProvider, mediaDimensionsProvider } from './portable/providers/index.js'
export {
    compareEngineVersion,
    effectFileMap,
    parseWorkspace,
    compositionDigest,
    upgradeWorkspace,
    workspaceFromEffect,
    serializeWorkspace,
    packWorkspace,
    unpackWorkspace,
    readPortable,
    checkComposition,
    importSingleEffect,
    exportEffect,
} from './portable/workspace.js'

// ProgramState & UI Utilities
// Re-export for downstream use (noisedeck, shade, etc.)
export { ProgramState } from '../../demo/shaders/lib/program-state.js'
export { Emitter } from '../../demo/shaders/lib/emitter.js'
export { extractEffectsFromDsl } from '../../demo/shaders/lib/dsl-utils.js'

const MAX_PROTO_DEPTH = 64

function isObjectPrototype(proto) {
    return proto !== null &&
        Object.getPrototypeOf(proto) === null &&
        Object.hasOwn(proto, 'constructor') &&
        Object.hasOwn(proto, 'hasOwnProperty') &&
        Object.hasOwn(proto, 'isPrototypeOf') &&
        Object.hasOwn(proto, 'toString')
}

function readObjectProperty(obj, key) {
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj) || ArrayBuffer.isView(obj)) {
        return undefined
    }
    let current = obj
    const seen = new Set()
    for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH; depth++) {
        if (seen.has(current) || isObjectPrototype(current)) return undefined
        seen.add(current)
        if (Object.hasOwn(current, key)) return obj[key]
        current = Object.getPrototypeOf(current)
    }
    return undefined
}

/**
 * Convenience function to create a complete rendering environment
 * @param {HTMLCanvasElement} canvas - Canvas element to render to
 * @param {string} source - DSL source code
 * @param {object} options - Options { preferWebGPU: boolean }
 * @returns {Promise<Pipeline>} Initialized pipeline
 */
export async function createNoisemakerPipeline(canvas, source, options = {}) {
    if (!canvas || typeof canvas !== 'object' || Array.isArray(canvas) || ArrayBuffer.isView(canvas)) {
        throw new TypeError('createNoisemakerPipeline: canvas must be a non-null object')
    }
    const opts = options && typeof options === 'object' && !Array.isArray(options) && !ArrayBuffer.isView(options)
        ? options
        : {}
    const width = readObjectProperty(canvas, 'width') || 800
    const height = readObjectProperty(canvas, 'height') || 600
    const rawPreferWebGPU = Object.hasOwn(opts, 'preferWebGPU') ? opts.preferWebGPU : undefined

    return createRuntime(source, {
        canvas,
        width,
        height,
        preferWebGPU: rawPreferWebGPU ?? true
    })
}

/**
 * Version information
 */
export const VERSION = '0.1.0'
export const PHASE = 4

/**
 * Default export for convenience
 */
export default {
    VERSION,
    PHASE,
    createNoisemakerPipeline,
    createRuntime,
    createPipeline,
    compileGraph,
    Pipeline,
    Effect
}
