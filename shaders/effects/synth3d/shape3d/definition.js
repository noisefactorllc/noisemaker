// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Shape3D",
    "namespace": "synth3d",
    "func": "shape3d",
    "description": "3D polyhedral shape generator",
    "tags": [
        "3d",
        "geometric"
    ],
    "globals": {
        "volumeSize": {
            "type": "int",
            "default": 64,
            "uniform": "volumeSize",
            "choices": {
                "x16": 16,
                "x32": 32,
                "x64": 64,
                "x128": 128
            },
            "randChoices": [
                16,
                32,
                64
            ],
            "ui": {
                "label": "volume size",
                "control": "dropdown"
            }
        },
        "colorMode": {
            "type": "int",
            "default": 0,
            "choices": {
                "mono": 0,
                "rgb": 1
            },
            "ui": {
                "label": "color mode",
                "control": false
            }
        },
        "loopAOffset": {
            "type": "int",
            "default": 40,
            "uniform": "loopAOffset",
            "choices": {
                "Platonic Solids:": null,
                "tetrahedron": 10,
                "cube": 20,
                "octahedron": 30,
                "dodecahedron": 40,
                "icosahedron": 50,
                "Other Primitives:": null,
                "sphere": 100,
                "torus": 110,
                "cylinder": 120,
                "cone": 130,
                "capsule": 140
            },
            "displayOrder": [
                "Platonic Solids:",
                "tetrahedron",
                "cube",
                "octahedron",
                "dodecahedron",
                "icosahedron",
                "Other Primitives:",
                "sphere",
                "torus",
                "cylinder",
                "cone",
                "capsule"
            ],
            "ui": {
                "label": "loop a",
                "control": "dropdown"
            }
        },
        "loopBOffset": {
            "type": "int",
            "default": 30,
            "uniform": "loopBOffset",
            "choices": {
                "Platonic Solids:": null,
                "tetrahedron": 10,
                "cube": 20,
                "octahedron": 30,
                "dodecahedron": 40,
                "icosahedron": 50,
                "Other Primitives:": null,
                "sphere": 100,
                "torus": 110,
                "cylinder": 120,
                "cone": 130,
                "capsule": 140
            },
            "displayOrder": [
                "Platonic Solids:",
                "tetrahedron",
                "cube",
                "octahedron",
                "dodecahedron",
                "icosahedron",
                "Other Primitives:",
                "sphere",
                "torus",
                "cylinder",
                "cone",
                "capsule"
            ],
            "ui": {
                "label": "loop b",
                "control": "dropdown"
            }
        },
        "loopAScale": {
            "type": "float",
            "default": 1,
            "uniform": "loopAScale",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "a scale",
                "control": "slider"
            }
        },
        "loopBScale": {
            "type": "float",
            "default": 1,
            "uniform": "loopBScale",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "b scale",
                "control": "slider"
            }
        },
        "speedA": {
            "type": "int",
            "default": 1,
            "uniform": "speedA",
            "min": -5,
            "max": 5,
            "zero": 0,
            "ui": {
                "label": "speed a",
                "control": "slider"
            }
        },
        "speedB": {
            "type": "int",
            "default": 1,
            "uniform": "speedB",
            "min": -5,
            "max": 5,
            "zero": 0,
            "ui": {
                "label": "speed b",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "precompute",
            "program": "precompute",
            "drawBuffers": 2,
            "viewport": {
                "width": {
                    "param": "volumeSize",
                    "default": 64
                },
                "height": {
                    "param": "volumeSize",
                    "power": 2,
                    "default": 4096
                }
            },
            "inputs": {},
            "outputs": {
                "color": "volumeCache",
                "geoOut": "geoBuffer"
            }
        }
    ],
    "textures": {
        "volumeCache": {
            "width": {
                "param": "volumeSize",
                "default": 64
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 4096
            },
            "format": "rgba16f"
        },
        "geoBuffer": {
            "width": {
                "param": "volumeSize",
                "default": 64
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 4096
            },
            "format": "rgba16f"
        }
    },
    "outputTex3d": "volumeCache",
    "outputGeo": "geoBuffer",
    "defaultProgram": "search synth3d, filter3d, render\n\nshape3d(speedA: -2, speedB: 2)\n.render3d(threshold: 0.75)\n.write(o0)",
    "tiling": "exact",
    "loopLevel": "exact"
})
