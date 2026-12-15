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

    // Slip beneath the hanging vaults. The aisle moves with the foot of each pier.
    var advance: f32 = (10.0 * t + 1.4 * sin(3.0 * t)) / TAU;
    var drift: vec2f = vec2f(0.156 * sin(2.0 * t), 0.091 * sin(3.0 * t) + 0.066);
    var eye: vec2f = rot(p - drift, 0.081 * cos(2.0 * t));
    var aisle: f32 = bell(2.9 * eye.x) * bell(13.0 * eye.y);
    col = pigment(0.083) * (0.038 + 0.74 * aisle);
    col += (pigment(-0.448) + vec3f(0.47)) * bell(28.0 * eye.x) * bell(7.4 * eye.y);
    for (var i: i32 = 0; i < 7; i++) {
        var z: f32 = (6.0 - f32(i) + fract(-advance)) / 7.0;
        var gate: f32 = smoothstep(0.0, 0.129, z) * (1.0 - smoothstep(0.79, 1.0, z));
        var hinge: f32 = 1.0 + 0.089 * sin(3.0 * t - 7.0 * z) + 0.125 * bass;
        var ray: vec2f = rot(eye, (0.107 + 0.221 * mid) * sin(2.0 * t + 5.7 * z));
        var pitch: vec2f = vec2f(0.24 * sin(t + z * 4.1),0.13 * cos(2.0 * t - z * 4.7));
        var denom: f32 = max(0.54,1.0 + dot(pitch,ray));
        var plane: vec2f = ray * exp(4.45 * z - 1.51) / denom;
        var sway: vec2f = vec2f(0.201 * sin(2.0 * t + 6.7 * z), 0.077 * sin(t - 7.0 * z));
        var q: vec2f = vec2f(abs(plane.x + sway.x) / hinge, plane.y + sway.y);
        var spring: f32 = 0.142 + 0.066 * cos(3.0 * t - 4.0 * z);
        var arch: f32 = length(vec2f(q.x + 0.31, max(0.0, q.y + spring))) - 0.973;
        var lit: f32 = 6.0 * q.y + 7.0 * q.x - 3.0 * t;
        var rib: f32 = abs(arch) - 0.067;
        var shade: f32 = 0.23 + 0.77 * ridge(cos(lit));
        var frame: vec3f = enamel(rib, 0.019, -0.466, lit);
        var rear: vec2f = plane + (pitch + ray) * 0.316 / denom + sway;
        var deep: f32 = length(vec2f(abs(rear.x) / hinge + 0.31,max(0.0,rear.y + spring))) - 0.973;
        var bound: f32 = max(min(arch,deep) - 0.1,-max(arch,deep) - 0.089);
        var depth: f32 = clamp((abs(arch) - 0.089) / max(abs(deep - arch),0.00001),0.0,1.0);
        var side: f32 = 1.0 - smoothstep(-0.015,0.006,bound);
        var hit: vec2f = mix(q,vec2f(abs(rear.x) / hinge,rear.y),depth);
        var grout: f32 = smoothstep(0.37,0.5,abs(cell(5.83 * (hit.x - hit.y))));
        var trim: f32 = bell(16.0 * (depth - 0.74));
        var facing: f32 = sqrt(max(0.0,1.0 - 107.0 * arch * arch));
        var marble: vec3f = pigment(-0.387) * (0.11 + 0.37 * facing + 0.28 * shade) * (1.0 - 0.69 * depth) * (1.0 - 0.8 * grout);
        marble += pigment(0.078) * (0.49 + shade) * trim;
        frame += side * marble + pigment(0.078) * bell(13.0 * arch) * (0.31 + 1.1 * shade);
        frame += neon(arch, 0.004 + 0.006 * treble, 0.16) * (0.41 + shade);
        var stud: f32 = length(vec2f(arch, cell((q.y + 0.79 * q.x) * 9.0) * 0.131));
        frame += neon(stud, 0.011, -0.421) * shade;
        var rosette: vec2f = q - vec2f(0.71, -spring - 0.122);
        var gemN: vec3f = vec3f(rosette,sqrt(max(0.0,0.0256 - dot(rosette,rosette)))) / 0.16;
        rosette *= 0.98 + 0.64 * gemN.z;
        var rose: f32 = length(gemN.xy) * 0.16;
        var spoke: f32 = cos(8.0 * angleOf(rosette) + 2.0 * t - 6.0 * z);
        var glass: f32 = 1.0 - smoothstep(0.131, 0.174, rose);
        var jewel: vec3f = pigment(0.26 + 0.094 * spoke + 0.051 * gemN.z) * (0.084 + 0.48 * gemN.z + 0.47 * spoke * spoke);
        jewel += vec3f(2.48 * ridge(dot(gemN,vec3f(-0.464,0.577,0.67))));
        frame = mix(frame,jewel,glass);
        frame += neon(rose - 0.15, 0.006, -0.477) + neon(rose - 0.079 - 0.043 * spoke, 0.005, -0.113);
        frame += (pigment(-0.447) + vec3f(0.45)) * bell(rose * 36.0) * (1.49 + treble);
        // Inset lancets in the spandrels and divide the glass with crossing lead.
        var pane: vec2f = vec2f(abs(q.x - 0.842), q.y - 0.227);
        var lancet: f32 = max(length(vec2f(pane.x + 0.086, max(0.0, pane.y))) - 0.193, -pane.y - 0.193);
        var fill: f32 = 1.0 - smoothstep(-0.019, 0.0, lancet);
        var lead: f32 = cos(41.0 * pane.x) * cos(33.0 * pane.y);
        var glassLight: vec3f = pigment(0.26 + 0.166 * lead) * (0.35 + 0.43 * shade + 0.29 * lead);
        frame += glass * pigment(0.15) * bell(17.0 * (rose - 0.118)) * ridge(spoke) * 1.82;
        frame += fill * glassLight * smoothstep(0.05, 0.39, abs(lead));
        frame += 0.46 * neon(lancet, 0.006, -0.478);
        var foot: f32 = max(abs(q.x - 0.674) - 0.139, abs(q.y + 0.589) - 0.047);
        frame += neon(foot, 0.006, -0.431) * (0.18 + shade);
        var cutoff: f32 = smoothstep(-0.724, -0.651, q.y);
        var slab: f32 = max(abs(q.y + 0.677) - 0.029, q.x - 0.77);
        var path: f32 = max(abs(q.x - 0.376) - 0.013, abs(q.y + 0.766) - 0.135);
        var floorLight: vec3f = neon(slab, 0.006, 0.082) * (0.26 + 0.65 * bell(5.1 * q.x));
        floorLight += neon(path, 0.004, -0.476) * 0.7;
        var spandrel: f32 = max(max(pane.x - 0.146,abs(pane.y) - 0.227),-arch + 0.066);
        var cornice: f32 = 1.0 - smoothstep(-0.011,0.002,spandrel);
        frame += cornice * (1.0 - fill) * (0.091 + 0.64 * bell(81.0 * (lancet - 0.016))) * pigment(-0.443);
        var floorStep: f32 = max(max(min(q.y,rear.y) + 0.641,-max(q.y,rear.y) - 0.702),q.x - 0.77);
        var stone: f32 = 1.0 - smoothstep(-0.006,0.007,floorStep);
        floorLight += pigment(0.071) * stone * (0.067 + 0.27 * ridge(cos(q.x * 37.0)));
        var housing: f32 = max(stone,max(cornice,max(glass,side)) * cutoff);
        col *= 1.0 - gate * 0.93 * housing;
        col += gate * (1.17 - z) * (frame * cutoff + floorLight);
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            var layerNo: f32 = floor(fract((7.0 * z + advance + 0.25) / 10.0) * 10.0);
            var dustGrid: vec2f = plane * 6.4 + 0.18 * vec2f(cos(t + layerNo), sin(2.0 * t - layerNo));
            var tileSeed: vec3f = vec3f(floor(dustGrid), layerNo);
            var flicker: vec3f = fract(tileSeed * vec3f(0.195, 0.287, 0.417) + vec3f(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3f(8.17, 5.9, 12.4)));
            var speck: vec2f = fract(dustGrid) - vec2f(0.18) - 0.64 * flicker.xy;
            var radiusDust: f32 = 0.034 * (0.43 + 0.86 * flicker.z);
            var blur: f32 = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            var profile: f32 = (length(speck)) / (radiusDust + blur);
            var coverDust: f32 = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            var twinkle: f32 = smoothstep(0.55, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(-0.46) + vec3f(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }
    col += pigment(-0.049) * bell(3.5 * eye.x) * bell(3.8 * eye.y) * 0.15;

    // A vanishing point shared with the nave keeps the incandescent tiles under the piers.
    var run: f32 = 0.57 / max(0.063, -eye.y);
    var tiles: vec2f = vec2f(eye.x * run, 1.31 * run + advance);
    var blurFloor: f32 = 1.0 - smoothstep(0.11, 0.63, length(fwidth(tiles)));
    var edging: vec2f = abs(fract(tiles * vec2f(2.47, 1.0)) - vec2f(0.5));
    var marble: f32 = densityAt(vec2f(tiles.x * 2.02, 0.9301 * run + 0.5 * cos(2.0 * t)));
    var reflection: f32 = bell(3.64 * (abs(tiles.x) - 0.69 + 0.083 * sin(43.0 * marble + t)));
    var gilding: f32 = bell(42.0 * (max(edging.x, edging.y) - 0.42));
    var beam: f32 = bell(6.9 * tiles.x) * (0.29 + 0.29 * cos(14.0 * marble - 3.0 * t));
    var glassFloor: vec3f = pigment(-0.45) * (0.039 + 0.56 * reflection + 0.48 * gilding * blurFloor);
    glassFloor += pigment(0.083) * (beam + 0.26 * marble + (0.09 + 0.2 * treble) * gilding * blurFloor);
    var pavement: f32 = smoothstep(0.065, 0.28, -eye.y) * (1.0 - smoothstep(0.49, 0.82, abs(tiles.x)));
    col = mix(col, glassFloor * (0.52 + marble), 0.75 * pavement);
    var incense: f32 = vaporAt(eye * vec2f(2.0, 1.4) + vec2f(sin(t), 0.41 * cos(2.0 * t)));
    col += pigment(0.16) * bell(14.0 * (abs(eye.x + 0.092 * sin(t)) + eye.y * 0.4 - 0.41)) * incense * 0.29;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
