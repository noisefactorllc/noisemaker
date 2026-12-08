// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Flock",
    "namespace": "points",
    "func": "flock",
    "description": "2D \"Boids\" flocking agent simulation",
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
        "separation": {
            "type": "float",
            "default": 2,
            "uniform": "separation",
            "min": 0,
            "max": 5,
            "step": 0.1,
            "ui": {
                "label": "separation",
                "control": "slider",
                "category": "boids"
            }
        },
        "alignment": {
            "type": "float",
            "default": 1,
            "uniform": "alignment",
            "min": 0,
            "max": 5,
            "step": 0.1,
            "ui": {
                "label": "alignment",
                "control": "slider",
                "category": "boids"
            }
        },
        "cohesion": {
            "type": "float",
            "default": 1,
            "uniform": "cohesion",
            "min": 0,
            "max": 5,
            "step": 0.1,
            "ui": {
                "label": "cohesion",
                "control": "slider",
                "category": "boids"
            }
        },
        "perceptionRadius": {
            "type": "int",
            "default": 50,
            "uniform": "perceptionRadius",
            "min": 10,
            "max": 200,
            "step": 1,
            "ui": {
                "label": "perception",
                "control": "slider",
                "category": "boids"
            }
        },
        "separationRadius": {
            "type": "int",
            "default": 25,
            "uniform": "separationRadius",
            "min": 5,
            "max": 100,
            "step": 1,
            "ui": {
                "label": "sep radius",
                "control": "slider",
                "category": "boids"
            }
        },
        "maxSpeed": {
            "type": "float",
            "default": 4,
            "uniform": "maxSpeed",
            "min": 0.5,
            "max": 10,
            "step": 0.1,
            "ui": {
                "label": "max speed",
                "control": "slider",
                "category": "motion"
            }
        },
        "maxForce": {
            "type": "float",
            "default": 0.3,
            "uniform": "maxForce",
            "min": 0.01,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "max force",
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
                "softWall": 1
            },
            "ui": {
                "label": "boundary",
                "control": "dropdown",
                "category": "motion"
            }
        },
        "wallMargin": {
            "type": "int",
            "default": 50,
            "uniform": "wallMargin",
            "min": 10,
            "max": 200,
            "step": 1,
            "ui": {
                "label": "wall margin",
                "control": "slider",
                "category": "motion"
            }
        },
        "noiseWeight": {
            "type": "float",
            "default": 0.1,
            "uniform": "noiseWeight",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "noise",
                "control": "slider",
                "category": "motion"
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
                "diffuseTex": "diffuseTex",
                "baseColorTex": "global_flock_base_color",
                "inputTex": "inputTex"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "separation": "separation",
                "alignment": "alignment",
                "cohesion": "cohesion",
                "perceptionRadius": "perceptionRadius",
                "separationRadius": "separationRadius",
                "maxSpeed": "maxSpeed",
                "maxForce": "maxForce",
                "boundaryMode": "boundaryMode",
                "wallMargin": "wallMargin",
                "noiseWeight": "noiseWeight"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outBaseColor": "global_flock_base_color"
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
        "global_flock_base_color": {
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
