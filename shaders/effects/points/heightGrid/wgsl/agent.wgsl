struct Uniforms {
    particleDepth: f32,
    gridScale: f32,
    heightScale: f32,
    heightOffset: f32,
    aspectInv: f32,
}
struct Outputs {
    @location(0) outXYZ: vec4f,
    @location(1) outVel: vec4f,
    @location(2) outRGBA: vec4f,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var velTex: texture_2d<f32>;
@group(0) @binding(3) var heightTex: texture_2d<f32>;
@group(0) @binding(4) var heightSampler: sampler;
@group(0) @binding(5) var diffuseTex: texture_2d<f32>;
@group(0) @binding(6) var diffuseSampler: sampler;

// MRT state update, with the same slot identity as pointsEmit on each backend.
@fragment
fn main(@builtin(position) fragCoord: vec4f) -> Outputs {
    let coord = vec2i(fragCoord.xy);
    let stateSize = textureDimensions(xyzTex, 0);
    let uv = (vec2f(coord) + 0.5) / vec2f(stateSize);
    // Match the surface texel coordinates to the particle slot coordinates.
    let imageUV = uv;
    let heightColor = textureSampleLevel(heightTex, heightSampler, imageUV, 0.0).rgb;
    let elevation = dot(heightColor, vec3f(0.2126, 0.7152, 0.0722));
    // The grid is gridScale wide, and as deep as the frame's shape makes it.
    // Every surface has the frame's shape, so what is drawn on the grid keeps
    // its proportions. aspectInv is the frame's height over its width. It is
    // computed outside the shader, so both backends multiply by one value,
    // and on a square frame it is exactly 1.
    let gridDepth = u.gridScale * u.aspectInv;
    // The rgba8 state texture's float-to-unorm8 rounding of the 127.5 halfway
    // value differs per driver (measured 128 on SwiftShader, 127 on ANGLE
    // D3D11). Quantize to the state grid here with the deterministic
    // round-half-up idiom, so every driver stores the same byte and the
    // sampled 8-bit value round-trips exactly.
    let diffuse = floor(textureSampleLevel(diffuseTex, diffuseSampler, imageUV, 0.0) * 255.0 + 0.5) / 255.0;
    // The image's top row lies at -Z, so a view from above along -Y with
    // screen right on +X shows the image as authored, not mirrored.
    let point = vec3f((uv.x - 0.5) * u.gridScale, elevation * u.heightScale + u.heightOffset, (0.5 - uv.y) * gridDepth);
    let frame = select(point, point * vec3f(1.0, 1.0, u.particleDepth) / 80.0 + vec3f(0.5, 0.5, 0.0), u.particleDepth > 0.0);
    return Outputs(
        vec4f(frame, 1.0),
        vec4f(0.0, 0.0, 0.0, textureLoad(velTex, coord, 0).w),
        diffuse
    );
}
