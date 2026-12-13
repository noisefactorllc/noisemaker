// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Wobble",
    "namespace": "filter",
    "func": "wobble",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "Wobble animation effect",
    "tags": [
        "transform"
    ],
    "globals": {
        "speed": {
            "type": "float",
            "default": 5,
            "uniform": "speed",
            "min": 0,
            "max": 5,
            "step": 0.1,
            "zero": 0,
            "ui": {
                "label": "speed",
                "control": "slider"
            }
        },
        "range": {
            "type": "float",
            "default": 0.5,
            "uniform": "range",
            "min": 0,
            "max": 5,
            "step": 0.05,
            "ui": {
                "label": "range",
                "control": "slider"
            }
        },
        "wrap": {
            "type": "int",
            "default": 0,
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
            "program": "wobble",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "speed": "speed",
                "range": "range",
                "time": "time",
                "wrap": "wrap"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "displaces input coordinates by resolution-proportional UV offsets",
    "loopLevel": "exact"
})
