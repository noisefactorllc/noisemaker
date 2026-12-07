// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Threshold",
    "namespace": "filter",
    "func": "threshold",
    "description": "Threshold/step function",
    "tags": [
        "color",
        "edges"
    ],
    "globals": {
        "level": {
            "type": "float",
            "default": 0.5,
            "min": 0,
            "max": 1,
            "randMin": 0.5,
            "randMax": 0.75,
            "uniform": "level",
            "ui": {
                "label": "level"
            }
        },
        "sharpness": {
            "type": "float",
            "default": 0.5,
            "min": 0,
            "max": 1,
            "uniform": "sharpness",
            "ui": {
                "label": "sharpness"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "thresh",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "color": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
