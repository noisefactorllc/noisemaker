// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "CenterMask",
    "namespace": "mixer",
    "func": "centerMask",
    "description": "Blend from edges (A) into center (B) using a distance mask",
    "tags": [
        "blend"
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
        "blendMode": {
            "type": "int",
            "default": 8,
            "uniform": "blendMode",
            "choices": {
                "add": 0,
                "burn": 1,
                "darken": 2,
                "diff": 3,
                "dodge": 4,
                "exclusion": 5,
                "hardLight": 6,
                "lighten": 7,
                "mix": 8,
                "multiply": 9,
                "negation": 10,
                "overlay": 11,
                "phoenix": 12,
                "screen": 13,
                "softLight": 14,
                "subtract": 15
            },
            "displayOrder": [
                "add",
                "burn",
                "darken",
                "diff",
                "dodge",
                "exclusion",
                "hardLight",
                "lighten",
                "mix",
                "multiply",
                "negation",
                "overlay",
                "phoenix",
                "screen",
                "softLight",
                "subtract"
            ],
            "ui": {
                "label": "blend mode",
                "control": "dropdown"
            }
        },
        "shape": {
            "type": "int",
            "default": 2,
            "uniform": "shape",
            "choices": {
                "circle": 0,
                "diamond": 1,
                "square": 2
            },
            "ui": {
                "label": "shape",
                "control": "dropdown"
            }
        },
        "hardness": {
            "type": "float",
            "default": 0,
            "uniform": "hardness",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "hard edge",
                "control": "slider"
            }
        },
        "mix": {
            "type": "float",
            "default": 0,
            "uniform": "power",
            "min": -100,
            "max": 100,
            "randMax": -70,
            "ui": {
                "label": "mix",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "centerMask",
            "inputs": {
                "inputTex": "inputTex",
                "tex": "blendTex"
            },
            "uniforms": {
                "shape": "shape",
                "power": "mix"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search mixer, synth\n\nnoise(ridges: true, colorMode: mono)\n.write(o0)\n\nnoise(ridges: true)\n.centerMask(blendTex: read(o0), mix: -75)\n.write(o1)",
    "tiling": "exact",
    "loopLevel": "exact",
    "paramAliases": {
        "tex": "blendTex"
    }
})
