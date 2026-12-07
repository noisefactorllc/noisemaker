// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Stipple",
    "namespace": "filter",
    "func": "stipple",
    "description": "Discrete random marks reproducing image tone: pointillize dots, mezzotint dots/lines/strokes, or reticulation (Pointillize, Mezzotint, Reticulation)",
    "tags": [
        "pixel",
        "noise",
        "artist"
    ],
    "globals": {
        "mode": {
            "type": "int",
            "default": 0,
            "define": "MODE",
            "choices": {
                "pointillize": 0,
                "mezzoDots": 1,
                "mezzoLines": 2,
                "mezzoStrokes": 3,
                "reticulation": 4
            },
            "ui": {
                "label": "mode",
                "control": "dropdown"
            }
        },
        "cellSize": {
            "type": "float",
            "default": 8,
            "uniform": "cellSize",
            "min": 3,
            "max": 64,
            "ui": {
                "label": "cell size",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
            }
        },
        "grainSize": {
            "type": "float",
            "default": 2,
            "uniform": "grainSize",
            "min": 0.5,
            "max": 16,
            "ui": {
                "label": "grain size",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "neq": 0
                }
            }
        },
        "density": {
            "type": "float",
            "default": 50,
            "uniform": "density",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "density",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "neq": 0
                }
            }
        },
        "paperColor": {
            "type": "color",
            "default": [
                0.98,
                0.96,
                0.9
            ],
            "uniform": "paperColor",
            "ui": {
                "label": "paper color",
                "control": "color",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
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
            "program": "stipple",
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
        "param": "cellSize",
        "scale": 2
    },
    "loopLevel": "exact"
})
