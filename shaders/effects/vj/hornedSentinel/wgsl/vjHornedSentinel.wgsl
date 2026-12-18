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

fn segment(v: vec2f, a: vec2f, b: vec2f) -> f32 {
    var axis: vec2f = b - a;
    var h: f32 = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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

// Smooth lattice field. Integer corner products stay inside exact f32 range.
fn grit(p: vec2f) -> f32 {
    var base: vec2f = floor(p);
    var f: vec2f = fract(p);
    f = f * f * (vec2f(3.0) - 2.0 * f);
    var u: vec4f = vec4f(base.x) + vec4f(0.0, 1.0, 0.0, 1.0);
    var v: vec4f = vec4f(base.y) + vec4f(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    var z: vec4f = (u + vec4f(57.0)) * (v + vec4f(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

fn relief(p: vec2f) -> f32 {
    var q: vec2f = vec2f(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

fn sculpture(pos: vec3f, t: f32) -> vec2f {
    var q: vec3f = vec3f(abs(pos.x), pos.yz);
    var beat: f32 = 0.37 * sin(3.0 * t) + bass;
    var v: vec3f = q - vec3f(0.0, 0.017, 0.0);
    var shell: f32 = (length(v * vec3f(1.29, 1.46, 1.71)) - 1.0) * 0.573;
    var cheek: f32 = max(v.x + 0.37 * v.z - 0.747, -v.y + 0.72 * v.x - 0.708);
    shell = max(shell, cheek);
    var orbit: vec2f = rot(vec2f(q.x - 0.311, q.y - 0.06), -0.37);
    var socket: f32 = length(vec3f(orbit.x, orbit.y * 1.53, q.z - 0.578)) - 0.251;
    shell = max(shell, -0.681 * socket);
    var eye: f32 = length(vec3f(orbit.x, orbit.y * 1.29, q.z - 0.397)) - 0.143;
    var brow: f32 = length(vec3f(orbit.x, (orbit.y - 0.17) * 3.7, (q.z - 0.438) * 1.89)) - 0.276;
    shell = min(shell, brow * 0.269);
    var crest: f32 = max(abs(q.y + 0.03) - 0.59, length(vec2f(q.x, q.z - 0.493 + 0.41 * q.y * q.y)) - 0.111);
    shell = min(shell, 0.82 * crest);
    var hinge: f32 = 0.178 * beat + 0.098 * sin(2.0 * t);
    var axis: vec2f = rot(q.xy - vec2f(0.58, 0.37), -hinge) - vec2f(0.217, 0.549);
    var arc: f32 = length(axis) - 0.531;
    var radius: f32 = max(0.025, 0.159 - 0.137 * (axis.x + 0.173));
    var horn: f32 = length(vec2f(arc, q.z + 0.142 * axis.x)) - radius;
    horn = max(horn, max(-axis.x - 0.361, axis.y - 0.122 - 0.083 * beat));
    var plate: vec3f = q - vec3f(0.638, -1.037 + 0.051 * beat, -0.196);
    var mantle: f32 = (length(plate * vec3f(1.023, 1.86, 1.53)) - 0.853) * 0.51;
    // The inset neck continues behind the lower edge of the mask.
    var joint: vec3f = q - vec3f(0.0, -0.71, -0.114);
    var band: f32 = cos(39.0 * joint.y + 0.55 * beat);
    var collar: f32 = length(joint.xz) - 0.391 + 0.102 * joint.y + 0.013 * band;
    mantle = min(mantle, 0.83 * max(collar, abs(joint.y) - 0.321));
    var distanceToSkin: f32 = min(shell, mantle);
    var part: f32 = 2.0 * step(mantle, shell);
    if (horn < distanceToSkin) { part = 1.0; distanceToSkin = horn; }
    if (eye < distanceToSkin) { part = 3.0; distanceToSkin = eye; }
    return vec2f(distanceToSkin, part);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Hot gilded smoke inside a field of broken, counterturning temple rings.
    var sun: f32 = length(p);
    var theta: f32 = angleOf(p);
    var sigil: f32 = cell(sun * 4.2 - 2.0 * t / TAU + 0.14 * sin(9.0 * theta + t));
    var occult: f32 = ridge(sin(12.0 * theta + 5.0 * t + 3.0 * sin(3.0 * theta - t)));
    col = (pigment(0.54) * (0.3 + 0.61 * occult) * bell(3.0 * (sun - 0.81)) + pigment(0.68) * (0.08 + 0.88 * occult) * bell(25.0 * sigil));
    // The far vault refracts the central light through successive layers of vapour.
    var radial: f32 = length(p);
    var bearing: f32 = angleOf(p);
    var spiralFlow: f32 = 0.43 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    var sootUV: vec2f = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2f(-p.y, p.x));
    var soot: f32 = relief(sootUV);
    var patina: f32 = relief(4.86 * sootUV + vec2f(1.29 * soot));
    var fume: f32 = bell(13.5 * (soot + 0.26 * patina - 0.71));
    var beam: f32 = ridge(cos(7.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    var bronze: vec3f = mix(pigment(0.583), vec3f(1.0, 0.95, 0.66), 0.18);
    var indigo: vec3f = mix(pigment(0.129), vec3f(0.86, 0.91, 1.0), 0.083);
    var descent: f32 = bell(1.79 * (radial - 1.123));
    var vault: vec3f = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.21 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    var yaw: f32 = 0.61 * sin(t) + 0.14 * sin(3.0 * t);
    var pitch: f32 = 0.147 * cos(2.0 * t) - 0.049;
    var eye: vec3f = vec3f(0.0, 0.0, 3.27);
    var ray: vec3f = normalize(vec3f(p, -2.798));
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.27);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    eye = vec3f(rot(eye.xz, yaw).x, eye.y, rot(eye.xz, yaw).y);
    ray = vec3f(rot(ray.xz, yaw).x, ray.y, rot(ray.xz, yaw).y);
    eye = vec3f(eye.x, rot(eye.yz, pitch));
    ray = vec3f(ray.x, rot(ray.yz, pitch));
    var depth: f32 = 1.62;
    var farDepth: f32 = 4.87;
    if (rigChanged()) {
        var eyeShift: f32 = length(eye) - 3.27;
        depth = max(0.001, depth + eyeShift);
        farDepth += eyeShift;
    }
    var w: f32 = max(0.00073, 1.58 / (resolution.y * zoom));
    if (rigChanged()) { w *= rigFov(); }
    var aura: f32 = 0.0;
    var result: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 61; i++) {
        result = sculpture(eye + ray * depth, t);
        if (depth > farDepth || result.x < 0.59 * w) { break; }
        var stride: f32 = 0.79 * result.x;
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
        var q: vec3f = vec3f(abs(hit.x), hit.yz);
        var grain: f32 = relief(18.2 * (q.xy + 0.61 * q.zz));
        var crestLine: f32 = bell(82.0 * (q.x - 0.074));
        var mark: f32 = cell(7.31 * q.y - 4.5 * q.x + 0.251 * cos(7.1 * q.x + 1.63 * q.z));
        var engraving: f32 = bell(13.0 * mark) * smoothstep(0.073, 0.361, q.x);
        var body: vec3f = indigo * (0.076 + 0.16 * grain) + bronze * 0.37 * engraving;
        var internal: vec3f = bronze * (0.371 + 1.348 * ridge(cos(7.32 * q.y - 3.0 * t))) * crestLine;
        if (result.y == 1.0) {
            var curl: f32 = angleOf(q.xy - vec2f(0.797, 0.919));
            var groove: f32 = bell(5.27 * sin(17.0 * curl + 0.17 * grain));
            body = bronze * (0.176 + 0.73 * groove + 0.16 * grain);
            internal = pigment(0.47) * groove * (0.29 + treble) * ridge(cos(3.0 * curl - 4.0 * t));
        }
        if (result.y == 2.0) {
            var plates: f32 = bell(7.0 * sin(31.0 * q.y + 4.9 * q.x + 2.3 * q.z));
            body = bronze * (0.091 + 0.63 * plates);
            internal = indigo * (0.02 + plates * 0.131);
        }
        if (result.y == 3.0) {
            var iris: vec2f = hit.xy - vec2f(sign(hit.x) * 0.311 + 0.057 * sin(t + 1.37 * mid), 0.065 + 0.039 * cos(2.0 * t));
            var pupil: f32 = length(iris * vec2f(1.82, 0.89));
            var blink: f32 = 0.84 + 0.111 * cos(4.0 * t);
            internal = pigment(0.33) * smoothstep(0.028, 0.052, pupil) * blink * (1.36 + treble);
            internal += vec3f(2.41 * bell(116.0 * (pupil - 0.071)));
        }
        var polished: vec3f = body * diffuse + (bronze + vec3f(0.329)) * specular + indigo * (0.36 + 0.48 * grain) * rim * rim;
        col = mix(col, polished * (0.31 + 0.69 * ao) + internal, 1.0 - smoothstep(0.53, 1.43, result.x / w));
    }
    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
