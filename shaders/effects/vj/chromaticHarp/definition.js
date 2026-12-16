// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Chromatic Harp",
    "func": "chromaticHarp",
    "namespace": "vj",
    "description": "Taut luminous strings fan out along a twisting spine. Bass spreads the two ends of the harp.",
    "starter": true,
    "tags": [
        "audio",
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
        "bass": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.18,
            "uniform": "bass",
            "ui": {
                "label": "bass pressure",
                "control": "slider",
                "category": "audio"
            }
        },
        "mid": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.24,
            "uniform": "mid",
            "ui": {
                "label": "midrange motion",
                "control": "slider",
                "category": "audio"
            }
        },
        "treble": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.16,
            "uniform": "treble",
            "ui": {
                "label": "treble detail",
                "control": "slider",
                "category": "audio"
            }
        },
        "hue": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.42,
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
        "backdrop": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 1,
            "uniform": "backdrop",
            "ui": {
                "label": "background opacity",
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
            "width": 39,
            "height": 2,
            "format": "rgba32f"
        }
    },
    "passes": [
        {
            "name": "projectPath",
            "program": "vjChromaticHarpPath",
            "inputs": {},
            "outputs": {
                "fragColor": "pathSamples"
            },
            "blend": false
        },
        {
            "name": "render",
            "program": "vjChromaticHarp",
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
    "defaultProgram": "search vj\n\nchromaticHarp(\n    bass: audio(band: audioBand.low, min: 0, max: 1),\n    mid: audio(band: audioBand.mid, min: 0, max: 1),\n    treble: audio(band: audioBand.high, min: 0, max: 1)\n).write(o0)\nrender(o0)",
    "loopLevel": "exact",
    "tiling": "none",
    "tilingReason": "The bloom and diffraction passes gather light from the entire frame."
})
