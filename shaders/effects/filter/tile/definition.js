// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Tile",
    "namespace": "filter",
    "func": "tile",
    "description": "Symmetry-based kaleidoscope tiler",
    "tags": [
        "tiling",
        "transform"
    ],
    "globals": {
        "symmetry": {
            "type": "int",
            "default": 0,
            "uniform": "symmetry",
            "choices": {
                "mirrorXY": 0,
                "rotate2": 1,
                "rotate4": 2,
                "rotate6": 3
            },
            "ui": {
                "label": "symmetry",
                "control": "dropdown"
            }
        },
        "scale": {
            "type": "float",
            "default": 1,
            "min": 0.1,
            "max": 4,
            "step": 0.05,
            "uniform": "scale",
            "randChance": 0,
            "ui": {
                "label": "scale",
                "control": "slider"
            }
        },
        "offsetX": {
            "type": "float",
            "default": 0,
            "min": -1,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "uniform": "offsetX",
            "ui": {
                "label": "offset x",
                "control": "slider"
            }
        },
        "offsetY": {
            "type": "float",
            "default": 0,
            "min": -1,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "uniform": "offsetY",
            "ui": {
                "label": "offset y",
                "control": "slider"
            }
        },
        "angle": {
            "type": "int",
            "default": 0,
            "min": 0,
            "max": 360,
            "step": 1,
            "randChance": 0,
            "uniform": "angle",
            "ui": {
                "label": "angle",
                "control": "slider"
            }
        },
        "repeat": {
            "type": "int",
            "default": 2,
            "min": 1,
            "max": 10,
            "step": 1,
            "randMax": 5,
            "uniform": "repeat",
            "ui": {
                "label": "repeat",
                "control": "slider"
            }
        },
        "aspectLens": {
            "type": "boolean",
            "default": true,
            "uniform": "aspectLens",
            "randChance": 0,
            "ui": {
                "label": "1:1 aspect",
                "control": "checkbox"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "tile",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "applies whole-frame symmetry, rotation, and scale tiling over the input image",
    "loopLevel": "exact"
})
