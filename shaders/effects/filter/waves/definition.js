// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Waves",
    "namespace": "filter",
    "func": "waves",
    "description": "Sine wave distortion",
    "tags": [
        "distort"
    ],
    "globals": {
        "strength": {
            "type": "float",
            "default": 25,
            "uniform": "strength",
            "min": 0,
            "max": 100,
            "zero": 0,
            "ui": {
                "label": "strength",
                "control": "slider"
            }
        },
        "scale": {
            "type": "float",
            "default": 1,
            "uniform": "scale",
            "min": 1,
            "max": 5,
            "ui": {
                "label": "scale",
                "control": "slider"
            }
        },
        "speed": {
            "type": "int",
            "default": 0,
            "uniform": "speed",
            "min": -5,
            "max": 5,
            "ui": {
                "label": "speed",
                "control": "slider"
            }
        },
        "wrap": {
            "type": "int",
            "default": 0,
            "uniform": "wrap",
            "choices": {
                "mirror": 0,
                "repeat": 1,
                "clamp": 2
            },
            "ui": {
                "label": "wrap",
                "control": "dropdown"
            }
        },
        "rotation": {
            "type": "float",
            "default": 0,
            "uniform": "rotation",
            "min": -180,
            "max": 180,
            "ui": {
                "label": "rotation",
                "control": "slider"
            }
        },
        "antialias": {
            "type": "boolean",
            "default": true,
            "uniform": "antialias",
            "ui": {
                "label": "antialias",
                "control": "checkbox"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "waves",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "displaces input coordinates by resolution-proportional sinusoidal UV offsets",
    "loopLevel": "exact"
})
