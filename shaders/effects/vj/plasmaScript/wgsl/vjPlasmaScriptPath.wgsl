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

fn pathPoint(a: f32, t: f32) -> vec3f {
    var bow: f32 = 5.0 * a + 3.0 * t + 0.48 * sin(2.0 * a - t);
    var x: f32 = 1.19 * cos(a) + (0.28 + 0.114 * mid) * cos(bow);
    var y: f32 = 0.34 * sin(a + 0.51 * sin(2.0 * t)) + (0.29 + 0.114 * bass) * sin(bow);
    var z: f32 = 0.58 * cos(3.0 * a - 2.0 * t) + 0.26 * sin(bow);
    if (rigChanged()) {
        var projected: vec3f = rigProject(vec3f(x, y, z), 1.0 / 0.114);
        return vec3f(projected.xy * (1.0 + 0.114 * projected.z) / rigFov(), projected.z);
    }
    return vec3f(vec2f(x, y) * (1.0 + 0.114 * z), z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var intervals: f32 = 80.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    return vec4f(pathPoint(angle, t), 1.0);
}
