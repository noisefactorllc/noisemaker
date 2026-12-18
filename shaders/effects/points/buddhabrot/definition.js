// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Buddhabrot",
    "namespace": "points",
    "func": "buddhabrot",
    "description": "Buddhabrot fractal via progressive orbit accumulation",
    "tags": [
        "fractal",
        "sim"
    ],
    "globals": {
        "diffuseTex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "diffuseActive",
            "unset": "own",
            "ui": {
                "label": "diffuse map",
                "category": "input",
                "control": "surface"
            }
        },
        "stateSize": {
            "type": "int",
            "default": 256,
            "uniform": "stateSize",
            "ui": {
                "control": false
            }
        },
        "mode": {
            "type": "int",
            "default": 0,
            "uniform": "mode",
            "choices": {
                "anti": 1,
                "standard": 0
            },
            "ui": {
                "label": "mode",
                "control": "dropdown",
                "category": "fractal"
            }
        },
        "maxIter": {
            "type": "int",
            "default": 200,
            "uniform": "maxIter",
            "min": 20,
            "max": 2000,
            "step": 10,
            "ui": {
                "label": "max iterations",
                "control": "slider",
                "category": "fractal"
            }
        },
        "minIter": {
            "type": "int",
            "default": 1,
            "uniform": "minIter",
            "min": 1,
            "max": 1000,
            "step": 1,
            "ui": {
                "label": "min iterations",
                "control": "slider",
                "category": "fractal"
            }
        },
        "centerX": {
            "type": "float",
            "default": -0.5,
            "uniform": "centerX",
            "min": -3,
            "max": 3,
            "randChance": 0,
            "step": 0.01,
            "ui": {
                "label": "center x",
                "control": "slider",
                "category": "navigation"
            }
        },
        "centerY": {
            "type": "float",
            "default": 0,
            "uniform": "centerY",
            "min": -3,
            "max": 3,
            "randChance": 0,
            "step": 0.01,
            "ui": {
                "label": "center y",
                "control": "slider",
                "category": "navigation"
            }
        },
        "zoom": {
            "type": "float",
            "default": 1,
            "uniform": "zoom",
            "min": 0.1,
            "max": 5,
            "step": 0.1,
            "randMin": 0.5,
            "randMax": 2,
            "ui": {
                "label": "zoom",
                "control": "slider",
                "category": "navigation"
            }
        }
    },
    "passes": [
        {
            "name": "zWrite",
            "program": "zWrite",
            "inputs": {
                "xyzTex": "global_xyz",
                "velTex": "global_vel",
                "orbitTex": "global_zState"
            },
            "uniforms": {
                "maxIter": "maxIter",
                "minIter": "minIter",
                "mode": "mode"
            },
            "outputs": {
                "fragColor": "global_zState"
            }
        },
        {
            "name": "agent",
            "program": "agent",
            "drawBuffers": 4,
            "inputs": {
                "xyzTex": "global_xyz",
                "velTex": "global_vel",
                "rgbaTex": "global_rgba",
                "diffuseTex": "diffuseTex",
                "baseColorTex": "global_buddhabrot_base_color",
                "orbitTex": "global_zState"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "centerX": "centerX",
                "centerY": "centerY",
                "zoom": "zoom"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outBaseColor": "global_buddhabrot_base_color"
            }
        },
        {
            "name": "passthrough",
            "program": "passthrough",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "global_buddhabrot_base_color": {
            "width": {
                "param": "stateSize",
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "default": 256
            },
            "format": "rgba8"
        },
        "global_zState": {
            "width": {
                "param": "stateSize",
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "default": 256
            },
            "format": "rgba32float"
        }
    },
    "outputXyz": "global_xyz",
    "outputVel": "global_vel",
    "outputRgba": "global_rgba",
    "openCategories": [
        "fractal"
    ],
    "defaultProgram": "search points, synth, render\n\nperlin()\n  .pointsEmit(stateSize: 512)\n  .buddhabrot()\n  .pointsRender(intensity: 99)\n  .write(o0)\n\nrender(o0)",
    "tiling": "none",
    "tilingReason": "reads and writes shared particle state buffers",
    "cooperatingGroups": [
        {
            "group": "particles",
            "role": "reader-writer",
            "resources": {
                "global_xyz": "read-write",
                "global_vel": "read-write",
                "global_rgba": "read-write"
            }
        }
    ]
})
