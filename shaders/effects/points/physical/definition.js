// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Physical",
    "namespace": "points",
    "func": "physical",
    "description": "Physics-based particle simulation with wind and gravity forces",
    "tags": [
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
        "gravity": {
            "type": "float",
            "default": 0.05,
            "uniform": "gravity",
            "min": -2,
            "max": 2,
            "step": 0.01,
            "ui": {
                "label": "gravity",
                "control": "slider",
                "category": "physics"
            }
        },
        "wind": {
            "type": "float",
            "default": 0,
            "uniform": "wind",
            "min": -2,
            "max": 2,
            "step": 0.01,
            "ui": {
                "label": "wind",
                "control": "slider",
                "category": "physics"
            }
        },
        "energy": {
            "type": "float",
            "default": 0.5,
            "uniform": "energy",
            "min": 0,
            "max": 2,
            "step": 0.01,
            "ui": {
                "label": "energy",
                "control": "slider",
                "category": "physics"
            }
        },
        "drag": {
            "type": "float",
            "default": 0.15,
            "uniform": "drag",
            "min": 0,
            "max": 0.2,
            "step": 0.005,
            "ui": {
                "label": "drag",
                "control": "slider",
                "category": "physics"
            }
        },
        "deviation": {
            "type": "float",
            "default": 0.75,
            "uniform": "deviation",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "deviation",
                "control": "slider",
                "category": "physics"
            }
        },
        "wander": {
            "type": "float",
            "default": 0.25,
            "uniform": "wander",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "wander",
                "control": "slider",
                "category": "physics"
            }
        }
    },
    "passes": [
        {
            "name": "agent",
            "program": "agent",
            "drawBuffers": 4,
            "inputs": {
                "xyzTex": "global_xyz",
                "velTex": "global_vel",
                "rgbaTex": "global_rgba",
                "diffuseTex": "diffuseTex",
                "baseColorTex": "global_physical_base_color",
                "inputTex": "inputTex"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "gravity": "gravity",
                "wind": "wind",
                "energy": "energy",
                "drag": "drag",
                "deviation": "deviation",
                "wander": "wander"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outBaseColor": "global_physical_base_color"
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
        "global_physical_base_color": {
            "width": {
                "param": "stateSize",
                "inherit": true,
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "inherit": true,
                "default": 256
            },
            "format": "rgba8"
        }
    },
    "outputXyz": "global_xyz",
    "outputVel": "global_vel",
    "outputRgba": "global_rgba",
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
