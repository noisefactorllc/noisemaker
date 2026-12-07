// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Split",
    "namespace": "mixer",
    "func": "split",
    "description": "Split/wipe between two inputs",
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
        "invert": {
            "type": "int",
            "default": 0,
            "uniform": "invert",
            "choices": {
                "off": 0,
                "on": 1
            },
            "ui": {
                "label": "swap a/b",
                "control": "dropdown"
            }
        },
        "position": {
            "type": "float",
            "default": 0,
            "uniform": "position",
            "min": -1,
            "max": 1,
            "ui": {
                "label": "position",
                "control": "slider",
                "enabledBy": {
                    "param": "speed",
                    "eq": 0
                }
            }
        },
        "rotation": {
            "type": "float",
            "default": 0,
            "uniform": "rotation",
            "min": -180,
            "max": 180,
            "ui": {
                "label": "rotation",
                "control": "slider"
            }
        },
        "softness": {
            "type": "float",
            "default": 0,
            "uniform": "softness",
            "min": 0,
            "max": 1,
            "zero": 0,
            "ui": {
                "label": "softness",
                "control": "slider"
            }
        },
        "speed": {
            "type": "int",
            "default": 0,
            "uniform": "speed",
            "min": 0,
            "max": 4,
            "zero": 0,
            "randMax": 2,
            "ui": {
                "label": "speed",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "split",
            "inputs": {
                "inputTex": "inputTex",
                "tex": "blendTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search mixer, synth\n\nnoise(ridges: true, colorMode: mono)\n.write(o0)\n\nnoise(seed: 2, ridges: true)\n.split(blendTex: read(o0), softness: 1)\n.write(o1)",
    "tiling": "exact",
    "loopLevel": "exact",
    "paramAliases": {
        "tex": "blendTex"
    }
})
