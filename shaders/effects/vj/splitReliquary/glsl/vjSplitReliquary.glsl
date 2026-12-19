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

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, 0.31 * sin(2.0 * t) + 0.24), point.z);
    q = vec3(q.x, rot(q.yz, 0.64 * sin(t + 0.35 * sin(3.0 * t)) + 0.47));
    float lift = 0.148 * (1.0 + sin(3.0 * t + 0.72 * sin(t))) + 0.09 * 0.18;
    vec3 a = abs(q) - vec3(lift);
    float shell = (a.x + a.y + a.z - 0.95) * 0.57735;
    float slot = 0.071 - min(min(a.x, a.y), a.z);
    float plates = max(abs(shell) - 0.088, slot) - 0.034;
    float core = length(q) - 0.29 - 0.082 * cos(4.0 * t);
    float d = min(plates, core);
    float stripe = max(a.x, max(a.y, a.z)) + 0.11 * length(q);
    return vec2(d, stripe);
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

// The spherical surface bends a pair of moving furnace lights into a caustic.
vec3 glassMotes(vec2 view, float t, float tint) {
    vec3 result = vec3(0.0);
    for (int j = 0; j < 2; j++) {
        float layer = float(j);
        float count = 3.0+2.0*layer;
        float density = 4.91-2.83*layer;
        vec2 glassWindow = view;
        if (rigChanged()) { glassWindow = rigLayerUV(view, 2.65 - 0.26 * sin(4.0 * t), 6.3 - 3.0 * layer); }
        vec2 v = rot(glassWindow, 3.34)*density+vec2(0.47*sin(t+layer),count*t/TAU);
        vec2 id = vec2(floor(v.x),floor(0.01+fract(floor(v.y)/count)*count));
        float r = seedAt(id);
        float q = seedAt(id-vec2(3.0,23.0));
        float orbit = 2.0*t+6.28*r;
        vec2 center = vec2(0.24+0.52*q,0.24+0.52*r)+0.083*vec2(sin(orbit),cos(orbit));
        vec2 delta = fract(v)-center;
        float radius = 0.021+0.043*q*q+0.013*cos(orbit);
        float span = 1.7*density/(resolution.y*zoom);
        float d = length(delta);
        float edge = 1.0-smoothstep(radius-span,radius+span,d);
        if (edge>0.0) {
            vec2 xy = delta/max(d,radius);
            float front = sqrt(max(0.0,1.0-dot(xy,xy)));
            vec3 normal = vec3(xy,front);
            vec3 light = normalize(vec3(-0.72,0.68+0.17*sin(orbit),0.71));
            vec3 bent = refract(vec3(0.0,0.0,-1.0),normal,0.64);
            float caustic = bell(14.0*(bent.x-bent.y-0.26));
            float glint = ridge(max(0.0,dot(light,normal)));
            float fresnel = (1.0-front)*(1.0-front);
            vec3 glass = pigment(tint+0.17*r+0.29*bent.y)*(0.12+1.78*fresnel+1.43*caustic);
            glass += vec3(3.14*glint*glint+0.37*caustic);
            result += glass*edge*(0.24+1.63*ridge(cos(orbit))+0.33*0.16)*q*q;
        }
    }
    return result;
}
void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * -0.81;
    p *= 1.13;

    vec2 drift = vec2(0.33 * cos(2.0 * t), 0.038 * sin(3.0 * t));
    p -= drift;
    float lens = 2.65 - 0.26 * sin(4.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float reach = 1.62;
    float aim = -dot(origin, ray);
    float entry = reach * reach - dot(origin, origin) + aim * aim;
    float travel = aim - sqrt(max(0.0, entry));
    if (rigChanged()) { travel = max(0.001, travel); }
    float cone = 1.0 / (lens * zoom * resolution.y);
    float farDepth = 5.5;
    if (rigChanged()) {
        cone *= rigFov();
        farDepth = length(origin) + 1.95;
    }
    float closest = 1.0;
    float gapPixels = 1.55;
    float surfaceTravel = travel;
    vec2 surfaceHit = vec2(1.0);
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        // A grazing ray can enter the antialiasing band and leave it again.
        // Keep the field and depth of the same sample in screen space.
        float separation = hit.x / max(0.0005, cone * travel);
        if (separation < gapPixels) {
            gapPixels = separation;
            surfaceTravel = travel;
            surfaceHit = hit;
        }
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > farDepth) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    // The ray enters an octagonal chamber through rows of solid ribs.
    vec2 shaft = rot(vista-0.33*drift,0.18*sin(2.0*t));
    vec3 sight = normalize(vec3(shaft,-1.07));
    vec3 chamberEye = vec3(0.0);
    if (rigChanged()) {
        chamberEye = rigOrigin(chamberEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.3);
        sight = rigDirection(normalize(vec3(sight.xy * rigFov(), sight.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float wallAngle = atan(sight.y,sight.x+0.000001);
    float wallIndex = floor(wallAngle*8.0/TAU+0.5);
    vec2 onward = rot(sight.xy,-wallIndex*TAU/8.0);
    float rangeWall = 1.81/max(0.03,onward.x);
    float rangeRib = 1.54/max(0.03,onward.x);
    vec2 startWall = vec2(0.0);
    if (rigChanged()) {
        startWall = rot(chamberEye.xy, -wallIndex * TAU / 8.0);
        rangeWall = (1.81 - startWall.x) / max(0.03, onward.x);
        rangeRib = (1.54 - startWall.x) / max(0.03, onward.x);
    }
    float advance = 4.0*t/TAU;
    if (rigChanged()) { advance -= chamberEye.z; }
    float offset = fract(-rangeRib*sight.z+advance);
    float frontDepth = rangeRib+(1.0-offset)/max(0.001,-sight.z);
    float innerDepth = mix(rangeRib,frontDepth,step(0.19,offset));
    float distanceHit = min(rangeWall,innerDepth);
    float arch = abs(distanceHit*onward.y);
    if (rigChanged()) { arch = abs(startWall.y + distanceHit * onward.y); }
    float track = -distanceHit*sight.z+advance;
    float recess = 1.81-distanceHit*onward.x;
    if (rigChanged()) { recess -= startWall.x; }
    float face = 1.0-smoothstep(0.0,0.019,min(recess,0.27-recess));
    float trim = bell(78.0*(recess-0.135));
    float sill = bell(51.0*cell(track-0.098));
    float block = bell(33.0*(abs(cell(4.0*arch))-0.42));
    float groove = bell(61.0*(arch-0.693));
    float granite = densityAt(vec2(31.0*arch,3.7*sin(TAU*track)));
    float lamp = 0.5+0.5*cos(2.0*t+wallIndex*TAU/8.0);
    vec3 stone = pigment(0.162)*(0.109+0.19*granite+0.63*groove);
    stone *= 0.36+0.72*lamp+0.23*block;
    stone += pigment(0.229)*(sill*(0.13+0.72*lamp)+trim*(0.86+block));
    stone += (pigment(-0.071)+vec3(0.14))*(0.19+0.52*0.16)*block*(1.0-face);
    stone += pigment(0.097)*(0.38+0.93*lamp)*bell(71.0*(recess-0.238));
    float entryLight = bell(2.39*length(p));
    vec3 ash = pigment(0.17+0.051*cos(2.0*wallAngle))*(0.31+1.67*entryLight);
    col = mix(ash,stone,1.0-smoothstep(2.2,6.7,distanceHit));
    col += pigment(0.06)*(0.023+0.29*glow)*bell(closest*15.0)*smoothstep(0.0,0.24,entry);
    vec3 haze = col;
    if (coverage > 0.0) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        vec2 e = vec2(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 n = grad / max(length(grad), 0.000001);
        vec3 v = reflect(ray, n);
        float rim = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        float s = v.z + 0.5 * v.x;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(3.9 * hit.y - 3.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * 0.16 + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = -0.094 + 0.087 * s - 0.074 * pos.x;
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * 0.16) * line);
        col += vec3(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        float fresnel = 0.05 + 0.95 * rim * rim * rim * rim;
        float horizonLight = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        float aperture = 0.026 + 3.7 * pixel;
        vec3 dispersion = (vec3(horizonLight) + vec3(-0.022, 0.0, 0.031) * rim) / aperture;
        vec3 skylight = vec3(1.0) / (vec3(1.0) + dispersion * dispersion);
        float stripFlash = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.280 + 0.22 * diffuse;
        col += 0.660 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float heart = 1.0 - smoothstep(0.38, 0.45, radius);
        float fire = bell(5.0 * (radius - 0.48));
        col += pigment(0.217) * (0.43 + glow) * (2.9 * fire + 0.73 * sheen);
        col += pigment(0.165) * 0.92 * bell(58.0 * (abs(cut) - 0.158));
        // A recessed triangular channel carries short banks of pilot lights.
        vec3 plate = vec3(rot(pos.xy, 0.31 * sin(2.0 * t) + 0.24), pos.z);
        plate = abs(vec3(plate.x, rot(plate.yz, 0.64 * sin(t + 0.35 * sin(3.0 * t)) + 0.47)));
        float margin = min(plate.x, min(plate.y, plate.z)) - 0.148 * (1.0 + sin(3.0 * t + 0.72 * sin(t))) - 0.09 * 0.18;
        float trench = bell((margin - 0.128) / (0.014 + pixel));
        float recess = 1.0 - smoothstep(0.009, 0.019, abs(margin - 0.18));
        float studs = bell(cell(17.0 * hit.y) / (0.123 + 12.0 * pixel));
        col *= 1.0 - 0.83 * recess;
        col += pigment(0.258) * (trench * (0.21 + 3.8 * studs) + 1.49 * rim * rim) * (1.0 - heart);
        col += vec3(1.24 * trench * studs);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.31 + 0.52 * heart + 0.29 * trench;
        col += pigment(0.201) * 2.46 * fire * rim;
        // Let the grain, terminator and reflected rim travel across the exposed core.
        vec3 spin = vec3(rot(n.xz,2.0*t),n.y);
        float swirl = densityAt(3.7*spin.xy+vec2(0.79*spin.z,2.31*spin.z));
        float arc = bell(6.0*sin(4.9*swirl+6.1*spin.z+3.0*t));
        vec3 heartLight = pigment(0.21+0.113*swirl)*(0.29+2.13*diffuse+0.73*arc);
        heartLight += vec3(0.87,0.36,0.17)*(2.19*specular+0.71*diffuse*diffuse);
        heartLight += pigment(0.147)*(1.96*rim+0.26*swirl+glow*arc);
        col = mix(col,heartLight,heart);
        col = mix(haze, col * 0.72, coverage);
    }

    col += glassMotes(vista,t,0.233)*(0.17+0.56*abs(vista.y));

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2(windowUV.x / -0.81, windowUV.y), 2.65 - 0.26 * sin(4.0 * t), 2.9) * vec2(-0.81, 1.0); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2(windowUV.x / -0.81, windowUV.y), 2.65 - 0.26 * sin(4.0 * t), 4.35) * vec2(-0.81, 1.0); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
