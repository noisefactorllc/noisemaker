# Noisemaker

> You're looking at Noisemaker's `2.x` branch (unstable). For the stable 1.x release, see `main`.

[Noisemaker](https://noisemaker.graphics) is a composable shader art engine for web, desktop, and mobile. It renders real-time generative art and visual effects on WebGL2, WebGPU, and [more](https://demos.noisemaker.graphics). It includes 100+ composable effects and a compact declarative DSL to connect them. It requires no build step or dependencies.

- [Noisedeck](https://noisedeck.app) is a shader art studio built on Noisemaker.
- [Layers](https://layers.noisefactor.io) is a non-destructive layer-based media editor built on Noisemaker.

## Getting Started

The [documentation index](https://docs.noisemaker.graphics/) covers all usage, including a quick start for the shader engine.

To learn more about the individual effects you'll find in Noisemaker, visit the [Book of Polymorphic DSL](https://polymorphic.noisedeck.app/book/).

## Features

- 100+ shader effects. Generators, filters, mixers, particles, and simulations; composable into free-form chains
- Polymorphic DSL: compact, declarative programs that compile to a GPU render graph
- 3D scene graph: cameras, lights, meshes, volumes and PBR materials described in the same DSL, rendered by a deferred renderer into an ordinary surface so the 2D effects apply as post-processing
- Dual rendering backends: WebGL2 and WebGPU
- Runs straight from a CDN bundle and embeds in any page, no frontend framework required
- External media, audio, and MIDI inputs
- [Portable effect packages](https://docs.noisemaker.graphics/shaders/portable-packages/) (format version 2, [specification](https://docs.noisemaker.graphics/shaders/effects/#portable-format)) carrying definitions, assets, help docs, and shaders for both backends
- Python and JavaScript pipelines for offline CPU workflows (CLI, Docker, Colab notebook)
- Multiple ports for running on other target platforms

## Contributing

Contributions follow the Noise Factor [contributing policy](https://github.com/noisefactorllc/.github/blob/main/CONTRIBUTING.md) and [Code of Conduct](https://github.com/noisefactorllc/.github/blob/main/CODE_OF_CONDUCT.md).

## Target Platforms

Additional platform-specific guides:

- [Shaders](https://docs.noisemaker.graphics/shaders/) for the WebGL2 and WebGPU engine
- [Shaders Ports](https://demos.noisemaker.graphics/#ports) for additional target platforms

Older code, but it still checks out:

- [Classic Composer (Python, JS)](https://docs.noisemaker.graphics/composer-api/) CPU-based presets ("old" Noisemaker)
- Container workflows for Composer appear in the [Docker README](README-DOCKER.md)

## Bring your coding agent

Coding agents can read the documentation in machine-readable form: [llms.txt](https://noisemaker.graphics/llms.txt) and [llms-full.txt](https://noisemaker.graphics/llms-full.txt). Every effect includes a structured definition and a manifest entry. These resources cover DSL composition and custom GLSL and WGSL effects in the [Portable Effects Format](https://docs.noisemaker.graphics/shaders/effects/#portable-format) (originating in the [portable](https://github.com/noisefactorllc/portable) repository), with worked examples under `shaders/portable/examples/` and CLI validation/packaging via `scripts/validate-portable.mjs` and `scripts/package-portable.mjs`.

[shade-mcp](https://github.com/noisefactorllc/shade-mcp) drives a real browser to compile effects, render frames, check each uniform's effect, and compare WebGL2 with WebGPU. See [Building with coding agents](https://docs.noisemaker.graphics/coding-agents/) for the full workflow.

## Credits

Noisemaker's shader effects build on work shared by the creative coding community. See [CREDITS.md](CREDITS.md) for attributions.

## License

Noisemaker is released under the [MIT License](LICENSE). Use of name in derivative products is subject to the [Trademark Policy](TRADEMARK.md).

Copyright © 2017–2026 Noise Factor LLC
