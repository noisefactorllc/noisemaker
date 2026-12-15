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

float segment(vec2 v, vec2 a, vec2 b) {
    vec2 axis = b - a;
    float h = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
}

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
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

// Individual reed crowns pass the camera faster than the illuminated mist.
vec3 reedBed(vec2 uv, float t, float tint) {
    float sway = 0.48 * sin(t + 4.96) + 0.22 * sin(2.0 * t);
    vec2 rays = vec2(uv.x + 0.38 * uv.y + 0.34 * sway, uv.y);
    float shaft = vaporAt(rays * vec2(4.35, 0.52));
    vec3 light = pigment(tint + 0.18 * shaft) * smoothstep(0.12, 0.87, shaft) * (0.32 + 0.37 * uv.y);
    for (int j = 0; j < 4; j++) {
        float z = float(j) * 0.33;
        float x = uv.x + sway * (0.17 + 0.51 * z * z);
        float lift = smoothstep(0.29, 1.92, abs(uv.x + 0.31 * sway));
        float h = uv.y + 0.91 - 0.56 * lift + 0.28 * z;
        float density = 23.0 - 14.0 * z;
        float phaseX = (x + 0.09 * h * sin(3.1 * h + 3.7 * x + 2.0 * t)) * density;
        float maturity = seedAt(vec2(floor(phaseX), float(j)));
        float height = 0.12 + (0.42 + 0.46 * lift) * maturity * maturity;
        float v = clamp(h / height, 0.0, 1.0);
        float u = abs(fract(phaseX) - 0.5);
        float blade = u - 0.049 - (0.093 + 0.31 * maturity) * sin(3.14 * v);
        float ribs = ridge(cos(55.0 * h - 9.0 * u + 1.2 * sin(t + x)));
        float edge = max(blade, (h - height) * 2.2);
        vec3 stem = pigment(tint - 0.13 * z) * (0.14 * (1.0 - z) + 0.28 * ribs) * v;
        stem += pigment(tint + 0.18) * 0.53 * bell(15.0 * edge) * v;
        light = mix(light, stem, 1.0 - smoothstep(0.01, 0.055, edge));
        light += (pigment(tint + 0.39) + vec3(0.12)) * maturity * maturity * 1.54 * bell(29.0 * length(vec2(u, 3.0 * (h - height))));
    }
    return max(light, vec3(0.0));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;
    windowUV.x = windowUV.x * -0.81;

    float tilt = 0.099 * sin(2.0 * t);
    p = vec2(p.x + 0.082 * cos(3.0 * t), p.y + 0.045 * sin(4.0 * t));
    p = cos(tilt) * p + sin(tilt) * vec2(-p.y, p.x);
    float drape = p.x + 0.116 * cos(3.8 * p.y + 3.0 * t);
    float fringe = ridge(cos(17.1 * drape - 2.0 * t));
    float wash = 0.14 + 0.51 * ridge(cos(2.7 * drape + 3.0 * t));
    col = pigment(0.45 + 0.133 * drape) * (0.08 + wash * (0.42 + fringe)) * bell(p.y);
    col += pigment(0.15) * 0.13 * bell(2.17 * p.y);
    for (int j = 1; j < 17; j++) {
        float pick = TAU * float(j) / 17.0;
        vec2 root = texelFetch(pathTex, ivec2(22 + j, 0), 0).xy;
        vec2 tip = texelFetch(pathTex, ivec2(22 + j, 1), 0).xy;
        float rise = clamp((p.y - root.y) / max(0.01, tip.y - root.y), 0.0, 1.0);
        float pluck = ridge(cos(pick - 4.0 * t));
        float wave = (0.013 + 0.07 * pluck + mid * 0.044) * sin(0.5 * TAU * rise) * sin(12.0 * t + pick * 3.0);
        float stringDist = segment(p + vec2(wave, 0.0), root, tip);
        float note = ridge(cos(0.5 * TAU * rise - 7.0 * t + pick));
        col += (0.27 + 1.3 * pluck + 0.72 * note) * neon(stringDist, 0.007, 0.092 * pick);
        col += neon(length(p - tip), 0.023 + 0.012 * pluck, 0.27);
    }
    col = 0.79 * col + 1.04 * reedBed(windowUV, t, 0.37);

    // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
    float aura = 0.0;
    float nearest = 1000.0;
    float radial = 10.0;
    float span = 1.0;
    float z = 0.0;
    float flow = 0.0;
    vec2 local = vec2(0.0);
    vec2 tangent = vec2(1.0, 0.0);
    float strand = 0.0;
    for (int j = 0; j < 2; j++) {
        float side = float(j);
        vec3 prev = texelFetch(pathTex, ivec2(0, j), 0).xyz;
        for (int i = 1; i <= 21; i++) {
            float u = float(i) / 21.0;
            vec3 next = texelFetch(pathTex, ivec2(i, j), 0).xyz;
            vec2 axis = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                vec3 samplePos = mix(prev, next, along);
                vec2 offset = p - samplePos.xy;
                float d = length(offset);
                float f = (float(i - 1) + along) / 21.0;
                float width = (0.033 + 0.015 * bass) * (1.0 + 0.29 * samplePos.z);
                float gap = d - width;
                float falloff = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                float score = gap - (0.013 + 0.056 * (1.0 - smoothstep(-0.014, 0.0, gap))) * samplePos.z;
                // Make a shared endpoint choose the same tangent on both backends.
                if (score + 0.000001 < nearest) {
                    nearest = score;
                    radial = d / width;
                    span = width;
                    z = samplePos.z;
                    flow = f;
                    local = offset / width;
                    tangent = axis;
                    strand = side;
                }
            }
            prev = next;
        }
    }
    float pixel = 2.0 / (resolution.y * zoom);
    float aa = max(0.018, 0.68 * pixel / span);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
    float front = sqrt(max(0.0, 1.0 - radial * radial));
    float key = max(0.0, 0.76 * front + dot(local, vec2(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
    float specular = ridge(min(1.0, key));
    float pulseLight = ridge(cos(TAU * flow * 3.0 - 5.0 * t + 0.5 * TAU * strand));
    float tint = strand * 0.21 + 0.47 * flow + 0.051 * z - 0.18;
    float weight = 0.16 + 1.03 * smoothstep(-0.62, 0.46, z);
    float grain = ridge(cos(TAU * flow * 17.0));
    float edge = bell((radial - 0.9) / max(aa, 0.086));
    vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
    tube += pigment(tint + 0.19) * (0.47 + 1.4 * treble) * pulseLight;
    tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
    tube += pigment(0.69) * grain * (0.29 + pulseLight);
    tube += vec3(0.68 * grain * front);
    float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
    float polish = max(0.058, 0.74 * pixel / span);
    float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
    float lip = bell((bank - 0.71) / (0.67 * polish));
    tube *= 0.33 + 0.36 * front + 0.16 * specular;
    tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
    tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
    float pin = bell(sin(TAU * flow * 8.5) / (0.13 + polish));
    float peg = bell((abs(bank) - 0.67) / polish) * pin;
    tube += pigment(0.64) * (0.53 + 1.19 * treble) * pin;
    tube += vec3(1.39 * peg);
    col = mix(col, weight * tube, cover);
    col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
    // The halo integrates over arc length, so it remains continuous across joints.
    col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.21 + 1.17 * glow) * aura;
    col += pigment(tint) * (0.22 + 0.42 * glow) * (0.17 + 1.12 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
