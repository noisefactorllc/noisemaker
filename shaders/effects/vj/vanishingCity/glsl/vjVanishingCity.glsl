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

// Intersect all three pairs of slab faces in local coordinates.
vec4 plankHit(vec3 o, vec3 d, vec3 b) {
    vec3 inv = (2.0*step(vec3(0.0),d)-vec3(1.0))/max(vec3(0.00001),abs(d));
    vec3 nearPlane = -o*inv-b*abs(inv);
    vec3 farPlane = -o*inv+b*abs(inv);
    float nearT = max(max(nearPlane.x,nearPlane.y),nearPlane.z);
    float farT = min(min(farPlane.x,farPlane.y),farPlane.z);
    if (nearT<0.0 || nearT>farT) {
        return vec4(0.0,0.0,0.0,99.0);
    }
    return vec4((o+d*nearT)/b,nearT);
}
vec3 bevelNormal(vec3 localPoint) {
    vec3 w = smoothstep(vec3(0.93),vec3(1.0),abs(localPoint));
    return sign(localPoint)*w/max(length(w),0.00001);
}
void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 moon = p - vec2(0.073 * sin(t), 0.32 + 0.09 * cos(2.0 * t));
    float r = length(moon);
    float a = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 skyWindow = p;
    if (rigChanged()) { skyWindow = rigLayerUV(p, 1.4, 52.0); }
    vec2 stars = rot(skyWindow, 0.12 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * 0.16));

    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = p + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(1.3 * windPos.x - 0.57 * windPos.y, 6.4 * windPos.y + 0.43 * sin(2.8 * windPos.x + t));
    float vapour = relief(stratus + vec2(-0.57 * sin(t + 0.36 * stratus.y), 0.43 * cos(2.0 * t - 0.27 * stratus.x)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.51);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.788), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.278), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // Fly toward the moving vanishing point.
    float street = 0.172 * cos(2.0 * t);
    float h = -p.y - 0.16 + 0.061 * 0.18;
    float z = 1.0 / (0.078 + max(0.0, h));
    float side = p.x - street;
    col += pigment(0.209) * (0.49 + 0.3 * sin(5.0 * p.x + 2.0 * t)) * bell(4.31 * h);
    vec2 copper = (moon-vec2(0.219,0.051))/0.274;
    float dome = sqrt(max(0.0,1.0-dot(copper,copper)));
    float cloud = relief(copper*vec2(1.62,7.37)+vec2(2.73*dome,0.16*cos(t)));
    col += sunlit*(0.63+1.41*cloud)*(0.29+1.22*dome)*smoothstep(0.0,0.13,dome);
    col += sunlit*(0.31+0.58*threadLight)*bell(1.31*(length(copper)-1.0));
    col += coldSky * bell(7.43 * h) * (0.13 + 0.39 * wisps);
    float x = side * z;
    float lane = cell(abs(x) * 3.3);
    float reflectX = side + 0.011 * sin(56.0 * z + 8.0 * t);
    vec3 road = pigment(0.154 * sin(floor(reflectX * 7.0))) * bell(4.61 * h) * (0.26 + 0.68 * pulse(57.0 * reflectX));
    road += neon(abs(x) - 1.28, 0.019, 0.269);
    road += neon(abs(x) - 0.86, 0.009, 0.018);
    float rush = ridge(cos(4.2 * z + 15.0 * t + 2.9 * floor(abs(x) * 3.3 + 0.5)));
    road += neon(lane, 0.042, -0.195) * rush * smoothstep(0.41, 1.3, abs(x));
    float asphalt = relief(vec2(x * 6.3, z * 18.2 + 1.09 * sin(t)));
    float puddle = smoothstep(0.27, 0.72, asphalt);
    float reflection = pulse(49.3 * reflectX + 0.81 * asphalt);
    road *= 0.44 + 0.91 * asphalt;
    road += mix(sunlit, coldSky, reflection) * puddle * (0.177 + 0.43 * reflection) * bell(1.19 * h);
    float dash = smoothstep(0.19, 0.36, abs(cell(2.37 * z + 9.0 * t / TAU)));
    road += vec3(0.69, 0.58, 0.41) * bell(44.4 * (abs(x) - 0.53)) * dash;
    col = mix(col, road, smoothstep(-0.003, 0.014, h));
    col += pigment(0.222) * 0.67 * bell(h * 27.0);

    // Repeating blocks in world space. Advance by one city length per loop.
    float traverse = 16.0*(t+0.21*sin(2.0*t))/TAU;
    vec3 rd = normalize(vec3(abs(side),-h,1.4));
    float nearest = 90.0;
    vec3 localHit = vec3(0.0);
    vec3 extent = vec3(0.0);
    float seedHit = 0.0;
    vec3 origin = vec3(0.121*sin(t)*sign(side),0.08*sin(3.0*t),fract(traverse));
    float bankSide = sign(side);
    if (rigChanged()) {
        bankSide = 2.0 * step(0.0, side) - 1.0;
        rd.x *= bankSide;
        origin.x *= bankSide;
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.0);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
        bankSide = 2.0 * step(0.0, rd.x) - 1.0;
        rd.x *= bankSide;
        origin.x *= bankSide;
    }
    for (int i = 0; i < 22; i++) {
        float j = float(i);
        float id = 16.0*fract((j+floor(traverse))/16.0);
        float u = 0.5+0.5*sin(2.13*id+0.94*bankSide);
        float v = 0.5+0.5*cos(5.71*id+0.42*bankSide);
        float height = (1.81+3.66*u+0.61*0.24+0.57*sin(2.0*t-id*TAU/8.0+0.93*sin(t-id*TAU/16.0)));
        vec3 dims = vec3(0.53+0.72*v,height*0.5,0.41+0.07*u);
        vec3 block = vec3(1.62+0.63*v+dims.x,height*0.5-0.97,j+0.51);
        vec4 building = plankHit(origin-block,rd,dims);
        if (building.w<nearest) {
            nearest = building.w;
            localHit = building.xyz;
            extent = dims;
            seedHit = u;
        }
    }
    if (nearest<89.0) {
        vec3 n = bevelNormal(localHit);
        vec3 face = localHit*extent;
        vec3 pos = origin+rd*nearest;
        vec2 uv = vec2(face.x+face.z,face.y);
        vec2 panes = uv*vec2(8.0,12.0);
        vec2 bars = abs(fract(panes)-vec2(0.5));
        float brick = max(bars.x,bars.y);
        float lit = smoothstep(0.31-0.32*0.16,0.72,grit(floor(panes)+vec2(5.71*seedHit)));
        float lines = 1.0-smoothstep(0.24,0.47,brick);
        float bevel = bell(44.0*(abs(localHit.y)-0.96))+bell(72.0*(abs(localHit.x)-abs(localHit.z)));
        float signLight = bell(15.0*(face.x+face.z+0.17))*pulse(8.0*pos.y-5.0*t);
        vec3 glass = pigment(0.38*seedHit-0.16)*(0.15+0.39*abs(n.x)+0.11*lit);
        glass += mix(sunlit,coldSky,seedHit)*(0.32+1.61*lit)*lines;
        glass += (sunlit+vec3(0.17))*(1.37*bevel+1.73*signLight);
        glass += coldSky*bell(26.0*(pos.y-0.24))*pulse(3.1*seedHit+4.0*t);
        vec3 haze = mix(glass,0.65*sunlit+0.36*coldSky,smoothstep(2.1,21.0,nearest));
        col = mix(haze,col,smoothstep(16.3,20.7,nearest));
    }
    // Solid flyover rails mark the point where the towers meet the road.
    for (int j = 0; j < 2; j++) {
        float rank = float(j);
        vec3 railBox = vec3(1.382,-0.54+0.37*rank,11.0);
        vec4 rail = plankHit(origin-railBox,rd,vec3(0.089,0.058,11.0));
        if (rail.w<nearest) {
            vec3 sideN = bevelNormal(rail.xyz);
            float panelZ = rail.w*rd.z+traverse;
            float dashLight = ridge(cos(TAU*panelZ+6.0*t));
            vec3 surface = coldSky*(0.12+0.68*abs(sideN.y))+sunlit*(0.26+1.88*dashLight)*bell(6.2*rail.y);
            col = mix(surface,col,smoothstep(15.0,20.2,rail.w));
            nearest = rail.w;
        }
    }

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
