// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Lens Warp",
    "namespace": "filter",
    "func": "lensWarp",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "Noise-driven radial lens distortion",
    "tags": [
        "distort"
    ],
    "globals": {
        "displacement": {
            "type": "float",
            "default": 0.0625,
            "uniform": "displacement",
            "min": 0,
            "max": 0.25,
            "step": 0.005,
            "zero": 0,
            "ui": {
                "label": "displacement",
                "control": "slider"
            }
        },
        "antialias": {
            "type": "boolean",
            "default": true,
            "uniform": "antialias",
            "ui": {
                "label": "antialias",
                "control": "checkbox"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "lensWarp",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "displacement": "displacement"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "displaces input coordinates by resolution-proportional Perlin UV offsets"
})
