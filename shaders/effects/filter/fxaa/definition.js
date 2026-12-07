// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Fxaa",
    "namespace": "filter",
    "func": "fxaa",
    "description": "Fast approximate anti-aliasing",
    "tags": [
        "antialiasing"
    ],
    "globals": {
        "strength": {
            "type": "float",
            "default": 1,
            "uniform": "strength",
            "min": 0,
            "max": 1,
            "ui": {
                "label": "strength",
                "control": "slider"
            }
        },
        "sharpness": {
            "type": "float",
            "default": 1,
            "uniform": "sharpness",
            "min": 0.1,
            "max": 10,
            "step": 0.1,
            "ui": {
                "label": "sharpness",
                "control": "slider"
            }
        },
        "threshold": {
            "type": "float",
            "default": 0,
            "uniform": "threshold",
            "min": 0,
            "max": 1,
            "ui": {
                "label": "threshold",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "fxaa",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search filter, synth\n\npattern(type: stripes, scale: 10, rotation: 30, smoothness: 0.001, bgColor: #666666)\n  .fxaa()\n  .write(o0)",
    "tiling": "overlap",
    "samplingRadius": 1,
    "loopLevel": "exact"
})
