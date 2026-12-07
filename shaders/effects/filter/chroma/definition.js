// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Chroma",
    "namespace": "filter",
    "func": "chroma",
    "description": "Isolate specific hue range with feathering",
    "tags": [
        "color",
        "util"
    ],
    "globals": {
        "targetHue": {
            "type": "float",
            "default": 0.33,
            "uniform": "targetHue",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "target hue",
                "control": "slider"
            }
        },
        "range": {
            "type": "float",
            "default": 0.25,
            "uniform": "range",
            "min": 0,
            "max": 0.5,
            "step": 0.01,
            "ui": {
                "label": "range",
                "control": "slider"
            }
        },
        "feather": {
            "type": "float",
            "default": 0.05,
            "uniform": "feather",
            "min": 0,
            "max": 0.25,
            "step": 0.01,
            "ui": {
                "label": "feather",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "chroma",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
