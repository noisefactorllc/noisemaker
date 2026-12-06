// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Flow3D",
    "namespace": "filter3d",
    "func": "flow3d",
    "description": "3D agent-based flow field",
    "tags": [
        "3d",
        "sim"
    ],
    "globals": {
        "volumeSize": {
            "type": "int",
            "default": 32,
            "uniform": "volumeSize",
            "choices": {
                "x16": 16,
                "x32": 32,
                "x64": 64,
                "x128": 128
            },
            "ui": {
                "label": "volume size",
                "control": "dropdown"
            }
        },
        "behavior": {
            "type": "int",
            "default": 1,
            "define": "BEHAVIOR",
            "choices": {
                "none": 0,
                "obedient": 1,
                "crosshatch": 2,
                "unruly": 3,
                "chaotic": 4,
                "randomMix": 5,
                "meandering": 10
            },
            "ui": {
                "label": "behavior",
                "control": "dropdown"
            }
        },
        "density": {
            "type": "int",
            "default": 20,
            "uniform": "density",
            "min": 1,
            "max": 100,
            "step": 1,
            "ui": {
                "label": "density",
                "control": "slider"
            }
        },
        "stride": {
            "type": "float",
            "default": 1,
            "uniform": "stride",
            "min": 0.1,
            "max": 10,
            "step": 0.1,
            "ui": {
                "label": "stride",
                "control": "slider"
            }
        },
        "strideDeviation": {
            "type": "float",
            "default": 0.05,
            "uniform": "strideDeviation",
            "min": 0,
            "max": 0.5,
            "step": 0.01,
            "ui": {
                "label": "deviation",
                "control": "slider"
            }
        },
        "kink": {
            "type": "float",
            "default": 1,
            "uniform": "kink",
            "min": 0,
            "max": 10,
            "step": 0.1,
            "ui": {
                "label": "kink",
                "control": "slider"
            }
        },
        "intensity": {
            "type": "int",
            "default": 90,
            "uniform": "intensity",
            "min": 0,
            "max": 100,
            "step": 1,
            "ui": {
                "label": "persistence",
                "control": "slider"
            }
        },
        "inputIntensity": {
            "type": "int",
            "default": 50,
            "uniform": "inputIntensity",
            "min": 0,
            "max": 100,
            "step": 1,
            "ui": {
                "label": "input mix",
                "control": "slider"
            }
        },
        "lifetime": {
            "type": "int",
            "default": 30,
            "uniform": "lifetime",
            "min": 0,
            "max": 60,
            "step": 1,
            "ui": {
                "label": "lifetime",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "agent",
            "program": "agent",
            "drawBuffers": 3,
            "inputs": {
                "stateTex1": "global_flow3d_state1",
                "stateTex2": "global_flow3d_state2",
                "stateTex3": "global_flow3d_state3",
                "mixerTex": "inputTex3d",
                "inputGeoTex": "inputGeo"
            },
            "uniforms": {
                "density": "density",
                "stride": "stride",
                "strideDeviation": "strideDeviation",
                "kink": "kink",
                "lifetime": "lifetime",
                "volumeSize": "volumeSize"
            },
            "outputs": {
                "outState1": "global_flow3d_state1",
                "outState2": "global_flow3d_state2",
                "outState3": "global_flow3d_state3"
            }
        },
        {
            "name": "diffuse",
            "program": "diffuse",
            "viewport": {
                "width": {
                    "param": "volumeSize",
                    "default": 32
                },
                "height": {
                    "param": "volumeSize",
                    "power": 2,
                    "default": 1024
                }
            },
            "inputs": {
                "sourceTex": "global_flow3d_trail"
            },
            "uniforms": {
                "intensity": "intensity"
            },
            "outputs": {
                "fragColor": "global_flow3d_trail"
            }
        },
        {
            "name": "copy",
            "program": "copy",
            "viewport": {
                "width": {
                    "param": "volumeSize",
                    "default": 32
                },
                "height": {
                    "param": "volumeSize",
                    "power": 2,
                    "default": 1024
                }
            },
            "inputs": {
                "sourceTex": "global_flow3d_trail"
            },
            "outputs": {
                "fragColor": "global_flow3d_trail"
            }
        },
        {
            "name": "deposit",
            "program": "deposit",
            "drawMode": "points",
            "count": 262144,
            "blend": true,
            "viewport": {
                "width": {
                    "param": "volumeSize",
                    "default": 32
                },
                "height": {
                    "param": "volumeSize",
                    "power": 2,
                    "default": 1024
                }
            },
            "inputs": {
                "stateTex1": "global_flow3d_state1",
                "stateTex2": "global_flow3d_state2"
            },
            "uniforms": {
                "density": "density",
                "volumeSize": "volumeSize"
            },
            "outputs": {
                "fragColor": "global_flow3d_trail"
            }
        },
        {
            "name": "blend",
            "program": "blend",
            "viewport": {
                "width": {
                    "param": "volumeSize",
                    "default": 32
                },
                "height": {
                    "param": "volumeSize",
                    "power": 2,
                    "default": 1024
                }
            },
            "inputs": {
                "mixerTex": "inputTex3d",
                "trailTex": "global_flow3d_trail"
            },
            "uniforms": {
                "inputIntensity": "inputIntensity"
            },
            "outputs": {
                "fragColor": "global_flow3d_blended"
            }
        }
    ],
    "textures": {
        "volumeCache": {
            "width": {
                "param": "volumeSize",
                "default": 32
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 1024
            },
            "format": "rgba16f"
        },
        "geoBuffer": {
            "width": {
                "param": "volumeSize",
                "default": 32
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 1024
            },
            "format": "rgba16f"
        },
        "global_flow3d_state1": {
            "width": 512,
            "height": 512,
            "format": "rgba16f"
        },
        "global_flow3d_state2": {
            "width": 512,
            "height": 512,
            "format": "rgba16f"
        },
        "global_flow3d_state3": {
            "width": 512,
            "height": 512,
            "format": "rgba16f"
        },
        "global_flow3d_trail": {
            "width": {
                "param": "volumeSize",
                "default": 32
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 1024
            },
            "format": "rgba16f"
        },
        "global_flow3d_blended": {
            "width": {
                "param": "volumeSize",
                "default": 32
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 1024
            },
            "format": "rgba16f"
        }
    },
    "outputTex3d": "global_flow3d_blended",
    "outputGeo": "geoBuffer",
    "tiling": "none",
    "tilingReason": "reads and writes persistent 3D agent state (global_flow3d_*) and scatters points"
})
