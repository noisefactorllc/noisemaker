#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform float time;
uniform float phase;
uniform float motion;
uniform float rotation;
uniform float width;
uniform float swirl;
uniform float dyeDecay;
uniform float inputDye;
uniform bool resetState;
uniform int seed;
uniform sampler2D velocityTex;
uniform sampler2D dyeTex;
uniform sampler2D predictionTex;
uniform sampler2D forceTex;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float cycle() {
    float a = phase + 0.137 * float(seed - 1);
    if (motion > 0.0) { a += time; }
    return TAU * fract(a);
}

vec2 rotateFrame(vec2 p, float a) {
    return p * cos(a) + vec2(-p.y, p.x) * sin(a);
}

vec3 feed(vec2 p, float s, float t, float breadth) {
    float x = p.x;
    float y = p.y;
    float a = atan(y,x + 0.000001);
    float r = length(p);
    float d = length(p-s*vec2(0.183*sin(t+0.38*sin(t)),0.097*sin(2.0*t)+0.061))-0.109-0.018*sin(6.0*a);
    float h = d / (breadth * (0.0065 + 0.045 * width));
    float gate = 1.0 - smoothstep(0.36,0.476,r);
    float arrival = 3.0*t - (13.1*x*s-4.3*sin(6.1*y)) + 1.21*s;
    float pulse = 0.57 + 0.31*sin(arrival) - 0.12*cos(2.0*arrival+0.65*s);
    float intensity = gate * exp(-h*h) * pulse;
    vec2 direction = s*vec2(0.91*cos(t+0.38*sin(t)),0.78*cos(2.0*t))+1.5*p;
    return vec3(direction * intensity, intensity);
}

// Surface textures use nearest sampling. Interpolate explicitly so even
// a displacement smaller than half a cell transports the fluid.
vec2 flowAt(vec2 p, vec2 size) {
    vec2 q = clamp(p - vec2(0.5), vec2(0.0), size - vec2(1.0));
    ivec2 a = ivec2(floor(q));
    ivec2 b = min(a + ivec2(1), ivec2(size) - ivec2(1));
    vec2 f = fract(q);
    vec2 first = mix(texelFetch(velocityTex, a, 0).xy, texelFetch(velocityTex, ivec2(b.x, a.y), 0).xy, f.x);
    vec2 last = mix(texelFetch(velocityTex, ivec2(a.x, b.y), 0).xy, texelFetch(velocityTex, b, 0).xy, f.x);
    return mix(first, last, f.y);
}

// Reconstruct the collocated transport velocity from the staggered faces.
// The implicit west and south faces have zero normal velocity.
vec2 displacement(vec2 uv) {
    vec2 size = vec2(textureSize(velocityTex, 0));
    vec2 p = uv * size;
    float x = flowAt(p - vec2(0.5, 0.0), size).x;
    float y = flowAt(p - vec2(0.0, 0.5), size).y;
    return vec2(x, y) * min(p, vec2(1.0)) * motion / size;
}

vec3 predictedInk(vec2 p, vec2 size) {
    vec2 q = clamp(p - vec2(0.5), vec2(0.0), size - vec2(1.0));
    ivec2 a = ivec2(floor(q));
    ivec2 b = min(a + ivec2(1), ivec2(size) - ivec2(1));
    vec2 f = fract(q);
    vec3 first = mix(texelFetch(predictionTex, a, 0).rgb, texelFetch(predictionTex, ivec2(b.x, a.y), 0).rgb, f.x);
    vec3 last = mix(texelFetch(predictionTex, ivec2(a.x, b.y), 0).rgb, texelFetch(predictionTex, b, 0).rgb, f.x);
    return mix(first, last, f.y);
}

vec2 roll(vec2 q, vec2 pivot, float radius, float spin) {
    vec2 arm = q - pivot;
    float turn = spin * exp(-dot(arm, arm) / (radius * radius));
    return pivot + rotateFrame(arm, turn);
}

vec3 initialInk(vec2 q, float t) {
    float turn = 0.42 + 0.91 * swirl;
    vec2 p = roll(q, vec2(-0.338, -0.112), 0.091, 3.7 * turn);
    p = roll(p, vec2(0.328, 0.132), 0.128, -4.9 * turn);
    p = roll(p, vec2(-0.157, 0.063 + 0.025 * cos(t)), 0.203, -6.2 * turn);
    p = roll(p, vec2(0.151, -0.043 + 0.031 * sin(t)), 0.168, 5.7 * turn);
    p = roll(p, vec2(0.052, 0.125), 0.076, -3.8 * turn);
    p = roll(p, vec2(-0.034, -0.186), 0.097, 4.3 * turn);
    vec2 bent = mix(q,p,0.2500);
    float leftDye = feed(bent,-1.0,t,2.58).z;
    float rightDye = feed(bent,1.0,t,2.58).z;
    float thread = 0.5 + 0.5 * cos(156.0*bent.y+4.0*sin(26.0*bent.x+t));
    return vec3(leftDye,rightDye,0.37*(leftDye+rightDye)*thread*thread);
}

// Bounded MacCormack correction restores thin tendrils lost in the
// bilinear predictor. The donor cell bounds forbid new extrema.
vec3 transportInk(vec2 coord, vec2 size, vec3 here) {
    vec2 uv = coord / size;
    vec2 delta = displacement(uv);
    vec3 predicted = texelFetch(predictionTex, ivec2(coord), 0).rgb;
    vec3 reversed = predictedInk(coord + delta * size, size);
    vec3 corrected = predicted + 0.47 * (here - reversed);
    ivec2 hi = ivec2(size) - ivec2(1);
    ivec2 p = ivec2(floor(coord - delta * size - vec2(0.5)));
    vec3 a = texelFetch(dyeTex, clamp(p, ivec2(0), hi), 0).rgb;
    vec3 b = texelFetch(dyeTex, clamp(p + ivec2(1, 0), ivec2(0), hi), 0).rgb;
    vec3 c = texelFetch(dyeTex, clamp(p + ivec2(0, 1), ivec2(0), hi), 0).rgb;
    vec3 d = texelFetch(dyeTex, clamp(p + ivec2(1), ivec2(0), hi), 0).rgb;
    return clamp(corrected, min(min(a, b), min(c, d)), max(max(a, b), max(c, d)));
}

vec3 injection(vec2 q, float t, float side) {
    float feedRate = feed(q,side,t,1.0).z;
    float trace = 0.5 + 0.5*cos(159.0*q.y + 115.0*q.x + t);
    return vec3(0.5-0.5*side,0.5+0.5*side,0.69*trace*trace)*feedRate*(0.047 + 0.078*trace);
}

vec4 renderAt(vec2 coord) {
    vec2 size = vec2(textureSize(dyeTex, 0));
    vec4 here = texelFetch(dyeTex, ivec2(coord), 0);
    float t = cycle();
    vec2 q = rotateFrame((coord - 0.5 * size) / min(size.x, size.y), -rotation * PI / 180.0);
    vec3 dye = vec3(0.0);
    if (resetState || here.a < 0.5) {
        dye = initialInk(q, t);
    } else {
        if (motion <= 0.0) { return here; }
        dye = transportInk(coord, size, here.rgb) * mix(1.0, dyeDecay * 0.01, motion);
    }
    vec3 source = injection(q, t, -1.0) + injection(q, t, 1.0);
    if (inputDye > 0.0) {
        vec3 feed = textureLod(forceTex, coord / size, 0.0).rgb;
        source += inputDye * 0.031 * feed.brg;
    }
    dye += source * motion * (vec3(1.0) - dye);
    return vec4(clamp(dye, vec3(0.0), vec3(1.0)), 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
