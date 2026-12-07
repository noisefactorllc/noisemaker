// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Texture",
    "namespace": "filter",
    "func": "texture",
    "description": "Procedural surface and material texture overlay",
    "tags": [
        "noise"
    ],
    "globals": {
        "mode": {
            "type": "int",
            "default": 3,
            "define": "MODE",
            "choices": {
                "canvas": 0,
                "crosshatch": 1,
                "halftone": 2,
                "paper": 3,
                "stucco": 4,
                "regular": 5,
                "soft": 6,
                "sprinkles": 7,
                "clumped": 8,
                "contrasty": 9,
                "enlarged": 10,
                "stippled": 11,
                "horizontal": 12,
                "vertical": 13,
                "speckle": 14
            },
            "displayOrder": [
                "canvas",
                "clumped",
                "contrasty",
                "crosshatch",
                "enlarged",
                "halftone",
                "horizontal",
                "paper",
                "regular",
                "soft",
                "speckle",
                "sprinkles",
                "stippled",
                "stucco",
                "vertical"
            ],
            "ui": {
                "label": "mode",
                "control": "dropdown"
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
        },
        "scale": {
            "type": "float",
            "default": 1,
            "uniform": "scale",
            "min": 0.1,
            "max": 10,
            "step": 0.1,
            "randMax": 4,
            "ui": {
                "label": "scale",
                "control": "slider"
            }
        },
        "intensity": {
            "type": "float",
            "default": 40,
            "uniform": "intensity",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "intensity",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "gt": 4
                }
            }
        },
        "contrast": {
            "type": "float",
            "default": 50,
            "uniform": "contrast",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "contrast",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "gt": 4
                }
            }
        },
        "mono": {
            "type": "boolean",
            "default": true,
            "uniform": "mono",
            "ui": {
                "label": "mono",
                "control": "checkbox",
                "enabledBy": {
                    "param": "mode",
                    "gt": 4
                }
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "texture",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "alpha": "alpha",
                "scale": "scale",
                "intensity": "intensity",
                "contrast": "contrast",
                "mono": "mono"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search filter, synth\n\nsolid(color: #d1d1d1)\n  .texture(alpha: 0.75)\n  .write(o0)",
    "tiling": "overlap",
    "samplingRadius": 1,
    "loopLevel": "exact"
})
