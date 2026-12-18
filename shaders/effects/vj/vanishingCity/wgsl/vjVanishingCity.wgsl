@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(10) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
fn rigChanged() -> bool {
    return any(viewMatrix[3].xyz != vec3f(0.0, 0.0, -5.0)) ||
        any(viewMatrix[0].xyz != vec3f(1.0, 0.0, 0.0)) ||
        any(viewMatrix[1].xyz != vec3f(0.0, 1.0, 0.0)) ||
        any(viewMatrix[2].xyz != vec3f(0.0, 0.0, 1.0)) ||
        viewTanHalfFov != 0.5773502691896258;
}

fn rigFov() -> f32 {
    return viewTanHalfFov / 0.5773502691896258;
}

fn rigOrigin(eye: vec3f, right: vec3f, up: vec3f, ahead: vec3f, focusDistance: f32) -> vec3f {
    let offset = -viewMatrix[3].xyz;
    let position = vec3f(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    let shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

fn rigDirection(ray: vec3f, right: vec3f, up: vec3f, ahead: vec3f) -> vec3f {
    let localRay = vec3f(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    let worldRay = vec3f(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
fn rigLayerUV(film: vec2f, lens: f32, depth: f32) -> vec2f {
    var right: vec3f = vec3f(1.0, 0.0, 0.0);
    var up: vec3f = vec3f(0.0, 1.0, 0.0);
    var ahead: vec3f = vec3f(0.0, 0.0, -1.0);
    var eye: vec3f = rigOrigin(vec3f(0.0), right, up, ahead, 5.0);
    var ray: vec3f = rigDirection(vec3f(film * rigFov(), -lens), right, up, ahead);
    var slope: f32 = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
fn neon(d: f32, width: f32, tint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * fwidth(d));
    var core: f32 = bell(d / span) * (width / span);
    var halo: f32 = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3f(0.55 * core * core);
}

// Smooth lattice field. Integer corner products stay inside exact f32 range.
fn grit(p: vec2f) -> f32 {
    var base: vec2f = floor(p);
    var f: vec2f = fract(p);
    f = f * f * (vec2f(3.0) - 2.0 * f);
    var u: vec4f = vec4f(base.x) + vec4f(0.0, 1.0, 0.0, 1.0);
    var v: vec4f = vec4f(base.y) + vec4f(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    var z: vec4f = (u + vec4f(57.0)) * (v + vec4f(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

fn relief(p: vec2f) -> f32 {
    var q: vec2f = vec2f(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

// Intersect all three pairs of slab faces in local coordinates.
fn plankHit(o: vec3f, d: vec3f, b: vec3f) -> vec4f {
    var inv: vec3f = (2.0*step(vec3f(0.0),d)-vec3f(1.0))/max(vec3f(0.00001),abs(d));
    var nearPlane: vec3f = -o*inv-b*abs(inv);
    var farPlane: vec3f = -o*inv+b*abs(inv);
    var nearT: f32 = max(max(nearPlane.x,nearPlane.y),nearPlane.z);
    var farT: f32 = min(min(farPlane.x,farPlane.y),farPlane.z);
    if (nearT<0.0 || nearT>farT) {
        return vec4f(0.0,0.0,0.0,99.0);
    }
    return vec4f((o+d*nearT)/b,nearT);
}
fn bevelNormal(localPoint: vec3f) -> vec3f {
    var w: vec3f = smoothstep(vec3f(0.93),vec3f(1.0),abs(localPoint));
    return sign(localPoint)*w/max(length(w),0.00001);
}
@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var moon: vec2f = p - vec2f(0.25 * sin(t), 0.32 + 0.09 * cos(t));
    var r: f32 = length(moon);
    var a: f32 = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var skyWindow: vec2f = p;
    if (rigChanged()) { skyWindow = rigLayerUV(p, 1.4, 52.0); }
    var stars: vec2f = rot(skyWindow, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(1.3 * windPos.x - 0.57 * windPos.y, 6.4 * windPos.y + 0.43 * sin(2.8 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(-0.57 * sin(t), 0.43 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.51);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.788), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.278), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // Fly toward the moving vanishing point.
    var street: f32 = 0.172 * cos(2.0 * t);
    var h: f32 = -p.y - 0.16 + 0.061 * bass;
    var z: f32 = 1.0 / (0.078 + max(0.0, h));
    var side: f32 = p.x - street;
    col += pigment(0.209) * (0.49 + 0.3 * sin(5.0 * p.x + 2.0 * t)) * bell(4.31 * h);
    var copper: vec2f = (moon-vec2f(0.219,0.051))/0.274;
    var dome: f32 = sqrt(max(0.0,1.0-dot(copper,copper)));
    var cloud: f32 = relief(copper*vec2f(1.62,7.37)+vec2f(2.73*dome,0.16*cos(t)));
    col += sunlit*(0.63+1.41*cloud)*(0.29+1.22*dome)*smoothstep(0.0,0.13,dome);
    col += sunlit*(0.31+0.58*threadLight)*bell(1.31*(length(copper)-1.0));
    col += coldSky * bell(7.43 * h) * (0.13 + 0.39 * wisps);
    var x: f32 = side * z;
    var lane: f32 = cell(abs(x) * 3.3);
    var reflectX: f32 = side + 0.011 * sin(56.0 * z + 8.0 * t);
    var road: vec3f = pigment(0.154 * sin(floor(reflectX * 7.0))) * bell(4.61 * h) * (0.26 + 0.68 * pulse(57.0 * reflectX));
    road += neon(abs(x) - 1.28, 0.019, 0.269);
    road += neon(abs(x) - 0.86, 0.009, 0.018);
    var rush: f32 = ridge(cos(4.2 * z + 15.0 * t + 2.9 * floor(abs(x) * 3.3 + 0.5)));
    road += neon(lane, 0.042, -0.195) * rush * smoothstep(0.41, 1.3, abs(x));
    var asphalt: f32 = relief(vec2f(x * 6.3, z * 18.2 + 1.09 * sin(t)));
    var puddle: f32 = smoothstep(0.27, 0.72, asphalt);
    var reflection: f32 = pulse(49.3 * reflectX + 0.81 * asphalt);
    road *= 0.44 + 0.91 * asphalt;
    road += mix(sunlit, coldSky, reflection) * puddle * (0.177 + 0.43 * reflection) * bell(1.19 * h);
    var dash: f32 = smoothstep(0.19, 0.36, abs(cell(2.37 * z + 9.0 * t / TAU)));
    road += vec3f(0.69, 0.58, 0.41) * bell(44.4 * (abs(x) - 0.53)) * dash;
    col = mix(col, road, smoothstep(-0.003, 0.014, h));
    col += pigment(0.222) * 0.67 * bell(h * 27.0);

    // Repeating blocks in world space. Advance by one city length per loop.
    var traverse: f32 = 16.0*t/TAU;
    var rd: vec3f = normalize(vec3f(abs(side),-h,1.4));
    var nearest: f32 = 90.0;
    var localHit: vec3f = vec3f(0.0);
    var extent: vec3f = vec3f(0.0);
    var seedHit: f32 = 0.0;
    var origin: vec3f = vec3f(0.32*sin(t)*sign(side),0.08*sin(3.0*t),fract(traverse));
    var bankSide: f32 = sign(side);
    if (rigChanged()) {
        bankSide = 2.0 * step(0.0, side) - 1.0;
        rd.x *= bankSide;
        origin.x *= bankSide;
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.0);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        bankSide = 2.0 * step(0.0, rd.x) - 1.0;
        rd.x *= bankSide;
        origin.x *= bankSide;
    }
    for (var i: i32 = 0; i < 22; i++) {
        var j: f32 = f32(i);
        var id: f32 = 16.0*fract((j+floor(traverse))/16.0);
        var u: f32 = 0.5+0.5*sin(2.13*id+0.94*bankSide);
        var v: f32 = 0.5+0.5*cos(5.71*id+0.42*bankSide);
        var height: f32 = (1.81+3.66*u+0.61*mid);
        var dims: vec3f = vec3f(0.53+0.72*v,height*0.5,0.41+0.07*u);
        var block: vec3f = vec3f(1.62+0.63*v+dims.x,height*0.5-0.97,j+0.51);
        var building: vec4f = plankHit(origin-block,rd,dims);
        if (building.w<nearest) {
            nearest = building.w;
            localHit = building.xyz;
            extent = dims;
            seedHit = u;
        }
    }
    if (nearest<89.0) {
        var n: vec3f = bevelNormal(localHit);
        var face: vec3f = localHit*extent;
        var pos: vec3f = origin+rd*nearest;
        var uv: vec2f = vec2f(face.x+face.z,face.y);
        var panes: vec2f = uv*vec2f(8.0,12.0);
        var bars: vec2f = abs(fract(panes)-vec2f(0.5));
        var brick: f32 = max(bars.x,bars.y);
        var lit: f32 = smoothstep(0.31-0.32*treble,0.72,grit(floor(panes)+vec2f(5.71*seedHit)));
        var lines: f32 = 1.0-smoothstep(0.24,0.47,brick);
        var bevel: f32 = bell(44.0*(abs(localHit.y)-0.96))+bell(72.0*(abs(localHit.x)-abs(localHit.z)));
        var signLight: f32 = bell(15.0*(face.x+face.z+0.17))*pulse(8.0*pos.y-5.0*t);
        var glass: vec3f = pigment(0.38*seedHit-0.16)*(0.15+0.39*abs(n.x)+0.11*lit);
        glass += mix(sunlit,coldSky,seedHit)*(0.32+1.61*lit)*lines;
        glass += (sunlit+vec3f(0.17))*(1.37*bevel+1.73*signLight);
        glass += coldSky*bell(26.0*(pos.y-0.24))*pulse(3.1*seedHit+4.0*t);
        var haze: vec3f = mix(glass,0.65*sunlit+0.36*coldSky,smoothstep(2.1,21.0,nearest));
        col = mix(haze,col,smoothstep(16.3,20.7,nearest));
    }
    // Solid flyover rails mark the point where the towers meet the road.
    for (var j: i32 = 0; j < 2; j++) {
        var rank: f32 = f32(j);
        var railBox: vec3f = vec3f(1.382,-0.54+0.37*rank,11.0);
        var rail: vec4f = plankHit(origin-railBox,rd,vec3f(0.089,0.058,11.0));
        if (rail.w<nearest) {
            var sideN: vec3f = bevelNormal(rail.xyz);
            var panelZ: f32 = rail.w*rd.z+traverse;
            var dashLight: f32 = ridge(cos(TAU*panelZ+6.0*t));
            var surface: vec3f = coldSky*(0.12+0.68*abs(sideN.y))+sunlit*(0.26+1.88*dashLight)*bell(6.2*rail.y);
            col = mix(surface,col,smoothstep(15.0,20.2,rail.w));
            nearest = rail.w;
        }
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
