// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Sharpen",
    "namespace": "filter",
    "func": "sharpen",
    "description": "Sharpen using convolution",
    "tags": [
        "edges"
    ],
    "globals": {
        "amount": {
            "type": "float",
            "default": 1,
            "uniform": "amount",
            "min": 0.1,
            "max": 5,
            "zero": 0,
            "ui": {
                "label": "amount",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "sharpen",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search filter, synth\n\npattern(type: dots, smoothness: 0.04, rotation: 15)\n  .sharpen(amount: 5)\n  .write(o0)",
    "tiling": "overlap",
    "samplingRadius": {
        "param": "amount",
        "renderScale": true
    },
    "loopLevel": "exact"
})
