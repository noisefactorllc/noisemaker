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
uniform sampler2D pathTex;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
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
    for (int j = 0; j < 5; j++) {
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

// A broken skyline, recessed floors and scattered windows.
vec3 district(vec3 sky, vec2 view, float t, float tint, float columns, float size) {
    vec3 scene = sky;
    for (int k = 0; k < 3; k++) {
        float depth = float(k);
        float x = (view.x + (0.055 + 0.06 * depth) * sin(t)) * columns / (1.0 + depth) + depth * 17.2;
        float id = floor(x);
        float r = seedAt(vec2(id, depth + 37.0));
        float q = seedAt(vec2(id, depth + 65.0));
        float h = size * (0.13 + r * r) * (0.45 + 0.77 * smoothstep(0.55, 1.5, abs(view.x)));
        float y = view.y + 0.135 * depth + 0.028 * q;
        float u = fract(x) - 0.5;
        float edge = max(y - h + 0.058 * step(0.17, abs(u)), (abs(u) - 0.33 - 0.11 * q) * (1.0 + depth) / columns);
        float tower = max(y - h - 0.129 * q, abs(u + 0.138) * (1.0 + depth) / columns - 0.007);
        float shape = min(edge, tower);
        vec2 cells = vec2(x * 5.0, y * (33.0 - 6.0 * depth));
        vec2 slot = abs(fract(cells) - vec2(0.5));
        float windows = smoothstep(0.58, 0.88, seedAt(floor(cells))) * (1.0 - smoothstep(0.217, 0.41, max(slot.x, slot.y)));
        float sideLit = smoothstep(0.08, 0.113, u);
        vec3 stone = pigment(tint - 0.11) * (0.067 + 0.26 * sideLit * q) * (1.0 - 0.37 * depth);
        stone += pigment(tint + 0.089) * (0.41 + 0.71 * r) * windows;
        float beacon = bell(73.0 * length(vec2((u + 0.138) / columns, y - h - 0.129 * q)));
        scene = mix(scene, stone + sky * (0.34 - 0.143 * depth), 1.0 - smoothstep(-0.002, 0.003, shape));
        scene += pigment(tint + 0.12) * (0.16 * bell(144.0 * shape) * q + 1.76 * beacon * ridge(cos(2.0 * t + id)));
    }
    return scene;
}

// Parallax separates long glowing splinters from the soft lights behind.
vec3 fragments(vec2 view, float t, float tint) {
    vec3 result = vec3(0.0);
    for (int j = 0; j < 2; j++) {
        float depth = float(j);
        vec2 v = view * (5.42 - 2.02 * depth) + vec2(0.47 * sin(t + depth), (2.0 + depth) * t / TAU);
        vec2 id = floor(v);
        id.y = floor(0.01 + fract(id.y / (2.0 + depth)) * (2.0 + depth));
        float r = seedAt(id);
        float q = seedAt(id - vec2(3.0, 23.0));
        vec2 delta = fract(v) - vec2(0.22 + 0.56 * q, 0.37 + 0.25 * r);
        vec2 shard = rot(delta, 0.41 * sin(5.3 * q + 2.0 * t));
        float d = abs(shard.x) + 0.27 * abs(shard.y);
        float pulse = ridge(cos(3.0 * t + 6.28 * r));
        float flare = bell(32.0 * d) * (1.0 - smoothstep(0.025, 0.096, d));
        float core = 1.0 - smoothstep(0.019, 0.032, d);
        result += (pigment(tint + 0.19 * r) + vec3(0.35)) * (core + 0.51 * flare) * (0.32 + 2.48 * pulse) * q * q;
    }
    return result;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * -1.31;

    // Violet ink and the tapering splash of a moving nib.
    p = rot(p - vec2(0.113 * cos(t), 0.038 * sin(4.0 * t)), 0.094 * sin(2.0 * t));
    vec2 tip = texelFetch(pathTex, ivec2(102, 0), 0).xy;
    vec2 grainPos = rot(p + 0.072 * tip, 0.37);
    float pool = grainPos.y + 0.148 * sin(4.6 * grainPos.x + 2.0 * t) + 0.071 * cos(7.1 * grainPos.x - 3.0 * t);
    float marbling = cos(18.0 * pool + 2.0 * sin(5.41 * pool + 2.0 * t));
    float varnish = ridge(cos(1.81 * grainPos.x + 3.0 * t));
    col = pigment(-0.133 + 0.082 * pool) * (0.073 + 0.26 * bell(1.31 * pool));
    col += pigment(0.1) * (0.053 + 0.35 * varnish) * bell(2.1 * marbling);
    col += pigment(0.295) * 1.71 * bell(8.0 * length(p - tip));
    for (int j = 1; j < 7; j++) {
        float age = float(j) / 7.0;
        vec2 drop = texelFetch(pathTex, ivec2(102 + j, 0), 0).xy;
        col += pigment(0.31) * (1.0 - age) * bell(length(p - drop) * (33.0 + 33.0 * age));
    }
    // The traveling nib illuminates the nearest rooftops.
    vec2 city = vista + vec2(0.11 * sin(t), 0.61);
    float halo = length(p - tip);
    float trace = bell(34.0 * (p.x - tip.x)) * bell(3.48 * halo);
    float spray = vaporAt(city * vec2(1.62, 4.63) + vec2(cos(t), 0.71 * sin(t)));
    vec3 inkSky = pigment(-0.12 + 0.29 * spray) * (0.42 + 0.67 * spray) * bell(city.y);
    inkSky += pigment(0.25) * (1.27 * trace + 0.52 * bell(2.81 * halo));
    col = district(inkSky, city, t, 0.32, 18.0, 0.73) + col * 0.81;

    // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
    float aura = 0.0;
    float nearest = 1000.0;
    float radial = 10.0;
    float span = 1.0;
    float z = 0.0;
    float flow = 0.0;
    vec2 local = vec2(0.0);
    vec2 tangent = vec2(1.0, 0.0);
    vec3 prev = texelFetch(pathTex, ivec2(0, 0), 0).xyz;
    for (int i = 1; i <= 101; i++) {
        float u = float(i) / 101.0;
        vec3 next = texelFetch(pathTex, ivec2(i, 0), 0).xyz;
        vec2 axis = next.xy - prev.xy;
        // Skip spans outside the support of the widest halo.
        vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
        if (max(gapToBox.x, gapToBox.y) < 0.313) {
            float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
            vec3 samplePos = mix(prev, next, along);
            vec2 offset = p - samplePos.xy;
            float d = length(offset);
            float f = (float(i - 1) + along) / 101.0;
            float width = 1.19 * (0.072 + 0.017 * bass) * (1.0 + 0.39 * samplePos.z) * (0.136 + 0.86 * pulse(TAU * f - t));
            float gap = d - width;
            float falloff = 1.0 / (1.0 + 75.0 * dot(offset, offset));
            aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
            float score = gap - 0.071 * (1.0 - smoothstep(-0.014, 0.0, gap)) * max(0.0, 1.11 + samplePos.z);
            // Make a shared endpoint choose the same tangent on both backends.
            if (score + 0.000001 < nearest) {
                nearest = score;
                radial = d / width;
                span = width;
                z = samplePos.z;
                flow = f;
                local = offset / width;
                tangent = axis;
            }
        }
        prev = next;
    }
    float pixel = 2.0 / (resolution.y * zoom);
    float aa = max(0.018, 0.68 * pixel / span);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
    float front = sqrt(max(0.0, 1.0 - radial * radial));
    float key = max(0.0, 0.76 * front + dot(local, vec2(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
    float specular = ridge(min(1.0, key));
    float pulseLight = ridge(cos(TAU * flow - t));
    float tint = 0.147 * sin(TAU * flow + 3.0 * t) + 0.19 * z - 0.031;
    float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
    float grain = bell(17.0 * (local.y + 0.25 * local.x + 0.36));
    float edge = bell((radial - 0.9) / max(aa, 0.086));
    vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
    tube += pigment(tint + 0.18) * (0.47 + 1.4 * treble) * pulseLight;
    tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
    tube += pigment(0.313) * grain * (0.34 + 1.61 * pulseLight);
    tube += vec3(2.07 * ridge(pulseLight) * front);
    float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
    float polish = max(0.058, 0.74 * pixel / span);
    float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
    float lip = bell((bank - 0.71) / (0.67 * polish));
    tube *= 0.33 + 0.36 * front + 0.16 * specular;
    tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
    tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
    float quill = cos(8.0 * bank + 1.27 * sin(TAU * flow * 6.0 - 2.0 * t));
    float filament = bell(quill / (0.18 + polish));
    tube += pigment(0.47) * filament * (0.31 + 1.13 * pulseLight);
    tube += vec3(0.58 * filament * ribbon);
    tube *= 0.31 + 0.41 * filament + 0.38 * pulseLight;
    tube += pigment(0.17) * grain * (0.4 + pulseLight);
    col = mix(col, weight * tube, cover);
    col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
    // The halo integrates over arc length, so it remains continuous across joints.
    col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
    col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));

    vec2 bridge = vista + vec2(0.57 * sin(t), 0.91);
    float wire = bridge.y - 0.076 * cos(4.62 * bridge.x);
    float cable = bell(124.0 * wire) + 0.51 * bell(127.0 * (wire + 0.046));
    col += pigment(0.294) * cable * (0.33 + 1.31 * bell(2.34 * (vista.x - tip.x)));
    col += fragments(rot(2.26 * (p - tip), 0.3), t, 0.13) * 1.79 * bell(2.1 * halo);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
