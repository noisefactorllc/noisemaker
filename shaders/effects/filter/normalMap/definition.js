// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Normal Map",
    "namespace": "filter",
    "func": "normalMap",
    "description": "Normal map generation",
    "tags": [
        "color"
    ],
    "globals": {},
    "passes": [
        {
            "name": "main",
            "program": "normalMap",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "overlap",
    "samplingRadius": 1
})
