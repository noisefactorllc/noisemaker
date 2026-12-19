const nmExtendedColor: bool = false;

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> ribbonWidth: f32;
@group(0) @binding(7) var<uniform> dispersion: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

// Evaluate a pair of phase gradients as a stack of stretched sheets.
// Each layer bends the next one before its highlights are integrated.
fn scene(p: vec2f, t: f32) -> vec4f {
    var pulse: vec2f = vec2f(sin(t-2.2*p.x), 0.58*cos(2.0*t+1.2*p.y)) * motion;
    var origin: vec2f = vec2f(0.061 * pulse.y, -0.038 * pulse.x);
    var q: vec2f = vec2f(0.88 * p.x + 0.475 * p.y, 0.88 * p.y - 0.475 * p.x) + origin;
    var night: vec3f = vec3f(0.0059, 0.0016, 0.021);
    var color: vec3f = night;
    var sum: f32 = 0.0;
    var depth: f32 = 0.0;
    var bridge: vec2f = q;
    var width: f32 = 0.027 + 0.037 * (ribbonWidth - 0.5) + 0.053 * (1.0 - detail);
    for (var i: i32 = 0; i < 21; i++) {
        var z: f32 = f32(i) * 0.05;
        var sheet: vec2f = q * (1.1 + 0.63 * z);
        var twist: f32 = 3.7 * z + motion * (0.74 * sin(t - 4.2 * z - 2.1 * sheet.x) + 0.19 * sin(2.0 * t + 6.3 * z));
        sheet.y += 0.22 * sin(2.41 * sheet.x + twist) + 0.118 * pulse.y;
        sheet.x -= 0.091 * cos(5.04 * sheet.y + 4.0 * z - pulse.y * 1.77);
        sheet += 0.16 * vec2f(bridge.y, -bridge.x);
        bridge = mix(bridge, sheet, 0.24);
        var a: f32 = 2.45 * sheet.x + 0.51 * sin(sheet.y * 3.83 - 1.74 * pulse.x);
        var b: f32 = 5.35 * sheet.y - 0.384 * cos(sheet.x * 3.31 + 2.17 * z - pulse.y * 1.73);
        var h: f32 = 0.52 * sin(a - pulse.y * 1.79) + 0.71 * cos(b + 1.91 * pulse.x) - z * 1.25 + 0.65;
        var soft: f32 = exp(-h * h * 4.7);
        var lace: f32 = width * width / (h * h + width * width);
        var transmission: f32 = 1.0 / (1.0 + 1.026 * sum);
        var weight: f32 = transmission * (soft * 0.064 + lace * (0.119 + detail * 0.075));
        var prism: f32 = (2.37 + 4.69 * (dispersion - 0.5)) * z + 0.41 * sin(b) + 1.03 * sin(a + pulse.y) + 0.81 * pulse.x;
        var dyes: vec3f = vec3f(0.511) + 0.479 * cos(vec3f(0.084, 4.43, 2.87) + vec3f(prism));
        dyes *= dyes;
        color += (dyes * (1.086 + lighting * 0.93) + vec3f(0.96, 0.709, 0.511) * lighting * lace * 0.573) * weight;
        sum += weight;
        depth += z * weight;
    }
    var wash: vec3f = vec3f(0.004, 0.017, 0.045) * exp(-1.81 * dot(p, p));
    if (nmExtendedColor) { return vec4f(sqrt(vec3f(1.0) - exp(-1.27 * (color + wash))) + nmHighlight(1.27 * (color + wash)), (depth + 0.065) / (sum + 0.089)); }
    color = sqrt(vec3f(1.0) - exp(-1.27 * (color + wash)));
    return vec4f(color, (depth + 0.065) / (sum + 0.089));
}

fn renderAt(coord: vec2f) -> vec4f {
    let uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    let theta = rotation * PI / 180.0;
    let p = cos(theta) * uv + sin(theta) * vec2f(-uv.y, uv.x);
    let t = TAU * fract(select(time + phase, phase, motion == 0.0));
    return scene(p, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
