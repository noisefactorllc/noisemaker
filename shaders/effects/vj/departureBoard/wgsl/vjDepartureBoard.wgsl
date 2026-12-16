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

fn box(v: vec2f, extent: vec2f) -> f32 {
    var q: vec2f = abs(v) - extent;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var centerUV: vec2f = p - vec2f(0.312 * sin(2.0 * t),0.259 + 0.081 * sin(3.0 * t));
    var yaw: f32 = 0.58 * sin(t - 0.29);
    var denom: f32 = max(0.43,cos(yaw) + 0.41 * centerUV.x * sin(yaw));
    var moon: vec2f = vec2f(centerUV.x,centerUV.y * cos(yaw)) / denom;
    var axial: vec2f = (vec2f(sin(yaw),0.0) + 0.41 * centerUV) / denom;
    var r: f32 = length(moon);
    var radius: f32 = 0.27 + 0.066 * bass;
    var a: f32 = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var stars: vec2f = rot(p, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(4.6 * windPos.x + 0.76 * windPos.y, 2.1 * windPos.y + 0.6 * sin(5.08 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(0.76 * sin(t), 0.6 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.51);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.094), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.657), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // The concourse roof and distant departure gantries move in parallax.
    var view: vec2f = vec2f(p.x,p.y + 0.243 - 0.142 * bass);
    for (var bay: i32 = 0; bay < 3; bay++) {
        var rank: f32 = f32(bay);
        var dist: f32 = 1.71 - rank * 0.53;
        var concourse: vec2f = view * dist + vec2f(-0.21 * sin(t),-0.289);
        var span: f32 = abs(concourse.x);
        var xBay: f32 = span - 0.941;
        var support: f32 = abs(xBay + 0.223 * concourse.y) - 0.041;
        var roof: f32 = concourse.y - 0.361 + 0.208 * span;
        var backRoof: f32 = roof + (view.y + 0.208 * abs(view.x)) * 0.137;
        var backSupport: f32 = xBay + 0.223 * concourse.y + (abs(view.x) + 0.223 * view.y) * 0.137;
        var wall: f32 = min(support, abs(roof) - 0.04);
        var brace: f32 = abs(xBay + 0.751 * roof - 0.041) - 0.019;
        var girder: f32 = min(wall, max(brace, abs(roof) - 0.137));
        var steel: f32 = grit(vec2f(19.41 * xBay, 26.1 * roof));
        var strip: f32 = ridge(cos(32.71 * concourse.x - 4.0 * t + rank));
        var metal: vec3f = coldSky * (0.071 + 0.33 * steel) / (0.51 + rank);
        metal += sunlit * (0.32 + strip * 2.97) * bell(94.0 * (roof + 0.031));
        metal += coldSky * (0.77 + 0.49 * steel) * bell(138.31 * girder);
        var side: f32 = min(max(roof - 0.04,-backRoof - 0.04),max(xBay + 0.223 * concourse.y - 0.041,-backSupport - 0.041));
        var bevelD: f32 = min(abs(backRoof + 0.026),abs(backSupport + 0.017));
        var shadow: vec3f = coldSky * (0.074 + 0.11 * steel) + sunlit * (0.19 + strip) * bell(79.0 * bevelD);
        col = mix(col,shadow,1.0 - smoothstep(-0.004,0.004,side));
        col = mix(col,metal,1.0 - smoothstep(-0.004,0.005,girder));
    }
    // Steel trusses taper into the dark roof above the board.
    var roofZ: f32 = 0.87 / max(0.139,view.y);
    var beams: f32 = abs(p.x * roofZ - 0.21 * sin(t));
    var ceilingY: f32 = 0.763 - roofZ + 0.17 * beams;
    var beamX: f32 = cell(2.7 * beams + 0.71 * ceilingY);
    var braceUV: f32 = abs(abs(beamX) + 3.21 * ceilingY - 0.401) - 0.047;
    var roofline: f32 = min(abs(ceilingY) - 0.017, max(braceUV, -ceilingY));
    var roofMetal: vec3f = coldSky * (0.074 + 0.368 * wisps) * (0.39 + 0.71 * beamX);
    roofMetal += sunlit * (0.26 + 0.63 * lightReach) * bell(81.9 * beamX) * bell(61.3 * ceilingY);
    var truss: f32 = sqrt(max(0.0,1.0 - 3.91 * beamX * beamX));
    roofMetal += sunlit * (0.29 + lightReach) * truss * bell(18.0 * (beamX - 0.31 * truss));
    col = mix(col,roofMetal,1.0 - smoothstep(-0.003,0.006,roofline));
    // A wave train folds around the central glass and is refracted inside it.
    var b: f32 = radius + 0.038 * cos(5.0 * t);
    var lens: f32 = 1.0 - smoothstep(-0.009, 0.0, r - b);
    var barrel: f32 = length(moon + 0.174 * axial) - b;
    var wall: f32 = min(r - b,barrel) - 0.027;
    var zCase: f32 = clamp((r - b - 0.027) / max(0.001,r - b - barrel),0.0,1.0);
    var lips: f32 = bell(14.0 * (zCase - 0.137)) + bell(13.0 * (zCase - 0.91));
    var casing: vec3f = coldSky * (0.037 + 0.241 * lips + 0.14 * cos(14.0 * a) * cos(14.0 * a));
    casing += sunlit * (0.22 + 0.97 * lips) * ridge(cos(3.0 * a + t));
    col = mix(col,casing,1.0 - smoothstep(-0.005,0.005,wall));
    var displaced: vec2f = moon * (1.0 - 0.61 * bell(3.1 * (r - b)));
    displaced = mix(displaced, rot(moon, 2.0 * t + 4.0 * r) * 1.274, lens);
    var slot: f32 = floor(22.0 * displaced.x + 0.5);
    var y: f32 = 0.101 * sin(0.271 * slot - 6.0 * t) + 0.084 * cos(0.157 * slot + 4.0 * t);
    var drive: f32 = pulse(0.32 * slot - 5.0 * t + 1.49 * sin(0.64 * slot + 3.0 * t));
    var height: f32 = 0.068 + (0.278 + 0.226 * mid) * drive;
    var d: f32 = box(vec2f(cell(displaced.x * 22.0) / 22.0, displaced.y - y), vec2f(0.012, height));
    var tint: f32 = 0.181 * sin(0.118 * slot + 2.0 * t) + 0.36 * lens;
    var bands: f32 = cell((displaced.y - y) * 24.0 - 3.0 * t / TAU);
    var pillar: f32 = cell(displaced.x * 22.0) / 0.264;
    var drum: f32 = sqrt(max(0.0,1.0 - pillar * pillar));
    col += pigment(tint) * (0.47 + 0.86 * pulse(bands * TAU)) * (1.0 - smoothstep(-0.005,0.002,d)) * (0.18 + 0.77 * drum + 0.57 * bell(11.0 * (pillar - 0.47 * drum)));
    col += neon(d, 0.003 + treble * 0.003, tint);
    col *= 0.261 + 0.739 * smoothstep(b - 0.04, b + 0.047, r);
    col += pigment(0.193) * (0.61 + 0.8 * bass) * bell(12.0 * r);
    col += enamel(r - b, 0.024, 0.49, 5.0 * t + 4.0 * a);
    var glass: f32 = sqrt(max(0.0, 1.0 - r * r / (b * b)));
    var glint: f32 = 0.81 * bell(35.1 * (r - b + 0.066)) * ridge(cos(a - 2.14 + 0.44 * cos(2.0 * t)));
    col += (coldSky * 0.31 * glass + vec3f(1.71 * glint)) * lens;
    // Illuminated minute marks and steel hands behind the clock crystal.
    var link: f32 = abs(abs(moon.x) - 0.57 * b);
    var cable: f32 = max(link - 0.0067, b * 0.71 - moon.y);
    var chain: f32 = bell(7.14 * cell(24.18 * moon.y));
    col = mix(col, coldSky * (0.156 + 0.421 * chain), 1.0 - smoothstep(-0.004, 0.003, cable));
    var bevel: f32 = abs(r - b - 0.012) - 0.01;
    col += sunlit * (0.41 + 0.81 * ridge(cos(3.0 * a + t))) * bell(137.0 * bevel);
    var minute: f32 = a * 36.0 / TAU;
    var hour: f32 = a * 12.0 / TAU;
    var tick: f32 = max(abs(cell(minute)) * 0.179 - 0.017, abs(r - 0.878 * b) - 0.013);
    var bold: f32 = max(abs(cell(hour)) * 0.173 - 0.011, abs(r - 0.784 * b) - 0.024);
    col *= 1.0 - 0.46 * lens;
    col += sunlit * (0.941 + pulse(t + a)) * bell(157.41 * min(tick, bold)) * lens;
    var shortArm: vec2f = rot(moon - 0.021 * axial,t);
    var longArm: vec2f = rot(moon - 0.032 * axial,6.0 * t);
    var hand: f32 = box(shortArm - vec2f(0.0, 0.21 * b), vec2f(0.009, 0.32 * b));
    var seconds: f32 = box(longArm - vec2f(0.0, 0.33 * b), vec2f(0.005, 0.419 * b));
    col += vec3f(1.61, 1.69, 1.83) * bell(181.0 * hand) + pigment(0.557) * 2.71 * bell(144.0 * seconds);
    var hub: vec2f = (moon - 0.033 * axial) / 0.034;
    var hubZ: f32 = sqrt(max(0.0,1.0 - dot(hub,hub)));
    col = mix(col,sunlit * (0.21 + 0.46 * hubZ + 1.61 * bell(7.4 * length(hub - vec2f(-0.27,0.47)))),smoothstep(0.0,0.38,hubZ));
    var normal: vec3f = normalize(vec3f(moon / b + vec2f(yaw,0.0),glass + 0.001));
    var highlight: f32 = ridge(dot(normal,vec3f(-0.61,0.59,0.523)));
    col += vec3f(1.79 * highlight * highlight) * lens;
    var h: f32 = -p.y - 0.243 + 0.142 * bass;
    var z: f32 = 1.0 / (0.097 + max(0.0, h));
    var x: f32 = p.x * z + 0.36 * sin(3.0 * t);
    var groove: f32 = cell(0.92 * z + 7.0 * t / TAU);
    var road: vec3f = neon(groove, 0.013 + 0.023 * treble, 0.22) * (0.3 + pulse(6.0 * x + 5.0 * t));
    road += neon(abs(x) - 1.32, 0.032, 0.492);
    road += pigment(tint) * bell(6.31 * h) * (0.23 + 0.63 * drive);
    road += neon(abs(x) - 0.69, 0.016, 0.12) * (0.53 + 2.0 * ridge(cos(z * 3.6 + 8.0 * t)));
    var deck: f32 = relief(vec2f(8.3 * x, 26.81 * z + 1.61 * cos(2.0 * t)));
    var tile: f32 = min(abs(cell(0.86 * z + 6.0 * t / TAU)), abs(cell(1.62 * x)));
    var lamp: f32 = bell(24.11 * (abs(x) - 1.81)) * bell(7.3 * groove);
    road += coldSky * (0.051 + 0.26 * deck) * (0.33 + 1.11 * drive);
    road += sunlit * (0.139 * bell(13.0 * tile) + 3.71 * lamp) * (0.31 + deck);
    road += pigment(tint) * (0.16 + 0.53 * deck) * bell(4.1 * h) * pulse(67.3 * p.x + 1.18 * deck);
    var stepY: f32 = cell(1.07 * z + 8.0 * t / TAU);
    var tracks: f32 = abs(abs(x) - 0.497);
    var sleeper: f32 = max(abs(stepY) - 0.111, abs(x) - 0.733);
    road = mix(road, coldSky * (0.067 + 0.27 * deck), 1.0 - smoothstep(-0.007, 0.008, sleeper));
    road += sunlit * (0.19 + 0.91 * deck) * bell(76.17 * tracks) * smoothstep(0.0, 0.174, h);
    col = mix(col, road, smoothstep(-0.003, 0.015, h));
    col += pigment(0.114) * 0.32 * bell(h * 25.0);
    // The near platform projects past the signal gantries.
    var rail: f32 = max(abs(p.x), 0.071);
    var ledge: f32 = (p.y + 0.241 - 0.142 * bass) / rail + 0.44;
    var railUV: f32 = 1.67 / rail + 6.0 * t / TAU;
    var platform: f32 = max(abs(ledge) - 0.061, 0.17 - rail);
    var post: f32 = max(abs(cell(railUV)) - 0.059, abs(ledge - 0.374) - 0.374);
    var signal: f32 = max(abs(cell(railUV)) - 0.093, abs(ledge - 0.714) - 0.143);
    var guard: f32 = min(platform, min(post, signal));
    var warning: f32 = bell(11.2 * cell(railUV * 5.0 + 4.14 * ledge - 2.0 * t / TAU));
    var steel: vec3f = coldSky * (0.027 + 0.171 * deck) + sunlit * 0.73 * warning * bell(14.9 * ledge);
    var postU: f32 = cell(railUV) / 0.061;
    var postZ: f32 = sqrt(max(0.0,1.0 - postU * postU));
    steel += coldSky * (0.37 * postZ + 0.38 * bell(6.1 * (postU + 0.51 * postZ)));
    var signalUV: vec2f = vec2f(cell(railUV),ledge - 0.743) / 0.063;
    var signalZ: f32 = sqrt(max(0.0,1.0 - dot(signalUV,signalUV)));
    steel += pigment(0.49 + 0.16 * drive) * (1.43 + 1.27 * drive) * signalZ;
    steel += vec3f(1.86 * bell(7.4 * length(signalUV - vec2f(-0.33,0.45))));
    var lightBox: f32 = length(vec2f(cell(railUV), ledge - 0.743));
    steel += sunlit * 0.47 * bell(71.18 * (lightBox - 0.063));
    steel += coldSky * (0.26 + deck) * bell(126.71 * guard);
    steel += coldSky * 0.23 * bell(21.31 * (cell(railUV) + 0.037));
    col = mix(col, steel, smoothstep(0.18, 0.63, rail) * (1.0 - smoothstep(-0.009, 0.007, guard)));

    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
