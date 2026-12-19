// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'
import { composeCatalogCapabilities } from '../../../src/portable/instantiate.js'
import { defaultCapabilityRegistry } from '../../../src/portable/capabilities.js'
import { programCameraProvider } from '../../../src/portable/providers/program-camera.js'

if (!defaultCapabilityRegistry.get(programCameraProvider.id, programCameraProvider.version)) defaultCapabilityRegistry.register(programCameraProvider)

const capabilities = composeCatalogCapabilities({
    "name": "Orbit Script",
    "func": "orbitScript",
    "namespace": "vj",
    "description": "An orbital pen draws a shifting calligraphic signature through three harmonic cycles.",
    "starter": true,
    "tags": [
        "geometric"
    ],
    "globals": {
        "zoom": {
            "type": "float",
            "min": 0.35,
            "max": 2.5,
            "step": 0.001,
            "default": 1,
            "uniform": "zoom",
            "ui": {
                "label": "zoom",
                "control": "slider",
                "category": "view"
            }
        },
        "phase": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0,
            "uniform": "phase",
            "ui": {
                "label": "loop phase",
                "control": "slider",
                "category": "view"
            }
        },
        "hue": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.718,
            "uniform": "hue",
            "ui": {
                "label": "hue",
                "control": "slider",
                "category": "color"
            }
        },
        "glow": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.65,
            "uniform": "glow",
            "ui": {
                "label": "edge glow",
                "control": "slider",
                "category": "color"
            }
        },
        "bgAlpha": {
            "type": "float",
            "min": 0,
            "max": 1,
            "default": 1,
            "uniform": "bgAlpha",
            "ui": {
                "label": "bg opacity",
                "control": "slider",
                "category": "color"
            }
        }
    },
    "textures": {
        "radiance": {
            "width": "screen",
            "height": "screen",
            "format": "rgba16f"
        },
        "highlights": {
            "width": "12.5%",
            "height": "12.5%",
            "format": "rgba16f"
        },
        "veil": {
            "width": "12.5%",
            "height": "12.5%",
            "format": "rgba16f"
        },
        "pathSamples": {
            "width": 109,
            "height": 1,
            "format": "rgba32f"
        }
    },
    "passes": [
        {
            "name": "projectPath",
            "program": "vjOrbitScriptPath",
            "inputs": {},
            "outputs": {
                "fragColor": "pathSamples"
            },
            "blend": false
        },
        {
            "name": "render",
            "program": "vjOrbitScript",
            "inputs": {
                "pathTex": "pathSamples"
            },
            "outputs": {
                "fragColor": "radiance"
            },
            "blend": false
        },
        {
            "name": "isolate",
            "program": "isolate",
            "inputs": {
                "sceneTex": "radiance"
            },
            "outputs": {
                "fragColor": "highlights"
            },
            "blend": false
        },
        {
            "name": "diffuse",
            "program": "diffuse",
            "inputs": {
                "hotTex": "highlights"
            },
            "outputs": {
                "fragColor": "veil"
            },
            "blend": false
        },
        {
            "name": "resolve",
            "program": "resolve",
            "inputs": {
                "sceneTex": "radiance",
                "veilTex": "veil"
            },
            "outputs": {
                "fragColor": "outputTex"
            },
            "blend": false
        }
    ],
    "defaultProgram": "search vj\n\norbitScript(\n    zoom: audio(band: low, min: 0.30232558, max: 0.36744186),\n    phase: audio(band: mid, min: 0, max: 0.012),\n    glow: audio(band: high, min: 0.65, max: 1)\n).write(o0)\nrender(o0)",
    "loopLevel": "exact",
    "tiling": "none",
    "tilingReason": "The bloom and diffraction passes gather light from the entire frame.",
    "capabilities": [
        {
            "id": "noisemaker/program-camera",
            "version": 1
        }
    ],
    "feature": "effects.spatialCamera",
    "paramAliases": {
        "backdrop": "bgAlpha"
    }
})

const effect = new class extends Effect {
    constructor() {
        super({"starter":true})
        Object.assign(this, structuredClone(capabilities.fields))
        capabilities.attach(this)
    }

    onUpdate(...args) {
        return capabilities.hooks.onUpdate.apply(this, args)
    }
}()

export default effect
