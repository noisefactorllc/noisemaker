// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Composite",
    "namespace": "mixer",
    "func": "composite",
    "description": "Multi-layer compositing",
    "tags": [
        "color"
    ],
    "globals": {
        "blendTex": {
            "type": "surface",
            "default": "none",
            "uniform": "tex",
            "unset": "black",
            "ui": {
                "label": "source b",
                "control": "surface",
                "category": "input"
            }
        },
        "blendMode": {
            "type": "int",
            "default": 1,
            "uniform": "blendMode",
            "choices": {
                "colorSplash": 0,
                "greenscreenAB": 1,
                "greenscreenBA": 2,
                "aBBlack": 3,
                "aBColorBlack": 4,
                "aBHue": 5,
                "aBSaturation": 6,
                "aBValue": 7,
                "bABlack": 8,
                "bAColorBlack": 9,
                "bAHue": 10,
                "bASaturation": 11,
                "bAValue": 12,
                "mix": 13,
                "psychedelic": 14,
                "psychedelic2": 15
            },
            "displayOrder": [
                "aBBlack",
                "aBColorBlack",
                "aBHue",
                "aBSaturation",
                "aBValue",
                "bABlack",
                "bAColorBlack",
                "bAHue",
                "bASaturation",
                "bAValue",
                "colorSplash",
                "greenscreenAB",
                "greenscreenBA",
                "mix",
                "psychedelic",
                "psychedelic2"
            ],
            "ui": {
                "label": "blend mode",
                "control": "dropdown"
            }
        },
        "inputColor": {
            "type": "color",
            "default": [
                0,
                0,
                0
            ],
            "uniform": "inputColor",
            "ui": {
                "label": "target color",
                "control": "color"
            }
        },
        "range": {
            "type": "float",
            "default": 20,
            "uniform": "range",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "range",
                "control": "slider"
            }
        },
        "mix": {
            "type": "float",
            "default": 50,
            "uniform": "mixAmt",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "mix",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "composite",
            "inputs": {
                "inputTex": "inputTex",
                "tex": "blendTex"
            },
            "uniforms": {
                "mixAmt": "mix"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact",
    "paramAliases": {
        "tex": "blendTex"
    }
})
