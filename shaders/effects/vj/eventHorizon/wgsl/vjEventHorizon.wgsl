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
    var q: vec3f = vec3f(rot(point.xy, t + 0.31 * sin(2.0 * t) + mid * 0.48), point.z);
    q = vec3f(q.x, rot(q.yz, 1.04 * cos(2.0 * t) + 0.42));
    q.z -= 0.108 * cos(3.0 * angleOf(q.xy) - 4.0 * t);
    var tube: f32 = length(vec2f(length(q.xy) - 0.78, q.z * 1.8)) - 0.13 - bass * 0.12;
    var cut: f32 = 0.11 + 0.065 * sin(3.0 * t) - abs(q.x + q.y * 0.4);
    var d: f32 = min(max(tube * 0.48, cut), length(point) - 0.417);
    var stripe: f32 = 2.0 * q.z + length(q.xy) + 3.0 * angleOf(q.xy) / TAU;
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

// Fold a glowing dust lane back into shadow before adding the nearer stars.
fn nebula(uv: vec2f, t: f32, tint: f32) -> vec3f {
    var lane: vec2f = rot(uv, 0.33 + 0.19 * cos(t)) + vec2f(0.13 * sin(t), 0.06 * cos(t));
    var folds: f32 = vaporAt(lane * vec2f(1.6, 2.7) + vec2f(cos(t), sin(t)) * 0.47);
    var strand: f32 = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    var gas: f32 = vaporAt(lane * vec2f(4.7, 8.1) + vec2f(3.0 * folds, strand));
    var rim: f32 = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    var light: vec3f = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(uv + vec2f(0.34 * cos(t), 0.12 * sin(t)), 8.0, t, tint + 0.31, 0.007);
    return light;
}

// Oblique light exposes only a sliver of the marbled satellite.
fn satellite(sky: vec3f, uv: vec2f, t: f32, tint: f32) -> vec3f {
    var r: f32 = length(uv);
    var z: f32 = sqrt(max(0.0, 1.0 - r * r));
    var n: vec3f = vec3f(uv, z);
    var sun: f32 = dot(n, vec3f(-0.77, 0.53, -0.27));
    var light: f32 = smoothstep(-0.11, 0.74, sun);
    var lat: f32 = uv.y + 0.28 * uv.x + 0.059 * cos(4.75 * uv.x + 6.28 * z + t);
    var grain: f32 = 0.5 + 0.5 * cos(24.0 * lat + 2.5 * sin(11.0 * lat + sin(1.7 * uv.x + t)));
    var rock: vec3f = pigment(tint - 0.11 + 0.18 * grain) * (0.021 + light * (0.37 + 0.64 * grain));
    var air: f32 = bell(18.0 * (r - 1.0)) + 0.37 * bell(5.1 * (r - 1.0));
    var glare: f32 = 0.14 + 1.82 * smoothstep(-0.6, 1.0, sun);
    return mix(sky, rock, 1.0 - smoothstep(0.984, 1.006, r)) + pigment(tint + 0.086) * air * glare;
}




@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;

    p = (p - vec2f(0.37 * sin(t), 0.11 * sin(2.0 * t))) * (1.12 + 0.113 * cos(2.0 * t));

    var ray: vec3f = normalize(vec3f(p, -2.96));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    var travel: f32 = 1.94;
    var cone: f32 = 1.0 / (2.96 * zoom * resolution.y);
    var closest: f32 = 1.0;
    var gapPixels: f32 = 1.55;
    var surfaceTravel: f32 = travel;
    var surfaceHit: vec2f = vec2f(1.0);
    var pos: vec3f = origin;
    var hit: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 66; i++) {
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        // A grazing ray can enter the antialiasing band and leave it again.
        // Keep the field and depth of the same sample in screen space.
        var separation: f32 = hit.x / max(0.0005, cone * travel);
        if (separation < gapPixels) {
            gapPixels = separation;
            surfaceTravel = travel;
            surfaceHit = hit;
        }
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > 5.5) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    col = pigment(0.07) * (0.046 + 0.29 * glow) * bell(closest * 13.0);
    col += pigment(0.22) * (0.037 + 0.045 * glow) * bell(2.2 * (length(p) - 0.74));
    // A bent azimuth and logarithmic radius carry debris through the disk.
    var sky: vec2f = rot(p, 0.29 * cos(t));
    sky.y *= 1.42 + 0.63 * sin(2.0 * t);
    var ring: f32 = length(sky);
    var theta: f32 = angleOf(sky);
    var fall: f32 = log(max(ring, 0.045)) * 2.1;
    var orbit: f32 = theta + 1.62 / (ring + 0.47) + t;
    var clouds: f32 = 0.5 + 0.5 * sin(5.0 * orbit + 3.0 * fall + cos(9.0 * theta - t));
    var filaments: f32 = ridge(cos(21.0 * orbit + 13.0 * fall + 4.0 * clouds));
    var dust: f32 = vaporAt(3.1 * sky + vec2f(2.0 * sin(t), 2.0 * cos(t))) * filaments;
    var disk: f32 = bell((ring - 0.96) * 2.8) * smoothstep(0.28, 0.66, ring);
    col += pigment(0.57 - 0.13 * clouds) * (0.07 + 0.64 * clouds + 0.42 * filaments) * disk;
    col += pigment(0.04) * (0.16 * filaments + dust * (0.78 + 2.0 * treble)) * disk;
    col = 0.79 * col + 1.04 * nebula(rot(windowUV, 0.0), t, 0.41);
    var warped: vec2f = rot(vista, 0.41 / (0.19 + dot(vista, vista)));
    var eclipse: vec2f = warped + vec2f(1.45 + 0.14 * sin(t), -0.24 + 0.16 * cos(t));
    col = satellite(col, eclipse * 1.78, t, 0.11);
    var incline: f32 = 1.09 + 0.246 * cos(2.0 * t);
    var disc: vec2f = vec2f(warped.x, warped.y / cos(incline));
    var dustArc: f32 = length(disc) - 1.39;
    var orbitA: f32 = angleOf(disc) - 2.0 * t;
    var pos3: vec3f = vec3f(disc.x, warped.y, disc.y * sin(incline));
    var driftZ: f32 = pos3.z + 1.4;
    var burn: f32 = vaporAt(3.17 * rot(disc, t) + vec2f(0.41 * sin(t), cos(t)));
    var lane: f32 = bell(9.6 * dustArc) * (0.49 + burn);
    col += pigment(0.053 + 0.171 * burn) * lane * (0.51 + 0.22 * driftZ);
    var id: f32 = floor(orbitA * 53.0 / TAU + 0.5);
    var size: f32 = 0.031 + 0.032 * sin(id * 5.0 * TAU / 53.0);
    var spread: f32 = 0.135 * cos(id * 9.0 * TAU / 53.0 + t);
    var st: vec2f = vec2f(0.164 * cell(orbitA * 53.0 / TAU), dustArc - spread) / max(0.019, size);
    var zRock: f32 = sqrt(max(0.0, 1.0 - dot(st,st)));
    var hot: f32 = max(0.0, dot(vec3f(st,zRock),vec3f(-0.41,-0.61,0.68)));
    col += (vec3f(0.16) + pigment(0.147)) * (0.48 + 2.09 * hot) * zRock;
    var haze: vec3f = col;
    if (coverage > 0.0) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var n: vec3f = grad / max(length(grad), 0.000001);
        var v: vec3f = reflect(ray, n);
        var rim: f32 = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        var s: f32 = v.x + 0.42 * v.z;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.48 + 0.21 * cos(t), 0.71, 0.67));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(5.5 * (s - 0.44)) + 0.49 * bell(7.0 * (v.y + 0.36));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(hit.y * 2.0 - t / TAU);
        var line: f32 = bell(cut / (0.038 + 0.048 * treble + pixel * 3.0));
        var shade: f32 = smoothstep(-1.18, 0.66, pos.z);
        col = pigment(0.031 * sin(TAU * hit.y) + 0.061 * s) * (0.27 + 0.83 * diffuse + 1.85 * sheen);
        col += pigment(0.51 + 0.1 * s) * (1.7 * rim * rim + (1.06 + treble) * line);
        col += vec3f(1.16 * specular * specular + 0.33 * sheen * sheen + 0.31 * line * line);
        if (radius < 0.45) { col = pigment(0.17) * (3.6 * rim * rim * rim + 0.01 * sheen) + vec3f(0.47 * ridge(v.y) * diffuse); }
        col *= (0.2 + 0.88 * shade) * (0.32 + 0.9 * contact) * (0.8 + 0.56 * glow);
        if (radius > 0.45) {
            col *= 0.56 + 0.31 * diffuse;
            col += pigment(0.11) * (0.24 + rim) * ridge(cos(hit.y * TAU * 14.0 - 6.0 * t));
        }
        col = mix(haze, col * 0.72, coverage);
    }

    col += pigment(0.08) * bell(124.0 * (ring - 0.87)) * 0.37 * filaments;

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
