// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Convolution Feedback",
    "func": "convolutionFeedback",
    "description": "Convolution feedback with blur and sharpen",
    "tags": [
        "sim"
    ],
    "globals": {
        "sharpenRadius": {
            "type": "int",
            "default": 5,
            "uniform": "sharpenRadius",
            "min": 1,
            "max": 10,
            "step": 1,
            "randMin": 4,
            "ui": {
                "label": "radius",
                "control": "slider",
                "category": "sharpen"
            }
        },
        "sharpenAmount": {
            "type": "float",
            "default": 2.5,
            "uniform": "sharpenAmount",
            "min": 0,
            "max": 3,
            "step": 0.1,
            "randMin": 1,
            "ui": {
                "label": "amount",
                "control": "slider",
                "category": "sharpen"
            }
        },
        "blurRadius": {
            "type": "int",
            "default": 4,
            "uniform": "blurRadius",
            "min": 1,
            "max": 10,
            "step": 1,
            "randMax": 4,
            "ui": {
                "label": "radius",
                "control": "slider",
                "category": "blur"
            }
        },
        "blurAmount": {
            "type": "float",
            "default": 0.5,
            "uniform": "blurAmount",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randMax": 0.3,
            "ui": {
                "label": "amount",
                "control": "slider",
                "category": "blur"
            }
        },
        "intensity": {
            "type": "float",
            "default": 0.75,
            "uniform": "intensity",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "zero": 0,
            "randMin": 0.65,
            "ui": {
                "label": "feedback",
                "control": "slider"
            }
        },
        "resetState": {
            "type": "boolean",
            "default": false,
            "uniform": "resetState",
            "ui": {
                "control": "button",
                "buttonLabel": "reset",
                "label": "state"
            }
        }
    },
    "passes": [
        {
            "name": "sharpen",
            "program": "cfSharpen",
            "inputs": {
                "inputTex": "selfTex"
            },
            "outputs": {
                "fragColor": "_cfSharpened"
            }
        },
        {
            "name": "blur",
            "program": "cfBlur",
            "inputs": {
                "inputTex": "_cfSharpened"
            },
            "outputs": {
                "fragColor": "_cfBlurred"
            }
        },
        {
            "name": "blend",
            "program": "cfBlend",
            "inputs": {
                "inputTex": "inputTex",
                "feedbackTex": "_cfBlurred"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "_cfSharpened": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        },
        "_cfBlurred": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        }
    },
    "openCategories": [
        "general",
        "sharpen",
        "blur"
    ],
    "tiling": "none",
    "tilingReason": "reads previous-frame feedback state (selfTex)"
})
