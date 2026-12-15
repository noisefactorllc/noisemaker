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

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn box(v: vec2f, extent: vec2f) -> f32 {
    var q: vec2f = abs(v) - extent;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
}

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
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

// Return the conservative step and the surface coordinate used by the moving inlay.
fn field(point: vec3f, t: f32) -> vec2f {
    var q: vec3f = vec3f(rot(point.xy, mid * 0.5 - 0.22 * cos(t)), point.z);
    q = vec3f(q.x, rot(q.yz, 0.51 * cos(t) + 0.28));
    var v: vec2f = fold(q.yz, 6.0);
    var lift: f32 = 0.54 + 0.12 * bass + 0.09 * cos(q.x * 4.0 + t);
    var beam: f32 = box(v - vec2f(lift, 0.0), vec2f(0.11, 0.135));
    var d: f32 = max(max(beam, abs(q.x) - 1.09), 0.049 - abs(cell(q.x * 2.0)) * 0.5) - 0.032;
    d = min(d * 0.86, max(length(q.yz) - 0.157, abs(q.x) - 1.16));
    var stripe: f32 = q.x + length(q.yz);
    return vec2f(d, stripe);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var ray: vec3f = normalize(vec3f(p, -2.27));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    var travel: f32 = 1.94;
    var cone: f32 = 1.0 / (2.27 * zoom * resolution.y);
    var closest: f32 = 1.0;
    var pos: vec3f = origin;
    var hit: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 66; i++) {
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > 5.5) { break; }
        travel += hit.x * 0.74;
    }
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    col = pigment(0.07) * (0.046 + 0.29 * glow) * bell(closest * 13.0);
    col += pigment(0.22) * (0.037 + 0.045 * glow) * bell(2.2 * (length(p) - 0.74));
    var haze: vec3f = col;
    if (coverage > 0.0 && hit.x < 2.0 * pixel) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var n: vec3f = grad / max(length(grad), 0.000001);
        var v: vec3f = reflect(ray, n);
        var rim: f32 = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        var s: f32 = v.z - v.x;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.48 + 0.21 * cos(t), 0.71, 0.67));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(5.5 * (s - 0.44)) + 0.49 * bell(7.0 * (v.y + 0.36));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(hit.y * 2.0 - t / TAU);
        var line: f32 = bell(cut / (0.038 + 0.048 * treble + pixel * 3.0));
        var shade: f32 = smoothstep(-1.18, 0.66, pos.z);
        col = pigment(0.063 * hit.y + 0.061 * s) * (0.27 + 0.83 * diffuse + 1.85 * sheen);
        col += pigment(0.27 + 0.085 * s) * (1.7 * rim * rim + (1.06 + treble) * line);
        col += vec3f(1.16 * specular * specular + 0.33 * sheen * sheen + 0.31 * line * line);
        col += pigment(0.2) * (0.32 + 0.73 * treble) * ridge(cos(11.0 * hit.y - 3.0 * t));
        col *= (0.2 + 0.88 * shade) * (0.32 + 0.9 * contact) * (0.8 + 0.56 * glow);
        col = mix(haze, col, coverage);
    }

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
