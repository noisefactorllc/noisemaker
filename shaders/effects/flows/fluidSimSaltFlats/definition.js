// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "namespace": "flows",
    "name": "Salt Flats",
    "func": "fluidSimSaltFlats",
    "description": "A cellular dye front melts into interleaved strands of salt.",
    "starter": false,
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
        "sourceMix": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 1,
            "uniform": "sourceMix",
            "ui": {
                "label": "source mix",
                "category": "agents",
                "control": "slider"
            }
        },
        "width": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.361,
            "uniform": "width",
            "ui": {
                "label": "source width",
                "control": "slider",
                "category": "motion"
            }
        },
        "life": {
            "type": "float",
            "min": 0.34,
            "max": 18,
            "step": 0.001,
            "default": 1.22,
            "uniform": "life",
            "ui": {
                "label": "lifetime",
                "category": "agents",
                "control": "slider"
            }
        },
        "motion": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.7,
            "uniform": "motion",
            "ui": {
                "label": "motion",
                "control": "slider",
                "category": "motion"
            }
        },
        "phase": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0,
            "uniform": "phase",
            "ui": {
                "label": "pulse phase",
                "control": "slider",
                "category": "view"
            }
        },
        "swirl": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.45,
            "uniform": "swirl",
            "ui": {
                "label": "swirl",
                "control": "slider",
                "category": "motion"
            }
        },
        "coupling": {
            "type": "float",
            "min": 0,
            "max": 2,
            "step": 0.001,
            "default": 0.73,
            "uniform": "coupling",
            "ui": {
                "label": "flow coupling",
                "category": "motion",
                "control": "slider"
            }
        },
        "inertia": {
            "type": "float",
            "min": 0,
            "max": 0.98,
            "step": 0.001,
            "default": 0.47,
            "uniform": "inertia",
            "ui": {
                "label": "inertia",
                "category": "motion",
                "control": "slider"
            }
        },
        "jitter": {
            "type": "float",
            "min": 0,
            "max": 0.42,
            "step": 0.001,
            "default": 0.0044,
            "uniform": "jitter",
            "ui": {
                "label": "turbulence",
                "category": "motion",
                "control": "slider"
            }
        },
        "shading": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 1,
            "uniform": "shading",
            "ui": {
                "label": "flow tint",
                "category": "color",
                "control": "slider"
            }
        },
        "glint": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.62,
            "uniform": "glint",
            "ui": {
                "label": "glints",
                "category": "visual",
                "control": "slider"
            }
        },
        "angle": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0,
            "uniform": "angle",
            "ui": {
                "label": "rotation",
                "control": "slider",
                "category": "view"
            }
        },
        "seed": {
            "type": "int",
            "min": 1,
            "max": 100,
            "step": 1,
            "default": 1,
            "uniform": "seed",
            "ui": {
                "label": "seed",
                "category": "motion",
                "control": "slider",
                "resetOnChange": true
            }
        },
        "resetState": {
            "type": "boolean",
            "default": false,
            "uniform": "resetState",
            "ui": {
                "control": "button",
                "buttonLabel": "reset",
                "label": "state"
            }
        },
        "forceTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "texture",
                "category": "input",
                "control": "surface"
            }
        },
        "inputForce": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0,
            "uniform": "inputForce",
            "ui": {
                "label": "input force",
                "control": "slider",
                "category": "input"
            }
        },
        "inputDye": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0,
            "uniform": "inputDye",
            "ui": {
                "label": "input dye",
                "control": "slider",
                "category": "input"
            }
        },
        "iterations": {
            "type": "int",
            "min": 4,
            "max": 28,
            "step": 1,
            "default": 16,
            "uniform": "iterations",
            "ui": {
                "label": "pressure iter",
                "control": "slider",
                "category": "solver"
            }
        },
        "velocityDecay": {
            "type": "float",
            "min": 85,
            "max": 100,
            "step": 0.1,
            "default": 97.4,
            "uniform": "velocityDecay",
            "ui": {
                "label": "vel decay",
                "control": "slider",
                "category": "decay"
            }
        },
        "dyeDecay": {
            "type": "float",
            "min": 94,
            "max": 100,
            "step": 0.05,
            "default": 98.7,
            "uniform": "dyeDecay",
            "ui": {
                "label": "dye decay",
                "control": "slider",
                "category": "decay"
            }
        }
    },
    "textures": {
        "global_fluidSimSaltFlats_memory": {
            "width": {
                "param": "stateSize",
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "default": 256
            },
            "format": "rgba32f"
        },
        "global_fluidSimSaltFlats_velocity": {
            "width": 384,
            "height": 384,
            "format": "rgba16f"
        },
        "acceleration": {
            "width": 384,
            "height": 384,
            "format": "rgba16f"
        },
        "global_fluidSimSaltFlats_pressure": {
            "width": 384,
            "height": 384,
            "format": "rgba16f"
        },
        "global_fluidSimSaltFlats_dye": {
            "width": 384,
            "height": 384,
            "format": "rgba16f"
        },
        "prediction": {
            "width": 384,
            "height": 384,
            "format": "rgba16f"
        }
    },
    "passes": [
        {
            "name": "accelerate",
            "program": "accelerate",
            "inputs": {
                "velocityTex": "global_fluidSimSaltFlats_velocity",
                "forceTex": "forceTex"
            },
            "outputs": {
                "fragColor": "acceleration"
            },
            "blend": false
        },
        {
            "name": "divergence",
            "program": "divergence",
            "inputs": {
                "velocityTex": "acceleration"
            },
            "outputs": {
                "fragColor": "global_fluidSimSaltFlats_pressure"
            },
            "blend": false
        },
        {
            "name": "pressure",
            "program": "pressure",
            "inputs": {
                "pressureTex": "global_fluidSimSaltFlats_pressure"
            },
            "outputs": {
                "fragColor": "global_fluidSimSaltFlats_pressure"
            },
            "blend": false,
            "repeat": "iterations",
            "uniforms": {
                "iterations": "iterations"
            }
        },
        {
            "name": "project",
            "program": "project",
            "inputs": {
                "velocityTex": "acceleration",
                "pressureTex": "global_fluidSimSaltFlats_pressure"
            },
            "outputs": {
                "fragColor": "global_fluidSimSaltFlats_velocity"
            },
            "blend": false
        },
        {
            "name": "predict",
            "program": "predict",
            "inputs": {
                "velocityTex": "global_fluidSimSaltFlats_velocity",
                "dyeTex": "global_fluidSimSaltFlats_dye"
            },
            "outputs": {
                "fragColor": "prediction"
            },
            "blend": false
        },
        {
            "name": "transport",
            "program": "transport",
            "inputs": {
                "velocityTex": "global_fluidSimSaltFlats_velocity",
                "dyeTex": "global_fluidSimSaltFlats_dye",
                "predictionTex": "prediction",
                "forceTex": "forceTex"
            },
            "outputs": {
                "fragColor": "global_fluidSimSaltFlats_dye"
            },
            "blend": false
        },
        {
            "name": "advect",
            "program": "advect",
            "drawBuffers": 4,
            "inputs": {
                "xyzTex": "global_xyz",
                "velTex": "global_vel",
                "rgbaTex": "global_rgba",
                "memoryTex": "global_fluidSimSaltFlats_memory",
                "diffuseTex": "diffuseTex",
                "velocityTex": "global_fluidSimSaltFlats_velocity",
                "dyeTex": "global_fluidSimSaltFlats_dye"
            },
            "uniforms": {
                "sourceMix": "sourceMix",
                "width": "width",
                "life": "life",
                "motion": "motion",
                "phase": "phase",
                "swirl": "swirl",
                "coupling": "coupling",
                "inertia": "inertia",
                "jitter": "jitter",
                "shading": "shading",
                "glint": "glint",
                "angle": "angle",
                "seed": "seed",
                "resetState": "resetState",
                "inputForce": "inputForce",
                "inputDye": "inputDye",
                "iterations": "iterations",
                "velocityDecay": "velocityDecay",
                "dyeDecay": "dyeDecay",
                "diffuseActive": "diffuseActive"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outMemory": "global_fluidSimSaltFlats_memory"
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
    "defaultProgram": "search synth, render, points, flows\ncamera(pos: [0,0,1.98], target: [0,0,0], up: [0,1,0], fov: 46, height: 1.68)\ngradient(type: linear, rotation: 105, colorCount: 4, color1: #010207, color2: #060D18, color3: #100B19, color4: #02050B)\n  .pointsEmit(stateSize: x256, layout: random, seed: 41, depth: 1, attrition: 0.19)\n  .fluidSimSaltFlats()\n  .pointsBillboardRender(viewMode: perspective, rotation: vec3(65,3,-29), zoom: 1.108728, density: 100, sizeVariation: 96, shapeMode: circle, pointSize: 2.45, aperture: 10, focalDistance: 1.98, blendMode: alpha, depositOpacity: 84, intensity: 32, inputIntensity: 100).write(o0)\nrender(o0)",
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
