// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Patchwork",
    "namespace": "filter",
    "func": "patchwork",
    "description": "Needlepoint grid of solid-color squares raised by luminance with lit bevel edges (Patchwork)",
    "tags": [
        "pixel",
        "edges",
        "artist"
    ],
    "globals": {
        "squareSize": {
            "type": "float",
            "default": 16,
            "uniform": "squareSize",
            "min": 4,
            "max": 64,
            "ui": {
                "label": "square size",
                "control": "slider"
            }
        },
        "relief": {
            "type": "float",
            "default": 50,
            "uniform": "relief",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "relief",
                "control": "slider"
            }
        },
        "lightAngle": {
            "type": "float",
            "default": 135,
            "uniform": "lightAngle",
            "min": -180,
            "max": 180,
            "ui": {
                "label": "light angle",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "patchwork",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "overlap",
    "samplingRadius": {
        "param": "squareSize",
        "scale": 1.5
    },
    "loopLevel": "exact"
})
