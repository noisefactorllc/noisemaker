@group(0) @binding(0) var pressureTex: texture_2d<f32>;

// Warm-started, damped Jacobi. Replicating the boundary pressure gives
// zero normal gradient, matching the closed walls in the velocity pass.
fn renderAt(coord: vec2f) -> vec4f {
    var p: vec2i = vec2i(coord);
    var hi: vec2i = vec2i(textureDimensions(pressureTex, 0)) - vec2i(1);
    var dx: vec2i = vec2i(1, 0);
    var dy: vec2i = vec2i(0, 1);
    var here: vec2f = textureLoad(pressureTex, p, 0).xy;
    var left: f32 = textureLoad(pressureTex, max(p - dx, vec2i(0)), 0).x;
    var right: f32 = textureLoad(pressureTex, min(p + dx, hi), 0).x;
    var below: f32 = textureLoad(pressureTex, max(p - dy, vec2i(0)), 0).x;
    var above: f32 = textureLoad(pressureTex, min(p + dy, hi), 0).x;
    var nextValue: f32 = ((left + right) + (below + above) - here.y) * 0.25;
    return vec4f(mix(here.x, nextValue, 0.84), here.y, 0.0, 1.0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
