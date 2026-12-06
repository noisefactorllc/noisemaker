// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Flow",
    "namespace": "points",
    "func": "flow",
    "description": "Agent-based luminosity flow field with behaviors",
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
        "stateSize": {
            "type": "int",
            "default": 256,
            "uniform": "stateSize",
            "ui": {
                "control": false
            }
        },
        "behavior": {
            "type": "int",
            "default": 1,
            "uniform": "behavior",
            "choices": {
                "none": 0,
                "obedient": 1,
                "crosshatch": 2,
                "unruly": 3,
                "chaotic": 4,
                "randomMix": 5,
                "meandering": 10
            },
            "ui": {
                "label": "behavior",
                "control": "dropdown",
                "category": "agents"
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
        "strideDeviation": {
            "type": "float",
            "default": 0.05,
            "uniform": "strideDeviation",
            "min": 0,
            "max": 0.5,
            "step": 0.01,
            "ui": {
                "label": "deviation",
                "control": "slider",
                "category": "agents"
            }
        },
        "kink": {
            "type": "float",
            "default": 1,
            "uniform": "kink",
            "min": 0,
            "max": 10,
            "step": 0.1,
            "ui": {
                "label": "kink",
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
                "baseColorTex": "global_flow_base_color"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "fieldActive": "fieldActive",
                "behavior": "behavior",
                "stride": "stride",
                "strideDeviation": "strideDeviation",
                "kink": "kink",
                "quantize": "quantize",
                "inputWeight": "inputWeight"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outBaseColor": "global_flow_base_color"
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
        "global_flow_base_color": {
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
    ],
    "paramAliases": {
        "fieldTex": "heightTex"
    }
})
