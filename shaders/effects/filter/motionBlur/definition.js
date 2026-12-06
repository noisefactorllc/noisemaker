// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Motion Blur",
    "func": "motionBlur",
    "description": "Simple motion blur via frame blending",
    "tags": [
        "lens",
        "blur"
    ],
    "globals": {
        "amount": {
            "type": "float",
            "default": 50,
            "min": 0,
            "max": 100,
            "uniform": "amount",
            "ui": {
                "label": "amount",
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
            "name": "main",
            "program": "motionBlur",
            "inputs": {
                "inputTex": "inputTex",
                "selfTex": "_selfTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        },
        {
            "name": "feedback",
            "program": "copy",
            "inputs": {
                "inputTex": "outputTex"
            },
            "outputs": {
                "fragColor": "_selfTex"
            }
        }
    ],
    "textures": {
        "_selfTex": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        }
    },
    "tiling": "none",
    "tilingReason": "reads previous-frame feedback state (_selfTex)"
})
