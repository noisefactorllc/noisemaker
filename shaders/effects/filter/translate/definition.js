// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Translate",
    "namespace": "filter",
    "func": "translate",
    "description": "Translate image in X and Y",
    "tags": [
        "transform"
    ],
    "globals": {
        "x": {
            "type": "float",
            "default": 0,
            "uniform": "x",
            "min": -1,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "x",
                "control": "slider"
            }
        },
        "y": {
            "type": "float",
            "default": 0,
            "uniform": "y",
            "min": -1,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "y",
                "control": "slider"
            }
        },
        "wrap": {
            "type": "int",
            "default": 1,
            "uniform": "wrap",
            "choices": {
                "mirror": 0,
                "repeat": 1,
                "clamp": 2
            },
            "randChoices": [
                0,
                1
            ],
            "ui": {
                "label": "wrap",
                "control": "dropdown"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "translate",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search filter, synth\n\ntestPattern()\n  .translate(x: 0.05, y: -0.05)\n  .write(o0)",
    "tiling": "exact",
    "loopLevel": "exact"
})
