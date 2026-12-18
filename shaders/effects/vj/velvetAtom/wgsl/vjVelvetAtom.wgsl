@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(10) var<uniform> viewTanHalfFov: f32;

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

fn rigOrigin(eye: vec3f, right: vec3f, up: vec3f, ahead: vec3f, focusDistance: f32) -> vec3f {
    let offset = -viewMatrix[3].xyz;
    let position = vec3f(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    let shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

fn rigDirection(ray: vec3f, right: vec3f, up: vec3f, ahead: vec3f) -> vec3f {
    let localRay = vec3f(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    let worldRay = vec3f(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
fn rigLayerUV(film: vec2f, lens: f32, depth: f32) -> vec2f {
    var right: vec3f = vec3f(1.0, 0.0, 0.0);
    var up: vec3f = vec3f(0.0, 1.0, 0.0);
    var ahead: vec3f = vec3f(0.0, 0.0, -1.0);
    var eye: vec3f = rigOrigin(vec3f(0.0), right, up, ahead, 5.0);
    var ray: vec3f = rigDirection(vec3f(film * rigFov(), -lens), right, up, ahead);
    var slope: f32 = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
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
    var q: vec3f = vec3f(rot(point.xy, 0.85 * sin(3.0 * t) + mid * 0.98), point.z);
    q = vec3f(q.x, rot(q.yz, 2.0 * t + 0.21));
    var a: vec3f = sin(q * 6.0 + vec3f(3.0 * t, -2.0 * t, 4.0 * t));
    var tide: f32 = 0.062 * cos(5.0 * t);
    var core: f32 = (length(q) - 0.52 - 0.086 * bass + tide + 0.144 * a.x * a.y * a.z) * 0.54;
    var cage: f32 = abs(length(q) - 0.91 - 0.048 * sin(3.0 * t)) - 0.033;
    var shell: f32 = max(cage, (abs(a.x + a.y + a.z) - 0.31 - 0.103 * cos(4.0 * t)) * 0.093);
    var d: f32 = min(core, shell);
    var stripe: f32 = q.x + 0.27 * a.y * a.z + 0.1 * a.x;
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
fn nebula(uv: vec2f, t: f32, tint: f32, starUV: vec2f) -> vec3f {
    var lane: vec2f = rot(uv, 0.33 + 0.19 * cos(t)) + vec2f(0.13 * sin(t), 0.06 * cos(t));
    var folds: f32 = vaporAt(lane * vec2f(1.6, 2.7) + vec2f(cos(t), sin(t)) * 0.47);
    var strand: f32 = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    var gas: f32 = vaporAt(lane * vec2f(4.7, 8.1) + vec2f(3.0 * folds, strand));
    var rim: f32 = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    var light: vec3f = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(starUV + vec2f(0.34 * cos(t), 0.12 * sin(t)), 8.0, t, tint + 0.31, 0.007);
    return light;
}

// Layered glass cells, each with a nucleus and a thin reflected membrane.
fn vesicles(sky: vec3f, uv: vec2f, t: f32, tint: f32) -> vec3f {
    var result: vec3f = sky;
    for (var j: i32 = 0; j < 3; j++) {
        var z: f32 = f32(j);
        var grid: vec2f = uv * (4.1 - 1.18 * z) + vec2f(0.43 * sin(t + z), -(3.0 - z) * t / TAU);
        var id: vec2f = vec2f(floor(grid.x), floor(fract(grid.y / (3.0 - z)) * (3.0 - z) + 0.0001));
        var angle: f32 = TAU * seedAt(id + vec2f(z, 4.0));
        var growth: f32 = seedAt(id + vec2f(z, 13.0));
        var drift: vec2f = vec2f(cos(t + angle), sin(2.0 * t + angle));
        var local: vec2f = fract(grid) - vec2f(0.5) + 0.127 * drift;
        var radius: f32 = 0.067 + 0.26 * growth * growth;
        var r: f32 = length(local) / radius;
        var body: f32 = sqrt(max(0.0, 1.0 - r * r));
        var edge: f32 = bell((r - 0.92) * 13.0);
        var fleck: f32 = bell(5.4 * length(local / radius - vec2f(0.31, 0.47)));
        var core: f32 = bell(6.7 * length(local / radius - 0.38 * drift));
        var spin: f32 = ridge(cos(angle + 2.0 * t));
        var transmission: f32 = 1.0 - 0.66 * body;
        var bead: vec3f = pigment(tint + 0.16 * growth) * (0.43 * edge + 1.87 * core) * (0.23 + spin);
        bead += vec3f(0.54 * fleck + 0.23 * edge * fleck);
        result = mix(result, transmission * result + bead, smoothstep(0.26, 0.69, growth) * (1.0 - smoothstep(1.0, 1.107, r)));
    }
    return result;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;
    p *= 1.13;

    var drift: vec2f = vec2f(0.26 * sin(2.0 * t), 0.051 * cos(3.0 * t));
    p -= drift;
    var lens: f32 = 3.02 + 0.22 * sin(4.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    var reach: f32 = 1.26;
    var aim: f32 = -dot(origin, ray);
    var entry: f32 = reach * reach - dot(origin, origin) + aim * aim;
    var travel: f32 = aim - sqrt(max(0.0, entry));
    if (rigChanged()) { travel = max(0.001, travel); }
    var cone: f32 = 1.0 / (lens * zoom * resolution.y);
    var farDepth: f32 = 5.5;
    if (rigChanged()) {
        cone *= rigFov();
        farDepth = length(origin) + 1.95;
    }
    var closest: f32 = 1.0;
    var gapPixels: f32 = 1.55;
    var surfaceTravel: f32 = travel;
    var surfaceHit: vec2f = vec2f(1.0);
    var pos: vec3f = origin;
    var hit: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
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
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > farDepth) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    // A luminous fluid rolls past the black velvet cage.
    var eddy: vec2f = rot(p + 0.48 * drift, 0.61 * sin(2.0 * t) + 1.69 * length(p));
    eddy += 0.25 * sin(eddy.yx * 3.28 + vec2f(3.0 * t, -2.0 * t));
    var ink: f32 = cos(4.33 * eddy.x + t) + sin(5.74 * eddy.y - 2.0 * t);
    var pool: f32 = bell(2.2 * ink);
    var lace: f32 = bell(11.0 * (abs(ink) - 0.38));
    col = pigment(0.39 + 0.087 * ink) * (0.069 + 0.32 * pool);
    col += pigment(0.55) * (0.067 + 0.16 * glow) * lace;
    col += pigment(0.092) * 0.54 * bell(5.0 * (length(p) - 0.62));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    var cloudWindow: vec2f = windowUV;
    if (rigChanged()) { cloudWindow = rigLayerUV(windowUV, 3.02 + 0.22 * sin(4.0 * t), 54.0); }
    var starWindow: vec2f = windowUV;
    if (rigChanged()) { starWindow = rigLayerUV(windowUV, 3.02 + 0.22 * sin(4.0 * t), 11.0); }
    col = 0.79 * col + 1.04 * nebula(rot(cloudWindow, 2.35), t, 0.19, rot(starWindow, 2.35));
    var serum: vec2f = vista * 2.17 + vec2f(0.19 * cos(t), 0.33 * sin(t));
    var capillary: f32 = sin(serum.x * 4.46 + 2.3 * sin(serum.y + t) + 9.21 * vaporAt(serum));
    var cells: f32 = cos(serum.y * 3.28 + 4.02 * sin(serum.x - t) + 4.38 * densityAt(serum * 5.15));
    var membrane: f32 = abs(capillary - cells);
    col = 0.57 * col + pigment(0.59) * (0.081 + 0.17 * bell(6.5 * membrane) + 0.29 * bell(64.0 * membrane));
    col = vesicles(col, vista + vec2f(0.16 * cos(t), 0.0), t, -0.13);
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
        var s: f32 = v.y + 0.5 * v.z;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(1.31 * hit.y + 3.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.46 * smoothstep(0.8, 0.86, radius) - 0.051 * s + 0.054 * sin(2.0 * t);
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * treble) * line);
        col += vec3f(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        var fresnel: f32 = 0.05 + 0.95 * rim * rim * rim * rim;
        var horizonLight: f32 = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        var aperture: f32 = 0.026 + 3.7 * pixel;
        var dispersion: vec3f = (vec3f(horizonLight) + vec3f(-0.022, 0.0, 0.031) * rim) / aperture;
        var skylight: vec3f = vec3f(1.0) / (vec3f(1.0) + dispersion * dispersion);
        var stripFlash: f32 = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.430 + 0.22 * diffuse;
        col += 1.350 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var shell: f32 = smoothstep(0.8, 0.86, radius);
        var mercury: f32 = ridge(cos(9.6 * s + 3.0 * t));
        col += pigment(-0.15) * (1.0 - shell) * (0.5 + 1.35 * mercury) * (0.53 + treble);
        col += pigment(0.52) * shell * (0.5 + 1.79 * rim * rim + 0.75 * line);
        col += vec3f(0.87 * mercury * sheen);
        var inner: vec3f = pos + 0.27 * refract(ray, n, 0.67);
        var billow: f32 = sin(13.0 * inner.x + 4.0 * t) + sin(11.0 * inner.z - 5.0 * t);
        var cloud: f32 = cos(8.71 * inner.y + 2.61 * billow);
        var jewel: f32 = bell((abs(cloud) - 0.45) / (0.081 + 19.0 * pixel));
        col += pigment(0.052) * (1.0 - shell) * (0.36 + 1.77 * jewel) * (0.38 + mercury);
        col += vec3f(0.56 * jewel * line) * (1.0 - shell);
        col *= 1.0 - 0.41 * shell * (1.0 - rim);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        var tissue: f32 = sin(19.0 * pos.x + 11.0 * sin(4.0 * pos.y + t) + 17.0 * pos.z);
        col += pigment(0.04) * (0.212 + rim) * bell(7.8 * tissue);
        col = mix(haze, col * 0.72, coverage);
    }

    col = vesicles(col, vista * 0.43, -t, 0.54);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 3.02 + 0.22 * sin(4.0 * t), 2.9); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 3.02 + 0.22 * sin(4.0 * t), 4.35); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
