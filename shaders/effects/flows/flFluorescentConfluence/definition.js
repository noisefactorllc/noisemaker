// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "namespace": "flows",
    "name": "Fluorescent Confluence",
    "func": "flFluorescentConfluence",
    "description": "A drifting lattice of cylindrical pilings divides luminous filaments into alternating wakes.",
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
            "default": 0.5,
            "uniform": "width",
            "ui": {
                "label": "source width",
                "category": "agents",
                "control": "slider"
            }
        },
        "life": {
            "type": "float",
            "min": 0.34,
            "max": 18,
            "step": 0.001,
            "default": 4.1,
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
            "default": 0.86,
            "uniform": "motion",
            "ui": {
                "label": "motion",
                "category": "motion",
                "control": "slider"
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
                "label": "phase",
                "category": "motion",
                "control": "slider"
            }
        },
        "swirl": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.65,
            "uniform": "swirl",
            "ui": {
                "label": "swirl",
                "category": "motion",
                "control": "slider"
            }
        },
        "coupling": {
            "type": "float",
            "min": 0,
            "max": 2,
            "step": 0.001,
            "default": 1,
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
            "default": 0.26,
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
            "default": 0.02,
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
        }
    },
    "textures": {
        "global_flFluorescentConfluence_memory": {
            "width": {
                "param": "stateSize",
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "default": 256
            },
            "format": "rgba32f"
        }
    },
    "passes": [
        {
            "name": "advect",
            "program": "advect",
            "drawBuffers": 4,
            "inputs": {
                "xyzTex": "global_xyz",
                "velTex": "global_vel",
                "rgbaTex": "global_rgba",
                "memoryTex": "global_flFluorescentConfluence_memory",
                "diffuseTex": "diffuseTex"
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
                "diffuseActive": "diffuseActive"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outMemory": "global_flFluorescentConfluence_memory"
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
    "defaultProgram": "search synth, render, points, flows\ncamera(pos: [0,0,1.98], target: [0,0,0], up: [0,1,0], fov: 46, height: 1.68)\ngradient(type: linear, rotation: 54, colorCount: 4, color1: #010207, color2: #060D18, color3: #100B19, color4: #02050B)\n  .pointsEmit(stateSize: x256, layout: random, seed: 79, depth: 1, attrition: 0)\n  .flFluorescentConfluence()\n  .pointsBillboardRender(viewMode: perspective, rotation: vec3(6,-7,-8), zoom: 1.12, density: 100, sizeVariation: 96, shapeMode: circle, pointSize: 2.01, aperture: 6, focalDistance: 2.05, blendMode: alpha, depositOpacity: 80, intensity: 14, inputIntensity: 100).write(o0)\nrender(o0)",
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
