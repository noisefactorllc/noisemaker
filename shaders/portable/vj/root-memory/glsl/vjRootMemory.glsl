#version 300 es
precision highp float;
precision highp sampler2D;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
uniform sampler2D branchTex;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float crest(float x) {
    float u = clamp(x, 0.0, 1.0);
    float q = u * u * u;
    return q * q;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Continuous caustics in world space keep the reflected pattern attached.
float cascade(vec3 point, float t) {
    vec3 q = point;
    float f = 0.0;
    float a = 0.58;
    for (int i = 0; i < 4; i++) {
        q = q.yzx * 1.73 + sin(q.zxy + t) * 0.91 + vec3(0.81, 1.39, 2.62);
        f += a * dot(sin(q), cos(q.yzx)) * 0.47;
        a *= 0.56;
    }
    return f;
}

vec3 drift(vec3 d, float t, float tint) {
    vec3 v = 2.7 * d + vec3(0.45 * sin(t), 0.28 * cos(t), 0.48 * sin(2.0 * t));
    float a = cascade(v, t);
    float b = cascade(v * 1.86 + a, -t);
    float dust = bell(5.71 * (d.y + 0.53 * a - 0.27 * b));
    vec3 light = pigment(tint + 0.18 * b) * (0.17 + 0.14 * a + 0.48 * dust);
    light += pigment(tint + 0.41 + 0.13 * a) * (0.21 + 0.55 * dust) * (0.34 + b * b);
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        vec2 grid = d.xy * (31.0 + 46.0 * k) + vec2(sin(k + t), cos(t - k)) * (1.21 + k * 0.81);
        vec2 id = floor(grid);
        float seed = fract(dot(id, vec2(0.43521, 0.7813)) + 0.076 * k);
        vec2 off = 0.5 + 0.33 * sin(vec2(131.0, 248.0) * seed);
        vec2 q = fract(grid) - off;
        float sparkle = crest(cos(41.0 * seed - t));
        light += (vec3(0.35) + pigment(tint + seed)) * (0.34 + treble) * sparkle * bell(28.0 * length(q));
    }
    return light;
}

// A local orthonormal frame gives the same ray parameter for every shell.
// Intersect the scaled sphere and transform its normal by the inverse radii.
vec4 jewel(vec4 under, vec3 origin, vec3 ray, vec3 centre, vec3 axis, vec3 across, vec3 radii, float tint, float t) {
    vec3 w = cross(axis, across);
    vec3 p = origin - centre;
    vec3 ro = vec3(dot(p, axis), dot(p, across), dot(p, w)) / radii;
    vec3 rd = vec3(dot(ray, axis), dot(ray, across), dot(ray, w)) / radii;
    float inv = 1.0 / dot(rd, rd);
    float along = -dot(rd, ro) * inv;
    if (along <= 0.0) { return under; }
    vec3 foot = ro + along * rd;
    float disc = 1.0 - dot(foot, foot);
    if (disc <= 0.0) { return under; }
    float chord = sqrt(disc * inv);
    float depth = along - chord;
    if (depth > under.w || depth < 0.0) { return under; }
    vec3 uv = foot - chord * rd;
    vec3 local = uv / radii;
    vec3 n = normalize(local.x * axis + local.y * across + local.z * w);
    float facing = max(0.0, -dot(n, ray));
    vec3 r = reflect(ray, n);
    float view = 1.0 - facing;
    float bend = dot(uv, vec3(2.73, 6.12, 1.82));
    float braid = sin(4.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(13.0 * uv.y - t);
    float groove = bell(9.2 * braid);
    float lint = crest(cos(29.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    float diffuse = 0.53 + 0.43 * dot(n, normalize(vec3(-0.48, 0.83, -0.41)));
    float lamp = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    float sparks = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    vec3 metal = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + treble) * groove + 0.87 * lamp);
    metal += vec3(0.91, 0.88, 1.0) * (0.276 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    return vec4(metal, depth);
}

vec4 bead(vec4 under, vec3 o, vec3 d, vec3 centre, vec3 radii, float tint, float t) {
    return jewel(under, o, d, centre, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), radii, tint, t);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ro = vec3(0.0, 1.26, -3.91);
    vec3 rd = normalize(vec3(p.x, p.y - 0.17, 2.27));
    vec3 col = drift(rd, t, 0.153) * 0.51;
    float attenuation = 1.0;
    if (rd.y < -ro.y * rd.z / 3.91) {
        float z = -ro.y / rd.y;
        vec2 wave = ro.xz + z * rd.xz;
        float ripple = sin(wave.x * 4.51 + wave.y * 17.0 - t) * cos(wave.y * 13.71 + t);
        attenuation = 0.51 + 0.21 * ripple;
        ro = vec3(ro.x, -ro.y, ro.z);
        rd = normalize(vec3(rd.x + 0.04 * ripple, -rd.y + 0.02 * ripple, rd.z));
    }
    vec4 hit = vec4(col, 99.0);
    vec3 halo = vec3(0.0);
    for (int i = 0; i < 63; i++) {
        vec4 bud = texelFetch(branchTex, ivec2(3 * i + 2, 0), 0);
        vec3 offset = cross(rd, bud.xyz - ro);
        float gap2 = dot(offset, offset);
        vec4 origin = texelFetch(branchTex, ivec2(3 * i, 0), 0);
        vec4 dir = texelFetch(branchTex, ivec2(3 * i + 1, 0), 0);
        float k = dir.w;
        halo += pigment(0.063 + 0.061 * k) * bud.w * (1.07 + treble) / (1.0 + 2304.0 * gap2);
        // A sphere about the bud contains the entire tapered branch.
        float size = origin.w;
        if (gap2 > 1.18 * size * size) { continue; }
        vec3 centre = origin.xyz;
        vec3 a = dir.xyz;
        vec3 refAxis = vec3(0.0, 0.0, 1.0);
        if (abs(a.z) > 0.9999) { refAxis = vec3(1.0, 0.0, 0.0); }
        vec3 across = normalize(cross(a, refAxis));
        float r = 0.094 * size;
        hit = jewel(hit, ro, rd, centre, a, across, vec3(0.58 * size, r, r), 0.058 + 0.051 * k, t);
        hit = bead(hit, ro, rd, bud.xyz, vec3(0.029 + 0.014 * treble), 0.857, t);
    }
    vec3 ripples = pigment(0.39) * (0.37 + 0.25 * sin(110.0 * p.y + 2.74 * sin(5.0 * p.x + t) + t));
    float floorY = p.y + 0.56;
    float shiver = sin(13.7 * p.x + 2.89 * cos(14.6 * floorY + t));
    float rings = length(vec2(p.x * 0.661, floorY * 3.89));
    float rootLight = bell(3.0 * rings) * crest(cos(28.0 * rings + shiver - 3.0 * t));
    ripples += pigment(0.131) * (0.47 + treble) * rootLight;
    col = mix(ripples, hit.rgb, attenuation) + halo * attenuation + pigment(0.156) * 0.39 * bell(9.0 * rd.y);
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
