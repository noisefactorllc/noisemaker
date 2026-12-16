// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Time Mosaic",
    "func": "timeMosaic",
    "namespace": "vj",
    "description": "A matrix of tilted screens samples overlapping parts of the image. Bass shrinks the frames and mids send a turn across the matrix.",
    "starter": false,
    "tags": [
        "audio",
        "distort"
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
            "default": 0.746,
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
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "vjTimeMosaic",
            "inputs": {
                "inputTex": "inputTex"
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
    "defaultProgram": "search vj, synth\n\nnoise(scaleX: 82, scaleY: 97, octaves: 3, speed: 0, seed: 40, colorMode: oklab, hueRotation: 184)\n    .timeMosaic(\n    bass: audio(band: audioBand.low, min: 0, max: 1),\n    mid: audio(band: audioBand.mid, min: 0, max: 1),\n    treble: audio(band: audioBand.high, min: 0, max: 1)\n).write(o0)\nrender(o0)",
    "loopLevel": "exact",
    "tiling": "none",
    "tilingReason": "The bloom and diffraction passes gather light from the entire frame."
})
