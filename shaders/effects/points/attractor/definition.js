// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Attractor",
    "namespace": "points",
    "func": "attractor",
    "description": "Strange attractors: chaotic dynamic systems visualization",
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
        "attractor": {
            "type": "int",
            "default": 0,
            "uniform": "attractor",
            "choices": {
                "lorenz": 0,
                "rossler": 1,
                "aizawa": 2,
                "thomas": 3,
                "halvorsen": 4,
                "chen": 5,
                "dadras": 6
            },
            "ui": {
                "label": "attractor",
                "control": "dropdown"
            }
        },
        "speed": {
            "type": "float",
            "default": 1,
            "uniform": "speed",
            "min": 0.01,
            "max": 2,
            "step": 0.01,
            "ui": {
                "label": "speed",
                "control": "slider"
            }
        },
        "viewMode": {
            "type": "int",
            "default": 1,
            "uniform": "viewMode",
            "ui": {
                "control": false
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
                "baseColorTex": "global_attractor_base_color"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "attractor": "attractor",
                "speed": "speed"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outBaseColor": "global_attractor_base_color"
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
        "global_attractor_base_color": {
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
