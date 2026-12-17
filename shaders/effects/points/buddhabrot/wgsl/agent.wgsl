// Buddhabrot Agent Shader

struct Uniforms {
    particleDepth: f32,
    diffuseActive: f32,
    zoom: f32,
    centerX: f32,
    centerY: f32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(3) var velTex: texture_2d<f32>;
@group(0) @binding(5) var rgbaTex: texture_2d<f32>;
@group(0) @binding(6) var diffuseTex: texture_2d<f32>;
@group(0) @binding(8) var orbitTex: texture_2d<f32>;
@group(0) @binding(7) var baseColorTex: texture_2d<f32>;

fn selectedDiffuse(uv: vec2f) -> vec4f {
    let size = textureDimensions(diffuseTex, 0);
    let pixel = clamp(vec2i(clamp(uv, vec2f(0.0), vec2f(0.999999)) * vec2f(size)), vec2i(0), vec2i(size) - vec2i(1));
    return textureLoad(diffuseTex, pixel, 0);
}

// The agent's color without a diffuse map. baseColorTex keeps it (alpha > 0)
// while a diffuse map is active and is cleared otherwise.
fn baseColor(coord: vec2i, col: vec4f) -> vec4f {
    let kept = textureLoad(baseColorTex, coord, 0);
    return select(kept, col, kept.a == 0.0);
}

fn keptBaseColor(base: vec4f) -> vec4f {
    return select(vec4f(0.0), vec4f(base.rgb, max(base.a, 1.0 / 255.0)), u.diffuseActive > 0.5);
}


struct Outputs {
    @location(0) outXYZ: vec4<f32>,
    @location(1) outVel: vec4<f32>,
    @location(2) outRGBA: vec4<f32>,
    @location(3) baseColor: vec4<f32>,
};

fn complexToScreen(z: vec2<f32>) -> vec2<f32> {
    return vec2<f32>(
        (z.y - u.centerY) * u.zoom * u.zoom * 0.2 + 0.5,
        (u.centerX - z.x) * u.zoom * u.zoom * 0.2 + 0.5,
    );
}

@fragment
fn main(@builtin(position) fragCoord: vec4<f32>) -> Outputs {
    let coord = vec2<i32>(fragCoord.xy);

    let pos = textureLoad(xyzTex, coord, 0);
    let vel = textureLoad(velTex, coord, 0);
    let col = textureLoad(rgbaTex, coord, 0);

    let orbit = textureLoad(orbitTex, coord, 0);
    let rest = vec4f(0.0, 0.0, 0.0, vel.w);
    if (orbit.w <= 0.0) {
        return Outputs(vec4f(pos.xyz, 0.0), rest, vec4f(0.0), vec4f(0.0));
    }

    // Discrete orbit samples have no continuous momentum. Spread their
    // progress across depth without feeding the complex state to forces.
    let limit = floor(orbit.z / 4096.0);
    let progress = orbit.z - limit * 4096.0;
    let screen = complexToScreen(orbit.xy);
    let depth = u.particleDepth * (progress / limit - 0.5);
    let birth = select(vec4f(0.03, 0.03, 0.03, 1.0), col, u.particleDepth > 0.0);
    let base = select(baseColor(coord, col), birth, progress == 1.0);
    let tint = selectedDiffuse(screen);
    return Outputs(vec4f(screen, depth, pos.w), rest,
        select(base, vec4f(tint.rgb * select(0.03, 1.0, u.particleDepth > 0.0), select(1.0, tint.a, u.particleDepth > 0.0)), u.diffuseActive > 0.5), keptBaseColor(base));
}
