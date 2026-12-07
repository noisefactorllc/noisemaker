// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Bloom",
    "namespace": "filter",
    "func": "bloom",
    "description": "Multi-pass bloom with bright-pass extraction and configurable glow",
    "tags": [
        "lens"
    ],
    "globals": {
        "threshold": {
            "type": "float",
            "default": 0.8,
            "uniform": "threshold",
            "min": 0,
            "max": 2,
            "step": 0.05,
            "ui": {
                "label": "threshold",
                "control": "slider"
            }
        },
        "softKnee": {
            "type": "float",
            "default": 0.2,
            "uniform": "softKnee",
            "min": 0,
            "max": 0.5,
            "step": 0.01,
            "ui": {
                "label": "soft knee",
                "control": "slider"
            }
        },
        "intensity": {
            "type": "float",
            "default": 1,
            "uniform": "intensity",
            "min": 0,
            "max": 3,
            "step": 0.05,
            "zero": 0,
            "ui": {
                "label": "intensity",
                "control": "slider"
            }
        },
        "radius": {
            "type": "int",
            "default": 32,
            "uniform": "radius",
            "min": 1,
            "max": 128,
            "step": 1,
            "ui": {
                "label": "radius",
                "control": "slider"
            }
        },
        "taps": {
            "type": "int",
            "default": 8,
            "uniform": "taps",
            "min": 8,
            "max": 64,
            "step": 1,
            "ui": {
                "label": "taps",
                "control": "slider"
            }
        },
        "tint": {
            "type": "color",
            "default": [
                1,
                1,
                1
            ],
            "uniform": "tint",
            "ui": {
                "label": "tint",
                "control": "color"
            }
        }
    },
    "passes": [
        {
            "name": "brightPass",
            "program": "brightPass",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "_brightTex"
            }
        },
        {
            "name": "ntapGather",
            "program": "ntapGather",
            "inputs": {
                "inputTex": "_brightTex"
            },
            "outputs": {
                "fragColor": "_bloomTex"
            }
        },
        {
            "name": "composite",
            "program": "composite",
            "inputs": {
                "inputTex": "inputTex",
                "bloomTex": "_bloomTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "_brightTex": {
            "width": "input",
            "height": "input",
            "format": "rgba16float"
        },
        "_bloomTex": {
            "width": "input",
            "height": "input",
            "format": "rgba16float"
        }
    },
    "tiling": "overlap",
    "samplingRadius": {
        "param": "radius",
        "renderScale": true
    },
    "loopLevel": "exact"
})
