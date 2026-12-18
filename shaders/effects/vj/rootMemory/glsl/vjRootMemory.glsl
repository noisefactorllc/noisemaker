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

// Compress the long axis of a twig to its radius before the sphere test.
float twigHit(vec3 delta, vec3 rd, vec3 a, float size, float k, float limit) {
    float radius = 0.147 - 0.009 * k;
    float scale = radius / 0.58 - 1.0;
    vec3 origin = delta + (scale * dot(delta, a)) * a;
    vec3 ray = rd + (scale * dot(rd, a)) * a;
    float inv = 1.0 / dot(ray, ray);
    float centre = dot(origin, ray) * inv;
    vec3 foot = origin - centre * ray;
    float disc = radius * radius * size * size - dot(foot, foot);
    if (disc <= 0.0) { return limit; }
    float depth = centre - sqrt(disc * inv);
    if (depth <= 0.0) { return limit; }
    return min(limit, depth);
}

// Resolve a single surface before evaluating its metal and engravings.
vec3 finishCrown(vec3 pos, vec3 ray, int index, float t) {
    int address = 3 * (index / 2);
    vec3 axis = vec3(1.0, 0.0, 0.0);
    vec3 across = vec3(0.0, 1.0, 0.0);
    float tint = 0.857;
    vec3 radii = vec3(1.0);
    vec3 p = vec3(0.0);
    if (index % 2 == 1) {
        vec4 bud = texelFetch(branchTex, ivec2(address + 2, 0), 0);
        radii = vec3(0.033 + 0.021 * treble + 0.023 * bud.w);
        p = pos - bud.xyz;
    } else {
        vec4 origin = texelFetch(branchTex, ivec2(address, 0), 0);
        vec4 dir = texelFetch(branchTex, ivec2(address + 1, 0), 0);
        axis = dir.xyz;
        vec3 refAxis = vec3(0.0, 0.0, 1.0);
        if (abs(axis.z) > 0.9999) { refAxis = vec3(1.0, 0.0, 0.0); }
        across = normalize(cross(axis, refAxis));
        float r = (0.147 - 0.009 * dir.w) * origin.w;
        radii = vec3(0.58 * origin.w, r, r);
        p = pos - origin.xyz;
        tint = 0.058 + 0.051 * dir.w;
    }
    vec3 w = cross(axis, across);
    vec3 uv = vec3(dot(p, axis), dot(p, across), dot(p, w)) / radii;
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
    return metal;
}

// The low address bits select a common ancestor. Group its descendants
// around that bud. Their reach is bounded by the next two lengths plus
// the glow radius. This also contains the stem leading to the ancestor.
vec4 traceCrown(vec3 ro, vec3 rd, vec3 sky, float limit, float t) {
    vec3 col = sky;
    float nearest = limit;
    int index = -1;
    vec3 halo = vec3(0.0);
    for (int groupId = -1; groupId < 8; groupId++) {
        // The first group holds the trunk and its first two generations.
        if (groupId >= 0) {
            vec3 joint = texelFetch(branchTex, ivec2(3 * (7 + groupId) + 2, 0), 0).xyz;
            // 0.762 * (exp(-0.801) + exp(-1.068)) + sqrt(0.15) < 1.
            vec3 miss = cross(rd, joint - ro);
            if (dot(miss, miss) > 1.01) { continue; }
        }
        for (int j = 0; j < 7; j++) {
            int i = j;
            if (groupId >= 0) { i = 8 * (j + 1) - 1 + groupId; }
            vec4 bud = texelFetch(branchTex, ivec2(3 * i + 2, 0), 0);
            vec3 toBud = bud.xyz - ro;
            float depth = dot(rd, toBud);
            vec3 offset = toBud - rd * depth;
            float gap2 = dot(offset, offset);
            vec4 origin = texelFetch(branchTex, ivec2(3 * i, 0), 0);
            float bound = max(0.40, 1.09 * origin.w);
            if (gap2 > bound * bound || depth < -bound || depth > limit + bound) { continue; }
            vec4 dir = texelFetch(branchTex, ivec2(3 * i + 1, 0), 0);
            float k = dir.w;
            float visible = clamp(11.0 * min(depth, limit - depth), 0.0, 1.0) * clamp(10.0 * bud.y + 0.6, 0.0, 1.0);
            visible *= 1.0 - smoothstep(0.048, 0.15, gap2);
            halo += pigment(0.063 + 0.061 * k) * (bud.w * visible / (1.0 + 2304.0 * gap2));
            float radius = 0.033 + 0.021 * treble + 0.023 * bud.w;
            float disc = radius * radius - gap2;
            if (disc > 0.0) {
                float d = depth - sqrt(disc);
                if (d > 0.0 && d < nearest) {
                    nearest = d;
                    index = 2 * i + 1;
                }
            }
            vec3 delta = origin.xyz - ro;
            vec3 perpendicular = cross(rd, delta);
            if (dot(perpendicular, perpendicular) > 0.337 * origin.w * origin.w) { continue; }
            vec3 a = dir.xyz;
            float d = twigHit(delta, rd, a, origin.w, k, nearest);
            if (d < nearest) {
                nearest = d;
                index = 2 * i;
            }
        }
    }
    if (index >= 0) { col = finishCrown(ro + nearest * rd, rd, index, t); }
    return vec4(col + halo * (1.07 + treble) * (1.51 + glow), nearest);
}



void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ro = vec3(0.0, 0.956, -3.91);
    vec3 rd = normalize(vec3(p.x, p.y - 0.207, 2.19));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.91);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 sky = drift(rd, t, 0.153) * 0.51;
    float plane = min(99.0, ro.y / max(0.0001, -rd.y));
    vec2 wave = ro.xz + plane * rd.xz;
    vec4 front = vec4(sky, plane);
    // Bound the near shore by all fork lengths plus the glow radius.
    if (plane == 99.0 || wave.y > -2.81) {
        front = traceCrown(ro, rd, sky, plane, t);
    }
    vec3 col = front.rgb;
    if (plane < 99.0 && front.w >= plane && wave.y < 1.82) {
        float r = length(wave);
        float chop = sin(wave.x * 8.31 + wave.y * 17.0 - t) * cos(wave.y * 13.71 + t);
        float swell = sin(11.7 * r - 3.0 * t + 0.56 * chop);
        float ripple = 0.47 * chop + swell;
        float attenuation = 0.33 + 0.21 * chop + 0.19 * bell(r);
        // A reflection begins at the surface, so a branch in front stays intact.
        vec3 mirror = vec3(wave.x, 0.0, wave.y);
        vec3 bounce = normalize(vec3(rd.x + 0.028 * chop, -rd.y + 0.061 * ripple, rd.z));
        vec4 reflected = traceCrown(mirror, bounce, sky, 99.0, t);
        float light = crest(cos(24.0 * r + 0.81 * chop - 6.0 * t));
        vec3 water = pigment(0.296) * (0.069 + 0.09 * swell + 0.057 * chop);
        water += pigment(0.131) * (0.47 + treble) * light * bell(1.38 * r);
        water += pigment(0.073) * (0.021 + 0.13 * crest(chop)) * bell(2.1 * wave.x);
        float shore = 1.0 - smoothstep(-0.12, 1.82, wave.y);
        // The direct ray missed the wood. Its glow lies in front of the water.
        col = mix(sky, mix(water, reflected.rgb, attenuation), shore) + (front.rgb - sky);
        col += pigment(0.156) * 0.24 * bell(14.0 * (p.y + 0.317)) * shore;
    }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
