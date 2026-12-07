// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Seamless",
    "namespace": "filter",
    "func": "seamless",
    "description": "Edge-blend cross-fade for seamless tiling",
    "tags": [
        "tiling",
        "transform"
    ],
    "globals": {
        "blend": {
            "type": "float",
            "default": 0.25,
            "min": 0,
            "max": 0.5,
            "step": 0.01,
            "zero": 0,
            "uniform": "blend",
            "ui": {
                "label": "blend",
                "control": "slider"
            }
        },
        "repeat": {
            "type": "int",
            "default": 2,
            "min": 1,
            "max": 10,
            "step": 1,
            "zero": 1,
            "randMax": 4,
            "uniform": "repeat",
            "ui": {
                "label": "repeat",
                "control": "slider"
            }
        },
        "curve": {
            "type": "int",
            "default": 1,
            "uniform": "curve",
            "choices": {
                "linear": 0,
                "smooth": 1,
                "sharp": 2
            },
            "ui": {
                "label": "curve",
                "control": "dropdown"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "seamless",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "blends half-image-offset wrapped samples across the full frame",
    "loopLevel": "exact"
})
