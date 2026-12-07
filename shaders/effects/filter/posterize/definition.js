// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Posterize",
    "namespace": "filter",
    "func": "posterize",
    "description": "Posterization/color reduction with gamma control",
    "tags": [
        "color"
    ],
    "globals": {
        "levels": {
            "type": "int",
            "default": 5,
            "uniform": "levels",
            "min": 2,
            "max": 32,
            "step": 1,
            "ui": {
                "label": "levels",
                "control": "slider"
            }
        },
        "gamma": {
            "type": "float",
            "default": 1,
            "uniform": "gamma",
            "min": 0.1,
            "max": 3,
            "step": 0.05,
            "ui": {
                "label": "gamma",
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
            "name": "main",
            "program": "posterize",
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
