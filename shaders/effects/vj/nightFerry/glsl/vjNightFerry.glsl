#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float hue;
uniform float glow;
out vec4 fragColor;
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const float TAU = 6.28318530718;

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
    vec3 v = 2.7 * d + vec3(0.19 * sin(2.0 * t + 1.56 * d.y), 0.28, 0.57 * sin(t - 1.83 * d.x));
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
        light += (vec3(0.35) + pigment(tint + seed)) * (0.34 + 0.16) * sparkle * bell(28.0 * length(q));
    }
    return light;
}

// A local orthonormal frame gives the same ray parameter for every shell.
// Intersect the scaled sphere and transform its normal by the inverse radii.
vec4 jewel(vec4 under, vec3 origin, vec3 ray, vec3 centre, vec3 axis, vec3 across, vec3 radii, float tint, float t) {
    vec3 w = cross(axis, across);
    vec3 p = origin - centre;
    // The longest semi-axis bounds the whole surface. Reject rays
    // outside that sphere before entering the ellipsoid frame.
    vec3 miss = cross(p, ray);
    float bound = max(radii.x, max(radii.y, radii.z));
    if (dot(miss, miss) > bound * bound) { return under; }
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
    float braid = sin(2.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(3.0 * uv.y - t);
    float groove = bell(9.2 * braid);
    float lint = crest(cos(13.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    float diffuse = 0.53 + 0.43 * dot(n, normalize(vec3(-0.48, 0.83, -0.41)));
    float lamp = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    float sparks = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    vec3 metal = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + 0.16) * groove + 0.87 * lamp);
    metal += vec3(0.91, 0.88, 1.0) * (0.558 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    return vec4(metal, depth);
}

float wave(vec2 q, float t) {
    float a = sin(2.6 * q.x + 4.8 * q.y - 3.0 * t + sin(2.36 * q.x + t));
    float b = cos(1.4 * q.y - 1.3 * q.x + t + 0.4 * sin(4.1 * q.y + t));
    return (0.13 + 0.11 * 0.18) * b + 0.062 * a + 0.019 * sin(16.0 * q.y + 4.3 * q.x - 6.0 * t + a);
}

vec3 glint(vec3 d, float t) {
    float r = abs(d.y + 0.094 * sin(7.0 * d.x - 3.0 * d.z + t));
    float f = cascade(vec3(4.0, 1.31, 3.7) * d, t);
    float bars = crest(sin(37.0 * d.x + 15.0 * d.z + 2.97 * f + t));
    float tide = cos(7.0 * d.x - 8.0 * d.z + t);
    return (pigment(0.155 + 0.127 * f) * (0.21 + 1.48 * bars) + pigment(0.031) * (0.49 + 0.42 * tide)) * bell((3.1 + 1.38 * tide) * r);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ro = vec3(0.198 * sin(t), 1.17 + 0.16 * cos(2.0 * t), -3.8);
    vec3 rd = normalize(vec3(p.x + 0.18 + 0.05 * cos(2.0 * t), p.y - 0.227, 1.61));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.8);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 col = vec3(0.0);
    if (rd.y > -0.13) { col = 0.39 * drift(rd, t, 0.268) + glint(rd, t); }
    float limit = 200.0;
    vec3 contact = ro;
    vec3 bounceRay = rd;
    if (rd.y < -0.005) {
        limit = -ro.y / rd.y;
        float a = limit;
        for (int i = 0; i < 5; i++) {
            vec2 q = ro.xz + a * rd.xz;
            a = mix(a, (wave(q, t) - ro.y) / rd.y, 0.32);
        }
        vec2 q = ro.xz + a * rd.xz;
        float eps = 0.006 + 0.002 * a;
        vec2 e = vec2(eps, 0.0);
        vec3 n = normalize(vec3(wave(q - e, t) - wave(q + e, t), 2.0 * eps, wave(q - e.yx, t) - wave(q + e.yx, t)));
        contact = ro + a * rd;
        bounceRay = reflect(rd, normalize(mix(vec3(0.0, 1.0, 0.0), n, 0.23)));
        vec3 refl = reflect(rd, n);
        vec3 deep = glint(refl, t) + 0.36 * drift(refl, t, 0.156);
        deep += pigment(0.488) * crest(cos(17.4 * q.x + 4.31 * q.y + 5.83 * n.z - t)) * (0.31 + 0.16);
        col = mix(col, deep, smoothstep(0.0, 0.13, -rd.y));
        limit = a;
    }
    // The current is a braid of silver and blue glass, crossing above the waves.
    vec4 hit = vec4(col, limit);
    vec4 reflection = vec4(col, 100.0);
    // A ray that clears the highest crest before reaching the nearest
    // segment cannot see the braid.
    float nearZ = 2.71 - 3.99 - 0.36 - ro.z;
    bool direct = (!rigChanged() || rd.z > 0.001) && ro.y + (rd.y / rd.z) * nearZ < 2.33 && limit * rd.z > nearZ;
    bool bounced = limit < 13.0 && bounceRay.y > 0.0;
    for (int i = 0; i < 40; i++) {
        if (!direct && !bounced) { break; }
        float k = float(i);
        float a = k * TAU / 40.0 + 0.17 * sin(t - k * TAU / 20.0);
        float b = 3.0 * a + 2.0 * t + 0.96 * sin(t - 2.0 * a) + 0.53 * 0.24;
        vec3 centre = vec3(3.22 * sin(a), 1.17 + 0.79 * cos(b), 2.71 + 3.99 * cos(a));
        vec3 axis = normalize(vec3(3.22 * cos(a), -2.37 * sin(b), -3.99 * sin(a)));
        vec3 side = normalize(cross(axis, vec3(0.0, 1.0, 0.0)));
        float r = 0.174 + 0.071 * sin(2.0 * b) + 0.086 * 0.18;
        vec3 radii = vec3(0.36, r, 1.13 * r);
        float tint = 0.142 + 0.147 * cos(b);
        if (direct) { hit = jewel(hit, ro, rd, centre, axis, side, radii, tint, t); }
        // Reuse the same segment on the reflected ray from the displaced water.
        if (bounced && hit.w >= limit) {
            reflection = jewel(reflection, contact, bounceRay, centre, axis, side, radii, tint, t);
        }
    }
    col = hit.rgb;
    if (hit.w >= limit && reflection.w < 100.0) {
        float fresnel = 0.51 + 0.42 * crest(1.0 + rd.y);
        float fade = (1.0 - smoothstep(8.0, 13.0, limit)) * exp(-0.091 * reflection.w);
        col = mix(col, reflection.rgb, fresnel * fade);
    }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
