// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "High Pass",
    "namespace": "filter",
    "func": "highPass",
    "description": "High-pass filter isolating edge detail as a flat mid-gray field",
    "tags": [
        "edges",
        "artist"
    ],
    "globals": {
        "radius": {
            "type": "float",
            "default": 10,
            "uniform": "radius",
            "min": 0.5,
            "max": 100,
            "step": 0.5,
            "ui": {
                "label": "radius",
                "control": "slider"
            }
        },
        "mono": {
            "type": "boolean",
            "default": false,
            "uniform": "mono",
            "ui": {
                "label": "mono",
                "control": "checkbox"
            }
        }
    },
    "passes": [
        {
            "name": "blurH",
            "program": "hpBlurH",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "_hpBlurH"
            }
        },
        {
            "name": "blurV",
            "program": "hpBlurV",
            "inputs": {
                "inputTex": "_hpBlurH"
            },
            "outputs": {
                "fragColor": "_hpBlur"
            }
        },
        {
            "name": "combine",
            "program": "hpCombine",
            "inputs": {
                "inputTex": "inputTex",
                "blurTex": "_hpBlur"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "_hpBlurH": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        },
        "_hpBlur": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        }
    },
    "tiling": "overlap",
    "samplingRadius": {
        "param": "radius"
    },
    "loopLevel": "exact"
})
