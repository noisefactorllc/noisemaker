#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, mid * 1.02 + 0.54 * cos(3.0 * t) + 0.13), point.z);
    q = vec3(q.x, rot(q.yz, 0.74 * cos(2.0 * t) + 0.18));
    float flex = q.y * 5.0 - 4.0 * t;
    float sweep = 0.176 + 0.114 * sin(3.0 * t);
    vec2 platter = q.xz - sweep * vec2(cos(flex), 0.61 * sin(flex));
    float shelf = cell(q.y * 7.0) / 7.0;
    float disc = length(vec3(platter, q.y)) - 0.85;
    float d = max(disc * 0.56, abs(shelf) - 0.012 - 0.018 * bass) - 0.014;
    float stripe = q.y + length(platter) + 0.045 * sin(5.0 * angleOf(platter) - 4.0 * t);
    return vec2(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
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

// Intersect a tilted circular rail in its own moving frame.
vec3 gimbal(vec3 base, vec2 p, float t, float tilt, float radius, float tint, float count) {
    vec2 roll = rot(p, 0.41 * sin(t) + 0.15);
    vec3 o = vec3(0.0,rot(vec2(0.0,3.8),tilt));
    vec3 r = normalize(vec3(roll.x,rot(vec2(roll.y,-3.8),tilt)));
    if (rigChanged()) {
        vec3 ringRight = vec3(1.0, 0.0, 0.0);
        vec3 ringUp = vec3(0.0, cos(tilt), sin(tilt));
        vec3 ringForward = -normalize(o);
        o = rigOrigin(o, ringRight, ringUp, ringForward, 3.8);
        r = rigDirection(normalize(r * rigFov() + ringForward * dot(r, ringForward) * (1.0 - rigFov())), ringRight, ringUp, ringForward);
    }
    float depth = -o.z/min(-0.16,r.z);
    vec3 hit = o+r*depth;
    float width = 0.082+0.021*bass;
    for (int i = 0; i < 3; i++) {
        vec2 axis = hit.xy/max(length(hit.xy),0.00001);
        depth = dot(vec3(axis*radius,0.0)-o,r);
        hit = o+r*depth;
    }
    float a = atan(hit.y,hit.x+0.000001)+t;
    float row = fract(count*a/TAU+0.5)-0.5;
    float notch = smoothstep(0.34,0.44,abs(row));
    width *= 1.08-0.49*notch;
    float h = length(vec2(length(hit.xy)-radius,hit.z));
    float offset = sqrt(max(0.0,width*width-h*h));
    hit -= offset*r;
    vec3 axis = vec3(hit.xy/max(length(hit.xy),0.00001),0.0);
    vec3 n = (hit-axis*radius)/width;
    float az = atan(hit.y,hit.x+0.000001)+t;
    float u = fract(count*az/TAU+0.5)-0.5;
    float crown = 1.0-smoothstep(0.28,0.37,abs(u));
    float spiral = atan(n.z,dot(n,axis)+0.00001);
    float inlay = bell(10.0*sin(spiral*5.0+az*count));
    float lit = max(0.0,dot(n,normalize(vec3(-0.62,0.86,0.61))));
    float spec = ridge(clamp(dot(n,normalize(vec3(0.24,0.44,0.88))),0.0,1.0));
    vec3 alloy = pigment(tint)*(0.13+0.82*lit+0.79*inlay)*(0.21+0.79*crown);
    alloy += (vec3(0.49)+pigment(tint+0.09))*(spec*spec+0.91*bell(24.0*u)*crown);
    float mask = 1.0-smoothstep(-0.005,0.005,h-width);
    return mix(base,alloy*(0.57+0.41*cos(az*3.0+t)),mask)+pigment(tint)*0.36*bell(22.0*(h-width));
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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * -1.14;

    vec2 drift = vec2(0.42 * sin(2.0 * t), 0.036 * cos(3.0 * t));
    p -= drift;
    float lens = 2.94 + 0.19 * sin(4.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float reach = 1.43;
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
    // Lit pleats bend in the opposite direction to the vinyl.
    vec2 velvet = p + 0.63 * drift;
    float foldLine = 3.1 * velvet.x + 0.32 * sin(2.6 * velvet.y + 3.0 * t) + 2.0 * t / TAU;
    float edge = cell(foldLine);
    float curtain = 0.22 + 0.38 * cos(TAU * edge) + 0.63 * bell(6.4 * edge);
    float spill = 0.28 + 0.72 * ridge(cos(2.8 * velvet.x + 1.2 * velvet.y - 2.0 * t));
    col = pigment(-0.24 + 0.08 * velvet.y) * (0.088 + 0.36 * curtain * spill);
    col += pigment(0.15) * (0.09 + 0.74 * spill) * bell(16.0 * (edge + 0.19));
    col += pigment(0.045) * 0.29 * bell(3.5 * velvet.y);
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // Fluted copper follows a curved wall behind the floating vinyl.
    vec3 sight = normalize(vec3(vista-0.33*drift,-1.31));
    float wallDist = 2.79/max(length(sight.xz),0.04);
    vec3 wall = sight*wallDist;
    if (rigChanged()) {
        vec3 wallEye = vec3(0.0);
        wallEye = rigOrigin(wallEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.3);
        sight = rigDirection(normalize(vec3(sight.xy * rigFov(), sight.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
        float aWall = max(0.0001, dot(sight.xz, sight.xz));
        float bWall = dot(wallEye.xz, sight.xz);
        float cWall = dot(wallEye.xz, wallEye.xz) - 2.79 * 2.79;
        wallDist = max(0.0, sqrt(max(0.0, bWall * bWall - aWall * cWall)) - bWall) / aWall;
        wall = wallEye + sight * wallDist;
    }
    float arc = atan(wall.x,-wall.z)+0.23*sin(2.0*t);
    float bay = cell(arc*8.1);
    float seamGap = abs(bay)-0.422;
    float rib = sqrt(max(0.0,1.0-4.0*bay*bay));
    vec3 nWall = normalize(vec3(bay*1.68,0.026,rib+0.025));
    float sheen = ridge(max(0.0,dot(nWall,normalize(vec3(0.43*sin(t),0.09,1.0)))));
    float fan = bell((wall.x-0.82*sin(t)-wall.y)*1.61);
    float pressure = 0.5+0.5*cos(8.4*wall.y+3.0*t+sin(arc*5.0));
    vec3 stage = pigment(-0.181+0.104*bay)*(0.061+0.27*rib+0.24*sheen)*curtain;
    stage += pigment(0.087)*(0.13+0.71*pressure)*bell(43.0*seamGap);
    stage += pigment(0.16)*bell(13.0*(wall.y-1.44+0.21*sheen))*(0.25+0.63*treble);
    stage = gimbal(stage,vista+vec2(0.0,-0.93),-t,0.91+0.094*sin(t),0.91,0.172,42.0);
    col = tessellate(stage, vista + vec2(0.0, 0.43), t, -0.126, drift.x) + col * 0.36;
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
        float s = v.y - v.z * 0.77;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(2.4 * hit.y + 4.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.114 * pos.y + 0.093 * sin(6.0 * hit.y + 3.0 * t) - 0.072 * s;
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * treble) * line);
        col += vec3(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        float fresnel = 0.05 + 0.95 * rim * rim * rim * rim;
        float horizonLight = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        float aperture = 0.026 + 3.7 * pixel;
        vec3 dispersion = (vec3(horizonLight) + vec3(-0.022, 0.0, 0.031) * rim) / aperture;
        vec3 skylight = vec3(1.0) / (vec3(1.0) + dispersion * dispersion);
        float stripFlash = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.390 + 0.22 * diffuse;
        col += 1.220 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float grooves = bell(8.0 * cell(15.0 * hit.y));
        float azimuth = angleOf(pos.xy);
        float glint = ridge(cos(3.0 * azimuth + 5.0 * t));
        col += pigment(0.14) * (0.6 + 1.61 * treble) * (0.28 + glint) * (0.41 + grooves);
        col += vec3(0.62 * glint * grooves);
        // A second reflection sweeps through the concentric press marks.
        float stepLight = cell(7.8 * hit.y - 0.11 * s);
        float lacquer = bell((abs(stepLight) - 0.341) / (0.04 + 9.0 * pixel));
        float band = bell((v.z + 0.66 * v.y - 0.26 * sin(3.0 * t)) / aperture);
        col *= 0.46 + 0.54 * smoothstep(-0.41, 0.17, n.y);
        col += pigment(0.57) * lacquer * (0.12 + 1.26 * band);
        col += vec3(0.5 * lacquer * glint + 1.13 * band * glint);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.52 + 0.44 * smoothstep(-0.34, 0.63, n.y);
        col += pigment(-0.119) * (0.66 + 1.73 * fan) * lacquer * (rim + 0.4);
        col = mix(haze, col * 0.72, coverage);
    }

    vec2 disc = vec2(vista.x - drift.x, 6.87 * (vista.y + 0.887));
    float platter = length(disc);
    float rimTop = bell(47.0 * (platter - 0.887));
    float rimFoot = bell(52.0 * (length(disc + vec2(0.0, 0.35)) - 0.887));
    float album = bell(9.4 * sin(35.7 * platter));
    vec3 vinyl = pigment(-0.243) * (0.087 + album * 0.33 + 0.85 * fan + 0.114 * cos(3.6 * disc.x - 2.0 * t));
    float distanceToDisc = min(platter, length(disc + vec2(0.0, 0.31)));
    float visibility = 1.0 - smoothstep(-0.087, 0.19, disc.y);
    col = mix(col, vinyl, visibility * (1.0 - smoothstep(0.873, 0.907, distanceToDisc)));
    col += pigment(0.084) * (rimTop * (0.51 + 1.79 * fan) + 0.67 * rimFoot) * visibility;

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2(windowUV.x / -1.14, windowUV.y), 2.94 + 0.19 * sin(4.0 * t), 2.9) * vec2(-1.14, 1.0); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2(windowUV.x / -1.14, windowUV.y), 2.94 + 0.19 * sin(4.0 * t), 4.35) * vec2(-1.14, 1.0); }
    vec2 flowUV = nearWindow + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
