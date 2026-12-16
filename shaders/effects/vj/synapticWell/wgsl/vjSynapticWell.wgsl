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
    for (var j: i32 = 0; j < 4; j++) {
        density += scale * densityAt(q);
        q = vec2f(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2f(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Two interleaved grids produce contiguous hexagonal shafts.
    var period: vec2f = vec2f(2.73664, 1.58);
    var advance: f32 = (13.0 * t + 1.38 * sin(3.0 * t)) / TAU;
    var eye: vec2f = p - vec2f(0.246 * sin(2.0 * t), 0.132 * cos(3.0 * t));
    col = pigment(-0.368) * (0.032 + 0.44 * bell(4.9 * length(eye)));
    for (var i: i32 = 0; i < 7; i++) {
        var z: f32 = (6.0 - f32(i) + fract(-advance)) / 7.0;
        var gate: f32 = smoothstep(0.0, 0.14, z) * (1.0 - smoothstep(0.78, 1.0, z));
        var bend: f32 = 2.0 * t + 6.0 * z;
        var offset: vec2f = vec2f((0.45 + 0.42 * mid) * sin(bend), 0.327 * cos(3.0 * t - 4.0 * z));
        var roll: vec2f = rot(eye,0.21*sin(bend)+0.36*z);
        var tilt: f32 = 0.43*cos(t+5.0*z);
        var heading: vec2f = rot(vec2f(roll.y,2.7),tilt);
        var projection: f32 = 2.7*exp(4.28*z-1.39)/max(heading.y,0.071);
        var plane: vec2f = vec2f(roll.x*cos(tilt),roll.y)*projection+offset;
        var a: vec2f = (fract(plane / period + vec2f(0.5)) - vec2f(0.5)) * period;
        var b: vec2f = (fract(plane / period) - vec2f(0.5)) * period;
        var q: vec2f = mix(a, b, step(dot(b, b), dot(a, a)));
        var v: vec2f = abs(q);
        var d: f32 = 0.79 - max(v.y, dot(v, vec2f(0.8660254, 0.5)));
        var arch: f32 = length(plane);
        var reach: f32 = 1.0 - smoothstep(1.56, 2.73, arch);
        var signal: f32 = 0.28 + 0.72 * ridge(cos(12.0 * z - 5.0 * t + 1.72 * plane.x + 0.62 * plane.y));
        var run: f32 = 5.0 * plane.x - 3.1 * plane.y + 8.1 * z - 3.0 * t;
        var pulseLight: f32 = ridge(cos(run));
        var track: f32 = 0.047+0.024*bass;
        var tube: f32 = d/track;
        var cortexZ: f32 = sqrt(max(0.0,1.0-tube*tube));
        var cable: vec3f = pigment(-0.384)*(0.21+cortexZ*0.94+0.67*signal);
        cable *= smoothstep(0.0,0.36,cortexZ)*(0.46+0.67*ridge(cos(3.0*run+4.0*cortexZ)));
        cable += neon(d-track*0.41,0.011,-0.118)*(0.31+pulseLight);
        cable += neon(d-0.096,0.006,-0.144)*(0.23+signal);
        var wire: f32 = 0.167+0.031*cos(19.0*plane.x+6.0*plane.y-3.0*t);
        cable += neon(d-wire,0.004,-0.404)*signal*0.73;
        var az: f32 = TAU*floor(angleOf(q)*6.0/TAU+0.5)/6.0;
        var branch: vec2f = q-0.912*vec2f(cos(az),sin(az));
        var hub: f32 = length(branch);
        var juncture: vec2f = plane-branch;
        var firing: f32 = 0.38+0.62*ridge(cos(6.0*z-3.0*t+1.9*juncture.x+1.13*juncture.y));
        var neuron: f32 = 0.123+0.042*bass+0.046*firing;
        var cellUV: vec2f = branch/neuron;
        var membrane: f32 = sqrt(max(0.0,1.0-dot(cellUV,cellUV)));
        var n: vec3f = vec3f(cellUV,membrane);
        var key: vec3f = normalize(vec3f(-0.64,0.51+tilt,0.39));
        var shine: f32 = bell(11.0*(dot(n,key)-0.79));
        var glint: f32 = ridge(max(0.0,dot(n,normalize(key+vec3f(0.0,0.0,1.0)))));
        var spiral: vec2f = rot(cellUV,t+2.1*membrane+z*8.1);
        var net: f32 = bell(7.0*sin(5.0*spiral.y+2.3*sin(4.0*spiral.x-3.0*t)));
        var core: f32 = bell(4.2*length(spiral-vec2f(0.29,-0.124)));
        var skin: f32 = smoothstep(0.0,0.31,membrane);
        var node: vec3f = pigment(0.057+0.11*membrane)*(0.24+1.31*max(0.0,dot(n,key)));
        node += pigment(-0.171)*(0.42*net+0.67*shine+0.44*(1.0-membrane));
        node += vec3f(1.16*glint*glint)+(pigment(0.031)+vec3f(0.38))*core*(1.41+2.63*firing+treble);
        node = node*skin+pigment(0.085)*bell(24.0*(hub-neuron))*(0.31+firing);
        cable *= 1.0-skin;
        var cover: f32 = max(skin,smoothstep(0.0,0.37,cortexZ));
        col *= 1.0 - 0.93 * gate * reach * cover;
        col += gate * (1.09 - 0.94 * z) * reach * (cable + node);
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            var layerNo: f32 = floor(fract((7.0 * z + advance + 0.25) / 13.0) * 13.0);
            var dustGrid: vec2f = plane * 5.5 + 0.18 * vec2f(cos(t + layerNo), sin(2.0 * t - layerNo));
            var tileSeed: vec3f = vec3f(floor(dustGrid), layerNo);
            var flicker: vec3f = fract(tileSeed * vec3f(0.195, 0.287, 0.417) + vec3f(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3f(8.17, 5.9, 12.4)));
            var speck: vec2f = fract(dustGrid) - vec2f(0.18) - 0.64 * flicker.xy;
            var radiusDust: f32 = 0.041 * (0.43 + 0.86 * flicker.z);
            var blur: f32 = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            var profile: f32 = (length(speck)) / (radiusDust + blur);
            var coverDust: f32 = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            var twinkle: f32 = smoothstep(0.56, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(-0.02) + vec3f(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }
    col += pigment(-0.426) * 0.42 * bell(length(eye) * 9.0);

    var tide: f32 = vaporAt(eye * vec2f(2.34, 4.01) + vec2f(cos(t), sin(t)));
    col = col * (0.31 + 0.65 * tide) + pigment(-0.24) * 0.03 * tide;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
