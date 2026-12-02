// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Points Billboard Render",
    "namespace": "render",
    "func": "pointsBillboardRender",
    "description": "Render particles as billboard sprites",
    "tags": [
        "agents"
    ],
    "globals": {
        "shapeMode": {
            "type": "int",
            "default": 1,
            "min": 0,
            "max": 7,
            "uniform": "shapeMode",
            "choices": {
                "texture": 0,
                "circle": 1,
                "ring": 2,
                "square": 3,
                "diamond": 4,
                "triangle": 5,
                "star": 6,
                "soft": 7
            },
            "randMin": 1,
            "ui": {
                "label": "shape",
                "control": "dropdown",
                "category": "source"
            }
        },
        "tex": {
            "type": "surface",
            "default": "none",
            "ui": {
                "label": "sprite",
                "category": "source",
                "enabledBy": {
                    "param": "shapeMode",
                    "eq": 0
                }
            }
        },
        "blendMode": {
            "type": "int",
            "default": 0,
            "uniform": "blendMode",
            "choices": {
                "additive": 0,
                "alpha": 1
            },
            "ui": {
                "label": "blend",
                "control": "dropdown",
                "category": "visual"
            }
        },
        "depositOpacity": {
            "type": "float",
            "default": 20,
            "min": 1,
            "max": 100,
            "uniform": "depositOpacity",
            "ui": {
                "label": "opacity",
                "control": "slider",
                "category": "visual"
            }
        },
        "pointSize": {
            "type": "float",
            "default": 8,
            "min": 1,
            "max": 64,
            "uniform": "pointSize",
            "ui": {
                "label": "point size",
                "control": "slider",
                "category": "visual"
            }
        },
        "sizeVariation": {
            "type": "float",
            "default": 0,
            "min": 0,
            "max": 100,
            "uniform": "sizeVariation",
            "ui": {
                "label": "size variation",
                "control": "slider",
                "category": "visual"
            }
        },
        "rotationVar": {
            "type": "float",
            "default": 0,
            "min": 0,
            "max": 100,
            "uniform": "rotationVar",
            "ui": {
                "label": "rot variation",
                "control": "slider",
                "category": "visual"
            }
        },
        "seed": {
            "type": "int",
            "default": 42,
            "min": 0,
            "max": 1000,
            "uniform": "seed",
            "ui": {
                "label": "seed",
                "control": "slider",
                "category": "visual"
            }
        },
        "density": {
            "type": "float",
            "default": 50,
            "min": 0,
            "max": 100,
            "uniform": "density",
            "ui": {
                "label": "density",
                "control": "slider",
                "category": "visual"
            }
        },
        "intensity": {
            "type": "float",
            "default": 75,
            "min": 0,
            "max": 100,
            "uniform": "intensity",
            "ui": {
                "label": "trail intensity",
                "control": "slider",
                "category": "visual"
            }
        },
        "inputIntensity": {
            "type": "float",
            "default": 10.15,
            "min": 0,
            "max": 100,
            "randMin": 50,
            "uniform": "inputIntensity",
            "ui": {
                "label": "input mix",
                "control": "slider",
                "category": "visual"
            }
        },
        "viewMode": {
            "type": "int",
            "default": 0,
            "min": 0,
            "max": 2,
            "uniform": "viewMode",
            "choices": {
                "flat": 0,
                "ortho": 1,
                "perspective": 2
            },
            "ui": {
                "label": "view",
                "control": "dropdown",
                "category": "view"
            }
        },
        "rotateX": {
            "type": "float",
            "default": 0.3,
            "uniform": "rotateX",
            "min": 0,
            "max": 6.283185,
            "step": 0.01,
            "ui": {
                "label": "rotate x",
                "control": "slider",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "rotateY": {
            "type": "float",
            "default": 0,
            "uniform": "rotateY",
            "min": 0,
            "max": 6.283185,
            "step": 0.01,
            "ui": {
                "label": "rotate y",
                "control": "slider",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "rotateZ": {
            "type": "float",
            "default": 0,
            "uniform": "rotateZ",
            "min": 0,
            "max": 6.283185,
            "step": 0.01,
            "ui": {
                "label": "rotate z",
                "control": "slider",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "viewScale": {
            "type": "float",
            "default": 0.8,
            "uniform": "viewScale",
            "min": 0.1,
            "max": 10,
            "step": 0.01,
            "ui": {
                "label": "zoom",
                "control": "slider",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "posX": {
            "type": "float",
            "default": 0,
            "uniform": "posX",
            "min": -50,
            "max": 50,
            "step": 0.1,
            "ui": {
                "label": "pos x",
                "control": "slider",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "posY": {
            "type": "float",
            "default": 0,
            "uniform": "posY",
            "min": -50,
            "max": 50,
            "step": 0.1,
            "ui": {
                "label": "pos y",
                "control": "slider",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "posZ": {
            "type": "float",
            "default": 0,
            "uniform": "posZ",
            "min": -200,
            "max": 200,
            "step": 0.1,
            "ui": {
                "label": "pos z",
                "control": "slider",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "fieldOfView": {
            "type": "float",
            "default": 60,
            "uniform": "fieldOfView",
            "min": 10,
            "max": 150,
            "step": 1,
            "ui": {
                "label": "field of view",
                "control": "slider",
                "category": "view",
                "enabledBy": {
                    "param": "viewMode",
                    "eq": 2
                }
            }
        },
        "sizeDistance": {
            "type": "float",
            "default": 0,
            "uniform": "sizeDistance",
            "min": 0,
            "max": 500,
            "step": 1,
            "ui": {
                "label": "size fade distance",
                "control": "slider",
                "category": "distance",
                "enabledBy": "viewMode"
            }
        },
        "brightnessDistance": {
            "type": "float",
            "default": 0,
            "uniform": "brightnessDistance",
            "min": 0,
            "max": 500,
            "step": 1,
            "ui": {
                "label": "brightness fade distance",
                "control": "slider",
                "category": "distance",
                "enabledBy": "viewMode"
            }
        },
        "aperture": {
            "type": "float",
            "default": 0,
            "uniform": "aperture",
            "min": 0,
            "max": 20,
            "step": 0.1,
            "ui": {
                "label": "aperture",
                "control": "slider",
                "category": "focus",
                "enabledBy": "viewMode"
            }
        },
        "focalDistance": {
            "type": "float",
            "default": 80,
            "uniform": "focalDistance",
            "min": 1,
            "max": 500,
            "step": 1,
            "ui": {
                "label": "focal dist",
                "control": "slider",
                "category": "focus",
                "enabledBy": {
                    "and": [
                        "viewMode",
                        {
                            "param": "aperture",
                            "gt": 0
                        }
                    ]
                }
            }
        }
    },
    "passes": [
        {
            "name": "depthKeys_1",
            "type": "compute",
            "program": "depthKeys",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "xyzTex": "global_xyz"
            },
            "uniforms": {
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "posZ": "posZ"
            },
            "outputs": {
                "fragColor": "depthOrderA"
            },
            "defines": {
                "VIEW_MODE": 1
            }
        },
        {
            "name": "depthKeys_2",
            "type": "compute",
            "program": "depthKeys",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 2
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "xyzTex": "global_xyz"
            },
            "uniforms": {
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "posZ": "posZ"
            },
            "outputs": {
                "fragColor": "depthOrderA"
            },
            "defines": {
                "VIEW_MODE": 2
            }
        },
        {
            "name": "depthMerge0",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 1
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge1",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 2
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge2",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 4
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge3",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 8
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge4",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 16
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge5",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 32
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge6",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 64
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge7",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 128
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge8",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 256
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge9",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 512
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge10",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 1024
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge11",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 2048
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge12",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 4096
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge13",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 8192
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge14",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 16384
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge15",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 32768
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge16",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 65536
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge17",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 131072
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge18",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 262144
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge19",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 524288
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "depthMerge20",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderA"
            },
            "uniforms": {
                "runLength": 1048576
            },
            "outputs": {
                "fragColor": "depthOrderB"
            }
        },
        {
            "name": "depthMerge21",
            "type": "compute",
            "program": "depthMerge",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "orderTex": "depthOrderB"
            },
            "uniforms": {
                "runLength": 2097152
            },
            "outputs": {
                "fragColor": "depthOrderA"
            }
        },
        {
            "name": "spriteMeanTiles",
            "type": "compute",
            "program": "spriteMeanTiles",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "shapeMode",
                        "equals": 0
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "aperture",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "spriteTex": "tex"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "aperture": "aperture",
                "viewMode": "viewMode"
            },
            "outputs": {
                "fragColor": "spriteMeanTiles"
            }
        },
        {
            "name": "spriteMean",
            "type": "compute",
            "program": "spriteMean",
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "aperture",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "tilesTex": "spriteMeanTiles"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "aperture": "aperture",
                "viewMode": "viewMode"
            },
            "outputs": {
                "fragColor": "spriteMean"
            }
        },
        {
            "name": "clearDefocus",
            "program": "clearDefocus",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 0
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "aperture",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "uniforms": {
                "clearValue": 0
            },
            "outputs": {
                "fragColor": "defocus"
            }
        },
        {
            "name": "depositDefocus_1",
            "program": "deposit",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 1
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "aperture",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "drawMode": "billboards",
            "count": "input",
            "blend": true,
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba",
                "orderTex": "depthOrderA",
                "spriteTex": "tex",
                "spriteMeanTex": "spriteMean"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "blendMode": "blendMode",
                "blurLayer": 1,
                "depositOpacity": "depositOpacity",
                "density": "density",
                "pointSize": "pointSize",
                "sizeVariation": "sizeVariation",
                "rotationVar": "rotationVar",
                "seed": "seed",
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "rotateZ": "rotateZ",
                "viewScale": "viewScale",
                "posX": "posX",
                "posY": "posY",
                "posZ": "posZ",
                "fieldOfView": "fieldOfView",
                "sizeDistance": "sizeDistance",
                "brightnessDistance": "brightnessDistance",
                "aperture": "aperture",
                "focalDistance": "focalDistance"
            },
            "outputs": {
                "fragColor": "defocus"
            },
            "defines": {
                "VIEW_MODE": 1,
                "BLEND_MODE": 0,
                "BLUR_LAYER": 1
            }
        },
        {
            "name": "depositDefocus_2",
            "program": "deposit",
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 2
                    }
                ],
                "skipIf": [
                    {
                        "uniform": "aperture",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "drawMode": "billboards",
            "count": "input",
            "blend": true,
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba",
                "orderTex": "depthOrderA",
                "spriteTex": "tex",
                "spriteMeanTex": "spriteMean"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "blendMode": "blendMode",
                "blurLayer": 1,
                "depositOpacity": "depositOpacity",
                "density": "density",
                "pointSize": "pointSize",
                "sizeVariation": "sizeVariation",
                "rotationVar": "rotationVar",
                "seed": "seed",
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "rotateZ": "rotateZ",
                "viewScale": "viewScale",
                "posX": "posX",
                "posY": "posY",
                "posZ": "posZ",
                "fieldOfView": "fieldOfView",
                "sizeDistance": "sizeDistance",
                "brightnessDistance": "brightnessDistance",
                "aperture": "aperture",
                "focalDistance": "focalDistance"
            },
            "outputs": {
                "fragColor": "defocus"
            },
            "defines": {
                "VIEW_MODE": 2,
                "BLEND_MODE": 0,
                "BLUR_LAYER": 1
            }
        },
        {
            "name": "diffuse",
            "program": "diffuse",
            "inputs": {
                "trailTex": "global_billboard_trail",
                "defocusTex": "defocus"
            },
            "uniforms": {
                "intensity": "intensity",
                "aperture": "aperture",
                "viewMode": "viewMode",
                "blendMode": "blendMode"
            },
            "outputs": {
                "fragColor": "global_billboard_trail"
            }
        },
        {
            "name": "copy",
            "program": "copy",
            "inputs": {
                "sourceTex": "global_billboard_trail"
            },
            "outputs": {
                "fragColor": "global_billboard_trail"
            }
        },
        {
            "name": "deposit_0",
            "program": "deposit",
            "drawMode": "billboards",
            "count": "input",
            "blend": true,
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba",
                "orderTex": "depthOrderA",
                "spriteTex": "tex",
                "spriteMeanTex": "spriteMean"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "blendMode": "blendMode",
                "blurLayer": 0,
                "depositOpacity": "depositOpacity",
                "density": "density",
                "pointSize": "pointSize",
                "sizeVariation": "sizeVariation",
                "rotationVar": "rotationVar",
                "seed": "seed",
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "rotateZ": "rotateZ",
                "viewScale": "viewScale",
                "posX": "posX",
                "posY": "posY",
                "posZ": "posZ",
                "fieldOfView": "fieldOfView",
                "sizeDistance": "sizeDistance",
                "brightnessDistance": "brightnessDistance",
                "aperture": "aperture",
                "focalDistance": "focalDistance"
            },
            "outputs": {
                "fragColor": "global_billboard_trail"
            },
            "defines": {
                "VIEW_MODE": 0,
                "BLEND_MODE": 0,
                "BLUR_LAYER": 0
            }
        },
        {
            "name": "deposit_1",
            "program": "deposit",
            "drawMode": "billboards",
            "count": "input",
            "blend": true,
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 1
                    }
                ]
            },
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba",
                "orderTex": "depthOrderA",
                "spriteTex": "tex",
                "spriteMeanTex": "spriteMean"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "blendMode": "blendMode",
                "blurLayer": 0,
                "depositOpacity": "depositOpacity",
                "density": "density",
                "pointSize": "pointSize",
                "sizeVariation": "sizeVariation",
                "rotationVar": "rotationVar",
                "seed": "seed",
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "rotateZ": "rotateZ",
                "viewScale": "viewScale",
                "posX": "posX",
                "posY": "posY",
                "posZ": "posZ",
                "fieldOfView": "fieldOfView",
                "sizeDistance": "sizeDistance",
                "brightnessDistance": "brightnessDistance",
                "aperture": "aperture",
                "focalDistance": "focalDistance"
            },
            "outputs": {
                "fragColor": "global_billboard_trail"
            },
            "defines": {
                "VIEW_MODE": 1,
                "BLEND_MODE": 0,
                "BLUR_LAYER": 0
            }
        },
        {
            "name": "deposit_2",
            "program": "deposit",
            "drawMode": "billboards",
            "count": "input",
            "blend": true,
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 0
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 2
                    }
                ]
            },
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba",
                "orderTex": "depthOrderA",
                "spriteTex": "tex",
                "spriteMeanTex": "spriteMean"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "blendMode": "blendMode",
                "blurLayer": 0,
                "depositOpacity": "depositOpacity",
                "density": "density",
                "pointSize": "pointSize",
                "sizeVariation": "sizeVariation",
                "rotationVar": "rotationVar",
                "seed": "seed",
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "rotateZ": "rotateZ",
                "viewScale": "viewScale",
                "posX": "posX",
                "posY": "posY",
                "posZ": "posZ",
                "fieldOfView": "fieldOfView",
                "sizeDistance": "sizeDistance",
                "brightnessDistance": "brightnessDistance",
                "aperture": "aperture",
                "focalDistance": "focalDistance"
            },
            "outputs": {
                "fragColor": "global_billboard_trail"
            },
            "defines": {
                "VIEW_MODE": 2,
                "BLEND_MODE": 0,
                "BLUR_LAYER": 0
            }
        },
        {
            "name": "deposit_alpha_0",
            "program": "deposit",
            "drawMode": "billboards",
            "count": "input",
            "blend": [
                "ONE",
                "ONE_MINUS_SRC_ALPHA"
            ],
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            },
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba",
                "orderTex": "depthOrderA",
                "spriteTex": "tex",
                "spriteMeanTex": "spriteMean"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "blendMode": "blendMode",
                "blurLayer": 0,
                "depositOpacity": "depositOpacity",
                "density": "density",
                "pointSize": "pointSize",
                "sizeVariation": "sizeVariation",
                "rotationVar": "rotationVar",
                "seed": "seed",
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "rotateZ": "rotateZ",
                "viewScale": "viewScale",
                "posX": "posX",
                "posY": "posY",
                "posZ": "posZ",
                "fieldOfView": "fieldOfView",
                "sizeDistance": "sizeDistance",
                "brightnessDistance": "brightnessDistance",
                "aperture": "aperture",
                "focalDistance": "focalDistance"
            },
            "outputs": {
                "fragColor": "global_billboard_trail"
            },
            "defines": {
                "VIEW_MODE": 0,
                "BLEND_MODE": 1,
                "BLUR_LAYER": 0
            }
        },
        {
            "name": "deposit_alpha_1",
            "program": "deposit",
            "drawMode": "billboards",
            "count": "input",
            "blend": [
                "ONE",
                "ONE_MINUS_SRC_ALPHA"
            ],
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 1
                    }
                ]
            },
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba",
                "orderTex": "depthOrderA",
                "spriteTex": "tex",
                "spriteMeanTex": "spriteMean"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "blendMode": "blendMode",
                "blurLayer": 0,
                "depositOpacity": "depositOpacity",
                "density": "density",
                "pointSize": "pointSize",
                "sizeVariation": "sizeVariation",
                "rotationVar": "rotationVar",
                "seed": "seed",
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "rotateZ": "rotateZ",
                "viewScale": "viewScale",
                "posX": "posX",
                "posY": "posY",
                "posZ": "posZ",
                "fieldOfView": "fieldOfView",
                "sizeDistance": "sizeDistance",
                "brightnessDistance": "brightnessDistance",
                "aperture": "aperture",
                "focalDistance": "focalDistance"
            },
            "outputs": {
                "fragColor": "global_billboard_trail"
            },
            "defines": {
                "VIEW_MODE": 1,
                "BLEND_MODE": 1,
                "BLUR_LAYER": 0
            }
        },
        {
            "name": "deposit_alpha_2",
            "program": "deposit",
            "drawMode": "billboards",
            "count": "input",
            "blend": [
                "ONE",
                "ONE_MINUS_SRC_ALPHA"
            ],
            "conditions": {
                "runIf": [
                    {
                        "uniform": "blendMode",
                        "equals": 1
                    },
                    {
                        "uniform": "viewMode",
                        "equals": 2
                    }
                ]
            },
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba",
                "orderTex": "depthOrderA",
                "spriteTex": "tex",
                "spriteMeanTex": "spriteMean"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "blendMode": "blendMode",
                "blurLayer": 0,
                "depositOpacity": "depositOpacity",
                "density": "density",
                "pointSize": "pointSize",
                "sizeVariation": "sizeVariation",
                "rotationVar": "rotationVar",
                "seed": "seed",
                "viewMode": "viewMode",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "rotateZ": "rotateZ",
                "viewScale": "viewScale",
                "posX": "posX",
                "posY": "posY",
                "posZ": "posZ",
                "fieldOfView": "fieldOfView",
                "sizeDistance": "sizeDistance",
                "brightnessDistance": "brightnessDistance",
                "aperture": "aperture",
                "focalDistance": "focalDistance"
            },
            "outputs": {
                "fragColor": "global_billboard_trail"
            },
            "defines": {
                "VIEW_MODE": 2,
                "BLEND_MODE": 1,
                "BLUR_LAYER": 0
            }
        },
        {
            "name": "blend",
            "program": "blend",
            "inputs": {
                "inputTex": "inputTex",
                "trailTex": "global_billboard_trail"
            },
            "uniforms": {
                "inputIntensity": "inputIntensity",
                "blendMode": "blendMode"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "depthOrderA": {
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
        "depthOrderB": {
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
        "spriteMeanTiles": {
            "width": 160,
            "height": 160,
            "format": "rgba32f"
        },
        "spriteMean": {
            "width": 5,
            "height": 5,
            "format": "rgba32f"
        },
        "defocus": {
            "width": "25%",
            "height": "25%",
            "format": "rgba16f"
        },
        "global_billboard_trail": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        }
    },
    "openCategories": [
        "source",
        "visual"
    ]
})
