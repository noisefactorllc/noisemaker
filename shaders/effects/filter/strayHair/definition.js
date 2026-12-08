// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

class StrayHair extends Effect {
    "name" = "Stray Hair"
    "namespace" = "filter"
    "func" = "strayHair"
    "description" = "Stray hair overlay"
    "tags" = [
        "noise"
    ]
    "globals" = {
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
        },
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
    }
    "passes" = [
        {
            "name": "main",
            "program": "strayHair",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "density": "density",
                "seed": "seed",
                "alpha": "alpha"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ]
    "defaultProgram" = "search filter, synth\n\nperlin(scale: 100)\n  .strayHair(density: 1, alpha: 1)\n  .write(o0)"
    "tiling" = "exact"
    "loopLevel" = "exact"
}

export default new StrayHair()
