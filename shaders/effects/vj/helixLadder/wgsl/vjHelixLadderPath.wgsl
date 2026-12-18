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

fn pathPoint(a: f32, t: f32, side: f32) -> vec3f {
    var twist: f32 = a * (2.21 + 0.64 * mid + 0.39 * sin(3.0 * t)) + 4.0 * t + side * 0.5 * TAU;
    var rise: f32 = a / TAU - 0.5;
    var bend: f32 = 0.29 * sin(1.24 * a - 3.0 * t);
    var broad: f32 = 0.31 + 0.137 * bass + 0.065 * cos(a - 4.0 * t);
    var q: vec3f = vec3f(bend + broad * cos(twist), 1.398 * rise, 0.409 * sin(twist));
    q = vec3f(rot(q.xy, 0.58 * cos(2.0 * t) + 0.29), q.z);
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
    var intervals: f32 = 47.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    if (coord.x >= 48.0) {
        angle = TAU * (coord.x - 48.0) / 18.0;
    }
    return vec4f(pathPoint(angle, t, side), 1.0);
}
