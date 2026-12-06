// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Life",
    "namespace": "points",
    "func": "life",
    "description": "Type-based attraction/repulsion particle simulation",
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
        "typeCount": {
            "type": "int",
            "default": 6,
            "uniform": "typeCount",
            "min": 2,
            "max": 8,
            "step": 1,
            "ui": {
                "label": "types",
                "control": "slider",
                "category": "types"
            }
        },
        "attractionScale": {
            "type": "float",
            "default": 1,
            "uniform": "attractionScale",
            "min": 0,
            "max": 5,
            "step": 0.1,
            "ui": {
                "label": "attraction",
                "control": "slider",
                "category": "forces"
            }
        },
        "repulsionScale": {
            "type": "float",
            "default": 1,
            "uniform": "repulsionScale",
            "min": 0,
            "max": 5,
            "step": 0.1,
            "ui": {
                "label": "repulsion",
                "control": "slider",
                "category": "forces"
            }
        },
        "minRadius": {
            "type": "float",
            "default": 0.01,
            "uniform": "minRadius",
            "min": 0.001,
            "max": 0.05,
            "step": 0.001,
            "ui": {
                "label": "min radius",
                "control": "slider",
                "category": "forces"
            }
        },
        "maxRadius": {
            "type": "float",
            "default": 0.08,
            "uniform": "maxRadius",
            "min": 0.02,
            "max": 0.2,
            "step": 0.01,
            "ui": {
                "label": "max radius",
                "control": "slider",
                "category": "forces"
            }
        },
        "maxSpeed": {
            "type": "float",
            "default": 0.003,
            "uniform": "maxSpeed",
            "min": 0.0005,
            "max": 0.01,
            "step": 0.0001,
            "ui": {
                "label": "max speed",
                "control": "slider",
                "category": "motion"
            }
        },
        "friction": {
            "type": "float",
            "default": 0.1,
            "uniform": "friction",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "friction",
                "control": "slider",
                "category": "motion"
            }
        },
        "boundaryMode": {
            "type": "int",
            "default": 0,
            "uniform": "boundaryMode",
            "choices": {
                "wrap": 0,
                "bounce": 1
            },
            "ui": {
                "label": "boundary",
                "control": "dropdown",
                "category": "motion"
            }
        },
        "matrixSeed": {
            "type": "int",
            "default": 42,
            "uniform": "matrixSeed",
            "inheritsSeed": true,
            "min": 0,
            "max": 1000,
            "step": 1,
            "ui": {
                "label": "matrix seed",
                "control": "slider",
                "category": "types"
            }
        },
        "symmetricForces": {
            "type": "boolean",
            "default": false,
            "uniform": "symmetricForces",
            "ui": {
                "label": "symmetric",
                "control": "checkbox",
                "category": "types"
            }
        },
        "useTypeColor": {
            "type": "boolean",
            "default": false,
            "uniform": "useTypeColor",
            "ui": {
                "label": "show types",
                "control": "checkbox",
                "category": "types"
            }
        }
    },
    "passes": [
        {
            "name": "matrix",
            "program": "matrix",
            "inputs": {},
            "uniforms": {
                "typeCount": "typeCount",
                "matrixSeed": "matrixSeed",
                "symmetricForces": "symmetricForces"
            },
            "outputs": {
                "fragColor": "forceMatrix"
            }
        },
        {
            "name": "baseColor",
            "program": "baseColor",
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba",
                "baseColorTex": "global_life_base_color",
                "inputTex": "inputTex"
            },
            "uniforms": {},
            "outputs": {
                "fragColor": "global_life_base_color"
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
                "dataTex": "global_life_data",
                "forceMatrix": "forceMatrix",
                "baseColorTex": "global_life_base_color",
                "diffuseTex": "diffuseTex"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "typeCount": "typeCount",
                "attractionScale": "attractionScale",
                "repulsionScale": "repulsionScale",
                "minRadius": "minRadius",
                "maxRadius": "maxRadius",
                "maxSpeed": "maxSpeed",
                "friction": "friction",
                "boundaryMode": "boundaryMode",
                "matrixSeed": "matrixSeed",
                "symmetricForces": "symmetricForces",
                "useTypeColor": "useTypeColor"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outData": "global_life_data"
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
        "global_life_data": {
            "width": {
                "param": "stateSize",
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "default": 256
            },
            "format": "rgba16f"
        },
        "forceMatrix": {
            "width": 8,
            "height": 8,
            "format": "rgba16f"
        },
        "global_life_base_color": {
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
