// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Normalize",
    "namespace": "filter",
    "func": "normalize",
    "description": "Value normalization",
    "tags": [
        "color"
    ],
    "globals": {},
    "passes": [
        {
            "name": "reduce",
            "program": "reduce",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "reduce1"
            }
        },
        {
            "name": "reduceMinmax",
            "program": "reduceMinmax",
            "inputs": {
                "inputTex": "reduce1"
            },
            "outputs": {
                "fragColor": "reduce2"
            }
        },
        {
            "name": "statsFinal",
            "program": "statsFinal",
            "inputs": {
                "inputTex": "reduce2"
            },
            "outputs": {
                "fragColor": "stats"
            }
        },
        {
            "name": "apply",
            "program": "apply",
            "inputs": {
                "inputTex": "inputTex",
                "statsTex": "stats"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "reduce1": {
            "width": "6.25%",
            "height": "6.25%",
            "format": "rgba16f"
        },
        "reduce2": {
            "width": "0.4%",
            "height": "0.4%",
            "format": "rgba16f"
        },
        "stats": {
            "width": 1,
            "height": 1,
            "format": "rgba16f"
        }
    },
    "defaultProgram": "search filter, synth\n\npattern(type: dots, smoothness: 0.2, fgColor: #c08060, bgColor: #304050)\n  .normalize()\n  .write(o0)",
    "tiling": "none",
    "tilingReason": "runs global min/max reduction passes (reduce1, reduce2, stats) across the full input frame",
    "loopLevel": "exact"
})
