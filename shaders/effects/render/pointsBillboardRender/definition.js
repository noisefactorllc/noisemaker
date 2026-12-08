// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'
import { composeCatalogCapabilities } from '../../../src/portable/instantiate.js'
import { defaultCapabilityRegistry } from '../../../src/portable/capabilities.js'
import { programCameraProvider } from '../../../src/portable/providers/program-camera.js'

if (!defaultCapabilityRegistry.get(programCameraProvider.id, programCameraProvider.version)) defaultCapabilityRegistry.register(programCameraProvider)

const capabilities = composeCatalogCapabilities({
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
        "spriteTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "sprite",
                "category": "input",
                "enabledBy": {
                    "param": "shapeMode",
                    "eq": 0
                },
                "control": "surface"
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
        "rotation": {
            "type": "vec3",
            "default": [
                17.1887,
                0,
                0
            ],
            "uniform": "rotation",
            "min": 0,
            "max": 360,
            "ui": {
                "label": "rotation",
                "control": "vector3",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "translation": {
            "type": "vec3",
            "default": [
                0,
                0,
                0
            ],
            "uniform": "translation",
            "min": -100,
            "max": 100,
            "ui": {
                "label": "translation",
                "control": "vector3",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "zoom": {
            "type": "float",
            "default": 0.8,
            "uniform": "zoom",
            "min": 0.01,
            "max": 100,
            "step": 0.01,
            "ui": {
                "label": "zoom",
                "control": "slider",
                "category": "view",
                "enabledBy": "viewMode"
            }
        },
        "sizeDistance": {
            "type": "float",
            "default": 0,
            "uniform": "sizeDistance",
            "min": 0,
            "max": 12.5,
            "step": 0.025,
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
            "max": 12.5,
            "step": 0.025,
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
            "default": 2,
            "uniform": "focalDistance",
            "min": 0,
            "max": 12.5,
            "step": 0.025,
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
    "passes": (() => {
        const a = []
        for (let i = 0; i < 2; i++) {
            a.push({
                "name": `depthKeys_${1 + i}`,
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
                            "equals": 1 + i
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
                    "rotation": "rotation",
                    "translation": "translation"
                },
                "outputs": {
                    "fragColor": "depthOrderA"
                },
                "defines": {
                    "VIEW_MODE": 1 + i
                }
            })
        }
        for (let i = 0; i < 22; i++) {
            a.push({
                "name": `depthMerge${i}`,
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
                    "orderTex": i % 2 ? "depthOrderB" : "depthOrderA"
                },
                "uniforms": {
                    "runLength": 2 ** i
                },
                "outputs": {
                    "fragColor": i % 2 ? "depthOrderA" : "depthOrderB"
                }
            })
        }
        a.push({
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
                "spriteTex": "spriteTex"
            },
            "uniforms": {
                "shapeMode": "shapeMode",
                "aperture": "aperture",
                "viewMode": "viewMode"
            },
            "outputs": {
                "fragColor": "spriteMeanTiles"
            }
        })
        a.push({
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
        })
        a.push({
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
        })
        for (let i = 0; i < 2; i++) {
            a.push({
                "name": `depositDefocus_${1 + i}`,
                "program": "deposit",
                "conditions": {
                    "runIf": [
                        {
                            "uniform": "blendMode",
                            "equals": 0
                        },
                        {
                            "uniform": "viewMode",
                            "equals": 1 + i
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
                    "spriteTex": "spriteTex",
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
                    "rotation": "rotation",
                    "translation": "translation",
                    "zoom": "zoom",
                    "sizeDistance": "sizeDistance",
                    "brightnessDistance": "brightnessDistance",
                    "aperture": "aperture",
                    "focalDistance": "focalDistance"
                },
                "outputs": {
                    "fragColor": "defocus"
                },
                "defines": {
                    "VIEW_MODE": 1 + i,
                    "BLEND_MODE": 0,
                    "BLUR_LAYER": 1
                }
            })
        }
        a.push({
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
        })
        a.push({
            "name": "copy",
            "program": "copy",
            "inputs": {
                "sourceTex": "global_billboard_trail"
            },
            "outputs": {
                "fragColor": "global_billboard_trail"
            }
        })
        for (let i = 0; i < 3; i++) {
            a.push({
                "name": `deposit_${i}`,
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
                            "equals": i
                        }
                    ]
                },
                "inputs": {
                    "xyzTex": "global_xyz",
                    "rgbaTex": "global_rgba",
                    "orderTex": "depthOrderA",
                    "spriteTex": "spriteTex",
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
                    "rotation": "rotation",
                    "translation": "translation",
                    "zoom": "zoom",
                    "sizeDistance": "sizeDistance",
                    "brightnessDistance": "brightnessDistance",
                    "aperture": "aperture",
                    "focalDistance": "focalDistance"
                },
                "outputs": {
                    "fragColor": "global_billboard_trail"
                },
                "defines": {
                    "VIEW_MODE": i,
                    "BLEND_MODE": 0,
                    "BLUR_LAYER": 0
                }
            })
        }
        for (let i = 0; i < 3; i++) {
            a.push({
                "name": `deposit_alpha_${i}`,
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
                            "equals": i
                        }
                    ]
                },
                "inputs": {
                    "xyzTex": "global_xyz",
                    "rgbaTex": "global_rgba",
                    "orderTex": "depthOrderA",
                    "spriteTex": "spriteTex",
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
                    "rotation": "rotation",
                    "translation": "translation",
                    "zoom": "zoom",
                    "sizeDistance": "sizeDistance",
                    "brightnessDistance": "brightnessDistance",
                    "aperture": "aperture",
                    "focalDistance": "focalDistance"
                },
                "outputs": {
                    "fragColor": "global_billboard_trail"
                },
                "defines": {
                    "VIEW_MODE": i,
                    "BLEND_MODE": 1,
                    "BLUR_LAYER": 0
                }
            })
        }
        a.push({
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
        })
        return a
    })(),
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
    ],
    "capabilities": [
        {
            "id": "noisemaker/program-camera",
            "version": 1
        }
    ],
    "tiling": "none",
    "tilingReason": "reads shared particle state buffers and scatters billboard geometry across the full frame",
    "cooperatingGroups": [
        {
            "group": "particles",
            "role": "reader",
            "resources": {
                "global_xyz": "read",
                "global_rgba": "read"
            }
        }
    ],
    "paramAliases": {
        "tex": "spriteTex"
    }
})

const effect = new class extends Effect {
    constructor() {
        super()
        Object.assign(this, structuredClone(capabilities.fields))
        capabilities.attach(this)
    }

    onUpdate(...args) {
        return capabilities.hooks.onUpdate.apply(this, args)
    }
}()

export default effect
