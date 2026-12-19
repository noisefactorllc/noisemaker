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

vec3 turn(vec3 q, float yaw, float pitch) {
    vec2 v = rot(q.xz, yaw);
    return vec3(v.x, rot(vec2(q.y, v.y), pitch));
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
    vec3 perpendicular = cross(ray, axis);
    float gap = dot(p, perpendicular);
    float minor = max(radii.y, radii.z);
    if (gap * gap > dot(perpendicular, perpendicular) * minor * minor) { return under; }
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
    float braid = sin(3.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(8.0 * uv.y - t);
    float groove = bell(9.2 * braid);
    float lint = crest(cos(19.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    float diffuse = 0.53 + 0.43 * dot(n, normalize(vec3(-0.48, 0.83, -0.41)));
    float lamp = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    float sparks = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    vec3 metal = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + 0.16) * groove + 0.87 * lamp);
    metal += vec3(0.91, 0.88, 1.0) * (1.206 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    return vec4(metal, depth);
}

vec4 bead(vec4 under, vec3 o, vec3 d, vec3 centre, vec3 radii, float tint, float t) {
    return jewel(under, o, d, centre, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), radii, tint, t);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ray = normalize(vec3(p, 2.33));
    vec3 rayEye = vec3(0.19 * sin(2.0 * t), 0.69, -3.37);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.37);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float turnAngle = 0.21 * sin(t);
    vec3 o = turn(rayEye, turnAngle, -0.13 + 0.18 * cos(t));
    vec3 d = turn(ray, turnAngle, -0.13 + 0.18 * cos(t));
    // Split the shafts through moving water above the open shell.
    float depth = max(0.27, 1.79 - ray.y * 2.53);
    float u = (p.x + 0.71 * sin(t)) / depth;
    float noise = cascade(ray * vec3(4.1, 5.4, 1.1), t);
    float shaft = cos(14.0 * u + 2.31 * sin(7.3 * u + t) + 1.23 * noise);
    float caustic = crest(cos(37.0 * u + 3.23 * shaft + 3.7 * noise + t));
    vec3 sky = drift(ray * vec3(1.12, 2.13, 0.71), t, 0.621) * 0.61;
    sky += (pigment(0.843) + vec3(0.16)) * (0.068 + 0.064 * shaft + 0.37 * caustic * bell(noise * 2.1)) / (depth * depth + 0.31);
    vec4 hit = vec4(sky, 99.0);
    if (length(cross(o - vec3(0.0, 0.911, 0.37), d)) < 2.43) {
        for (int i = 0; i < 31; i++) {
            float k = float(i) - 15.0;
            float a = 0.087 * k;
            float fan = 0.636 * cos(a) + 0.139 * sin(2.0 * t - 2.61 * a + 0.71 * cos(t - 3.7 * a));
            vec3 axis = vec3(sin(a) * cos(fan), cos(a) * cos(fan), sin(fan));
            vec3 side = vec3(cos(a), -sin(a), 0.0);
            float size = 1.092 - 0.00217 * k * k + 0.077 * 0.18;
            vec3 centre = axis * size + vec3(0.0, 0.0, 0.33 * cos(2.0 * a));
            hit = jewel(hit, o, d, centre, axis, side, vec3(size, 0.128, 0.106), 0.895 + 0.112 * cos(4.0 * a - t), t);
        }
    }
    // The mantle folds up in front of the lower rim of the pearl.
    if (length(cross(o - vec3(0.0, 0.19, -0.61), d)) < 1.57) {
        for (int i = 0; i < 24; i++) {
            float k = float(i) - 11.5;
            float a = k * 0.111;
            float rise = 0.24 + 0.21 * sin(t + 2.11 * a + 0.63 * sin(2.0 * t - 4.7 * a));
            vec3 axis = vec3(sin(a) * cos(rise), sin(rise), -cos(a) * cos(rise));
            vec3 side = vec3(cos(a), 0.0, sin(a));
            hit = jewel(hit, o, d, 0.63 * axis, axis, side, vec3(0.68, 0.124, 0.087), 0.781 + 0.12 * cos(7.0 * a + t), t);
        }
    }
    vec3 centre = vec3(0.177 * sin(2.0 * t), 0.821 + 0.119 * cos(3.0 * t), -0.287 - 0.21 * 0.24);
    vec4 pearl = bead(hit, o, d, centre, vec3(0.447 + 0.1 * 0.18), 0.918, t);
    vec3 col = hit.rgb;
    if (hit.w < 99.0) {
        vec3 offset = centre - (o + d * hit.w);
        float distanceSquared = dot(offset, offset);
        float radius = 0.447 + 0.1 * 0.18;
        float contact = clamp(radius * radius / max(0.001, distanceSquared), 0.0, 1.0);
        col *= 1.0 - 0.81 * contact;
        col += pigment(0.138) * (0.17 + 0.34 * 0.16) * contact * (1.0 - contact);
    }
    if (pearl.w < hit.w) {
        vec3 n = normalize(o + d * pearl.w - centre);
        vec3 refl = reflect(d, n);
        float lobe = crest(dot(refl, normalize(vec3(-0.437, 0.661, -0.42))));
        float light = 0.46 + 0.28 * n.y - 0.21 * n.x;
        col = light * (vec3(0.89) + 0.32 * pigment(0.87 + 0.42 * refl.y)) + vec3(1.9 * lobe);
        col += pearl.rgb * 0.17 + 0.23 * drift(refl, t, 0.83);
    }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
