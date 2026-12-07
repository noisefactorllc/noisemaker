// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Ridge",
    "namespace": "filter",
    "func": "ridge",
    "description": "Ridge/crease enhancement",
    "tags": [
        "edges"
    ],
    "globals": {
        "level": {
            "type": "float",
            "default": 0.5,
            "uniform": "level",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "level",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "ridge",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "level": "level"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
