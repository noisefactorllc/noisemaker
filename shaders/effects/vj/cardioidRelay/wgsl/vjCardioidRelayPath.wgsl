@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;
@group(0) @binding(4) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(5) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
fn rigChanged() -> bool {
    return any(viewMatrix[3].xyz != vec3f(0.0, 0.0, -5.0)) ||
        any(viewMatrix[0].xyz != vec3f(1.0, 0.0, 0.0)) ||
        any(viewMatrix[1].xyz != vec3f(0.0, 1.0, 0.0)) ||
        any(viewMatrix[2].xyz != vec3f(0.0, 0.0, 1.0)) ||
        viewTanHalfFov != 0.5773502691896258;
}

fn rigFov() -> f32 {
    return viewTanHalfFov / 0.5773502691896258;
}

fn rigProject(point: vec3f, focusDistance: f32) -> vec3f {
    let projected = (viewMatrix * vec4f(point * (5.0 / focusDistance), 1.0)).xyz;
    return projected * (focusDistance / 5.0) + vec3f(0.0, 0.0, focusDistance);
}


const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pathPoint(a: f32, t: f32, side: f32) -> vec3f {
    var x: f32 = sin(a);
    var heart: f32 = 0.538 * cos(a) - 0.193 * cos(2.0 * a) - 0.082 * cos(3.0 * a) - 0.042 * cos(4.0 * a);
    var pair: f32 = 2.0 * side - 1.0;
    var thump: f32 = ridge(cos(6.0 * t + 0.75 * pair));
    var lobe: vec2f = vec2f(0.603 * x * x * x, heart + 0.102) * (0.832 + 0.106 * bass + 0.162 * thump);
    lobe = rot(lobe, pair * (0.11 + 0.37 * cos(3.0 * t))) + vec2f(pair * (0.42 + 0.31 * sin(3.0 * t)), 0.082 * pair * sin(4.0 * t));
    var q: vec3f = vec3f(lobe, pair * (0.23 * cos(3.0 * t + a) + 0.12));
    q = vec3f(q.x, rot(q.yz, 0.49 * sin(2.0 * t) + mid * 0.57));
    if (rigChanged()) {
        var projected: vec3f = rigProject(q, 3.3);
        var magnification: f32 = 3.3 / max(0.05, 3.3 - projected.z);
        return vec3f(projected.xy * magnification / rigFov(), projected.z);
    }
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var side: f32 = coord.y;
    var intervals: f32 = 48.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    return vec4f(pathPoint(angle, t, side), 1.0);
}
