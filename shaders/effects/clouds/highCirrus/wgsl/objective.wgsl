const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
fn nmP3ToWorking(c: vec3f) -> vec3f {
    var m: vec3f = abs(c);
    var decoded: vec3f = sign(c) * select(pow((m + vec3f(0.055)) / 1.055, vec3f(2.4)), m / 12.92, m <= vec3f(0.04045));
    var rgb: vec3f = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * select(1.055 * pow(m, vec3f(1.0 / 2.4)) - vec3f(0.055), m * 12.92, m <= vec3f(0.0031308));
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> phase: f32;
@group(0) @binding(3) var<uniform> motion: f32;
@group(0) @binding(4) var<uniform> focus: f32;
@group(0) @binding(5) var<uniform> aperture: f32;
@group(0) @binding(6) var<uniform> tilt: f32;
@group(0) @binding(7) var<uniform> rack: f32;
@group(0) @binding(8) var<uniform> hueRotation: f32;
@group(0) @binding(9) var exposureSampler: sampler;
@group(0) @binding(10) var exposureTex: texture_2d<f32>;

fn loadExposure(p: vec2f) -> vec4f {
    return textureSampleLevel(exposureTex, exposureSampler, clamp(p, vec2f(0.5), fullResolution - vec2f(0.5)) / fullResolution, 0.0);
}

const TAU: f32 = 6.28318530718;

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

fn defocus(uv: vec2f, z: f32, targetZ: f32) -> f32 {
    var plane: f32 = targetZ + (tilt - 0.5) * (uv.x * 0.77 + uv.y * 0.35);
    return smoothstep(0.015, 0.54, abs(z - plane)) * aperture * 0.023 * fullResolution.y;
}

fn renderAt(coord: vec2f) -> vec4f {
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var sweep: f32 = cycle() + 5.3535;
    var targetZ: f32 = focus + 0.23 * motion * rack * sin(sweep);
    let projected = coord;
    var baseSample: vec4f = loadExposure(projected);
    // Pool nearby strata along the same part of the volume.
    var deltaPx = vec2f(1.0, 0.0);
    var filtered = baseSample * 1.9;
    var weights = 1.9;
    for (var k = 0; k < 4; k++) {
        let adjacent = loadExposure(projected + deltaPx);
        let dz = abs(adjacent.w - baseSample.w);
        let dc = adjacent.rgb - baseSample.rgb;
        let weight = 1.0 - smoothstep(0.034, 0.17, dot(dc, dc) + 1.36 * dz * dz);
        filtered += weight * adjacent;
        weights += weight;
        deltaPx = vec2f(-deltaPx.y, deltaPx.x);
    }
    baseSample = filtered / weights;
    var radius: f32 = defocus(uv, baseSample.w, targetZ);
    var accum: vec3f = baseSample.rgb;
    var total: f32 = 1.0;
    // Limit defocus bleed where the lens crosses a foreground silhouette.
    var tap: vec2f = vec2f(0.89, 0.45596);
    for (var i: i32 = 0; i < 18; i++) {
        if (radius <= 0.15) { break; }
        var reach: f32 = sqrt((f32(i) + 0.5) / 18.0) * max(1.0, radius);
        var offset: vec2f = tap * reach;
        var sampleAt: vec4f = loadExposure(projected + offset);
        var coc: f32 = defocus(uv + offset * (2.0 / fullResolution.y), sampleAt.w, targetZ);
        var d: f32 = sampleAt.w - baseSample.w;
        var cover: f32 = 1.0 - smoothstep(coc - 0.61, coc + 0.61, reach);
        var w: f32 = mix(cover, 1.0, smoothstep(0.0, 0.25, -d) * smoothstep(0.1, 1.0, radius));
        w *= 1.0 - smoothstep(0.08, 0.37, abs(d)) * 0.97;
        accum += w * sampleAt.rgb;
        total += w;
        tap = vec2f(-0.737369 * tap.x - 0.67549 * tap.y, 0.67549 * tap.x - 0.737369 * tap.y);
    }
    var c: vec3f = mix(baseSample.rgb, accum / total, smoothstep(0.15, 1.4, radius));
    var axis: vec3f = vec3f(0.57735026919);
    var a: f32 = TAU * (hueRotation / 360.0);
    var shifted: vec3f = c * cos(a) + cross(axis, c) * sin(a) + axis * dot(axis, c) * (1.0 - cos(a));
    var vignette: f32 = 1.0 / (1.0 + 0.054 * dot(uv, uv));
    if (nmExtendedColor) { return vec4f(nmP3ToWorking(shifted * vignette), 1.0); }
    return vec4f(clamp(shifted * vignette, vec3f(0.0), vec3f(1.0)), 1.0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
