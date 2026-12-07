// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Unsharp Mask",
    "namespace": "filter",
    "func": "unsharpMask",
    "description": "Classic unsharp mask sharpening with radius and threshold",
    "tags": [
        "edges",
        "artist"
    ],
    "globals": {
        "amount": {
            "type": "float",
            "default": 220,
            "uniform": "amount",
            "min": 0,
            "max": 500,
            "zero": 0,
            "ui": {
                "label": "amount",
                "control": "slider"
            }
        },
        "radius": {
            "type": "float",
            "default": 4,
            "uniform": "radius",
            "min": 0.5,
            "max": 50,
            "step": 0.5,
            "ui": {
                "label": "radius",
                "control": "slider"
            }
        },
        "threshold": {
            "type": "float",
            "default": 0,
            "uniform": "threshold",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "threshold",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "blurH",
            "program": "usmBlurH",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "_usmBlurH"
            }
        },
        {
            "name": "blurV",
            "program": "usmBlurV",
            "inputs": {
                "inputTex": "_usmBlurH"
            },
            "outputs": {
                "fragColor": "_usmBlur"
            }
        },
        {
            "name": "combine",
            "program": "usmCombine",
            "inputs": {
                "inputTex": "inputTex",
                "blurTex": "_usmBlur"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "_usmBlurH": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        },
        "_usmBlur": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        }
    },
    "defaultProgram": "search filter, synth\n\nnoise(scaleX: 20, scaleY: 20, octaves: 4)\n  .unsharpMask()\n  .write(o0)",
    "tiling": "overlap",
    "samplingRadius": {
        "param": "radius",
        "max": 32
    },
    "loopLevel": "exact"
})
