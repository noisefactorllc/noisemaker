// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'
import { composeCatalogCapabilities } from '../../../src/portable/instantiate.js'
import { defaultCapabilityRegistry } from '../../../src/portable/capabilities.js'
import { programCameraProvider } from '../../../src/portable/providers/program-camera.js'

if (!defaultCapabilityRegistry.get(programCameraProvider.id, programCameraProvider.version)) defaultCapabilityRegistry.register(programCameraProvider)

const capabilities = composeCatalogCapabilities({
    "name": "Points Render",
    "namespace": "render",
    "func": "pointsRender",
    "description": "Blend agent trails with input for particle systems",
    "tags": [
        "agents"
    ],
    "globals": {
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
        "matteOpacity": {
            "type": "float",
            "default": 1,
            "min": 0,
            "max": 1,
            "randMin": 0.75,
            "uniform": "matteOpacity",
            "ui": {
                "label": "bg opacity",
                "control": "slider",
                "category": "visual"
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
            "name": "diffuse",
            "program": "diffuse",
            "inputs": {
                "trailTex": "global_points_trail"
            },
            "uniforms": {
                "intensity": "intensity"
            },
            "outputs": {
                "fragColor": "global_points_trail"
            }
        },
        {
            "name": "copy",
            "program": "copy",
            "inputs": {
                "sourceTex": "global_points_trail"
            },
            "outputs": {
                "fragColor": "global_points_trail"
            }
        },
        {
            "name": "deposit_0",
            "program": "deposit",
            "drawMode": "points",
            "count": "input",
            "blend": true,
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba"
            },
            "uniforms": {
                "density": "density",
                "viewMode": "viewMode",
                "rotation": "rotation",
                "translation": "translation",
                "zoom": "zoom"
            },
            "outputs": {
                "fragColor": "global_points_trail"
            },
            "defines": {
                "VIEW_MODE": 0
            },
            "conditions": {
                "runIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 0
                    }
                ]
            }
        },
        {
            "name": "deposit_1",
            "program": "deposit",
            "drawMode": "points",
            "count": "input",
            "blend": true,
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba"
            },
            "uniforms": {
                "density": "density",
                "viewMode": "viewMode",
                "rotation": "rotation",
                "translation": "translation",
                "zoom": "zoom"
            },
            "outputs": {
                "fragColor": "global_points_trail"
            },
            "defines": {
                "VIEW_MODE": 1
            },
            "conditions": {
                "runIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 1
                    }
                ]
            }
        },
        {
            "name": "deposit_2",
            "program": "deposit",
            "drawMode": "points",
            "count": "input",
            "blend": true,
            "inputs": {
                "xyzTex": "global_xyz",
                "rgbaTex": "global_rgba"
            },
            "uniforms": {
                "density": "density",
                "viewMode": "viewMode",
                "rotation": "rotation",
                "translation": "translation",
                "zoom": "zoom"
            },
            "outputs": {
                "fragColor": "global_points_trail"
            },
            "defines": {
                "VIEW_MODE": 2
            },
            "conditions": {
                "runIf": [
                    {
                        "uniform": "viewMode",
                        "equals": 2
                    }
                ]
            }
        },
        {
            "name": "blend",
            "program": "blend",
            "inputs": {
                "inputTex": "inputTex",
                "trailTex": "global_points_trail"
            },
            "uniforms": {
                "inputIntensity": "inputIntensity",
                "matteOpacity": "matteOpacity"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "global_points_trail": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        }
    },
    "capabilities": [
        {
            "id": "noisemaker/program-camera",
            "version": 1
        }
    ],
    "tiling": "none",
    "tilingReason": "reads shared particle state buffers and scatters point primitives across the full frame",
    "cooperatingGroups": [
        {
            "group": "particles",
            "role": "reader",
            "resources": {
                "global_xyz": "read",
                "global_rgba": "read"
            }
        }
    ]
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
