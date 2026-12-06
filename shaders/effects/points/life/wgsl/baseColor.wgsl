// Particle Life base-color pass: preserve each live particle's birth color across frames
// so diffuseTex or useTypeColor overrides can restore it without exceeding 4 MRT draw buffers.

@group(0) @binding(0) var xyzTex: texture_2d<f32>;
@group(0) @binding(1) var rgbaTex: texture_2d<f32>;
@group(0) @binding(2) var baseColorTex: texture_2d<f32>;
@group(0) @binding(3) var inputTex: texture_2d<f32>;

// Color render/pointsEmit gives an agent spawned at pos.
fn spawnColor(pos: vec2f) -> vec4f {
    let dims = vec2i(textureDimensions(inputTex, 0));
    let coord = clamp(vec2i(pos * vec2f(dims)), vec2i(0), dims - vec2i(1));
    let sampled = textureLoad(inputTex, coord, 0);
    return select(vec4f(1.0), sampled, sampled.a > 0.0);
}

// The agent's color without an override. baseColorTex keeps it (alpha > 0)
// across frames while alive and updates when an agent respawns at pos.
fn baseColor(coord: vec2i, rgba: vec4f, pos: vec2f) -> vec4f {
    let kept = textureLoad(baseColorTex, coord, 0);
    if (kept.a == 0.0) { return rgba; }
    let spawnDelta = abs(round(rgba * 255.0) - round(clamp(spawnColor(pos), vec4f(0.0), vec4f(1.0)) * 255.0));
    return select(kept, rgba, all(spawnDelta <= vec4f(1.0)));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let coord = vec2i(position.xy);
    let xyz = textureLoad(xyzTex, coord, 0);
    if (xyz.w < 0.5) {
        return vec4f(0.0);
    }
    let rgba = textureLoad(rgbaTex, coord, 0);
    let base = baseColor(coord, rgba, xyz.xy);
    return vec4f(base.rgb, max(base.a, 1.0 / 255.0));
}
