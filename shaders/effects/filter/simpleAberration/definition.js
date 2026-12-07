// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Simple Aberration",
    "namespace": "filter",
    "func": "simpleAberration",
    "description": "Chromatic aberration",
    "tags": [
        "color"
    ],
    "globals": {
        "displacement": {
            "type": "float",
            "default": 0.02,
            "uniform": "displacement",
            "min": 0,
            "max": 0.1,
            "step": 0.001,
            "ui": {
                "label": "displacement",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "chromaticAberration",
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
    "defaultProgram": "search filter, synth\n\nnoise(ridges: true, colorMode: mono)\n.simpleAberration()\n.write(o0)",
    "tiling": "none",
    "tilingReason": "displaces color channels by resolution-proportional UV offsets",
    "loopLevel": "exact"
})
