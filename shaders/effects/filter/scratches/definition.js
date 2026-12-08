// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

class Scratches extends Effect {
    "name" = "Scratches"
    "namespace" = "filter"
    "func" = "scratches"
    "description" = "Film scratch overlay"
    "tags" = [
        "noise"
    ]
    "globals" = {
        "density": {
            "type": "float",
            "default": 0.3,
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
    }
    "passes" = [
        {
            "name": "main",
            "program": "scratches",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "density": "density",
                "alpha": "alpha",
                "seed": "seed"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ]
    "defaultProgram" = "search filter, synth\n\nsolid(color: #2b2b2b)\n.scratches()\n.write(o0)"
    "tiling" = "exact"
    "loopLevel" = "exact"
}

export default new Scratches()
