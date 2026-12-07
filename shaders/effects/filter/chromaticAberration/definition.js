// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "ChromaticAberration",
    "namespace": "filter",
    "func": "chromaticAberration",
    "description": "Color fringing effect simulating lens aberration",
    "tags": [
        "distort",
        "lens"
    ],
    "globals": {
        "aberration": {
            "type": "float",
            "default": 50,
            "uniform": "aberrationAmt",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "aberration",
                "control": "slider"
            }
        },
        "passthru": {
            "type": "float",
            "default": 50,
            "uniform": "passthru",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "passthru",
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
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search synth, filter\nnoise(colorMode: mono, ridges: true)\n.chromaticAberration()\n.write(o0)",
    "tiling": "none",
    "tilingReason": "displaces red and blue channels by resolution-proportional radial UV offsets",
    "loopLevel": "exact"
})
