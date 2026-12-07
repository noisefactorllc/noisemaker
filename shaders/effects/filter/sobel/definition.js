// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Sobel",
    "namespace": "filter",
    "func": "sobel",
    "description": "Classic Sobel edge detection",
    "tags": [
        "edges"
    ],
    "globals": {
        "amount": {
            "type": "float",
            "default": 1,
            "uniform": "amount",
            "min": 0.1,
            "max": 5,
            "zero": 0,
            "randMin": 0.5,
            "ui": {
                "label": "amount",
                "control": "slider"
            }
        },
        "alpha": {
            "type": "float",
            "default": 1,
            "min": 0,
            "max": 1,
            "step": 0.01,
            "uniform": "alpha",
            "ui": {
                "label": "alpha",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "sobel",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "overlap",
    "samplingRadius": {
        "param": "amount",
        "renderScale": true
    },
    "loopLevel": "exact"
})
