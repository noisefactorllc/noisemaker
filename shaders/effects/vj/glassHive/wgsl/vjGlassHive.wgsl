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

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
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

// Pixel footprint controls the core. The wider optical halo stays in field units.
fn neon(d: f32, width: f32, tint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * fwidth(d));
    var core: f32 = bell(d / span) * (width / span);
    var halo: f32 = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3f(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
fn enamel(d: f32, width: f32, tint: f32, light: f32) -> vec3f {
    var v: f32 = d / width;
    var aa: f32 = max(fwidth(v), 0.001);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    var sheen: f32 = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    var metal: vec3f = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3f(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Recessed wall panels, grilles, and travelling lights at successive depths.
fn gallery(uv: vec2f, t: f32, tint: f32, corners: f32) -> vec3f {
    var ray: vec2f = rot(uv, 0.19 * sin(t));
    var a: f32 = atan2(ray.y, ray.x + 0.000001);
    var sector: f32 = TAU / corners;
    var local: f32 = fract(a / sector + 0.5) - 0.5;
    var span: f32 = max(0.045, length(ray) * cos(sector * local));
    var travel: f32 = 2.6 / span + 0.77 * sin(t);
    var panel: vec2f = vec2f((local + floor(a / sector + 0.5)) * 5.0, travel);
    var id: vec2f = floor(panel);
    id.x = fract(id.x / (5.0 * corners)) * (5.0 * corners);
    var depth: f32 = seedAt(floor(id + vec2f(0.1)));
    var seam: vec2f = abs(fract(panel) - vec2f(0.5));
    var gap: f32 = max(seam.x, seam.y);
    var light: f32 = ridge(cos(2.0 * travel - 5.0 * t));
    var gate: f32 = smoothstep(0.24, 0.84, span);
    var groove: f32 = bell(71.0 * (gap - 0.435));
    var slit: f32 = bell(131.0 * (seam.x - 0.33)) * step(0.68, depth);
    var plate: vec3f = pigment(tint + 0.27 * depth) * (0.046 + 0.28 * depth * depth) * (1.0 - smoothstep(0.43, 0.5, gap));
    plate += pigment(tint + 0.39) * (0.054 + 0.42 * light) * groove;
    plate += (pigment(tint + 0.17) + vec3f(0.31)) * (0.21 + 1.84 * light) * slit;
    return plate * gate;
}

fn sculpture(pos: vec3f, t: f32) -> vec2f {
    var q: vec2f = fold(rot(pos.xy, t + 0.147 * sin(3.0 * t)), 6.0);
    var warp: f32 = 0.139 * cos(2.0 * t) + 0.11 * bass;
    var crown: f32 = q.x + abs(pos.z) * (0.431 + warp) - 0.691;
    crown = max(crown, abs(pos.z) - 0.559);
    var core: f32 = max(q.x - 0.262, abs(pos.z) - 0.776);
    var cellUV: vec2f = q - vec2f(0.493, 0.0);
    var well: f32 = max(cellUV.y, dot(abs(cellUV), vec2f(0.8660254,0.5)));
    var frame: f32 = max(crown, 0.144 + 0.051 * mid - well);
    var rail: f32 = length(vec2f(q.x - 0.73 - 0.13 * sin(2.0 * t), pos.z)) - 0.061;
    return vec2f(min(core, min(frame,rail)),min(q.x, well));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;

    // A field of hexagonal baffles turns behind the growing cells.
    var farCell: vec2f = fold(rot(p, -0.33 * sin(2.0 * t)), 6.0);
    var depthUV: f32 = log(0.12 + farCell.x);
    var tier: f32 = cell(2.2 * depthUV + 4.0 * t / TAU);
    var edge: f32 = abs(farCell.y) / (farCell.x + 0.01);
    col += pigment(0.51) * (0.06 + 0.78 * bell(12.0 * tier)) * (0.12 + ridge(cos(11.0 * edge))) * smoothstep(0.38, 1.06, farCell.x);

    var q: vec2f = rot(p * (1.12 + 0.27 * cos(2.0 * t)), 0.46 * sin(t)) + 0.32 * vec2f(sin(t), cos(t));
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 7; i++) {
        var k: f32 = f32(i);
        q = (1.7 + 0.18 * sin(2.0 * t - k)) * fold(q, 6.0) - vec2f(1.0 + 0.13 * bass, 0.26);
        q = rot(q, 0.3 + 0.16 * mid + 0.42 * sin(2.0 * t - 0.5 * k));
        var v: vec2f = abs(q);
        var d: f32 = max(v.y, dot(v, vec2f(0.8660254, 0.5))) - 0.41;
        var s: f32 = angleOf(q);
        var tint: f32 = 0.13 * k + 0.122 * cos(s);
        var spark: f32 = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.026 + 0.021 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.16 + 0.63 * spark);
        col += weight * pigment(tint) * (1.0 - smoothstep(-0.025, 0.0, d)) * (0.09 + 0.22 * pulse(4.0 * q.x - t));
        var bezel: f32 = bell(47.0 * (d + 0.061));
        var cut: f32 = ridge(cos(6.0 * s + t + 0.4 * k));
        col += weight * pigment(tint - 0.13) * bezel * (0.13 + cut);
        weight *= 0.74 * (0.38 + 0.62 * smoothstep(0.031, 0.131, abs(d)));
    }

    col *= 0.76;
    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    var hallWindow: vec2f = windowUV;
    if (rigChanged()) { hallWindow = rigLayerUV(windowUV, 2.83, 10.0); }
    col += gallery(rot(hallWindow, 0.35), t, 0.052, 6.0) * transmission;
    col *= 0.66;

    var yaw: f32 = 0.78 * cos(t);
    var pitch: f32 = 0.49 * sin(2.0 * t);
    var eye: vec3f = vec3f(0.0, 0.0, 3.27);
    var ray: vec3f = normalize(vec3f(p, -2.83));
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.27);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    eye = vec3f(rot(eye.xz, yaw).x, eye.y, rot(eye.xz, yaw).y);
    ray = vec3f(rot(ray.xz, yaw).x, ray.y, rot(ray.xz, yaw).y);
    eye = vec3f(eye.x, rot(eye.yz, pitch));
    ray = vec3f(ray.x, rot(ray.yz, pitch));
    var depth: f32 = 1.69;
    var farDepth: f32 = 4.71;
    if (rigChanged()) {
        var eyeShift: f32 = length(eye) - 3.27;
        depth = max(0.001, depth + eyeShift);
        farDepth += eyeShift;
    }
    var w: f32 = max(0.00073, 1.58 / (resolution.y * zoom));
    if (rigChanged()) { w *= rigFov(); }
    var aura: f32 = 0.0;
    var result: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 50; i++) {
        result = sculpture(eye + ray * depth, t);
        if (depth > farDepth || result.x < 0.59 * w) { break; }
        var stride: f32 = 0.793 * result.x;
        aura += bell(21.1 * result.x) * stride;
        depth += stride;
    }
    col += pigment(0.139) * (0.48 + glow) * aura;
    if (depth < farDepth && result.x < 1.43 * w) {
        var hit: vec3f = eye + ray * depth;
        var e: vec2f = vec2f(1.0, -1.0) * max(0.0018, w);
        var grad: vec3f = e.xyy * sculpture(hit + e.xyy, t).x + e.yyx * sculpture(hit + e.yyx, t).x
            + e.yxy * sculpture(hit + e.yxy, t).x + e.xxx * sculpture(hit + e.xxx, t).x;
        var n: vec3f = grad / max(length(grad), 0.000001);
        var lamp: vec3f = normalize(vec3f(-0.57 + 0.34 * sin(2.0 * t), 0.74, 0.59));
        var ao: f32 = clamp(0.47 * sculpture(hit + 0.09 * n, t).x / 0.09 + 0.53 * sculpture(hit + 0.047 * n, t).x / 0.047, 0.0, 1.0);
        var occlusion: f32 = smoothstep(0.0, 0.13, sculpture(hit + 0.039 * n + 0.21 * lamp,t).x);
        var mirror: vec3f = reflect(ray, n);
        var rim: f32 = 1.0 - clamp(dot(n, -ray), 0.0, 1.0);
        var shine: f32 = ridge(dot(mirror, lamp));
        var strip: f32 = bell(13.8 * (mirror.x + 0.31 * mirror.y + 0.19 * cos(t)));
        var specular: f32 = (2.61 * shine * shine + 0.54 * strip) * (0.18 + 0.82 * occlusion);
        var diffuse: f32 = 0.11 + 1.17 * max(0.0, dot(n, lamp)) * occlusion;
        var q: vec2f = fold(rot(hit.xy,t + 0.147 * sin(3.0 * t)),6.0);
        var a: f32 = angleOf(hit.xy);
        var line: f32 = bell(12.14 * cell(7.0 * hit.z + 1.26 * q.x));
        var ridgeLight: f32 = bell(113.0 * (q.y - 0.58 * q.x));
        var tone: f32 = 0.23 + 0.131 * cos(6.0 * a + 3.1 * hit.z - 2.0 * t);
        var glass: vec3f = pigment(tone) * (0.047 + line * 0.193 + 0.231 * diffuse);
        var caustic: f32 = ridge(cos(6.0 * a - 4.0 * t + 11.1 * hit.z));
        var polished: vec3f = mix(0.526 * col,glass,0.39) + specular * (pigment(tone + 0.24) + vec3f(0.33));
        polished += pigment(0.291) * rim * 0.74;
        var internal: vec3f = pigment(0.113 + 0.12 * hit.z) * (0.17 + caustic + treble) * (0.13 + ridgeLight + 0.31 * line);
        internal += pigment(0.391) * bell(81.0 * (result.y - 0.171)) * (0.23 + 0.77 * caustic);
        col = mix(col, polished * (0.31 + 0.69 * ao) + internal, 1.0 - smoothstep(0.53, 1.43, result.x / w));
    }
    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
