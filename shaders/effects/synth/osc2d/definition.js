// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Osc2D",
    "namespace": "synth",
    "func": "osc2d",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "2D oscillator pattern",
    "tags": [
        "geometric"
    ],
    "globals": {
        "oscType": {
            "type": "member",
            "default": "oscType.sine",
            "enum": "oscType",
            "uniform": "oscType",
            "ui": {
                "label": "osc type"
            }
        },
        "freq": {
            "type": "int",
            "default": 5,
            "min": 1,
            "max": 32,
            "step": 1,
            "zero": 1,
            "uniform": "frequency",
            "ui": {
                "label": "freq"
            }
        },
        "speed": {
            "type": "int",
            "default": 4,
            "min": 0,
            "max": 10,
            "zero": 0,
            "uniform": "speed",
            "ui": {
                "label": "speed"
            }
        },
        "rotation": {
            "type": "int",
            "default": 0,
            "min": -180,
            "max": 180,
            "step": 1,
            "uniform": "rotation",
            "ui": {
                "label": "rotation"
            }
        },
        "seed": {
            "type": "int",
            "default": 0,
            "min": 0,
            "max": 1000,
            "uniform": "seed",
            "ui": {
                "label": "seed",
                "control": "slider",
                "enabledBy": {
                    "param": "oscType",
                    "in": [
                        "oscType.noise1d",
                        "oscType.noise2d"
                    ]
                }
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "osc2d",
            "inputs": {},
            "outputs": {
                "color": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
