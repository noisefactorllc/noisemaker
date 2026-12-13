// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Spin Blur",
    "namespace": "filter",
    "func": "spinBlur",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "Rotational blur around a center point (Radial Blur, Spin mode)",
    "tags": [
        "blur",
        "artist"
    ],
    "globals": {
        "amount": {
            "type": "float",
            "default": 15,
            "uniform": "amount",
            "min": 1,
            "max": 90,
            "ui": {
                "label": "amount",
                "control": "slider"
            }
        },
        "centerX": {
            "type": "float",
            "default": 0.5,
            "uniform": "centerX",
            "min": 0,
            "max": 1,
            "ui": {
                "label": "center x",
                "control": "slider"
            }
        },
        "centerY": {
            "type": "float",
            "default": 0.5,
            "uniform": "centerY",
            "min": 0,
            "max": 1,
            "ui": {
                "label": "center y",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "spinBlur",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "blurs along circular arcs whose pixel length scales with distance from image center",
    "loopLevel": "exact"
})
