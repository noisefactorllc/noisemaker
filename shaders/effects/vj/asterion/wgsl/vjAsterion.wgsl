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

// A spherical surface with a moving band of reflected light and a dark limb.
fn pearlLight(st: vec2f, tint: f32, t: f32) -> vec3f {
    var r2: f32 = dot(st, st);
    var z: f32 = sqrt(max(0.0, 1.0 - r2));
    var n: vec3f = vec3f(st, z);
    var lamp: vec3f = normalize(vec3f(-0.7 + 0.49 * sin(t), 0.78, 0.6));
    var incidence: f32 = max(dot(n, lamp), 0.0);
    var reflected: vec3f = 2.0 * z * n - vec3f(0.0, 0.0, 1.0);
    var band: f32 = reflected.y + 0.19 * cos(t + reflected.x * 4.6);
    var spec: f32 = max(dot(reflected, lamp), 0.0);
    var rim: f32 = 1.0 - z;
    var body: vec3f = pigment(tint + 0.08 * band) * (0.036 + 0.4 * incidence);
    body += pigment(tint + 0.32) * (0.48 + 0.5 * sin(t + st.x * 3.0)) * rim * rim;
    body += (vec3f(0.29) + pigment(tint - 0.12)) * (0.6 * bell(18.0 * band) + 3.5 * pow(spec, 39.0));
    return body;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;

    var q: vec2f = rot(p, t + length(p) * (0.58 * mid + 0.62 + 0.65 * sin(2.0 * t)));
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 8; i++) {
        var k: f32 = f32(i);
        q = fold(q, 5.0) * 1.71 - vec2f(1.04 + 0.18 * bass, 0.21 + 0.14 * sin(2.0 * t - k));
        q = abs(q);
        var d: f32 = min(abs(q.y - 0.31), abs(length(q - vec2f(0.2, 0.0)) - 0.28));
        var s: f32 = q.x + q.y + t;
        var tint: f32 = k * 0.125 + 0.087 * cos(s);
        var spark: f32 = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.012 + 0.011 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * pigment(tint - 0.08) * bell(18.0 * d) * 0.21;
        weight *= 0.64 * (0.38 + 0.62 * smoothstep(0.03, 0.12, d));
    }
    var tilt: f32 = 0.623 * sin(t + 0.23);
    var denom: f32 = max(0.48,cos(tilt) + 0.37 * p.x * sin(tilt));
    var spin: f32 = -t + 0.12 * sin(2.0 * t);
    var forward: vec2f = vec2f(p.x, p.y * cos(tilt)) / denom;
    var back: vec2f = 1.19 * forward + vec2f(0.26 * sin(tilt) / denom,0.0);
    var star: vec2f = fold(rot(forward,spin),5.0);
    var rear: vec2f = fold(rot(back,spin),5.0);
    var hole: f32 = star.x + 1.79 * star.y - 0.59 - 0.163 * cos(3.0 * t) - 0.14 * bass;
    col *= smoothstep(0.0, 0.098, hole);
    col += enamel(hole, 0.037, 0.47, 8.0 * star.x + t);

    var inner: f32 = length(p) - 0.202 - 0.034 * cos(3.0 * t);
    col += pigment(0.48) * bell(hole * 8.0) * 0.48;
    col += (1.0 - smoothstep(-0.06, 0.01, hole)) * neon(inner, 0.008, 0.28);

    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    col += nebula(rot(windowUV, 3.29), t, -0.25) * transmission;
    var flank: f32 = star.x + 1.79 * star.y;
    var wedge: f32 = smoothstep(0.0, 0.045, 0.22 * star.x - star.y);
    var facet: f32 = ridge(cos(8.1 * flank + 3.0 * t + wedge));
    var onyx: vec3f = pigment(0.46 + 0.17 * wedge) * (0.069 + 0.53 * facet) * (0.09 + wedge);
    onyx += pigment(0.083) * bell(86.0 * (hole + 0.082)) * (0.36 + facet);
    var endHole: f32 = hole - flank + rear.x + 1.79 * rear.y;
    var side: f32 = max(min(hole,endHole),-max(hole,endHole));
    var offset: f32 = abs(hole) / max(0.002,abs(hole - endHole));
    var ribs: f32 = bell(12.0 * cell(3.0 * offset));
    var flash: f32 = ridge(cos(8.0 * mix(star.x,rear.x,clamp(offset,0.0,1.0)) + t * 2.0));
    var rim: vec3f = pigment(0.19 + 0.21 * wedge) * (0.11 + 0.43 * ribs + 0.62 * flash) * (1.0 - 0.79 * clamp(offset,0.0,1.0));
    var crown: f32 = sqrt(max(0.0,1.0 - 9.0 * star.y * star.y - 2.01 * star.x * star.x));
    onyx += pigment(0.23) * crown * bell(12.0 * (star.x - 0.28 * crown - 0.13 * cos(t)));
    col = mix(onyx,col,smoothstep(-0.061,0.012,hole));
    col = mix(col,rim,1.0 - smoothstep(-0.008,0.016,side));
    var scale: f32 = length(p) - inner;
    col = mix(pearlLight(p / scale,0.17,t), col,smoothstep(-0.006,0.007,inner));
    col += pigment(0.28) * bell(96.0 * inner) * (0.53 + treble);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
