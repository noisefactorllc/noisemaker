// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "LoopEnd",
    "namespace": "render",
    "func": "loopEnd",
    "description": "End accumulator loop, write back to feedback buffer",
    "tags": [
        "util",
        "sim"
    ],
    "globals": {},
    "passes": [
        {
            "name": "feedback",
            "program": "copy",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "global_accum"
            }
        },
        {
            "name": "output",
            "program": "copy",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "writes shared cross-frame loop accumulator state (global_accum)",
    "cooperatingGroups": [
        {
            "group": "loop",
            "role": "writer",
            "resources": {
                "global_accum": "write"
            }
        }
    ]
})
