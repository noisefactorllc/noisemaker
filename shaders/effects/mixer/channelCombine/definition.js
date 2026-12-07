// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "ChannelCombine",
    "namespace": "mixer",
    "func": "channelCombine",
    "description": "Combine separate surface inputs into R, G, B channels",
    "tags": [
        "color"
    ],
    "globals": {
        "rTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "red source",
                "control": "surface",
                "category": "input"
            }
        },
        "gTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "green source",
                "control": "surface",
                "category": "input"
            }
        },
        "bTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "blue source",
                "control": "surface",
                "category": "input"
            }
        },
        "rLevel": {
            "type": "float",
            "default": 100,
            "uniform": "rLevel",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "red level",
                "control": "slider"
            }
        },
        "gLevel": {
            "type": "float",
            "default": 100,
            "uniform": "gLevel",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "green level",
                "control": "slider"
            }
        },
        "bLevel": {
            "type": "float",
            "default": 100,
            "uniform": "bLevel",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "blue level",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "channelCombine",
            "inputs": {
                "rTex": "rTex",
                "gTex": "gTex",
                "bTex": "bTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search mixer, synth, filter\n\nnoise(ridges: true, colorMode: mono)\n.write(o0)\n\nperlin(colorMode: mono)\n.write(o1)\n\ngradient(type: linear)\n.write(o2)\n\nchannelCombine(rTex: read(o0), gTex: read(o1), bTex: read(o2))\n.write(o3)",
    "starter": false,
    "tiling": "exact",
    "loopLevel": "exact"
})
