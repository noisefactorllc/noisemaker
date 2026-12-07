// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Cel Shading",
    "namespace": "filter",
    "func": "celShading",
    "description": "Cartoon-style shading with posterization and outlines",
    "tags": [
        "color",
        "edges"
    ],
    "globals": {
        "mix": {
            "type": "float",
            "default": 1,
            "uniform": "mixAmount",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "zero": 0,
            "ui": {
                "label": "mix",
                "control": "slider"
            }
        },
        "levels": {
            "type": "int",
            "default": 4,
            "uniform": "levels",
            "min": 2,
            "max": 8,
            "step": 1,
            "ui": {
                "label": "levels",
                "control": "slider"
            }
        },
        "gamma": {
            "type": "float",
            "default": 0.65,
            "uniform": "gamma",
            "min": 0.1,
            "max": 3,
            "step": 0.05,
            "zero": 1,
            "ui": {
                "label": "gamma",
                "control": "slider"
            }
        },
        "antialias": {
            "type": "boolean",
            "default": false,
            "uniform": "antialias",
            "ui": {
                "label": "antialias",
                "control": "checkbox"
            }
        },
        "edgeWidth": {
            "type": "int",
            "default": 1,
            "uniform": "edgeWidth",
            "min": 0,
            "max": 5,
            "randMax": 3,
            "zero": 0,
            "ui": {
                "label": "width",
                "control": "slider",
                "category": "edges"
            }
        },
        "edgeThreshold": {
            "type": "float",
            "default": 0.15,
            "uniform": "edgeThreshold",
            "min": 0.01,
            "max": 1,
            "step": 0.01,
            "zero": 0,
            "ui": {
                "label": "threshold",
                "control": "slider",
                "category": "edges"
            }
        },
        "edgeColor": {
            "type": "color",
            "default": [
                0,
                0,
                0
            ],
            "uniform": "edgeColor",
            "randChance": 0,
            "ui": {
                "label": "color",
                "control": "color",
                "category": "edges"
            }
        },
        "lightDirection": {
            "type": "vec3",
            "default": [
                0.5,
                0.5,
                1
            ],
            "uniform": "lightDirection",
            "ui": {
                "label": "light dir",
                "control": "vector3",
                "category": "shading"
            }
        },
        "strength": {
            "type": "float",
            "default": 0,
            "uniform": "strength",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "ui": {
                "label": "shading",
                "control": "slider",
                "category": "shading"
            }
        }
    },
    "passes": [
        {
            "name": "color",
            "program": "celShadingColor",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "celShadingColorTex"
            }
        },
        {
            "name": "edges",
            "program": "celShadingEdges",
            "inputs": {
                "colorTex": "celShadingColorTex"
            },
            "outputs": {
                "fragColor": "celShadingEdgeTex"
            }
        },
        {
            "name": "blend",
            "program": "celShadingBlend",
            "inputs": {
                "inputTex": "inputTex",
                "colorTex": "celShadingColorTex",
                "edgeTex": "celShadingEdgeTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "celShadingColorTex": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        },
        "celShadingEdgeTex": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        }
    },
    "openCategories": [
        "general",
        "edges"
    ],
    "defaultProgram": "search filter, synth\n\nnoise(octaves: 4, scaleX: 100, scaleY: 100, ridges: true)\n  .celShading()\n  .write(o0)",
    "tiling": "overlap",
    "samplingRadius": {
        "param": "edgeWidth",
        "renderScale": true,
        "min": 1
    },
    "loopLevel": "exact"
})
