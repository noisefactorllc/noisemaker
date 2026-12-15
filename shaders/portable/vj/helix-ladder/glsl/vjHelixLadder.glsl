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

float segment(vec2 v, vec2 a, vec2 b) {
    vec2 axis = b - a;
    float h = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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

// Recessed wall panels, grilles, and travelling lights at successive depths.
vec3 gallery(vec2 uv, float t, float tint, float corners) {
    vec2 ray = rot(uv, 0.19 * sin(t));
    float a = atan(ray.y, ray.x + 0.000001);
    float sector = TAU / corners;
    float local = fract(a / sector + 0.5) - 0.5;
    float span = max(0.045, length(ray) * cos(sector * local));
    float travel = 2.6 / span + 0.77 * sin(t);
    vec2 panel = vec2((local + floor(a / sector + 0.5)) * 5.0, travel);
    vec2 id = floor(panel);
    id.x = fract(id.x / (5.0 * corners)) * (5.0 * corners);
    float depth = seedAt(floor(id + vec2(0.1)));
    vec2 seam = abs(fract(panel) - vec2(0.5));
    float gap = max(seam.x, seam.y);
    float light = ridge(cos(2.0 * travel - 5.0 * t));
    float gate = smoothstep(0.24, 0.84, span);
    float groove = bell(71.0 * (gap - 0.435));
    float slit = bell(131.0 * (seam.x - 0.33)) * step(0.68, depth);
    vec3 plate = pigment(tint + 0.27 * depth) * (0.046 + 0.28 * depth * depth) * (1.0 - smoothstep(0.43, 0.5, gap));
    plate += pigment(tint + 0.39) * (0.054 + 0.42 * light) * groove;
    plate += (pigment(tint + 0.17) + vec3(0.31)) * (0.21 + 1.84 * light) * slit;
    return plate * gate;
}

// Fractures in the obsidian pavement catch glancing light from above.
vec3 tessellate(vec3 sky, vec2 uv, float t, float tint, float lamp) {
    float z = 1.0 / (max(-uv.y, 0.0) + 0.17);
    vec2 p = vec2(uv.x * z + 0.61 * sin(t), 1.52 * z + 0.45 * cos(2.0 * t));
    vec2 id = floor(p);
    float v = seedAt(id);
    vec2 gap = fract(p) - vec2(0.5);
    float cut = abs(gap.y - (v * 1.36 - 0.68) * gap.x - 0.17 * v);
    float d = min(0.5 - max(abs(gap.x), abs(gap.y)), cut);
    float aa = max(0.013, 1.32 * z * z / (resolution.y * zoom));
    float groove = bell(d / aa) * min(1.0, 0.037 / aa);
    float spec = bell(4.3 * (uv.x - lamp + 0.28 * (v - 0.5)));
    float wave = ridge(cos(3.56 * length(p) - 5.0 * t));
    float shine = 0.04 + 0.47 * spec + 0.37 * wave;
    vec3 glass = pigment(tint - 0.162 + 0.12 * v) * (0.035 + 0.4 * spec + 0.18 * v * v);
    glass += pigment(tint) * (0.28 + 2.01 * shine) * groove;
    glass += (vec3(0.18) + pigment(tint + 0.09)) * shine * bell(47.0 * (d - 0.056));
    return mix(sky, glass, smoothstep(0.0, 0.127, -uv.y));
}

// Repeated stone bays, lit keystones and the narrow windows above the arches.
vec3 arcade(vec3 sky, vec2 uv, float t, float tint, float density) {
    float x = uv.x * density;
    float u = abs(fract(x) - 0.5);
    float y = uv.y * density;
    float key = seedAt(vec2(floor(x), 37.0));
    float vault = length(vec2(u, max(0.0, y - 0.49))) - 0.381;
    float door = min(vault, y + 0.083);
    float cap = 0.98 + 0.091 * (1.0 - smoothstep(0.21, 0.46, u)) + 0.052 * key;
    float top = max(y - cap, -door);
    float base = top;
    float angle = atan(y - 0.49, u + 0.000001);
    float rib = bell(7.0 * sin(13.0 * angle)) * smoothstep(0.48, 0.61, y);
    float pillar = bell(69.0 * (u - 0.421)) + 0.67 * bell(121.0 * (u - 0.481));
    float lamp = bell(23.0 * length(vec2(u, y - 0.942)));
    float light = 0.18 + 0.85 * ridge(cos(2.0 * t + 6.3 * key));
    float edge = bell(92.0 * vault) + bell(79.0 * (vault - 0.071));
    vec3 brick = pigment(tint - 0.122 + 0.09 * key) * (0.057 + 0.17 * rib + 0.26 * pillar);
    float mask = 1.0 - smoothstep(-0.005, 0.005, base);
    vec3 col = mix(sky, brick + sky * 0.07, mask);
    col += pigment(tint) * (light * edge * 0.72 + 0.35 * pillar) * smoothstep(-0.09, 0.03, y) * (1.0 - smoothstep(1.01, 1.04, y));
    return col + (pigment(tint + 0.12) + vec3(0.36)) * (3.2 * light * lamp + 0.32 * bell(79.0 * (y - cap)));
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

    vec2 drift = vec2(0.39 * sin(2.0 * t), 0.031 * cos(3.0 * t));
    p = (p - drift) * (1.043 + 0.1 * bass);
    vec2 vault = rot(p + 0.57 * drift, -0.44 * cos(2.0 * t));
    float shaft = abs(vault.x + 0.158 * sin(4.23 * vault.y - 3.0 * t));
    float ladder = ridge(cos(19.0 * vault.y - 8.0 * t + 3.36 * shaft));
    float beacon = ridge(cos(4.7 * shaft + 3.0 * t));
    col = pigment(0.211) * (0.069 + 0.28 * beacon) * (0.46 + ladder);
    col += pigment(-0.11) * (0.11 + 0.35 * glow) * bell(8.0 * (shaft - 0.85));
    col += pigment(0.063) * 0.27 * bell(2.11 * shaft);
    for (int j = 1; j < 18; j++) {
        float rung = TAU * float(j) / 18.0;
        vec2 left = texelFetch(pathTex, ivec2(48 + j, 0), 0).xy;
        vec2 right = texelFetch(pathTex, ivec2(48 + j, 1), 0).xy;
        float spark = ridge(cos(1.83 * rung - 5.0 * t));
        vec2 pearl = mix(left, right, pulse(2.0 * rung - 5.0 * t));
        col += neon(segment(p, left, right), 0.008, 0.15 + 0.041 * rung) * (0.44 + spark);
        col += neon(length(p - pearl), 0.019 + 0.016 * spark, -0.13) * (0.79 + 0.84 * spark);
    }
    // A lift suspended between the fluted pillars of a power station.
    vec2 shaftUV = vista + vec2(0.13 * cos(t), 0.64);
    vec3 hall = pigment(0.119) * (0.18 + 0.66 * bell(1.8 * shaftUV.x));
    hall += gallery(rot(windowUV, 0.0), t, -0.021, 4.0) * 0.31;
    hall = arcade(hall, shaftUV * vec2(1.41, 0.703), t, -0.122, 0.81);
    hall = tessellate(hall, vista + vec2(0.0, 0.51), t, -0.048, drift.x);
    col = 0.64 * col + hall;
    vec2 track = vec2(abs(shaftUV.x) - 0.971, shaftUV.y);
    float strips = bell(112.0 * track.x) + 0.5 * bell(94.0 * (track.x - 0.09));
    col += pigment(0.376) * strips * (0.17 + 1.52 * ridge(cos(8.0 * track.y - 7.0 * t)));

    if (length(p) < 1.59) {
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
            for (int i = 1; i <= 47; i++) {
                vec3 next = texelFetch(pathTex, ivec2(i, j), 0).xyz;
                vec2 axis = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    vec3 samplePos = mix(prev, next, along);
                    vec2 offset = p - samplePos.xy;
                    float d = length(offset);
                    float f = (float(i - 1) + along) / 47.0;
                    float width = 1.33 * (0.044 + 0.014 * bass) * (1.0 + 0.393 * samplePos.z);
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
        float pulseLight = ridge(cos(TAU * flow * 3.0 - 8.0 * t + 0.5 * TAU * strand));
        float tint = strand * 0.407 + 0.081 * sin(TAU * flow + 3.0 * t) + 0.067 * z;
        float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        float grain = ridge(cos(TAU * flow * 18.0 + 2.11 * local.x));
        float edge = bell((radial - 0.9) / max(aa, 0.086));
        vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.22) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.093) * (0.68 + 1.27 * pulseLight) * grain;
        tube += vec3(0.57 * grain * front);
        float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        float polish = max(0.058, 0.74 * pixel / span);
        float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        float lip = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        float joint = bell(sin(TAU * flow * 9.0) / (0.148 + polish));
        float seal = bell((abs(bank) - 0.49) / polish);
        tube += pigment(tint + 0.48) * joint * (0.31 + 1.54 * seal);
        tube += vec3(0.41 * seal * pulseLight);
        tube *= 0.27 + 0.38 * joint + 0.41 * seal;
        tube += pigment(-0.184) * 0.61 * joint;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    col += fragments(vec2(vista.x, -vista.y), t, 0.013) * 0.74 * smoothstep(0.44, 1.34, abs(vista.x));
    float lift = abs(track.x - 0.046) - 0.039;
    float ribs = bell(5.3 * sin(19.4 * track.y - 5.0 * t));
    vec3 cable = pigment(0.391) * (0.043 + 0.69 * ribs + 1.71 * bell(152.0 * lift));
    col = mix(col, cable, 1.0 - smoothstep(-0.002, 0.004, lift));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
