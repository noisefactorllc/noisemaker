// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Pixels",
    "namespace": "filter",
    "func": "pixels",
    "description": "Pixelation effect for retro look",
    "tags": [
        "pixel"
    ],
    "globals": {
        "size": {
            "type": "int",
            "default": 16,
            "uniform": "size",
            "min": 1,
            "max": 256,
            "zero": 1,
            "randMax": 50,
            "ui": {
                "label": "size",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "pixels",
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
        "param": "size"
    },
    "loopLevel": "exact"
})
