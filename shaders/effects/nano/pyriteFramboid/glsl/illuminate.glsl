#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
const bool nmExtendedColor = false;

// Extend the highlight shoulder smoothly above diffuse white.
vec3 nmHighlight(vec3 light) {
    vec3 excess = max(light - vec3(1.0), vec3(0.0));
    return sqrt(vec3(1.0) + excess * (excess / (vec3(1.0) + excess))) - vec3(1.0);
}


uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float relief;
uniform float motion;
uniform float detector;
uniform float azimuth;
uniform float stain;
uniform sampler2D surfaceTex;
out vec4 fragColor;

vec4 loadSurface(vec2 p) {
    return texelFetch(surfaceTex, ivec2(clamp(p, vec2(0.0), fullResolution - vec2(1.0))), 0);
}

const float TAU = 6.28318530718;

vec2 rot(vec2 p, float angleRad) {
    return cos(angleRad) * p + sin(angleRad) * vec2(-p.y, p.x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

float heightAt(vec2 p) {
    return loadSurface(p).x;
}

vec4 renderAt(vec2 coord) {
    vec4 mat = loadSurface(coord);
    float h = mat.x;
    float leftZ = heightAt(coord - vec2(1.0, 0.0));
    float rightZ = heightAt(coord + vec2(1.0, 0.0));
    float downZ = heightAt(coord - vec2(0.0, 1.0));
    float upZ = heightAt(coord + vec2(0.0, 1.0));
    float scaleZ = (0.025 + 0.19 * relief) * fullResolution.y * zoom;
    vec2 slope = vec2(leftZ - rightZ, downZ - upZ) * scaleZ;
    vec3 normal = normalize(vec3(slope, 1.0));
    float t = cycle();
    float a = TAU * azimuth + 0.38 * cos(t + 4.8375);
    vec2 dir = vec2(cos(a), sin(a));
    vec3 beam = normalize(vec3(dir, 0.68));
    float shadow = 0.0;
    float cavity = 0.0;
    float ridge = 0.0;
    float spread = max(1.0, 0.006 * fullResolution.y * zoom);
    for (int i = 0; i < 5; i++) {
        float level = float(i);
        float radius = spread * (1.0 + 1.6 * level * level);
        vec2 ray = rot(dir, level * 2.39996) * radius;
        float delta = heightAt(coord + ray) - h;
        float gain = scaleZ / radius;
        cavity += clamp(delta * gain, 0.0, 1.0);
        ridge += clamp(-delta * gain, 0.0, 1.0);
        shadow = max(shadow, clamp((heightAt(coord + dir * radius) - h) * gain - 0.4, 0.0, 1.0));
    }
    // Sample the penumbra over the relief, including the contact zone.
    float occult = 0.0;
    for (int j = 0; j < 8; j++) {
        float tap = float(j) + 1.0;
        float r = max(1.0, spread * 0.45 * tap * tap);
        vec2 side = vec2(-dir.y, dir.x);
        float nearZ = heightAt(coord + dir * r + side * (r * 0.21 * sin(3.8 * tap)));
        occult += smoothstep(0.21, 1.08, (nearZ - h) * scaleZ / r);
    }
    float dark = exp(-cavity * 0.29 - 0.21 * shadow - 0.208 * occult);
    float curvature = clamp((4.0 * h - leftZ - rightZ - downZ - upZ) * 0.5 * scaleZ, 0.0, 1.0);
    float edge = (1.0 - normal.z) * 0.42 + 0.11 * ridge + 0.46 * curvature;
    float diffuse = 0.32 + 0.77 * max(0.0, dot(normal, beam));
    float specular = pow(max(dot(normal, normalize(beam + vec3(0.0, 0.0, 1.0))), 0.0), 24.0);
    float glint = pow(max(dot(normal, normalize(vec3(dir * 0.38, 1.0))), 0.0), 96.0);
    float luma = (0.105 + 1.19 * h) * (diffuse * mat.y + 0.29 * specular + (1.0 - mat.w) * 0.64 * glint);
    float y = max(0.0, (luma + edge * detector) * dark);
    vec3 pigment = mix(vec3(0.66808, 1.09914, 1.08905), vec3(1.87385, 1.26584, 0.61166), smoothstep(0.02, 0.98, mat.z));
    pigment = mix(vec3(0.18327, 0.27183, 0.50516), pigment, smoothstep(0.0, 0.54, y));
    vec3 tint = mix(vec3(1.0), pigment, stain);
    float white = smoothstep(0.71, 1.35, y);
    vec3 c = vec3(1.0) - exp(-y * 1.78 * mix(tint, vec3(1.1), 0.48 * white));
    c += vec3(0.11 * detector * edge * dark);
    if (nmExtendedColor) { return vec4(c + nmHighlight(y * 1.78 * mix(tint, vec3(1.1), 0.48 * white)), h); }
    return vec4(clamp(c, vec3(0.0), vec3(1.6)), h);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
