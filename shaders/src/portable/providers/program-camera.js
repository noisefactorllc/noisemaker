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
                const uniforms = context?.uniforms
                for (const [name, length] of vectors) {
                    const value = uniforms?.[name]
                    if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== length) unavailable(name)
                    for (let i = 0; i < length; i++) if (!Number.isFinite(value[i])) unavailable(name)
                }
                for (const name of scalars) if (!Number.isFinite(uniforms?.[name])) unavailable(name)
            },
        }
    },
})
