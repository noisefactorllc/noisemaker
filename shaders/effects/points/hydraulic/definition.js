// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Hydraulic",
    "namespace": "points",
    "func": "hydraulic",
    "description": "Hydraulic erosion flow simulation (gradient descent)",
    "tags": [
        "sim"
    ],
    "globals": {
        "heightTex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "fieldActive",
            "unset": "chain",
            "ui": {
                "label": "height map",
                "category": "input",
                "control": "surface"
            }
        },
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
        "stride": {
            "type": "int",
            "default": 10,
            "uniform": "stride",
            "min": 1,
            "max": 1000,
            "step": 1,
            "ui": {
                "label": "stride",
                "control": "slider",
                "category": "agents"
            }
        },
        "quantize": {
            "type": "boolean",
            "default": false,
            "uniform": "quantize",
            "ui": {
                "label": "quantize",
                "control": "checkbox",
                "category": "agents"
            }
        },
        "inverse": {
            "type": "boolean",
            "default": false,
            "uniform": "inverse",
            "ui": {
                "label": "inverse",
                "control": "checkbox",
                "category": "agents"
            }
        },
        "inputWeight": {
            "type": "int",
            "default": 100,
            "uniform": "inputWeight",
            "min": 0,
            "max": 100,
            "step": 1,
            "ui": {
                "label": "input weight",
                "control": "slider",
                "category": "agents"
            }
        },
        "stateSize": {
            "type": "int",
            "default": 256,
            "uniform": "stateSize",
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
                "inputTex": "inputTex",
                "heightTex": "heightTex",
                "diffuseTex": "diffuseTex",
                "baseColorTex": "global_hydraulic_base_color"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "fieldActive": "fieldActive",
                "stride": "stride",
                "quantize": "quantize",
                "inverse": "inverse",
                "inputWeight": "inputWeight"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outBaseColor": "global_hydraulic_base_color"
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
        "global_hydraulic_base_color": {
            "width": {
                "param": "stateSize",
                "default": 256
            },
            "height": {
                "param": "stateSize",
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
