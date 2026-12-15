@group(0) @binding(0) var sceneTex: texture_2d<f32>;

fn fetchPixel(tex: texture_2d<f32>, p: vec2f, dims: vec2f) -> vec4f {
    return textureLoad(tex, vec2i(clamp(p, vec2f(0.0), dims - vec2f(1.0))), 0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    // Derive every footprint from its pixel center, including odd output sizes.
    var dims: vec2f = vec2f(textureDimensions(sceneTex, 0));
    var extent: vec2f = max(vec2f(1.0), floor(dims * 0.125));
    var pos: vec2f = floor(position.xy * dims / extent);
    var sum: vec3f = vec3f(0.0);
    // Only covered emitters scatter light. A uniform fade must keep its color.
    var coverage: f32 = 0.0;
    for (var j: i32 = -4; j < 4; j++) {
        for (var i: i32 = -4; i < 4; i++) {
            var offset: vec2f = vec2f(f32(i), f32(j));
            var hit: vec4f = fetchPixel(sceneTex, pos + offset, dims);
            var energy: f32 = max(hit.r, max(hit.g, hit.b));
            coverage += hit.a;
            sum += hit.rgb * hit.a * smoothstep(0.58, 2.15, energy);
        }
    }
    return vec4f(sum, coverage) * 0.015625;
}
