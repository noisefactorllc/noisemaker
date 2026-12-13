// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Hatch",
    "namespace": "filter",
    "func": "hatch",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "Hand-drawn sketch engine covering Graphic Pen, Charcoal, Chalk & Charcoal, Conte Crayon, Crosshatch, and Colored Pencil filters",
    "tags": [
        "noise",
        "edges",
        "artist"
    ],
    "globals": {
        "mode": {
            "type": "int",
            "default": 0,
            "define": "MODE",
            "choices": {
                "pen": 0,
                "charcoal": 1,
                "chalkCharcoal": 2,
                "conte": 3,
                "crosshatch": 4,
                "coloredPencil": 5
            },
            "ui": {
                "label": "mode",
                "control": "dropdown"
            }
        },
        "strokeLength": {
            "type": "float",
            "default": 50,
            "uniform": "strokeLength",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "stroke length",
                "control": "slider"
            }
        },
        "direction": {
            "type": "int",
            "default": 0,
            "uniform": "direction",
            "choices": {
                "rightDiag": 0,
                "horizontal": 1,
                "leftDiag": 2,
                "vertical": 3
            },
            "ui": {
                "label": "direction",
                "control": "dropdown"
            }
        },
        "balance": {
            "type": "float",
            "default": 50,
            "uniform": "balance",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "balance",
                "control": "slider"
            }
        },
        "pressure": {
            "type": "float",
            "default": 50,
            "uniform": "pressure",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "pressure",
                "control": "slider"
            }
        },
        "inkColor": {
            "type": "color",
            "default": [
                0.1,
                0.1,
                0.1
            ],
            "uniform": "inkColor",
            "ui": {
                "label": "ink color",
                "control": "color",
                "enabledBy": {
                    "param": "mode",
                    "notIn": [
                        4,
                        5
                    ]
                }
            }
        },
        "paperColor": {
            "type": "color",
            "default": [
                0.96,
                0.94,
                0.88
            ],
            "uniform": "paperColor",
            "ui": {
                "label": "paper color",
                "control": "color",
                "enabledBy": {
                    "param": "mode",
                    "notIn": [
                        4
                    ]
                }
            }
        }
    },
    "passes": [
        {
            "name": "hatch",
            "program": "hatch",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "strokeLength": "strokeLength",
                "direction": "direction",
                "balance": "balance",
                "pressure": "pressure",
                "inkColor": "inkColor",
                "paperColor": "paperColor"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "overlap",
    "samplingRadius": 1,
    "loopLevel": "exact"
})
