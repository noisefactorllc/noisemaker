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

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
vec2 rigLayerUV(vec2 film, float lens, float depth) {
    vec3 right = vec3(1.0, 0.0, 0.0);
    vec3 up = vec3(0.0, 1.0, 0.0);
    vec3 ahead = vec3(0.0, 0.0, -1.0);
    vec3 eye = rigOrigin(vec3(0.0), right, up, ahead, 5.0);
    vec3 ray = rigDirection(vec3(film * rigFov(), -lens), right, up, ahead);
    float slope = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
}

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Smooth lattice field. Integer corner products stay inside exact float range.
float grit(vec2 p) {
    vec2 base = floor(p);
    vec2 f = fract(p);
    f = f * f * (vec2(3.0) - 2.0 * f);
    vec4 u = vec4(base.x) + vec4(0.0, 1.0, 0.0, 1.0);
    vec4 v = vec4(base.y) + vec4(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    vec4 z = (u + vec4(57.0)) * (v + vec4(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

float relief(vec2 p) {
    vec2 q = vec2(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

float bedAt(vec2 q) {
    float wall = smoothstep(0.41, 2.16, abs(q.x + 0.34 * sin(2.31 * q.y)));
    float reef = grit(2.6 * q) + 0.57 * grit(6.9 * q);
    return (0.213 + wall + 0.12 * sin(q.x)) * (0.197 + 0.639 * reef);
}

vec3 terrain(vec3 sky, vec2 p, float t, vec3 lamp, float flash) {
    vec3 ro = vec3(0.13 * sin(2.0 * t), 1.56 + 0.04 * cos(3.0 * t), 0.467 + 0.206 * cos(t));
    vec3 ray = normalize(vec3(p.x, p.y - 0.138, 1.38));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.3);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    if (ray.y > 0.154) { return sky; }
    float d = 0.16;
    float prev = 0.0;
    float gap = 1.0;
    for (int i = 0; i < 46; i++) {
        vec3 samplePos = ro + d * ray;
        gap = samplePos.y - bedAt(samplePos.xz);
        if (gap <= 0.0 || d > 17.0) { break; }
        prev = d;
        d += clamp(0.41 * gap, 0.043 + 0.009 * d, 0.29 + 0.049 * d);
    }
    if (gap > 0.0 || d > 17.0) { return sky; }
    for (int i = 0; i < 5; i++) {
        float midD = 0.5 * (d + prev);
        vec3 q = ro + midD * ray;
        if (q.y > bedAt(q.xz)) { prev = midD; } else { d = midD; }
    }
    vec3 hit = ro + d * ray;
    float stepN = 0.009 + d * 0.0013;
    vec2 e = vec2(stepN, 0.0);
    float dx = bedAt(hit.xz + e) - bedAt(hit.xz - e);
    float dz = bedAt(hit.xz + e.yx) - bedAt(hit.xz - e.yx);
    vec3 n = normalize(vec3(-dx, 2.0 * stepN, -dz));
    vec3 sun = normalize(lamp);
    float shade = smoothstep(-0.17, 0.18, hit.y + 0.71 * sun.y - bedAt(hit.xz + 0.71 * sun.xz));
    float key = max(dot(sun, n), 0.0) * shade;
    float hot = ridge(dot(reflect(ray,n), sun));
    float rim = 1.0 - clamp(dot(n,-ray), 0.0, 1.0);
    float grain = grit(hit.xz * 19.7 + hit.yy * 3.9);
    float fissure = bell(17.0 * cell(8.1 * hit.y + 0.18 * grain + 0.31 * sin(3.1 * hit.x)));
    float polyps = smoothstep(0.57, 0.804, grain);
    float sweep = ridge(cos(1.92 * hit.x + 2.32 * hit.z + 3.0 * t));
    vec3 rock = pigment(0.84) * (0.032 + 0.176 * key + 0.126 * rim) * (0.47 + grain);
    rock += pigment(0.47) * (0.219 + 0.75 * flash) * polyps * sweep * (0.27 + fissure);
    float fog = 1.0 - exp(-0.093 * d);
    vec3 mist = 0.31 * sky + pigment(0.12) * (0.147 + 0.193 * flash);
    return mix(mix(rock, mist, fog), sky, smoothstep(8.1, 16.5, d));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Refracted light and suspended motes pass behind the silhouette.
    vec2 waterUV = p;
    if (rigChanged()) { waterUV = rigLayerUV(p, 1.38, 13.0); }
    vec2 siltUV = p;
    if (rigChanged()) { siltUV = rigLayerUV(p, 1.38, 6.7); }
    float veil = waterUV.x + 0.26 * waterUV.y + 0.21 * sin(3.7 * waterUV.y + 2.0 * t);
    float ray = 8.0 * veil + 1.1 * sin(4.5 * veil - t) - 2.0 * t;
    float shaft = ridge(cos(ray)) + 0.49 * ridge(cos(13.0 * veil + 1.76 * sin(4.5 * veil - t) - 3.0 * t + 0.6 * sin(17.0 * veil + t)));
    vec2 dust = siltUV * 5.0 + vec2(0.34 * sin(2.0 * t + siltUV.y), -8.0 * t / TAU);
    vec2 tile = floor(dust);
    vec2 grain = fract(vec2(tile.x, fract(tile.y * 0.125) * 8.0) * vec2(0.1977, 0.1643));
    grain += vec2(dot(grain, grain.yx + vec2(15.19)));
    float scatter = 18.0 * fract((grain.x + grain.y) * grain.y);
    vec2 mote = fract(dust) - vec2(0.5) - 0.26 * sin(vec2(scatter, 2.3 * scatter));
    float sparks = (1.0 - smoothstep(0.08, 0.237, length(mote))) * bell(length(mote) * (17.0 + 10.0 * sin(scatter))) * ridge(cos(4.0 * scatter - 2.0 * t));
    col = pigment(0.847) * (0.125 + 0.14 * shaft) * bell(1.6 * (waterUV.y - 0.76));
    col += pigment(0.054) * (0.16 * bell(1.57 * length(waterUV)) + (0.34 + 0.37 * 0.16) * sparks);

    // Sun shafts spread from a moving lens on the surface of the water.
    vec2 driftUV = waterUV + vec2(0.21 * sin(t), -0.073 * cos(2.0 * t));
    float depthUV = max(0.15, 1.47 - waterUV.y);
    float beamUV = (waterUV.x - 0.79 + 0.28 * cos(t)) / depthUV;
    float mist = relief(3.7 * driftUV + 0.47 * vec2(cos(t - 2.03 * driftUV.y), sin(2.0 * t + 1.51 * driftUV.x)));
    float shaftField = relief(vec2(6.3 * beamUV, 9.87 + 0.89 * sin(t)));
    float lensLight = smoothstep(0.472, 0.97, shaftField + 0.25 * mist) * bell(0.63 * beamUV);
    vec2 surface = vec2(4.1 * beamUV + 0.46 * cos(t), 7.24 / depthUV + 0.57 * sin(2.0 * t));
    float caustics = relief(surface + vec2(mist, shaftField));
    float laceLight = bell(16.4 * (caustics - 0.528));
    vec3 sunlight = mix(pigment(0.771), vec3(0.89, 0.95, 1.0), 0.233);
    col += sunlight * (0.09 + 1.07 * lensLight + 0.4 * mist) * bell(1.23 * depthUV);
    col += sunlight * (0.26 + 1.42 * lensLight) * laceLight * smoothstep(0.31, 1.16, waterUV.y);
    col += pigment(0.847) * (0.26 + lensLight) * bell((mist - 0.58) * 9.2) * bell(1.8 * waterUV.y);

    col = terrain(col, p, t, vec3(0.871 * sin(t), 1.0, 0.47), lensLight);
    float stroke = 3.0 * t + 0.66 * sin(3.0 * t);
    float surge = pulse(stroke);
    float tilt = 0.471 * cos(t) + 0.17 * sin(3.0 * t);
    vec2 centre = vec2(0.179 * sin(t) - 0.106 * cos(3.0 * t), 0.091 + 0.113 * sin(stroke));
    vec2 lens = rot(p - centre, -0.29 * cos(t));
    float span = 0.537 + 0.171 * surge + 0.113 * 0.18;
    float crest = 0.574 - 0.236 * surge;
    vec3 radii = vec3(span, crest, span);
    vec3 rayBell = vec3(0.0, sin(tilt), cos(tilt));
    vec3 point = vec3(lens.x, lens.y * cos(tilt), -lens.y * sin(tilt));
    vec3 scaled = point / radii;
    vec3 dir = rayBell / radii;
    float proj = dot(dir, scaled);
    float disc = proj * proj + dot(dir, dir) * (1.0 - dot(scaled,scaled));
    float nearRoot = (-proj + sqrt(max(0.0, disc))) / dot(dir,dir);
    float farRoot = (-proj - sqrt(max(0.0, disc))) / dot(dir,dir);
    float closest = -2.0;
    vec3 tentacles = vec3(0.0);
    for (int i = 0; i < 19; i++) {
        float a = TAU * float(i) / 19.0 + 0.21 * sin(2.0 * t);
        float height = (span * sin(a) * sin(tilt) - lens.y) / cos(tilt);
        float lengthArm = 0.831 + 0.241 * sin(3.0 * a - 2.0 * t);
        float reach = height / lengthArm;
        float wave = 8.0 * height - 5.0 * t + a + 1.81 * sin(stroke - 4.07 * height + 2.0 * a);
        float roll = a + (0.71 + 0.41 * 0.24) * height * sin(wave);
        float drift = height * (0.224 * cos(4.1 * height - 2.0 * t + 0.69 * sin(wave)) + 0.189 * 0.24);
        float x = drift + span * (1.0 - 0.611 * reach) * cos(roll);
        float z = span * sin(roll) - height * sin(tilt);
        float radial = lens.x - x;
        float width = (0.011 + 0.007 * sin(4.0 * a)) * (1.0 - 0.73 * reach);
        float roundZ = sqrt(max(0.0, 1.0 - radial * radial / max(0.000004, width * width)));
        float gate = smoothstep(-0.082, 0.0, height) * (1.0 - smoothstep(0.69, 1.0, reach));
        float pulseArm = ridge(cos(wave * 2.0 + a));
        vec3 fiber = pigment(0.231 + 0.18 * sin(a)) * (0.281 + 1.041 * roundZ + 0.379 * z);
        fiber += vec3(0.74 + 0.16) * pulseArm * roundZ;
        if (z > closest && roundZ * gate > 0.12) {
            closest = z;
            tentacles *= 0.41;
        }
        tentacles += fiber * gate * (0.41 * bell(39.0 * radial) + roundZ * 0.74);
    }
    col += tentacles;
    for (int shell = 0; shell < 2; shell++) {
        float depth = mix(farRoot,nearRoot,float(shell));
        vec3 hit = point + rayBell * depth;
        vec3 normal = normalize(hit / (radii * radii) + vec3(0.0,0.0,0.00001));
        float a = atan(hit.x,hit.z + 0.000001);
        float v = hit.y / crest;
        float rim = 0.051 * cos(13.0 * a + 0.631 * sin(stroke));
        float mask = smoothstep(-0.031, 0.024, v - rim) * smoothstep(-0.041, 0.11, disc);
        float ribs = bell(5.11 * sin(8.0 * a + 0.29 * sin(7.7 * v + stroke)));
        float hoop = bell(11.8 * (v - rim));
        float fresnel = 1.0 - abs(dot(normal,rayBell));
        float shimmer = ridge(dot(reflect(-rayBell,normal),normalize(vec3(0.37,0.89,0.27))));
        float vein = bell(9.0 * sin(11.2 * v - 3.0 * t + 0.74 * sin(8.0 * a)));
        vec3 gel = pigment(0.182 + 0.184 * v) * (0.119 + 0.83 * fresnel + 0.873 * ribs);
        gel += pigment(0.029) * (0.18 + 0.471 * vein + 0.61 * ribs) * (0.29 + surge);
        gel += vec3(0.839, 0.728, 1.29) * (hoop + 1.78 * shimmer + fresnel * fresnel * 0.53);
        col = col * (1.0 - 0.29 * mask) + gel * mask * (0.391 + 0.47 * float(shell));
    }
    // Carry linear light and coverage separately until the final resolve.
    col *= 0.86 + 0.26 * glow;
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
