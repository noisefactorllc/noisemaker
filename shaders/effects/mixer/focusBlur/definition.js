// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Focus Blur",
    "namespace": "mixer",
    "func": "focusBlur",
    "description": "Focus blur using luminance depth map",
    "tags": [
        "blend",
        "blur"
    ],
    "globals": {
        "depthTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "source b",
                "control": "surface",
                "category": "input"
            }
        },
        "depthSource": {
            "type": "int",
            "default": 1,
            "uniform": "depthSource",
            "choices": {
                "sourceA": 0,
                "sourceB": 1
            },
            "ui": {
                "label": "depth source",
                "control": "dropdown"
            }
        },
        "focalDistance": {
            "type": "float",
            "default": 50,
            "uniform": "focalDistance",
            "min": 1,
            "max": 100,
            "randMin": 5,
            "randMax": 75,
            "ui": {
                "label": "focal dist",
                "control": "slider"
            }
        },
        "aperture": {
            "type": "float",
            "default": 4,
            "uniform": "aperture",
            "min": 1,
            "max": 10,
            "randMax": 3,
            "ui": {
                "label": "aperture",
                "control": "slider"
            }
        },
        "sampleBias": {
            "type": "float",
            "default": 12,
            "uniform": "sampleBias",
            "min": 2,
            "max": 64,
            "ui": {
                "label": "bias",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "focusBlur",
            "inputs": {
                "inputTex": "inputTex",
                "tex": "depthTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "overlap",
    "samplingRadius": {
        "param": "sampleBias"
    },
    "loopLevel": "exact",
    "paramAliases": {
        "tex": "depthTex"
    }
})
