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

// Each sector has a raised tooth, two brass lips and a small recessed lamp.
vec3 cog(vec3 sky, vec2 uv, float t, float tint, float sides) {
    vec2 gear = rot(uv, 0.21 * sin(2.0 * t) + t);
    float r = length(gear);
    float a = atan(gear.y, gear.x + 0.000001);
    float u = abs(fract(a * sides / TAU + 0.5) - 0.5);
    float d = max(abs(r - 1.0) - 0.116, (u - 0.41) * TAU / sides);
    d = min(d, abs(r - 0.928) - 0.023);
    float ridgeLine = 0.43 * bell(105.0 * d) + 0.54 * bell(155.0 * (d + 0.026));
    float lamp = bell(53.0 * length(vec2(0.36 * u, r - 1.042)));
    float shine = ridge(cos(3.0 * a - 5.0 * t));
    float key = smoothstep(-0.45, 0.53, gear.y + 0.413 * gear.x);
    vec3 plate = pigment(tint - 0.084) * (0.027 + 0.073 * key + 0.21 * shine);
    plate += pigment(tint + 0.05) * (0.11 + 1.73 * key) * ridgeLine;
    vec3 result = mix(sky, plate, 1.0 - smoothstep(-0.008, 0.004, d));
    result += (pigment(tint + 0.092) + vec3(0.34)) * (0.27 + 2.63 * shine) * lamp;
    result += pigment(tint) * 0.44 * bell((r - 0.834) * 119.0);
    return result;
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

// Foreshortened ripples interrupt the pillars of light at the waterline.
vec3 inlet(vec3 sky, vec2 view, float t, float tint, float lamp) {
    float sea = max(0.0, -view.y);
    float z = 1.0 / (0.09 + sea);
    vec2 p = vec2(view.x * z, z);
    float swell = sin(3.6 * p.x - 3.0 * t + 4.72 * z) + 0.39 * sin(9.41 * p.x + 7.0 * t);
    float chop = sin(24.0 * z + 2.3 * swell + 5.0 * t) + 0.58 * sin(33.2 * z + 4.0 * p.x - 4.0 * t);
    float x = view.x - 0.088 * swell - 0.041 * chop;
    float caustic = ridge(clamp(0.7 * chop, 0.0, 1.0));
    float lampPath = bell((x - lamp) * (4.27 + 0.51 * z));
    float bounce = bell(2.36 * (x + 0.18 * sin(2.0 * t)));
    float foil = bell(5.64 * (chop - 0.39)) * smoothstep(0.02, 0.18, sea);
    vec3 surface = pigment(tint - 0.16) * (0.045 + 0.126 * caustic + 0.17 * bounce);
    surface += pigment(tint) * (0.09 + 1.62 * lampPath + 0.87 * bounce) * (0.14 + foil + 1.14 * caustic);
    surface += vec3(0.67 * lampPath * caustic);
    return mix(sky, surface, smoothstep(0.0, 0.077, sea)) + pigment(tint) * 0.31 * bell(26.0 * view.y);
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

    vec2 drift = vec2(0.291 * cos(2.0 * t), 0.041 * sin(3.0 * t));
    p = (p - drift) * (1.049 + 0.084 * bass + 0.024 * cos(3.0 * t));
    vec2 whirl = p + 0.5 * drift;
    float r = length(whirl);
    vec2 curl = rot(whirl, 2.41 * r - 2.0 * t);
    float petal = curl.x * (curl.x * curl.x - 3.0 * curl.y * curl.y) / max(0.032, r * r * r);
    float spiral = r + 0.18 * petal;
    float echo = ridge(cos(15.0 * spiral - 6.0 * t));
    float current = bell(4.3 * (spiral - 0.95));
    col = pigment(0.64 + 0.09 * petal) * (0.084 + 0.32 * current + 0.19 * echo);
    col += pigment(0.07) * (0.13 + 0.59 * echo) * current;
    col += pigment(0.12) * (0.38 + 0.17 * glow) * bell(3.74 * r);
    // A suspended braid feeds a foundry on the water.
    float smog = sin(11.3 * vista.y + 0.58 * sin(5.9 * vista.x + t) + 2.0 * t);
    vec2 furnace = vista - vec2(0.71 + 0.16 * sin(t), 0.29);
    float arc = length(furnace);
    vec3 copper = pigment(0.052) + vec3(0.25, 0.094, 0.024);
    col = 0.21 * col + copper * (0.42 + 0.19 * smog) * bell(2.3 * vista.y);
    col += copper * (3.08 * (1.0 - smoothstep(0.183, 0.194, arc)) + 1.88 * bell(2.8 * arc));
    col = district(col, vista + vec2(0.0, 0.34), t, 0.017, 17.0, 0.95);
    col = cog(col, (vista - 0.51 * drift) * vec2(0.92, 1.16), t, 0.012, 27.0);
    col = inlet(col, vista + vec2(0.0, 0.61), t, 0.047, 0.71);

    if (length(p) < 1.52) {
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
        for (int i = 1; i <= 84; i++) {
            vec3 next = texelFetch(pathTex, ivec2(i, 0), 0).xyz;
            vec2 axis = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                vec3 samplePos = mix(prev, next, along);
                vec2 offset = p - samplePos.xy;
                float d = length(offset);
                float f = (float(i - 1) + along) / 84.0;
                float width = 1.55 * (0.06 + 0.018 * bass) * (1.0 + 0.42 * samplePos.z);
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
        float pulseLight = ridge(cos(TAU * flow * 7.0 - 8.0 * t));
        float tint = 0.146 * sin(TAU * flow + 3.0 * t) + 0.086 * z;
        float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        float grain = ridge(cos(TAU * flow * 21.0 - 3.0 * t + 2.0 * front));
        float edge = bell((radial - 0.9) / max(aa, 0.086));
        vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.176) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.57) * (0.34 + 1.76 * grain) * (0.32 + front);
        tube += vec3(0.87 * grain * pulseLight);
        float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        float polish = max(0.058, 0.74 * pixel / span);
        float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        float lip = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        float clasp = bell(sin(TAU * flow * 9.0 - 4.0 * t) / (0.16 + polish));
        float diamond = bell((abs(bank) + 0.57 * abs(cos(TAU * flow * 18.0 - 8.0 * t)) - 0.61) / polish);
        tube += pigment(0.53) * (0.43 + 1.41 * pulseLight) * diamond;
        tube += vec3(0.71 * clasp * front);
        float armour = smoothstep(0.12, 0.31, abs(sin(18.0 * TAU * flow)));
        tube *= 0.094 + 0.29 * armour + 0.27 * diamond;
        tube += copper * (0.43 * diamond + 0.64 * clasp + 0.93 * lip * armour);
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    col += fragments(rot(vista, 2.86), t, 0.058) * (0.16 + 0.63 * smoothstep(0.5, 1.43, length(vista)));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
