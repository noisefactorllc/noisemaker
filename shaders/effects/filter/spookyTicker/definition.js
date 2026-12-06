// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Spooky Ticker",
    "namespace": "filter",
    "func": "spookyTicker",
    "description": "Scrolling pseudo-text ticker overlay",
    "tags": [
        "text"
    ],
    "globals": {
        "rows": {
            "type": "int",
            "default": 2,
            "uniform": "rows",
            "min": 1,
            "max": 3,
            "step": 1,
            "ui": {
                "label": "rows",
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
        "speed": {
            "type": "float",
            "default": 1,
            "uniform": "speed",
            "min": 0,
            "max": 5,
            "step": 0.1,
            "ui": {
                "label": "speed",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "spookyTicker",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "speed": "speed",
                "alpha": "alpha",
                "rows": "rows",
                "seed": "seed"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search filter, synth\n\nsolid(color: #101820)\n  .spookyTicker()\n  .write(o0)",
    "tiling": "exact"
})
