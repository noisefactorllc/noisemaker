/** The renderer-owned camera globals required by camera-aware effect bundles. */
export const PROGRAM_CAMERA_DESCRIPTOR = Object.freeze({
    id: 'noisemaker/program-camera',
    version: 1,
    description: 'Renderer-owned program camera matrices and view scalars in backend clip space',
    dependencies: { parameters: [], resources: [] },
    methods: [],
})

const vectors = [['viewMatrix', 16], ['projectionMatrix', 16], ['inverseViewProjection', 16], ['viewPosition', 3]]
const scalars = ['viewNear', 'viewFar', 'viewTanHalfFov', 'viewOrthoHeight']

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNumericVector(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

function unavailable(uniform) {
    const error = new Error(`ERR_PORTABLE_EXECUTION_CAPABILITY: noisemaker/program-camera@1 requires renderer global ${uniform}`)
    error.code = 'ERR_PORTABLE_EXECUTION_CAPABILITY'
    error.capability = PROGRAM_CAMERA_DESCRIPTOR.id
    error.version = PROGRAM_CAMERA_DESCRIPTOR.version
    error.uniform = uniform
    throw error
}

export const programCameraProvider = Object.freeze({
    id: PROGRAM_CAMERA_DESCRIPTOR.id,
    version: PROGRAM_CAMERA_DESCRIPTOR.version,
    descriptor: PROGRAM_CAMERA_DESCRIPTOR,
    create() {
        return {
            // The lifecycle runs before effect passes on older cores too. Keep
            // this check in the bundle: an immutable old core cannot negotiate
            // a renderer contract introduced after it was published.
            onUpdate(context) {
                const uniforms = isRecord(context) && Object.hasOwn(context, 'uniforms') && isRecord(context.uniforms)
                    ? context.uniforms
                    : null
                for (const [name, length] of vectors) {
                    const value = uniforms && Object.hasOwn(uniforms, name) ? uniforms[name] : undefined
                    if (!isNumericVector(value) || value.length !== length) unavailable(name)
                    const isArr = Array.isArray(value)
                    for (let i = 0; i < length; i++) {
                        if ((isArr && !Object.hasOwn(value, i)) || !Number.isFinite(value[i])) unavailable(name)
                    }
                }
                for (const name of scalars) {
                    const value = uniforms && Object.hasOwn(uniforms, name) ? uniforms[name] : undefined
                    if (!Number.isFinite(value)) unavailable(name)
                }
            },
        }
    },
})
