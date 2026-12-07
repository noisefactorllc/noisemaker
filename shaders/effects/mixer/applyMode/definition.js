// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Apply Mode",
    "namespace": "mixer",
    "func": "applyMode",
    "description": "Apply brightness, hue, or saturation from source B to source A",
    "tags": [
        "color"
    ],
    "globals": {
        "blendTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "source b",
                "control": "surface",
                "category": "input"
            }
        },
        "mode": {
            "type": "int",
            "default": 0,
            "uniform": "mode",
            "choices": {
                "brightness": 0,
                "hue": 1,
                "saturation": 2
            },
            "ui": {
                "label": "mode",
                "control": "dropdown"
            }
        },
        "mix": {
            "type": "float",
            "default": 0,
            "uniform": "mixAmt",
            "min": -100,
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
            "program": "applyMode",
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
    "defaultProgram": "search mixer, synth\n\nnoise(seed: 1, ridges: true)\n.write(o0)\n\nperlin()\n.applyMode(blendTex: read(o0))\n.write(o1)",
    "tiling": "exact",
    "loopLevel": "exact",
    "paramAliases": {
        "tex": "blendTex"
    }
})
