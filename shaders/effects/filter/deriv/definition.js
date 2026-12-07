// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Deriv",
    "namespace": "filter",
    "func": "deriv",
    "description": "Derivative-based edge detection",
    "tags": [
        "edges"
    ],
    "globals": {
        "amount": {
            "type": "float",
            "default": 2,
            "uniform": "amount",
            "min": 0.1,
            "max": 5,
            "randMin": 1,
            "ui": {
                "label": "amount",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "deriv",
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
        "renderScale": true,
        "max": 256
    },
    "loopLevel": "exact"
})
