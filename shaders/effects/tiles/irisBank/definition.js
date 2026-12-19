// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Iris Bank",
    "func": "irisBank",
    "namespace": "tiles",
    "description": "Heptagonal apertures open in sequence across a hexagonal grid of coated glass. Set the resting aperture of the shutters.",
    "starter": true,
    "tags": [
        "geometric"
    ],
    "globals": {
        "zoom": {
            "type": "float",
            "min": 0.35,
            "max": 3,
            "step": 0.001,
            "default": 1,
            "uniform": "zoom",
            "ui": {
                "label": "zoom",
                "control": "slider",
                "category": "view"
            }
        },
        "rotation": {
            "type": "float",
            "min": -180,
            "max": 180,
            "default": 0,
            "uniform": "rotation",
            "ui": {
                "label": "rotation",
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
        "shape": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.5,
            "uniform": "shape",
            "ui": {
                "label": "aperture",
                "control": "slider"
            }
        },
        "relief": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.68,
            "uniform": "relief",
            "ui": {
                "label": "relief",
                "control": "slider"
            }
        },
        "motion": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.72,
            "uniform": "motion",
            "ui": {
                "label": "motion",
                "control": "slider",
                "category": "motion"
            }
        },
        "hueRotation": {
            "type": "float",
            "min": 0,
            "max": 360,
            "default": 0,
            "uniform": "hueRotation",
            "ui": {
                "label": "hue rotate",
                "control": "slider",
                "category": "color"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "tileIrisBank",
            "inputs": {},
            "outputs": {
                "fragColor": "outputTex"
            },
            "blend": false
        }
    ],
    "defaultProgram": "search tiles\n\nirisBank().write(o0)\nrender(o0)",
    "loopLevel": "exact",
    "tiling": "exact"
})
