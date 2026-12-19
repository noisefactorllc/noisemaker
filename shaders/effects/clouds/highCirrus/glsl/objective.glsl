#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
const bool nmExtendedColor = false;

// Linear Display P3 to linear sRGB (D65).
vec3 nmP3Linear(vec3 c) {
    return vec3(dot(c.rg, vec2(1.22493995, -0.224940095)),
                dot(c.rg, vec2(-0.042056822, 1.04205693)),
                dot(c, vec3(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
vec3 nmP3ToWorking(vec3 c) {
    vec3 m = abs(c);
    vec3 decoded = sign(c) * mix(pow((m + vec3(0.055)) / 1.055, vec3(2.4)), m / 12.92, lessThanEqual(m, vec3(0.04045)));
    vec3 rgb = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * mix(1.055 * pow(m, vec3(1.0 / 2.4)) - vec3(0.055), m * 12.92, lessThanEqual(m, vec3(0.0031308)));
}


uniform vec2 fullResolution;
uniform float time;
uniform float phase;
uniform float motion;
uniform float focus;
uniform float aperture;
uniform float tilt;
uniform float rack;
uniform float hueRotation;
uniform sampler2D exposureTex;
out vec4 fragColor;

vec4 loadExposure(vec2 p) {
    return textureLod(exposureTex, clamp(p, vec2(0.5), fullResolution - vec2(0.5)) / fullResolution, 0.0);
}

const float TAU = 6.28318530718;

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

float defocus(vec2 uv, float z, float targetZ) {
    float plane = targetZ + (tilt - 0.5) * (uv.x * 0.77 + uv.y * 0.35);
    return smoothstep(0.015, 0.54, abs(z - plane)) * aperture * 0.023 * fullResolution.y;
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    float sweep = cycle() + 5.3535;
    float targetZ = focus + 0.23 * motion * rack * sin(sweep);
    vec2 projected = coord;
    vec4 baseSample = loadExposure(projected);
    // Pool nearby strata along the same part of the volume.
    vec2 deltaPx = vec2(1.0, 0.0);
    vec4 filtered = baseSample * 1.9;
    float weights = 1.9;
    for (int k = 0; k < 4; k++) {
        vec4 adjacent = loadExposure(projected + deltaPx);
        float dz = abs(adjacent.w - baseSample.w);
        vec3 dc = adjacent.rgb - baseSample.rgb;
        float weight = 1.0 - smoothstep(0.034, 0.17, dot(dc, dc) + 1.36 * dz * dz);
        filtered += weight * adjacent;
        weights += weight;
        deltaPx = vec2(-deltaPx.y, deltaPx.x);
    }
    baseSample = filtered / weights;
    float radius = defocus(uv, baseSample.w, targetZ);
    vec3 accum = baseSample.rgb;
    float total = 1.0;
    // Limit defocus bleed where the lens crosses a foreground silhouette.
    vec2 tap = vec2(0.89, 0.45596);
    for (int i = 0; i < 18; i++) {
        if (radius <= 0.15) { break; }
        float reach = sqrt((float(i) + 0.5) / 18.0) * max(1.0, radius);
        vec2 offset = tap * reach;
        vec4 sampleAt = loadExposure(projected + offset);
        float coc = defocus(uv + offset * (2.0 / fullResolution.y), sampleAt.w, targetZ);
        float d = sampleAt.w - baseSample.w;
        float cover = 1.0 - smoothstep(coc - 0.61, coc + 0.61, reach);
        float w = mix(cover, 1.0, smoothstep(0.0, 0.25, -d) * smoothstep(0.1, 1.0, radius));
        w *= 1.0 - smoothstep(0.08, 0.37, abs(d)) * 0.97;
        accum += w * sampleAt.rgb;
        total += w;
        tap = vec2(-0.737369 * tap.x - 0.67549 * tap.y, 0.67549 * tap.x - 0.737369 * tap.y);
    }
    vec3 c = mix(baseSample.rgb, accum / total, smoothstep(0.15, 1.4, radius));
    vec3 axis = vec3(0.57735026919);
    float a = TAU * (hueRotation / 360.0);
    vec3 shifted = c * cos(a) + cross(axis, c) * sin(a) + axis * dot(axis, c) * (1.0 - cos(a));
    float vignette = 1.0 / (1.0 + 0.054 * dot(uv, uv));
    if (nmExtendedColor) { return vec4(nmP3ToWorking(shifted * vignette), 1.0); }
    return vec4(clamp(shifted * vignette, vec3(0.0), vec3(1.0)), 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
