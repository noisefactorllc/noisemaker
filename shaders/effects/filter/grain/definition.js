// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Grain",
    "namespace": "filter",
    "func": "grain",
    "description": "Film grain overlay",
    "tags": [
        "noise"
    ],
    "globals": {
        "alpha": {
            "type": "float",
            "default": 0.25,
            "uniform": "alpha",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "alpha",
                "control": "slider"
            }
        },
        "pause": {
            "type": "boolean",
            "default": false,
            "uniform": "pause",
            "ui": {
                "label": "pause",
                "control": "checkbox"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "grain",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "alpha": "alpha",
                "pause": "pause"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "exact"
})
