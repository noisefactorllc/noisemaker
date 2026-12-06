// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Scroll",
    "namespace": "filter",
    "func": "scroll",
    "description": "Scrolling offset animation",
    "tags": [
        "transform"
    ],
    "globals": {
        "x": {
            "type": "float",
            "default": 0,
            "min": -10,
            "max": 10,
            "uniform": "x",
            "ui": {
                "label": "offset x"
            }
        },
        "y": {
            "type": "float",
            "default": 0,
            "min": -10,
            "max": 10,
            "uniform": "y",
            "ui": {
                "label": "offset y"
            }
        },
        "speedX": {
            "type": "float",
            "default": 1,
            "min": -10,
            "max": 10,
            "zero": 0,
            "uniform": "speedX",
            "ui": {
                "label": "speed x"
            }
        },
        "speedY": {
            "type": "float",
            "default": 1,
            "min": -10,
            "max": 10,
            "zero": 0,
            "uniform": "speedY",
            "ui": {
                "label": "speed y"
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
            "name": "main",
            "program": "scroll",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "color": "outputTex"
            }
        }
    ],
    "defaultProgram": "search filter, synth\n\ntestPattern()\n.scroll(speedX: 1, speedY: 1)\n.write(o0)",
    "tiling": "exact"
})
