// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Physarum",
    "namespace": "points",
    "func": "physarum",
    "description": "Physarum slime mold simulation",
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
        "moveSpeed": {
            "type": "float",
            "default": 1.78,
            "uniform": "moveSpeed",
            "min": 0.05,
            "max": 3,
            "step": 0.01,
            "ui": {
                "label": "move speed",
                "control": "slider",
                "category": "agents"
            }
        },
        "turnSpeed": {
            "type": "float",
            "default": 1,
            "uniform": "turnSpeed",
            "min": 0,
            "max": 3.14159,
            "step": 0.01,
            "ui": {
                "label": "turn speed",
                "control": "slider",
                "category": "agents"
            }
        },
        "sensorAngle": {
            "type": "float",
            "default": 1.26,
            "uniform": "sensorAngle",
            "min": 0.1,
            "max": 1.5,
            "step": 0.01,
            "ui": {
                "label": "sensor angle",
                "control": "slider",
                "category": "agents"
            }
        },
        "sensorDistance": {
            "type": "float",
            "default": 0.03,
            "uniform": "sensorDistance",
            "min": 0.002,
            "max": 0.1,
            "step": 0.001,
            "ui": {
                "label": "sensor dist",
                "control": "slider",
                "category": "agents"
            }
        },
        "inputWeight": {
            "type": "int",
            "default": 0,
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
        "deposit": {
            "type": "float",
            "default": 0.5,
            "uniform": "deposit",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "deposit",
                "control": "slider",
                "category": "chemistry"
            }
        },
        "decay": {
            "type": "float",
            "default": 0.1,
            "uniform": "decay",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "decay",
                "control": "slider",
                "category": "chemistry"
            }
        },
        "resetState": {
            "type": "boolean",
            "default": false,
            "uniform": "resetState",
            "ui": {
                "control": "button",
                "buttonLabel": "reset",
                "label": "reset"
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
            "name": "decayTrail",
            "program": "diffuse",
            "inputs": {
                "trailTex": "global_physarum_pheromone"
            },
            "uniforms": {
                "decay": "decay",
                "resetState": "resetState"
            },
            "outputs": {
                "fragColor": "global_physarum_pheromone"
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
                "trailTex": "global_physarum_pheromone",
                "inputTex": "inputTex",
                "heightTex": "heightTex",
                "diffuseTex": "diffuseTex",
                "baseColorTex": "global_physarum_base_color"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "fieldActive": "fieldActive",
                "moveSpeed": "moveSpeed",
                "turnSpeed": "turnSpeed",
                "sensorAngle": "sensorAngle",
                "sensorDistance": "sensorDistance",
                "inputWeight": "inputWeight"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outBaseColor": "global_physarum_base_color"
            }
        },
        {
            "name": "copy",
            "program": "passthrough",
            "inputs": {
                "inputTex": "global_physarum_pheromone"
            },
            "outputs": {
                "fragColor": "global_physarum_pheromone"
            }
        },
        {
            "name": "deposit",
            "program": "deposit",
            "drawMode": "points",
            "count": "input",
            "blend": true,
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba"
            },
            "uniforms": {
                "deposit": "deposit"
            },
            "outputs": {
                "fragColor": "global_physarum_pheromone"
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
        "global_physarum_base_color": {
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
        "global_physarum_pheromone": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        }
    },
    "outputXyz": "global_xyz",
    "outputVel": "global_vel",
    "outputRgba": "global_rgba",
    "tiling": "none",
    "tilingReason": "reads and writes shared particle state buffers and scatters points",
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
