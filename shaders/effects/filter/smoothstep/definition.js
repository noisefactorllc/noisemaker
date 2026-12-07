// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Smoothstep",
    "namespace": "filter",
    "func": "smoothstep",
    "description": "Smooth Hermite interpolation between edges",
    "tags": [
        "edges",
        "util"
    ],
    "globals": {
        "edge0": {
            "type": "float",
            "default": 0,
            "uniform": "edge0",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randMax": 0.25,
            "ui": {
                "label": "edge 0",
                "control": "slider"
            }
        },
        "edge1": {
            "type": "float",
            "default": 1,
            "uniform": "edge1",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randMin": 0.75,
            "ui": {
                "label": "edge 1",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "smoothstep",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search synth, filter\n\ncell()\n  .smoothstep(edge1: 0.51)\n  .write(o0)",
    "tiling": "exact",
    "loopLevel": "exact"
})
