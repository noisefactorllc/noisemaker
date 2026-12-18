@group(0) @binding(0) var<uniform> motion: f32;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var dyeTex: texture_2d<f32>;

// Surface textures use nearest sampling. Interpolate explicitly so even
// a displacement smaller than half a cell transports the fluid.
fn flowAt(p: vec2f, size: vec2f) -> vec2f {
    var q: vec2f = clamp(p - vec2f(0.5), vec2f(0.0), size - vec2f(1.0));
    var a: vec2i = vec2i(floor(q));
    var b: vec2i = min(a + vec2i(1), vec2i(size) - vec2i(1));
    var f: vec2f = fract(q);
    var first: vec2f = mix(textureLoad(velocityTex, a, 0).xy, textureLoad(velocityTex, vec2i(b.x, a.y), 0).xy, f.x);
    var last: vec2f = mix(textureLoad(velocityTex, vec2i(a.x, b.y), 0).xy, textureLoad(velocityTex, b, 0).xy, f.x);
    return mix(first, last, f.y);
}

// Reconstruct the collocated transport velocity from the staggered faces.
// The implicit west and south faces have zero normal velocity.
fn displacement(uv: vec2f) -> vec2f {
    var size: vec2f = vec2f(vec2i(textureDimensions(velocityTex, 0)));
    var p: vec2f = uv * size;
    var x: f32 = flowAt(p - vec2f(0.5, 0.0), size).x;
    var y: f32 = flowAt(p - vec2f(0.0, 0.5), size).y;
    return vec2f(x, y) * min(p, vec2f(1.0)) * motion / size;
}

fn previousInk(p: vec2f, size: vec2f) -> vec4f {
    var q: vec2f = clamp(p - vec2f(0.5), vec2f(0.0), size - vec2f(1.0));
    var a: vec2i = vec2i(floor(q));
    var b: vec2i = min(a + vec2i(1), vec2i(size) - vec2i(1));
    var f: vec2f = fract(q);
    var first: vec4f = mix(textureLoad(dyeTex, a, 0), textureLoad(dyeTex, vec2i(b.x, a.y), 0), f.x);
    var last: vec4f = mix(textureLoad(dyeTex, vec2i(a.x, b.y), 0), textureLoad(dyeTex, b, 0), f.x);
    return mix(first, last, f.y);
}

fn renderAt(coord: vec2f) -> vec4f {
    var size: vec2f = vec2f(vec2i(textureDimensions(dyeTex, 0)));
    var uv: vec2f = coord / size;
    return previousInk(coord - displacement(uv) * size, size);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
