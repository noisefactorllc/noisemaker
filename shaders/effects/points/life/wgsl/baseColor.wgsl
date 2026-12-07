// Particle Life base-color pass: preserve each live particle's birth color across frames
// so diffuseTex or useTypeColor overrides can restore it without exceeding 4 MRT draw buffers.

@group(0) @binding(0) var xyzTex: texture_2d<f32>;
@group(0) @binding(1) var rgbaTex: texture_2d<f32>;
@group(0) @binding(2) var baseColorTex: texture_2d<f32>;

// The agent's color without an override. baseColorTex keeps it (alpha > 0)
// across frames while alive. pointsEmit marks a freshly spawned agent with
// xyz.w > 1.5 so respawns take the new birth color without comparing rgba
// against inputTex.
fn baseColor(coord: vec2i, rgba: vec4f, alive: f32) -> vec4f {
    if (alive > 1.5) { return rgba; }
    let kept = textureLoad(baseColorTex, coord, 0);
    return select(kept, rgba, kept.a == 0.0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let coord = vec2i(position.xy);
    let xyz = textureLoad(xyzTex, coord, 0);
    if (xyz.w < 0.5) {
        return vec4f(0.0);
    }
    let rgba = textureLoad(rgbaTex, coord, 0);
    let base = baseColor(coord, rgba, xyz.w);
    return vec4f(base.rgb, max(base.a, 1.0 / 255.0));
}
