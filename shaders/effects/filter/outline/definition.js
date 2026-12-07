// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Outline",
    "namespace": "filter",
    "func": "outline",
    "description": "Outline/edge stroke",
    "tags": [
        "edges"
    ],
    "globals": {
        "shape": {
            "type": "int",
            "default": 1,
            "uniform": "sobelMetric",
            "choices": {
                "circle": 1,
                "diamond": 2,
                "square": 3,
                "octagon": 4
            },
            "ui": {
                "label": "shape",
                "control": "dropdown"
            }
        },
        "thickness": {
            "type": "float",
            "default": 1,
            "uniform": "thickness",
            "min": 1,
            "max": 10,
            "step": 0.1,
            "ui": {
                "label": "thickness",
                "control": "slider"
            }
        },
        "invert": {
            "type": "boolean",
            "default": false,
            "uniform": "invert",
            "ui": {
                "label": "invert",
                "control": "checkbox"
            }
        }
    },
    "passes": [
        {
            "name": "valueMap",
            "program": "outlineValueMap",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "color": "outlineValueMap"
            }
        },
        {
            "name": "sobel",
            "program": "outlineSobel",
            "inputs": {
                "valueTexture": "outlineValueMap"
            },
            "outputs": {
                "color": "outlineEdges"
            }
        },
        {
            "name": "blend",
            "program": "outlineBlend",
            "inputs": {
                "inputTex": "inputTex",
                "edgesTexture": "outlineEdges"
            },
            "outputs": {
                "color": "outputTex"
            }
        }
    ],
    "textures": {
        "outlineValueMap": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        },
        "outlineEdges": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        }
    },
    "tiling": "none",
    "tilingReason": "wraps Sobel border samples modulo full frame width and height via wrapCoord to the opposite edge (outlineSobel.glsl:17-25,65-66)",
    "loopLevel": "exact"
})
