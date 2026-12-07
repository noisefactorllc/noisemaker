// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Vaseline",
    "namespace": "filter",
    "func": "vaseline",
    "description": "Vaseline lens blur effect",
    "tags": [
        "blur"
    ],
    "globals": {
        "alpha": {
            "type": "float",
            "default": 0.5,
            "uniform": "alpha",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "alpha",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "upsample",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "alpha": "alpha"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "overlap",
    "samplingRadius": {
        "px": 48,
        "renderScale": true
    },
    "loopLevel": "exact"
})
