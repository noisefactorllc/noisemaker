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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ray = normalize(vec3(p, 2.23));
    vec3 rayEye = vec3(0.38 * sin(2.0 * t), -0.21 - 0.34 * cos(t), -3.03);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.03);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float yaw = 0.22 * sin(t) + 0.16 + 0.081 * cos(3.0 * t + 0.24);
    vec3 o = turn(rayEye, yaw, 0.32 + 0.321 * sin(2.0 * t));
    vec3 d = turn(ray, yaw, 0.32 + 0.321 * sin(2.0 * t));
    vec3 col = drift(ray * vec3(1.8, 0.68, 1.17), t, 0.067) * 0.238;
    float beam = (p.x + 0.93 * cos(t)) / max(0.37, 1.78 - p.y);
    float haze = cascade(ray * vec3(3.7, 1.4, 2.3), t);
    float filament = crest(cos(11.7 * beam + 2.7 * haze + 1.77 * sin(5.1 * beam + t)));
    col += pigment(0.914 + 0.087 * haze) * (0.17 + 0.66 * filament) * bell(1.07 * (1.36 - p.y));
    // Accumulate iridescence through the curved bell and the spiral of tentacles.
    float tr = 1.0;
    vec3 light = vec3(0.0);
    float wave = 0.59 + 0.13 * sin(3.0 * t) + 0.27 * 0.18;
    // The bell and curling arms have compact support. Skip empty space
    // before evaluating either set of angular harmonics.
    float radialLimit = wave + 0.62;
    // Bound the integration interval by the cylinder, retaining the sample grid.
    float den = max(0.0000001, dot(d.xz, d.xz));
    float centre = -dot(o.xz, d.xz) / den;
    vec2 nearPoint = o.xz + centre * d.xz;
    float delta = radialLimit * radialLimit - dot(nearPoint, nearPoint);
    float span = sqrt(max(0.0, delta) / den);
    int first = int(clamp(floor((centre - span - 1.43) / 0.048), 0.0, 61.0));
    float last = min(4.85, centre + span);
    if (delta < 0.0) { last = 0.0; }
    // Clip the cylinder against the vertical extent of the volume as well.
    if (abs(d.y) > 0.00001) {
        float low = (-1.89 - o.y) / d.y;
        float high = (1.38 - o.y) / d.y;
        first = max(first, int(clamp(floor((min(low, high) - 1.43) / 0.048), 0.0, 72.0)));
        last = min(last, max(low, high));
    }
    vec3 tissue = pigment(0.841) * (0.23 + 0.39 * 0.24);
    vec3 heartLight = pigment(0.204) * (0.96 + 0.18);
    for (int i = first; i < 72; i++) {
        float z = 1.43 + 0.048 * float(i);
        if (z > last) { break; }
        vec3 q = o + z * d;
        if (q.y > 1.38 || q.y < -1.89 || dot(q.xz, q.xz) > radialLimit * radialLimit) { continue; }
        float ring = length(q.xz);
        float support = 1.0 - smoothstep(radialLimit - 0.26, radialLimit, ring);
        support *= smoothstep(-1.89, -1.47, q.y) * (1.0 - smoothstep(0.87, 1.38, q.y));
        vec3 offset = q - vec3(0.0, 0.17, 0.0);
        float heart = 0.146 / (1.0 + 41.0881 * dot(offset, offset));
        float shell = 0.0;
        float tails = 0.0;
        vec3 radiance = heartLight * heart;
        float a = atan(q.x, q.z + 0.00001);
        float radial = smoothstep(0.027, 0.26, ring);
        float colour = radial * sin(a * 3.0 + 3.2 * min(0.0, q.y) + t);
        vec3 ink = pigment(0.123 + 0.16 * colour) + tissue;
        // Only the translucent lip overlaps the first turn of the helix.
        if (q.y > -0.29) {
            float lip = wave + 0.06 * cos(11.0 * a + 2.0 * t + 2.1 * q.y) * radial;
            float cap = length(vec2(ring, 1.38 * q.y)) - lip;
            float skin = bell(21.0 * cap) * smoothstep(-0.18, 0.018, q.y);
            float threads = crest(cos(16.0 * a + 2.7 * q.y + 0.51 * sin(t))) * radial;
            vec3 normal = vec3(q.x, 1.9044 * q.y, q.z);
            float rim = bell(4.6 * dot(d, normal) / max(length(normal), 0.01));
            float edge = bell(44.0 * cap) * bell(16.0 * q.y) * smoothstep(-0.29, -0.12, q.y);
            shell = skin * (0.041 + 0.16 * threads + 0.126 * rim) + 0.18 * edge;
            vec3 nacre = ink * (0.53 + 0.93 * rim) + vec3(0.18, 0.57, 0.93) * (threads + edge) * (1.43 + 0.16);
            radiance += shell * nacre;
        }
        if (q.y < 0.0) {
            float y = q.y;
            vec2 trail = q.xz + y * vec2(0.267 * cos(4.2 * y + t), 0.232 * sin(4.7 * y + 2.0 * t + 0.86 * cos(t - 2.61 * y)));
            float az = atan(trail.y, trail.x + 0.00001);
            float arm = length(trail) - (wave + 0.21 * sin(3.1 * y + 2.0 * t + 0.93 * sin(t - 3.73 * y))) * exp(0.69 * y);
            float vein = 0.153 * sin(6.0 * az + 4.71 * y - t) * smoothstep(0.016, 0.142, length(trail));
            float silk = bell(581.0 * (arm * arm + vein * vein));
            tails = 0.37 * silk * (1.0 - smoothstep(-0.16, 0.0, y)) * smoothstep(-1.87, -1.24, y);
            float pulse = crest(cos(11.0 * y + 3.0 * t + 2.0 * az)) * smoothstep(0.03, 0.24, length(trail));
            radiance += tails * (ink * (0.87 + 0.98 * pulse) + vec3((0.29 + 0.16) * pulse));
        }
        float density = (shell + tails + heart) * support;
        light += tr * support * radiance;
        tr *= 1.0 - min(0.79, density);
    }
    col = col * tr + light + pigment(0.171) * 0.071 * bell(2.61 * length(p));
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
