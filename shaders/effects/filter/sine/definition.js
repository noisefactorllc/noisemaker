// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Sine",
    "namespace": "filter",
    "func": "sine",
    "description": "Sine wave color transform",
    "tags": [
        "color"
    ],
    "globals": {
        "amount": {
            "type": "float",
            "default": 7,
            "uniform": "amount",
            "min": 0,
            "max": 20,
            "step": 0.1,
            "zero": 0,
            "ui": {
                "label": "amount",
                "control": "slider"
            }
        },
        "colorMode": {
            "type": "int",
            "default": 1,
            "uniform": "colorMode",
            "choices": {
                "mono": 0,
                "rgb": 1
            },
            "ui": {
                "label": "color mode",
                "control": "dropdown"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "sine",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "amount": "amount",
                "colorMode": "colorMode"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
