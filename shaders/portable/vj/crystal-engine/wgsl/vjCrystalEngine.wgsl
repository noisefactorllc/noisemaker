@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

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
    var q: vec3f = vec3f(rot(point.xy, mid * 0.34 - 0.6 * cos(t)), point.z);
    q = vec3f(q.x, rot(q.yz, t + 0.44 * sin(3.0 * q.x - 2.0 * t)));
    var v: vec2f = fold(q.yz, 6.0);
    var lift: f32 = 0.56 + 0.17 * bass + 0.19 * cos(q.x * 4.0 - 3.0 * t);
    var beam: f32 = box(v - vec2f(lift, 0.0), vec2f(0.11, 0.135));
    var d: f32 = max(max(beam, abs(q.x) - 1.09), 0.049 - abs(cell(q.x * 2.0)) * 0.5) - 0.032;
    d = min(d * 0.58, max(length(q.yz) - 0.157, abs(q.x) - 1.16));
    var stripe: f32 = q.x + length(q.yz);
    return vec2f(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn densityAt(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var uv: vec2f = fract(p);
    var u: vec2f = uv * uv * (vec2f(3.0) - 2.0 * uv);
    var b: f32 = mix(seedAt(a), seedAt(a + vec2f(1.0, 0.0)), u.x);
    var c: f32 = mix(seedAt(a + vec2f(0.0, 1.0)), seedAt(a + vec2f(1.0)), u.x);
    return mix(b, c, u.y);
}

fn vaporAt(p: vec2f) -> f32 {
    var q: vec2f = p;
    var density: f32 = 0.0;
    var scale: f32 = 0.53;
    for (var j: i32 = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2f(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2f(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
fn pinlights(uv: vec2f, scale: f32, t: f32, tint: f32, defocus: f32) -> vec3f {
    var q: vec2f = uv * scale;
    var id: vec2f = floor(q);
    var depth: f32 = seedAt(id);
    var orbit: f32 = TAU * seedAt(id + vec2f(11.0, 27.0));
    var center: vec2f = vec2f(0.17) + 0.66 * vec2f(seedAt(id + vec2f(97.0, 0.0)), seedAt(id - vec2f(23.0, 79.0)));
    var wind: vec2f = vec2f(cos(orbit + t), sin(orbit + 2.0 * t));
    var delta: vec2f = fract(q) - center - 0.076 * wind;
    var d: f32 = length(delta);
    var dotSize: f32 = 0.013 + 0.012 * depth;
    var aperture: f32 = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    var normalized: f32 = d / aperture;
    var transmission: f32 = dotSize / aperture;
    var glint: f32 = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    var brightness: f32 = 8.0 * depth * depth * depth * glint * transmission * transmission;
    var light: f32 = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    var rays: f32 = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3f(0.32)) * light * brightness;
}

// Project a series of ridges through moving haze. Near spires cross the distant light.
fn basin(uv: vec2f, t: f32, tint: f32, horizon: f32, spires: f32) -> vec3f {
    var path: f32 = 0.67 * sin(t + 5.85) + 0.14 * cos(2.0 * t);
    var sky: vec2f = vec2f(uv.x + 0.14 * path, uv.y - horizon);
    var lamp: vec2f = sky - vec2f(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    var ray: f32 = length(lamp);
    var wisps: f32 = vaporAt(sky * vec2f(1.81, 8.14) + vec2f(0.32 * cos(t), 0.24 * sin(t)));
    var sun: f32 = 1.0 - smoothstep(0.146, 0.155, ray);
    var glowColor: vec3f = pigment(tint + 0.33) + vec3f(0.23, 0.12, 0.09);
    var air: vec3f = pigment(tint) * (0.028 + 0.52 * bell(2.76 * sky.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(sky, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, sky.y);
    for (var j: i32 = 0; j < 4; j++) {
        var z: f32 = f32(j) / 3.0;
        var x: f32 = uv.x + (0.21 + z * z) * path + 18.16 * z;
        var stepX: f32 = 15.0 - z * 10.0;
        var hill: f32 = 0.0;
        var amp: f32 = 0.31 + 0.13 * z;
        for (var k: i32 = 0; k < 6; k++) {
            hill += amp * abs(2.0 * densityAt(vec2f(x, z + 0.57)) - 1.0);
            x = x * 2.13 + 9.14;
            amp *= 0.54;
        }
        var column: f32 = (uv.x + path * (0.21 + z * z)) * stepX;
        var height: f32 = seedAt(vec2f(floor(column), 17.0 + f32(j)));
        var y: f32 = sky.y + 0.23 * z + 0.09 - hill;
        var tower: f32 = abs(fract(column + 0.17 * y) - 0.5) - 0.21 * height;
        var cut: f32 = min(y, max(tower / stepX, sky.y - spires * height * height * height + 0.31 * z));
        var fade: f32 = 0.72 - 0.63 * z;
        var edge: f32 = bell(112.0 * cut);
        var strata: f32 = densityAt(vec2f(x * 0.041, y * 87.0));
        var rock: vec3f = pigment(tint + 0.073) * (fade * 0.54 + 0.21 * strata * strata + 0.019);
        rock += glowColor * (0.16 + edge * 0.36) * bell(2.3 * ray) * fade;
        var lit: f32 = smoothstep(0.84, 0.93, seedAt(floor(vec2f(column * 12.0, sky.y * 123.0))));
        rock += glowColor * lit * (0.48 + treble) * smoothstep(0.027, 0.04, y);
        air = mix(air, rock, 1.0 - smoothstep(-0.004, 0.002, cut));
        air += glowColor * edge * strata * 0.22;
    }
    return air;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * -1.14;
    p *= 1.13;

    // Orbit the axle so each row of prisms can occlude the next.
    var yaw: f32 = 0.96 * sin(t);
    var view: vec3f = normalize(vec3f(p, -2.86));
    var direction: vec2f = rot(view.xz, yaw);
    var ray: vec3f = vec3f(direction.x, view.y, direction.y);
    var origin: vec3f = vec3f(-sin(yaw), 0.0, cos(yaw)) * 3.55;
    var travel: f32 = 1.94;
    var cone: f32 = 1.0 / (2.86 * zoom * resolution.y);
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
    var track: vec2f = rot(p, 0.6 * cos(t));
    var rail: f32 = cell(track.y * 3.5 + 0.31 * sin(4.0 * track.x - 2.0 * t));
    var flash: f32 = ridge(cos(4.0 * track.x - 6.0 * t));
    col += pigment(0.38) * (0.04 + 0.34 * flash) * bell(7.0 * rail) * bell(1.5 * track.y);
    col += pigment(0.05) * (0.13 + 0.62 * flash) * bell(4.0 * track.y);
    col = 0.52 * col + 0.79 * basin(windowUV, t, 0.08, -0.51, 0.94);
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
        var cut: f32 = cell(hit.y * 2.0 - 4.0 * t / TAU);
        var line: f32 = bell(cut / (0.038 + 0.048 * treble + pixel * 3.0));
        var shade: f32 = smoothstep(-1.18, 0.66, pos.z);
        col = pigment(0.19 * hit.y + 0.061 * s) * (0.27 + 0.83 * diffuse + 1.85 * sheen);
        col += pigment(0.39 + 0.1 * s) * (1.7 * rim * rim + (1.06 + treble) * line);
        col += vec3f(1.16 * specular * specular + 0.33 * sheen * sheen + 0.31 * line * line);
        col += pigment(0.2) * (0.32 + 0.73 * treble) * ridge(cos(11.0 * hit.y - 3.0 * t));
        col *= (0.2 + 0.88 * shade) * (0.32 + 0.9 * contact) * (0.8 + 0.56 * glow);
        col = mix(haze, col * 0.72, coverage);
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
