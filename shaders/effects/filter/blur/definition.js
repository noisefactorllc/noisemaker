// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Blur",
    "namespace": "filter",
    "func": "blur",
    "description": "Gaussian blur with separate X and Y radius controls",
    "tags": [
        "blur"
    ],
    "globals": {
        "radiusX": {
            "type": "int",
            "default": 5,
            "uniform": "radiusX",
            "min": 0,
            "max": 50,
            "step": 1,
            "zero": 0,
            "ui": {
                "label": "radius x",
                "control": "slider"
            }
        },
        "radiusY": {
            "type": "int",
            "default": 5,
            "uniform": "radiusY",
            "min": 0,
            "max": 50,
            "step": 1,
            "zero": 0,
            "ui": {
                "label": "radius y",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "blurH",
            "program": "blurH",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "_blurTemp"
            }
        },
        {
            "name": "blurV",
            "program": "blurV",
            "inputs": {
                "inputTex": "_blurTemp"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "_blurTemp": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        }
    },
    "tiling": "overlap",
    "samplingRadius": {
        "max": [
            {
                "param": "radiusX",
                "renderScale": true
            },
            {
                "param": "radiusY",
                "renderScale": true
            }
        ]
    },
    "loopLevel": "exact"
})
