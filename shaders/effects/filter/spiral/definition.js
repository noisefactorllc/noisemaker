// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Spiral",
    "namespace": "filter",
    "func": "spiral",
    "description": "Spiral distortion",
    "tags": [
        "distort"
    ],
    "globals": {
        "strength": {
            "type": "float",
            "default": -100,
            "uniform": "strength",
            "min": -100,
            "max": 100,
            "zero": 0,
            "ui": {
                "label": "strength",
                "control": "slider"
            }
        },
        "speed": {
            "type": "int",
            "default": 0,
            "uniform": "speed",
            "min": -5,
            "max": 5,
            "randMin": -1,
            "randMax": 1,
            "ui": {
                "label": "speed",
                "control": "slider"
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
        "aspectLens": {
            "type": "boolean",
            "default": true,
            "uniform": "aspectLens",
            "ui": {
                "label": "1:1 aspect",
                "control": "checkbox"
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
            "program": "spiral",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "twists input coordinates radially across the full frame",
    "loopLevel": "exact"
})
