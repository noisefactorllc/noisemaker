// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Parallax",
    "namespace": "filter",
    "func": "parallax",
    "description": "Pseudo-3D perspective shift from a height map",
    "tags": [
        "distort"
    ],
    "globals": {
        "heightTex": {
            "type": "surface",
            "default": "inputTex",
            "unset": "chain",
            "ui": {
                "label": "height map",
                "category": "input",
                "control": "surface"
            }
        },
        "direction": {
            "type": "vec3",
            "default": [
                0.5,
                0.5,
                1
            ],
            "uniform": "direction",
            "ui": {
                "label": "direction",
                "control": "vector3",
                "category": "general"
            }
        },
        "pivot": {
            "type": "float",
            "default": 0,
            "uniform": "pivot",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "pivot",
                "control": "slider",
                "category": "general"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "parallax",
            "inputs": {
                "inputTex": "inputTex",
                "heightMap": "heightTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search filter, synth\n\nnoise(ridges: true)\n.parallax()\n.write(o0)",
    "tiling": "none",
    "tilingReason": "displaces parallax occlusion samples by resolution-proportional UV shifts",
    "loopLevel": "exact",
    "paramAliases": {
        "heightMap": "heightTex"
    }
})
