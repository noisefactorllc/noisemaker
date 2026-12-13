// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Extrude",
    "namespace": "filter",
    "func": "extrude",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "Break the image into 3D blocks or pyramids projecting toward the viewer (Extrude)",
    "tags": [
        "distort",
        "geometric",
        "artist"
    ],
    "globals": {
        "type": {
            "type": "int",
            "default": 0,
            "define": "EXTRUDE_TYPE",
            "choices": {
                "blocks": 0,
                "pyramids": 1
            },
            "ui": {
                "label": "type",
                "control": "dropdown"
            }
        },
        "size": {
            "type": "float",
            "default": 24,
            "uniform": "size",
            "min": 4,
            "max": 128,
            "ui": {
                "label": "size",
                "control": "slider"
            }
        },
        "depth": {
            "type": "float",
            "default": 30,
            "uniform": "depth",
            "min": 0,
            "max": 100,
            "zero": 0,
            "ui": {
                "label": "depth",
                "control": "slider"
            }
        },
        "depthSource": {
            "type": "int",
            "default": 0,
            "define": "DEPTH_SOURCE",
            "choices": {
                "luminance": 0,
                "random": 1
            },
            "ui": {
                "label": "depth source",
                "control": "dropdown"
            }
        },
        "solidFront": {
            "type": "boolean",
            "default": true,
            "uniform": "solidFront",
            "ui": {
                "label": "solid front faces",
                "control": "checkbox"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "extrude",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "overlap",
    "samplingRadius": {
        "param": "size",
        "scale": 7
    },
    "loopLevel": "exact"
})
