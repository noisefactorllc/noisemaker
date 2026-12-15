@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> backdrop: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn box(v: vec2f, extent: vec2f) -> f32 {
    var q: vec2f = abs(v) - extent;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Surface distance, inlay coordinate and material mask.
fn field(atPoint: vec3f, t: f32) -> vec3f {
    var q: vec3f = atPoint;
    q = vec3f(rot(q.xy, 0.43 * q.z + 0.61 * mid + sin(t) * 0.29), q.z);
    var z: f32 = q.z + t / TAU;
    var v: vec2f = abs(q.xy);
    var hole: f32 = -box(v, vec2f(0.77, 0.54)) + 0.076;
    var plate: f32 = max(hole, abs(cell(z)) - 0.079 - 0.071 * bass);
    var d: f32 = min(plate, 1.89 - max(v.x, v.y)) - 0.038;
    var mark: f32 = v.x * 0.89 - v.y * 0.9 + 0.29 * cos(TAU * z);
    return vec3f(d, mark, bell(15.0 * (hole - 0.02)));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var rd: vec3f = normalize(vec3f(p, 1.38));
    var travel: f32 = 0.055;
    var haze: f32 = 0.0;
    var pixel: f32 = 0.0;
    var pos: vec3f = vec3f(0.0);
    var hit: vec3f = vec3f(1.0);
    for (var i: i32 = 0; i < 67; i++) {
        pos = rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.49 * pixel || travel > 11.0) { break; }
        var stride: f32 = max(0.34 * pixel, hit.x * 0.46);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.378 * travel);
    col = pigment(0.08 * cos(0.7 * travel + t)) * (haze * (0.11 + 0.39 * glow) + 0.017);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var normal: vec3f = grad / max(0.000001, length(grad));
        var contact: f32 = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        var diffuse: f32 = max(0.0, dot(normal, key));
        var facing: f32 = clamp(dot(normal, -rd), 0.0, 1.0);
        var rim: f32 = (1.0 - facing) * (1.0 - facing);
        var reflection: vec3f = reflect(rd, normal);
        var specular: f32 = ridge(dot(reflection, key));
        var sheen: f32 = bell(6.7 * (reflection.y - 0.51));
        var mark: f32 = hit.y;
        var material: f32 = hit.z;
        var tint: f32 = 0.73 * (0.07 * travel + mark * 0.09);
        var span: f32 = 0.037 + 0.049 * treble;
        var tracer: f32 = span + pixel * 1.9 / max(0.22, facing);
        var line: f32 = bell(cell(mark + t / TAU) / tracer) * span / tracer;
        var surface: vec3f = pigment(tint) * (0.19 + 0.82 * diffuse + 0.83 * sheen + 1.71 * line);
        surface += pigment(tint + 0.21) * (0.136 + 0.92 * rim + 0.48 * specular);
        surface += vec3f(0.87 * specular + 0.349 * line * line);
        surface *= 0.29 + 0.39 * facing;
        surface += pigment(0.29) * (0.36 + 0.71 * treble) * material * material
            + vec3f(0.41) * ridge(material) * (0.29 + 0.71 * diffuse);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }
    col += pigment(0.193) * 0.168 * bell(length(p) * 7.9);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
