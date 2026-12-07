// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Lens",
    "namespace": "filter",
    "func": "lens",
    "description": "Barrel or pincushion lens distortion",
    "tags": [
        "distort",
        "lens"
    ],
    "globals": {
        "displacement": {
            "type": "float",
            "default": 0,
            "uniform": "lensDisplacement",
            "min": -1,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "displacement",
                "control": "slider"
            }
        },
        "aspectLens": {
            "type": "boolean",
            "default": true,
            "uniform": "aspectLens",
            "ui": {
                "label": "1:1 aspect",
                "control": "checkbox"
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
            "name": "render",
            "program": "lens",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search filter, synth\n\ntestPattern(gridSize: 8)\n.lens(displacement: 0.5)\n.write(o0)",
    "tiling": "none",
    "tilingReason": "applies whole-frame radial lens distortion and zoom",
    "loopLevel": "exact"
})
