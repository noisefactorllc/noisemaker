@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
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

// Signed profile of a rounded band with a moving reflection and two cut edges.
fn enamel(d: f32, width: f32, tint: f32, light: f32) -> vec3f {
    var v: f32 = d / width;
    var aa: f32 = max(fwidth(v), 0.001);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    var sheen: f32 = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    var metal: vec3f = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3f(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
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

// Ray parameter and local coordinates on the nearest face of an oriented ellipsoid.
fn ovalHit(rayDir: vec3f, center: vec3f, axis: vec3f, flank: vec3f, radii: vec3f) -> vec4f {
    var up: vec3f = cross(axis,flank);
    var o: vec3f = -vec3f(dot(center,axis),dot(center,flank),dot(center,up))/radii;
    var d: vec3f = vec3f(dot(rayDir,axis),dot(rayDir,flank),dot(rayDir,up))/radii;
    var inv: f32 = 1.0/dot(d,d);
    var closeT: f32 = -dot(o,d)*inv;
    var foot: vec3f = o+closeT*d;
    var delta: f32 = 1.0-dot(foot,foot);
    if (delta <= 0.0) {
        return vec4f(0.0,0.0,0.0,99.0);
    }
    var nearT: f32 = closeT-sqrt(delta*inv);
    return vec4f(o+d*nearT,nearT);
}

fn ovalNormal(localPos: vec3f, axis: vec3f, flank: vec3f, radii: vec3f) -> vec3f {
    var v: vec3f = localPos/radii;
    return normalize(axis*v.x+flank*v.y+cross(axis,flank)*v.z);
}

fn glazeSurface(tint: vec3f, n: vec3f, rayDir: vec3f, key: vec3f, grain: f32) -> vec3f {
    var view: vec3f = reflect(rayDir,n);
    var rim: f32 = 1.0-clamp(-dot(rayDir,n),0.0,1.0);
    var lamp: f32 = ridge(max(dot(view,key),0.0));
    var panel: f32 = bell(21.0*(view.y+0.29*view.x-0.43));
    var enamelLight: vec3f = tint*(0.29+0.97*max(0.0,dot(n,key))+0.37*grain);
    enamelLight += (vec3f(0.22)+tint)*(rim*rim*1.27+0.41*panel);
    return enamelLight+vec3f(1.4*lamp*lamp*lamp+0.181*panel);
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
    var moon: vec2f = p - vec2f(0.19 * sin(t), 0.387 + 0.059 * cos(3.0 * t));
    var r: f32 = length(moon);
    var radius: f32 = 0.31 + 0.066 * 0.18f;
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var skyWindow: vec2f = p;
    if (rigChanged()) { skyWindow = rigLayerUV(p, 3.0, 52.0); }
    var stars: vec2f = rot(skyWindow, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * 0.16f));

    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(3.2 * windPos.x - 0.86 * windPos.y, 3.1 * windPos.y + 0.23 * sin(6.1 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(-0.86 * sin(t + 0.36 * stratus.y), 0.23 * cos(2.0 * t - 0.27 * stratus.x)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.51);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.913), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.359), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // The moons eclipse one another at conjunction. Smaller orbits pass behind.
    for (var k: i32 = 0; k < 3; k++) {
        var s: f32 = f32(k);
        var turn: f32 = 2.0 * t + 0.61 + 3.14159 * s + 0.64 * sin(t);
        var mainBody: f32 = smoothstep(1.0, 2.0, s);
        var depth: f32 = 0.87 + 0.192 * cos(turn);
        var orbit: vec2f = vec2f((1.096 + 0.244 * 0.24f) * sin(turn), 0.241 * cos(turn) * cos(2.0 * t) + 0.124 * sin(turn) + 0.21 * sin(3.0 * t));
        var q: vec2f = moon - orbit * (1.0 - mainBody);
        var size: f32 = radius * mix(0.613 * depth, 1.118 + 0.11 * sin(3.0 * t), mainBody);
        var d: f32 = length(q) - size;
        var rim: f32 = angleOf(q) + 3.0 * t + s;
        var tint: f32 = 0.183 * s - 0.194;
        col *= smoothstep(-0.012, 0.003, d);
        // Pitted basalt catches a different crescent of light on each body.
        var limb: f32 = sqrt(max(0.0, 1.0 - dot(q, q) / (size * size)));
        var basin: vec2f = rot(q / size, t + s) * 3.16 + vec2f(limb * 2.43, s * 7.13);
        var craters: f32 = relief(basin);
        var craterWall: f32 = bell(21.3 * (craters - 0.621));
        var impact: f32 = grit(basin * 5.21);
        var waxing: f32 = smoothstep(0.14, 1.0, cos(rim) * length(q) / size - 0.429 * limb);
        var planet: vec3f = pigment(tint + 0.121 * craters) * (craters + 0.39 * impact) * (0.088 + 1.1 * waxing);
        planet += sunlit * (0.076 + 0.58 * waxing) * craterWall;
        planet += coldSky * 0.27 * impact * bell(13.17 * d);
        col += planet * (1.0 - smoothstep(-0.014, 0.0, d));
        col += pigment(tint) * (0.53 + 0.98 * ridge(cos(rim))) * bell(33.0 * (d + 0.032));
        col += enamel(d, 0.014, tint, q.x * 7.0 + 4.0 * t);
        col += pigment(tint) * 0.52 * bell(11.0 * d);
        col += vec3f(1.28 * ridge(cos(2.0 * rim)) * bell(76.0 * d));
    }
    var h: f32 = -p.y - 0.172 + 0.07 * 0.18f;
    var z: f32 = 1.0 / (0.086 + max(0.0, h));
    var x: f32 = p.x * z + 0.66 * cos(1.32 * z + 4.0 * t);
    var grid: f32 = min(abs(cell(x * 0.88)), abs(cell(1.18 * z + 8.0 * t / TAU)));
    var floorLight: vec3f = neon(grid, 0.017 + 0.014 * 0.16f, 0.12 + 0.02 * z);
    floorLight += neon(abs(x) - 1.64, 0.029, 0.25);
    floorLight += pigment(-0.164) * ridge(cos(2.44 * z + 7.0 * t)) * bell(2.71 * x);
    var distant: f32 = 1.0 - smoothstep(0.21, 0.64, fwidth(z));
    floorLight *= (0.13 + 0.87 * distant) * smoothstep(0.0, 0.127, h);
    var floorPos: vec2f = vec2f(x * 3.41 + 0.38 * sin(2.0 * t - z), z * 8.17 + 1.36 * cos(t - x));
    var wet: f32 = relief(floorPos);
    var glassEdge: f32 = bell(17.81 * (grid - 0.076));
    var mirrored: vec3f = mix(coldSky, sunlit, (0.5 + 0.5 * cos(3.17 * x - 2.0 * t)));
    floorLight += mirrored * (0.131 + 0.61 * glassEdge) * (0.18 + 1.17 * wet) * distant;
    floorLight += (coldSky + 0.58 * sunlit) * bell(6.1 * h) * (0.22 + 0.39 * wisps);
    // The grid sits beneath broken obsidian sheets with bevelled seams.
    var plates: vec2f = vec2f(1.77 * x + 0.71 * z, 2.31 * z + 12.0 * t / TAU);
    var slate: vec2f = fract(plates) - vec2f(0.5);
    var stoneID: f32 = sin(11.2 * floor(plates.x) + TAU * 5.0 * floor(plates.y) / 12.0);
    var plane: f32 = abs(slate.x + stoneID * 0.71 * slate.y) - 0.124;
    var seam: f32 = max(abs(slate.x), abs(slate.y)) - 0.477;
    var shard: f32 = min(abs(plane), abs(seam));
    var surface: f32 = 0.19 + 0.34 * step(slate.x, stoneID * slate.y) + wet * 0.21;
    var border: f32 = smoothstep(0.49, 1.69, abs(x)) * distant;
    var plateLight: vec3f = mirrored * (surface * 0.47 + 0.51 * bell(33.7 * shard));
    plateLight += sunlit * 0.91 * ridge(cos(11.17 * z + 9.0 * t + stoneID)) * bell(12.1 * seam);
    floorLight = mix(floorLight, plateLight, border * smoothstep(-0.61, 0.41, stoneID) * 0.86);
    col = mix(col, floorLight, smoothstep(-0.003, 0.012, h));
    col += pigment(0.23) * 0.38 * bell(h * 14.0);

    var sight: vec3f = normalize(vec3f(moon,3.0));
    var skyEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        skyEye = rigOrigin(skyEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.0);
        sight = rigDirection(normalize(vec3f(sight.xy * rigFov(), sight.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var nearestStone: f32 = 90.0;
    for (var i: i32 = 0; i < 14; i++) {
        var j: f32 = f32(i);
        var arc: f32 = j*TAU/14.0+0.52*sin(2.0*t-j*TAU/7.0);
        var wobble: f32 = sin(2.31*j+3.0*t);
        var spin: f32 = 3.14*j-3.0*t;
        var axis: vec3f = vec3f(cos(spin),0.0,sin(spin));
        var flank: vec3f = vec3f(-sin(spin)*sin(arc),cos(arc),cos(spin)*sin(arc));
        var extent: vec3f = vec3f(0.046,0.096+0.031*wobble,0.053);
        var place: vec3f = vec3f(1.163*cos(arc),0.39*sin(arc)+0.127*wobble,3.0+0.61*sin(arc));
        var rock: vec4f = ovalHit(sight,place - skyEye,axis,flank,extent);
        if (rock.w<nearestStone && (place.z<3.0 || r>radius*1.19)) {
            nearestStone = rock.w;
            var sn: vec3f = ovalNormal(rock.xyz,axis,flank,extent);
            var material: vec3f = mix(coldSky,sunlit,0.5+0.5*wobble);
            col = glazeSurface(material,sn,sight,normalize(vec3f(-0.68,0.42,-0.56)),0.66);
        }
    }
    var bankRay: vec3f = normalize(vec3f(abs(p.x),-h,1.41));
    var bankOrigin: vec3f = vec3f(sign(p.x)*0.067*sin(3.0*t),0.06,0.41+0.1*cos(2.0*t));
    var bankSide: f32 = sign(p.x);
    if (rigChanged()) {
        bankSide = 2.0 * step(0.0, p.x) - 1.0;
        bankRay.x *= bankSide;
        bankOrigin.x *= bankSide;
        bankOrigin = rigOrigin(bankOrigin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.0);
        bankRay = rigDirection(normalize(vec3f(bankRay.xy * rigFov(), bankRay.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        bankSide = 2.0 * step(0.0, bankRay.x) - 1.0;
        bankRay.x *= bankSide;
        bankOrigin.x *= bankSide;
    }
    var nearest: f32 = 90.0;
    var localHit: vec3f = vec3f(0.0);
    var normalHit: vec3f = vec3f(0.0);
    var tintHit: f32 = 0.0;
    for (var i: i32 = 0; i < 19; i++) {
        var j: f32 = f32(i);
        var u: f32 = 0.5+0.5*sin(4.31*j+2.4*bankSide);
        var v: f32 = 0.5+0.5*cos(j*1.86+u*1.98);
        var az: f32 = j*0.71+0.21*cos(t);
        var lean: f32 = 0.15+0.13*cos(4.0*t+j+1.13*sin(t-0.78*j))+0.13*0.24f;
        var sizeY: f32 = 0.521+0.847*v+0.25*0.24f;
        var halfSize: vec3f = vec3f(0.078+0.089*u,sizeY,0.171);
        var anchor: vec3f = vec3f(2.18-0.47*u+0.033*j,-1.11+sizeY*0.84,1.32+0.316*j);
        var base: vec3f = bankOrigin-anchor;
        var o: vec3f = vec3f(rot(base.xy,lean),base.z);
        var d: vec3f = vec3f(rot(bankRay.xy,lean),bankRay.z);
        var oa: vec2f = rot(o.xz,az);
        var da: vec2f = rot(d.xz,az);
        var hit: vec4f = plankHit(vec3f(oa.x,o.y,oa.y),vec3f(da.x,d.y,da.y),halfSize);
        if (hit.w<nearest) {
            nearest = hit.w;
            localHit = hit.xyz;
            tintHit = u;
            var face: vec3f = bevelNormal(hit.xyz);
            var flatN: vec2f = rot(face.xz,-az);
            normalHit = vec3f(rot(vec2f(flatN.x,face.y),-lean),flatN.y);
        }
    }
    if (nearest<89.0) {
        var world: vec3f = bankRay*nearest+bankOrigin;
        var uv: vec2f = vec2f(world.x+0.61*world.z,world.y);
        var rock: f32 = relief(uv*vec2f(7.3,17.0));
        var nDotL: f32 = max(0.0,dot(normalHit,normalize(vec3f(-0.73,0.68,0.47))));
        var shade: f32 = 0.19+0.81*smoothstep(-0.99,0.71,world.y);
        var view: vec3f = reflect(bankRay,normalHit);
        var rimGlow: f32 = bell(13.0*(view.y+0.32*view.x-0.26));
        var chip: f32 = bell(27.0*(rock-0.57));
        var laser: f32 = bell(7.0*sin(6.31*world.y+2.37*world.z-6.0*t));
        var block: vec3f = pigment(0.29*tintHit)*(0.17+0.54*nDotL+0.32*rock);
        block += sunlit*(0.36*nDotL+1.83*laser+0.71*chip)+coldSky*(1.92*rimGlow+0.31);
        block += vec3f(0.47+0.16f)*bell(19.0*(localHit.y-0.941));
        col = mix(block*shade,0.56*sunlit+0.32*coldSky,0.67*smoothstep(2.1,7.41,nearest));
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
