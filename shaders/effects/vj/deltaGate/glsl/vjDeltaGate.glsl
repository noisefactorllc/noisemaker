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

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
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

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float densityAt(vec2 p) {
    vec2 a = floor(p);
    vec2 uv = fract(p);
    vec2 u = uv * uv * (vec2(3.0) - 2.0 * uv);
    float b = mix(seedAt(a), seedAt(a + vec2(1.0, 0.0)), u.x);
    float c = mix(seedAt(a + vec2(0.0, 1.0)), seedAt(a + vec2(1.0)), u.x);
    return mix(b, c, u.y);
}

float vaporAt(vec2 p) {
    vec2 q = p;
    float density = 0.0;
    float scale = 0.53;
    for (int j = 0; j < 4; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
vec3 pinlights(vec2 uv, float scale, float t, float tint, float defocus) {
    vec2 q = uv * scale;
    vec2 id = floor(q);
    float depth = seedAt(id);
    float orbit = TAU * seedAt(id + vec2(11.0, 27.0));
    vec2 center = vec2(0.17) + 0.66 * vec2(seedAt(id + vec2(97.0, 0.0)), seedAt(id - vec2(23.0, 79.0)));
    vec2 wind = vec2(cos(orbit + t), sin(orbit + 2.0 * t));
    vec2 delta = fract(q) - center - 0.076 * wind;
    float d = length(delta);
    float dotSize = 0.013 + 0.012 * depth;
    float aperture = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    float normalized = d / aperture;
    float transmission = dotSize / aperture;
    float glint = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    float brightness = 8.0 * depth * depth * depth * glint * transmission * transmission;
    float light = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    float rays = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3(0.32)) * light * brightness;
}

// Project a series of ridges through moving haze. Near spires cross the distant light.
vec3 basin(vec2 uv, float t, float tint, float horizon, float spires) {
    float path = 0.67 * sin(t + 1.17) + 0.14 * cos(2.0 * t);
    vec2 sky = vec2(uv.x + 0.14 * path, uv.y - horizon);
    vec2 airUV = sky;
    if (rigChanged()) { airUV = rigLayerUV(uv, 1.0, 24.0) + vec2(0.14 * path, -horizon); }
    vec2 lamp = airUV - vec2(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    float ray = length(lamp);
    float wisps = vaporAt(airUV * vec2(1.81, 8.14) + vec2(0.32 * cos(t - 1.27 * airUV.y), 0.24 * sin(2.0 * t + 1.93 * airUV.x)));
    float sun = 1.0 - smoothstep(0.146, 0.155, ray);
    vec3 glowColor = pigment(tint + 0.33) + vec3(0.23, 0.12, 0.09);
    vec3 air = pigment(tint) * (0.028 + 0.52 * bell(2.76 * airUV.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(airUV, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, airUV.y);
    if (sky.y > 0.77) { return air; }
    // Follow a viewing ray over the basalt bed, retaining the closest grazing hit.
    float best = 1.0;
    float travel = 4.0;
    float prev = 0.24;
    float lastZ = 0.29;
    vec2 offset = vec2(0.69 * path, 0.17 * sin(t));
    float terrainHeight = 0.0;
    vec3 slopeRay = vec3(uv.x, sky.y + 0.24, 1.0);
    if (rigChanged()) {
        vec3 groundEye = rigOrigin(vec3(offset.x, 0.0, offset.y), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.0);
        slopeRay = rigDirection(vec3(slopeRay.xy * rigFov(), slopeRay.z), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
        offset = groundEye.xz;
        terrainHeight = groundEye.y;
    }
    for (int k = 0; k < 14; k++) {
        float depth = 0.41 + 0.083 * float(k) + 0.0151 * float(k * k);
        vec2 footprint = vec2(uv.x * depth, depth) + offset;
        if (rigChanged()) { footprint = offset + slopeRay.xz * depth; }
        float baseRock = densityAt(footprint * vec2(2.21, 1.44));
        float rough = abs(sin(12.0 * footprint.x + 9.4 * footprint.y + 6.0 * baseRock));
        float reliefY = (0.69 + spires * 0.36) * baseRock + 0.129 * rough - 0.531;
        float gap = (sky.y + 0.24) * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21;
        if (rigChanged()) { gap = terrainHeight + slopeRay.y * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21; }
        if (gap < best) {
            best = gap;
            travel = mix(lastZ, depth, clamp(prev / max(0.0001,prev - gap), 0.0, 1.0));
        }
        if (gap < -0.005) { break; }
        lastZ = depth;
        prev = gap;
    }
    if (best < 0.03) {
        vec2 hit = vec2(uv.x * travel,travel) + offset;
        if (rigChanged()) { hit = offset + slopeRay.xz * travel; }
        vec2 mapUV = hit * vec2(2.21, 1.44);
        float base = densityAt(mapUV);
        float slopeX = densityAt(mapUV + vec2(0.047,0.0)) - base;
        float slopeZ = densityAt(mapUV + vec2(0.0,0.054)) - base;
        vec3 normal = normalize(vec3(-slopeX,0.02,-0.69 * slopeZ));
        float lit = max(0.0,dot(normal,vec3(0.75,0.33,0.57)));
        float strata = densityAt(hit * 11.2 + vec2(travel * 6.0,sky.y * travel * 39.0));
        float fade = smoothstep(0.47,4.9,travel);
        vec3 rock = pigment(tint + 0.073) * (0.059 + 0.14 * strata + 0.26 * fade);
        rock += glowColor * (0.13 + 0.93 * bell(2.3 * ray)) * lit * (strata * 0.65 + 0.19);
        rock += glowColor * 0.35 * bell(91.0 * best) * strata;
        air = mix(air,rock,(1.0 - 0.56 * fade) * (1.0 - smoothstep(-0.006,0.005,best)));
    }
    return air;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;
    windowUV.x = windowUV.x * -1.2;
    p *= 1.13;

    float tilt = 0.54 * sin(t + 0.27);
    vec2 slope = vec2(0.51 * p.x,0.51 * p.y);
    float turn = 0.17 * sin(t) + 0.09 * sin(2.0 * t);
    float scale = 0.9 + 0.23 * sin(2.0 * t);
    float skew = 1.0 / max(0.45,cos(tilt) + slope.x * sin(tilt));
    vec2 face = vec2(p.x,p.y * cos(tilt)) * skew;
    vec2 q = rot(face, turn) * scale;
    vec2 gate = fold(q, 3.0);
    vec2 depthGate = fold(rot(1.19 * face + vec2(0.32 * sin(tilt) * skew,0.0),turn) * scale,3.0);
    float weight = 1.0;
    for (int i = 0; i < 8; i++) {
        float k = float(i);
        q = fold(q, 3.0) * 1.91 - vec2(0.94 + 0.12 * 0.18 + 0.111 * sin(t + 0.71 * k), 0.0);
        q = rot(q, 0.21 * 0.24 + 0.31 * sin(2.0 * t - 0.45 * k + 0.83 * sin(t - 1.36 * k)));
        float d = fold(q, 3.0).x - 0.47;
        float s = q.x - 0.88 * q.y;
        float tint = k * 0.118 + 0.107 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.69 + spark + 0.37 * 0.16) * neon(d, 0.017 + 0.012 * 0.16, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * neon(length(q), 0.035, tint + 0.23);
        weight *= 0.792 * (0.46 + 0.54 * smoothstep(0.009, 0.062, abs(d)));
    }
    float throat = gate.x - 0.194 + 0.098 * sin(3.0 * t) - 0.045 * 0.18;
    col *= smoothstep(0.0, 0.066, throat) * (1.0 - smoothstep(1.22, 1.52, length(gate)));
    col += enamel(throat, 0.046, 0.09, 4.0 * gate.y + t);

    // Receding triangular portals flow out of the central aperture.
    float tunnel = log(max(gate.x, 0.004));
    float lamp = ridge(cos(7.0 * gate.y / (gate.x + 0.003) - 3.0 * t));
    float beam = cell(tunnel * 1.36 - 4.0 * t / TAU);
    col += pigment(0.55) * (0.081 + 0.76 * lamp) * bell(6.0 * beam) * smoothstep(0.02, 0.06, gate.x);
    col += pigment(0.47) * 0.58 * bell(11.0 * throat);

    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += basin(windowUV, t, 0.1, -0.44, 0.69) * transmission;

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2(windowUV.x / -1.2, windowUV.y), 1.0, 2.9) * vec2(-1.2, 1.0); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2(windowUV.x / -1.2, windowUV.y), 1.0, 4.35) * vec2(-1.2, 1.0); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    float jamb = abs(throat - 0.073) - 0.044;
    float channel = abs(cell(gate.y * 10.0)) - 0.23;
    float nick = max(abs(throat - 0.071) - 0.026, channel * 0.08);
    float chase = ridge(cos(13.0 * gate.y + 4.0 * t));
    float deep = throat - gate.x + depthGate.x;
    float sideWall = max(min(throat,deep) - 0.117,0.029 - max(throat,deep));
    float facet = smoothstep(-0.08,0.12,deep - throat);
    float wallZ = clamp((mix(0.117,0.029,facet) - throat) / (abs(deep - throat) + 0.0001) * sign(deep - throat),0.0,1.0);
    float ribs = bell(14.0 * cell(wallZ * 4.0));
    vec3 wallLight = pigment(0.177 + 0.23 * facet) * (0.12 + 0.74 * ribs + 0.65 * chase) * (1.0 - 0.74 * wallZ);
    col = mix(col,wallLight,1.0 - smoothstep(-0.004,0.004,sideWall));
    col *= 0.081 + 0.919 * smoothstep(-0.013, 0.018, jamb);
    col += pigment(0.26) * bell(137.0 * jamb) * (0.58 + 1.6 * chase);
    col += pigment(-0.08) * bell(209.0 * nick) * (0.57 + 2.41 * chase);
    float distant = 0.41 * bell(16.0 * beam) * (1.0 - smoothstep(-0.05, -0.01, throat));
    col += (pigment(0.164) + vec3(0.37)) * distant * smoothstep(0.006, 0.06, gate.x);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
