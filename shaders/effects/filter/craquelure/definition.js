// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Craquelure",
    "namespace": "filter",
    "func": "craquelure",
    "description": "Cracked-plaster groove network with carved relief shading over the image (Craquelure)",
    "tags": [
        "noise",
        "edges",
        "artist"
    ],
    "globals": {
        "spacing": {
            "type": "float",
            "default": 40,
            "uniform": "spacing",
            "min": 5,
            "max": 100,
            "ui": {
                "label": "spacing",
                "control": "slider"
            }
        },
        "depth": {
            "type": "float",
            "default": 50,
            "uniform": "depth",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "depth",
                "control": "slider"
            }
        },
        "brightness": {
            "type": "float",
            "default": 50,
            "uniform": "brightness",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "brightness",
                "control": "slider"
            }
        },
        "seed": {
            "type": "int",
            "default": 1,
            "uniform": "seed",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "seed",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "craquelure",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
