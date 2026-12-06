// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "LoopBegin",
    "namespace": "render",
    "func": "loopBegin",
    "description": "Start accumulator loop, read from feedback buffer",
    "tags": [
        "util",
        "sim"
    ],
    "globals": {
        "alpha": {
            "type": "float",
            "default": 50,
            "min": 0,
            "max": 100,
            "uniform": "alpha",
            "ui": {
                "label": "alpha",
                "control": "slider"
            }
        },
        "intensity": {
            "type": "float",
            "default": 100,
            "min": 0,
            "max": 100,
            "uniform": "intensity",
            "ui": {
                "label": "intensity",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "accumBlend",
            "program": "loopBegin",
            "inputs": {
                "inputTex": "inputTex",
                "accumTex": "global_accum"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "reads shared cross-frame loop accumulator state (global_accum)",
    "cooperatingGroups": [
        {
            "group": "loop",
            "role": "reader",
            "resources": {
                "global_accum": "read"
            }
        }
    ]
})
