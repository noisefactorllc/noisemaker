// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "ZoomBlur",
    "namespace": "filter",
    "func": "zoomBlur",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "Radial blur emanating from center",
    "tags": [
        "blur"
    ],
    "globals": {
        "strength": {
            "type": "float",
            "default": 0.5,
            "uniform": "strength",
            "min": 0,
            "max": 1,
            "zero": 0,
            "ui": {
                "label": "strength",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "zoomBlur",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "samples along radial lines toward the image center across the full frame",
    "loopLevel": "exact"
})
