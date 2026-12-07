// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Polygon",
    "namespace": "synth",
    "func": "polygon",
    "description": "Geometric shape generator",
    "tags": [
        "geometric"
    ],
    "globals": {
        "sides": {
            "type": "int",
            "default": 3,
            "min": 3,
            "max": 64,
            "step": 1,
            "uniform": "sides",
            "ui": {
                "label": "sides",
                "control": "slider"
            }
        },
        "radius": {
            "type": "float",
            "default": 0.5,
            "min": 0,
            "max": 1,
            "randMin": 0.5,
            "uniform": "radius",
            "ui": {
                "label": "radius"
            }
        },
        "smooth": {
            "type": "float",
            "default": 0.01,
            "min": 0,
            "max": 1,
            "zero": 0,
            "randMax": 0.5,
            "uniform": "smoothing",
            "ui": {
                "label": "smooth"
            }
        },
        "rotation": {
            "type": "float",
            "default": 0,
            "min": -180,
            "max": 180,
            "uniform": "rotation",
            "ui": {
                "label": "rotation",
                "control": "slider"
            }
        },
        "fgColor": {
            "type": "color",
            "default": [
                1,
                1,
                1
            ],
            "uniform": "fgColor",
            "ui": {
                "label": "fg color",
                "control": "color",
                "category": "color"
            }
        },
        "fgAlpha": {
            "type": "float",
            "default": 1,
            "randMin": 0.85,
            "min": 0,
            "max": 1,
            "uniform": "fgAlpha",
            "ui": {
                "label": "fg opacity",
                "control": "slider",
                "category": "color"
            }
        },
        "bgColor": {
            "type": "color",
            "default": [
                0,
                0,
                0
            ],
            "uniform": "bgColor",
            "ui": {
                "label": "bg color",
                "control": "color",
                "category": "color"
            }
        },
        "bgAlpha": {
            "type": "float",
            "default": 1,
            "min": 0,
            "max": 1,
            "randMin": 0.85,
            "uniform": "bgAlpha",
            "ui": {
                "label": "bg opacity",
                "control": "slider",
                "category": "color"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "shape",
            "inputs": {},
            "outputs": {
                "color": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
