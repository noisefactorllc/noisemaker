// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Chrome",
    "namespace": "filter",
    "func": "chrome",
    "description": "Liquid-metal chrome: self-distorting oscillating tone curve over a blurred-luminance height field",
    "tags": [
        "blur",
        "edges",
        "artist"
    ],
    "globals": {
        "detail": {
            "type": "float",
            "default": 40,
            "uniform": "detail",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "detail",
                "control": "slider"
            }
        },
        "smoothness": {
            "type": "float",
            "default": 40,
            "uniform": "smoothness",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "smoothness",
                "control": "slider"
            }
        },
        "distortion": {
            "type": "float",
            "default": 30,
            "uniform": "distortion",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "distortion",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "blurH",
            "program": "chBlurH",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "_chBlurH"
            }
        },
        {
            "name": "blurV",
            "program": "chBlurV",
            "inputs": {
                "inputTex": "_chBlurH"
            },
            "outputs": {
                "fragColor": "_chBlur"
            }
        },
        {
            "name": "map",
            "program": "chMap",
            "inputs": {
                "inputTex": "inputTex",
                "blurTex": "_chBlur"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "_chBlurH": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        },
        "_chBlur": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        }
    },
    "tiling": "overlap",
    "samplingRadius": {
        "sum": [
            {
                "param": "smoothness",
                "scale": 0.15,
                "add": 1,
                "min": 1,
                "max": 16
            },
            {
                "param": "distortion",
                "scale": 0.02,
                "add": 1
            }
        ]
    },
    "loopLevel": "exact"
})
