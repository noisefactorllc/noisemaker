// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "FlipMirror",
    "namespace": "filter",
    "func": "flipMirror",
    "description": "Flip and mirror image transformations",
    "tags": [
        "transform"
    ],
    "globals": {
        "mode": {
            "type": "int",
            "default": 15,
            "uniform": "flipMode",
            "choices": {
                "none": 0,
                "all": 1,
                "horizontal": 2,
                "vertical": 3,
                "mirrorLtoR": 11,
                "mirrorRtoL": 12,
                "mirrorUtoD": 13,
                "mirrorDtoU": 14,
                "mirrorLtoRUtoD": 15,
                "mirrorLtoRDtoU": 16,
                "mirrorRtoLUtoD": 17,
                "mirrorRtoLDtoU": 18
            },
            "displayOrder": [
                "none",
                "all",
                "horizontal",
                "vertical",
                "mirrorLtoR",
                "mirrorRtoL",
                "mirrorUtoD",
                "mirrorDtoU",
                "mirrorLtoRUtoD",
                "mirrorLtoRDtoU",
                "mirrorRtoLUtoD",
                "mirrorRtoLDtoU"
            ],
            "ui": {
                "label": "mode",
                "control": "dropdown"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "flipMirror",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "mirrors and flips input coordinates across the full frame",
    "loopLevel": "exact"
})
