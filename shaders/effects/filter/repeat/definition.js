// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Repeat",
    "namespace": "filter",
    "func": "repeat",
    "description": "Tiling repeat",
    "tags": [
        "tiling",
        "transform"
    ],
    "globals": {
        "x": {
            "type": "float",
            "default": 3,
            "min": 1,
            "max": 20,
            "zero": 1,
            "uniform": "x",
            "ui": {
                "label": "repeat x"
            }
        },
        "y": {
            "type": "float",
            "default": 3,
            "min": 1,
            "max": 20,
            "zero": 1,
            "uniform": "y",
            "ui": {
                "label": "repeat y"
            }
        },
        "offsetX": {
            "type": "float",
            "default": 0,
            "min": -1,
            "max": 1,
            "uniform": "offsetX",
            "ui": {
                "label": "offset x"
            }
        },
        "offsetY": {
            "type": "float",
            "default": 0,
            "min": -1,
            "max": 1,
            "uniform": "offsetY",
            "ui": {
                "label": "offset y"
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
            "program": "repeat",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "color": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "remaps UV coordinates across the full frame via fract(st) at default x=3, y=3 (repeat.glsl:27,36)",
    "loopLevel": "exact"
})
