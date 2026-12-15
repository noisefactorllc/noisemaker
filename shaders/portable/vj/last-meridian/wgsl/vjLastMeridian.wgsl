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
    var moon: vec2f = p - vec2f(0.317 * sin(t), 0.213 + 0.113 * cos(2.0 * t));
    var r: f32 = length(moon);
    var radius: f32 = 0.51 + 0.066 * bass;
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
    var stratus: vec2f = vec2f(2.1 * windPos.x + 0.71 * windPos.y, 5.2 * windPos.y + 0.97 * sin(3.9 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(0.71 * sin(t), 0.97 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.34);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.126), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.544), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // A hot prominence sweeps around the cool rim as the shadow crosses it.
    var ring: f32 = r - radius;
    var flare: f32 = ridge(cos(a - 3.0 * t - 1.8 * mid));
    var storm: f32 = 11.0 * a + 28.0 * ring - 7.0 * t + 1.68 * sin(4.0 * a + 2.0 * t);
    var corona: f32 = ridge(sin(53.0 * a + 2.0 * sin(storm) + 4.0 * t));
    var plume: f32 = ring - (0.021 + 0.093 * pulse(storm)) * (0.45 + flare + 0.21 * mid);
    col += pigment(0.044) * (0.43 + 1.17 * corona + 0.44 * sin(storm)) * exp(-abs(ring) * (6.4 - 2.0 * mid));
    col += pigment(0.522) * (0.21 + 2.31 * flare) * bell(34.0 * plume);
    col += vec3f(4.6 * flare * bell(37.0 * ring));
    var eclipse: f32 = length(moon - vec2f(0.037 * sin(3.0 * t), 0.027 * cos(3.0 * t))) - radius;
    col *= smoothstep(-0.01, 0.0, eclipse);
    col += neon(eclipse, 0.0084, 0.075) * (0.76 + 2.0 * flare);
    var terminator: f32 = relief(rot(moon, -t) * 9.2);
    var dustBand: f32 = bell(21.0 * (eclipse + 0.078)) * terminator;
    col += coldSky * dustBand * (0.114 + 0.55 * flare);
    col += sunlit * (2.1 * flare + 0.196) * threadLight * bell(ring * 3.7);
    col += coldSky * (0.188 * wisps + 0.21 * threadLight) * bell(6.7 * (p.y + 0.008));

    // A segmented armillary crosses the eclipsed rim. Small instruments ride the track.
    var tilt: vec2f = rot(moon, 0.71 + 0.18 * sin(2.0 * t));
    var band: vec2f = tilt * vec2f(0.927, 2.21 + 0.39 * cos(t));
    var path: f32 = angleOf(band);
    var orbit: f32 = length(band) - 0.791;
    var panel: f32 = fract(path * 27.0 / TAU - 12.0 * t / TAU + 0.5) - 0.5;
    var trackBeat: f32 = 0.5 + 0.5 * cos(9.0 * path - 4.0 * t);
    var tab: f32 = 0.059 + 0.066 * trackBeat;
    var bezel: f32 = max(abs(orbit) - tab, 0.172 * (abs(panel) - 0.417));
    var core: f32 = min(bezel, abs(orbit + 0.061) - 0.023);
    var foreground: f32 = 1.0 - smoothstep(-0.043, 0.031, tilt.y) * (1.0 - smoothstep(-0.013, 0.0, eclipse));
    var metal: f32 = relief(11.7 * band);
    var iron: vec3f = coldSky * (0.041 + 0.243 * metal) + sunlit * bell(136.1 * bezel) * (0.319 + 0.67 * flare);
    var notch: f32 = max(abs(orbit + 0.033) - 0.016, 0.113 * (abs(panel) - 0.19));
    var rivet: f32 = length(vec2f(abs(panel) * 0.19 - 0.043, orbit - 0.041));
    iron *= 0.47 + 0.61 * smoothstep(-0.051, 0.023, orbit);
    iron += vec3f(0.71, 0.87, 1.11) * bell(101.4 * notch) * (0.26 + 1.53 * trackBeat);
    iron += sunlit * (0.23 + metal) * bell(89.7 * rivet);
    col = mix(col, iron, foreground * (1.0 - smoothstep(-0.007, 0.004, core)));
    var marker: f32 = length(vec2f(panel * 0.271, orbit));
    col += foreground * sunlit * bell(78.3 * marker) * (0.37 + 1.81 * pulse(3.0 * path + t));
    col += foreground * coldSky * bell(114.1 * (orbit - 0.09)) * (0.331 + 0.741 * metal);

    // Progressively faster ridges pass in front of one another.
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i);
        var x: f32 = p.x * (1.81 + k * 0.337) + 3.14 * k + (1.0 + floor(0.5 * k)) * t + 0.171 * k * sin(t);
        var torus: vec2f = vec2f(cos(x), sin(x));
        var rockPos: vec2f = (2.21 + 0.32 * k) * torus + vec2f(13.73 * k, 7.31 * k);
        var slope: f32 = relief(rockPos) - 0.564;
        var chips: f32 = grit(rockPos * 11.67);
        var bluff: f32 = smoothstep(0.57, 1.93, abs(p.x + 0.132 * sin(t + k)));
        var hill: f32 = (0.57 + 0.103 * bass) * slope + 0.15 * bluff + (chips - 0.5) * 0.034;
        var d: f32 = p.y + 0.171 + k * 0.175 - hill;
        var faceUV: vec2f = rockPos * 3.07 + vec2f(5.3, -11.4) * p.y;
        var rock: f32 = relief(faceUV);
        var facetsLit: f32 = grit(rockPos * 19.07 + vec2f(p.y * 27.4));
        var facet: f32 = smoothstep(0.248, 0.79, rock + (facetsLit - 0.55) * 0.47);
        var density: f32 = 1.0 / (1.0 + k * k * 0.81);
        var slopeFacing: f32 = max(0.0, (grit(rockPos + 0.161 * clamp(moon.x * 3.7, -1.0, 1.0) * vec2f(torus.y, -torus.x)) - grit(rockPos)) * 3.94);
        var litRock: f32 = (0.087 + slopeFacing) * (0.27 + 1.51 * facet) * (0.21 + 0.467 * lightReach);
        var crust: vec3f = coldSky * (0.055 * rock + 0.35 * density) + sunlit * (litRock * (0.16 + bell(13.3 * d)) + 0.139 * density);
        crust += mix(coldSky, sunlit, 0.44) * bell(11.3 * (d + 0.182)) * (0.51 + wisps) * density;
        // Bronze obelisks interrupt the silhouettes. Their inscriptions catch the flare.
        var lanternGrid: f32 = 9.0 * x / TAU;
        var obeliskID: f32 = floor(lanternGrid + 0.5);
        var obelisk: f32 = fract(lanternGrid + 0.5) - 0.5;
        var spire: f32 = ridge(cos(obeliskID * TAU * 4.0 / 9.0 + 4.7 * k));
        var towerTop: f32 = 0.096 + 0.27 * spire;
        var needle: f32 = max(abs(obelisk) - 0.072 + p.y * 0.045, d - towerTop + 0.78 * abs(obelisk));
        var flute: f32 = bell(37.0 * (obelisk - 0.033 * clamp(moon.x * 3.7, -1.0, 1.0)));
        var rune: f32 = ridge(cos(143.0 * p.y + 0.8 * cos(4.0 * t))) * flute;
        var monument: vec3f = crust * (0.43 + 1.8 * flute) + sunlit * spire * (rune + 3.7 * bell(157.0 * (d - towerTop + 0.092)));
        col = mix(col, monument, smoothstep(0.11, 0.63, spire) * (1.0 - smoothstep(-0.005, 0.005, needle)));
        col = mix(crust, col, smoothstep(-0.009, 0.006, d));
        col += sunlit * bell(93.0 * d) * (0.143 + 0.419 * lightReach) * (0.17 + facet + 0.46 * treble);
        col += coldSky * bell(21.1 * d) * (0.111 + 0.198 * density) * (0.32 + wisps);
    }

    // A rocky lip and antennae below the observatory clip the nearest pass.
    var bluffUV: f32 = p.x + 0.44 * cos(t);
    var basalt: f32 = relief(vec2f(bluffUV * 4.61, p.y * 9.61));
    var valley: f32 = p.y + 1.047 - 0.137 * abs(p.x) - 0.31 * (basalt - 0.41);
    var antennaUV: f32 = fract(3.79 * bluffUV + 0.5) - 0.5;
    var mast: f32 = max(abs(antennaUV) - 0.021, valley - 0.114);
    var lip: vec3f = coldSky * (0.013 + 0.073 * basalt) + sunlit * (0.26 + basalt) * bell(166.11 * valley);
    col = mix(col, lip, 1.0 - smoothstep(-0.013, 0.003, min(valley, mast)));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
