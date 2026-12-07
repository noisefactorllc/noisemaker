// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Spatter",
    "namespace": "filter",
    "func": "spatter",
    "description": "Paint spatter effect",
    "tags": [
        "noise"
    ],
    "globals": {
        "color": {
            "type": "color",
            "default": [
                0.875,
                0.125,
                0.125
            ],
            "uniform": "color",
            "ui": {
                "label": "color",
                "control": "color"
            }
        },
        "density": {
            "type": "float",
            "default": 0.5,
            "uniform": "density",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "density",
                "control": "slider"
            }
        },
        "alpha": {
            "type": "float",
            "default": 0.75,
            "uniform": "alpha",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "alpha",
                "control": "slider"
            }
        },
        "seed": {
            "type": "int",
            "default": 1,
            "uniform": "seed",
            "min": 1,
            "max": 100,
            "step": 1,
            "ui": {
                "label": "seed",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "spatter",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "color": "color",
                "density": "density",
                "alpha": "alpha",
                "seed": "seed"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search filter, synth\n\nsolid(color: #d4d4d4)\n  .spatter(density: 1)\n  .write(o0)",
    "tiling": "exact",
    "loopLevel": "exact"
})
