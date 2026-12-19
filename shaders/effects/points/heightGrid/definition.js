// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Height Grid",
    "namespace": "points",
    "func": "heightGrid",
    "description": "Arrange every particle in a landscape grid with separate height and diffuse surfaces",
    "tags": [
        "agents"
    ],
    "globals": {
        "heightTex": {
            "type": "surface",
            "default": "inputTex",
            "unset": "chain",
            "ui": {
                "label": "height map",
                "category": "input",
                "control": "surface"
            }
        },
        "diffuseTex": {
            "type": "surface",
            "default": "inputTex",
            "unset": "chain",
            "ui": {
                "label": "diffuse map",
                "category": "input",
                "control": "surface"
            }
        },
        "gridScale": {
            "type": "int",
            "default": 80,
            "min": 1,
            "max": 400,
            "step": 1,
            "uniform": "gridScale",
            "ui": {
                "label": "grid width",
                "control": "slider",
                "category": "terrain"
            }
        },
        "heightScale": {
            "type": "float",
            "default": 20,
            "min": -100,
            "max": 100,
            "step": 0.1,
            "uniform": "heightScale",
            "ui": {
                "label": "height",
                "control": "slider",
                "category": "terrain"
            }
        },
        "heightOffset": {
            "type": "float",
            "default": 0,
            "min": -100,
            "max": 100,
            "step": 0.1,
            "uniform": "heightOffset",
            "ui": {
                "label": "height offset",
                "control": "slider",
                "category": "terrain"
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
            "type": "compute",
            "program": "agent",
            "drawBuffers": 3,
            "inputs": {
                "xyzTex": "global_xyz",
                "velTex": "global_vel",
                "heightTex": "heightTex",
                "diffuseTex": "diffuseTex"
            },
            "uniforms": {
                "gridScale": "gridScale",
                "heightScale": "heightScale",
                "heightOffset": "heightOffset"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba"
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
    "textures": {},
    "openCategories": [
        "source",
        "terrain"
    ],
    "defaultProgram": "search synth, points, render\nmigration 11\ncamera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n\nperlin(scale: 35, colorMode: rgb)\n  .write(o1)\n\nperlin(scale: 22, octaves: 4, colorMode: mono)\n  .write(o2)\n\nsolid()\n  .pointsEmit(stateSize: x256)\n  .heightGrid(heightTex: read(o2), diffuseTex: read(o1), heightScale: 25)\n  .pointsBillboardRender(viewMode: perspective, rotation: vec3(31.512679, 0, 0), translation: vec3(0, -0.3, 0.55), zoom: 0.8, focalDistance: 1.625, sizeDistance: 3.75, brightnessDistance: 4.5, pointSize: 2, density: 100, intensity: 0, inputIntensity: 0, depositOpacity: 65, aperture: 1.5)\n  .write(o0)\n\nrender(o0)",
    "tiling": "none",
    "tilingReason": "reads and writes shared particle state buffers",
    "cooperatingGroups": [
        {
            "group": "particles",
            "role": "reader-writer",
            "resources": {
                "global_xyz": "read-write",
                "global_vel": "read-write",
                "global_rgba": "write"
            }
        }
    ]
})
