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


const TAU: f32 = 6.28318530718;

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

// Clip the ray to the finite cylinder, then resolve its rounded caps.
fn spineHit(rayDir: vec3f, a: vec3f, b: vec3f, radius: f32) -> vec4f {
    var path: vec3f = b - a;
    var axial: f32 = dot(rayDir, path);
    var screen: vec3f = path - rayDir * axial;
    var screen2: f32 = dot(screen, screen);
    var u: f32 = -dot(screen, a) / max(0.0000001, screen2);
    var centre: vec3f = a + path * clamp(u, 0.0, 1.0);
    var miss: vec3f = cross(centre, rayDir);
    var emptyHit: vec4f = vec4f(0.0, 0.0, 0.0, 99.0);
    if (dot(miss, miss) >= radius * radius) { return emptyHit; }

    var end: f32 = 0.0;
    if (screen2 > 0.0000001) {
        var path2: f32 = dot(path, path);
        var foot: vec3f = a + path * u;
        var offset: vec3f = rayDir * dot(rayDir, foot) - foot;
        var halfChord: f32 = sqrt(max(0.0, radius * radius - dot(offset, offset)) * path2 / screen2);
        var joint: f32 = u - halfChord * axial / path2;
        if (joint >= 0.0 && joint <= 1.0) {
            var z: f32 = dot(rayDir, foot) - halfChord;
            return vec4f((z * rayDir - a - joint * path) / radius, z);
        }
        end = step(1.0, joint);
    } else if (axial < 0.0) {
        end = 1.0;
    }
    centre = a + end * path;
    var depth: f32 = dot(centre, rayDir);
    var offset: vec3f = depth * rayDir - centre;
    var h: f32 = radius * radius - dot(offset, offset);
    if (h <= 0.0) { return emptyHit; }
    var z: f32 = sqrt(h);
    return vec4f((offset - rayDir * z) / radius, depth - z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var x: f32 = abs(p.x) + 0.16 * sin(4.0 * p.y - 3.0 * t);
    var wave: f32 = cell(2.3 * x - 0.17 * cos(6.0 * x - 4.0 * p.y + 3.0 * t) + t / TAU);
    col = pigment(0.68) * (0.056 + 0.45 * bell(2.9 * (x - 0.87))) * (0.49 + 0.88 * bell(13.0 * wave));
    // The far vault refracts the central light through successive layers of vapour.
    var radial: f32 = length(p);
    var bearing: f32 = atan2(p.y, p.x + 0.000001);
    var spiralFlow: f32 = 0.43 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    var sootUV: vec2f = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2f(-p.y, p.x));
    var soot: f32 = relief(sootUV);
    var patina: f32 = relief(4.86 * sootUV + vec2f(1.29 * soot));
    var fume: f32 = bell(13.5 * (soot + 0.26 * patina - 0.71));
    var beam: f32 = ridge(cos(7.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    var bronze: vec3f = mix(pigment(0.688), vec3f(1.0, 0.95, 0.66), 0.18);
    var indigo: vec3f = mix(pigment(0.123), vec3f(0.86, 0.91, 1.0), 0.083);
    var descent: f32 = bell(1.79 * (radial - 1.123));
    var vault: vec3f = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.21 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Opposite phases turn the two spines through the same opening.
    var rd: vec3f = normalize(vec3f(p,3.12));
    var rayEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.12);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var key: vec3f = normalize(vec3f(-0.48+0.44*cos(2.0*t),0.75,-0.42));
    var nearT: f32 = 90.0;
    for (var j: i32 = 0; j < 2; j++) {
        var side: f32 = 1.0-2.0*f32(j);
        var cycle: f32 = 3.0*t+side*0.73;
        var neck: vec3f = vec3f(0.0,-1.42,3.27);
        if (rigChanged()) { neck -= rayEye; }
        var last: vec3f = neck;
        var tint: f32 = 0.053*side;
        for (var k: i32 = 0; k < 16; k++) {
            var f: f32 = f32(k+1)/16.0;
            var a: f32 = 12.1*f-4.0*t;
            var spread: f32 = smoothstep(0.53,0.94,f);
            var lateral: f32 = mix(0.347*sin(a),0.61+(0.206+mid*0.156)*sin(cycle+2.7*f),spread);
            var deep: f32 = mix(0.46*cos(a),0.59*cos(2.0*t+0.91*f),spread);
            last = neck;
            neck = vec3f(side*lateral+0.16*sin(6.0*f+t),-1.42+1.86*f+0.097*f*sin(cycle),3.23+side*deep);
            if (rigChanged()) { neck -= rayEye; }
            var girth: f32 = 0.059+f*0.068+0.024*bass;
            var h: vec4f = spineHit(rd,last,neck,girth);
            if (h.w<nearT) {
                nearT = h.w;
                var hit: vec3f = rd*h.w;
                var longitude: f32 = atan2(h.x,h.z+0.00001);
                var tileY: f32 = hit.y*17.0+0.18*cos(8.0*longitude);
                var scales: f32 = bell(13.0*(abs(cell(tileY))+0.54*abs(cell(6.0*longitude/TAU))-0.411));
                var charge: f32 = ridge(cos(hit.y*12.1-5.0*t+side));
                var jade: vec3f = pigment(tint+0.051*sin(longitude))*0.46+bronze*scales*0.79;
                col = glazeSurface(jade,h.xyz,rd,key,charge)*0.69+indigo*charge*(0.24+treble);
            }
        }
        var rise: vec3f = normalize(vec3f(0.31*cos(cycle),1.0,-0.31));
        var widthAxis: vec3f = normalize(cross(rise,vec3f(0.53*sin(cycle)+0.42*side,0.0,1.0)));
        var face: vec3f = cross(rise,widthAxis);
        var radii: vec3f = vec3f(0.357,0.263+0.064*bass+0.038*cos(4.0*t),0.136);
        var hood: vec4f = ovalHit(rd,neck,rise,widthAxis,radii);
        if (hood.w<nearT) {
            nearT = hood.w;
            var n: vec3f = ovalNormal(hood.xyz,rise,widthAxis,radii);
            var ribs: f32 = ridge(cos(45.0*hood.x+8.0*abs(hood.y)));
            var lace: f32 = bell(22.0*(abs(hood.y)+0.39*abs(hood.x)-0.74));
            var skin: vec3f = pigment(tint)*(0.33+0.25*ribs)+bronze*(0.21+0.87*lace);
            col = glazeSurface(skin,n,rd,key,ribs);
            col += indigo*bell(91.0*(abs(hood.y)-0.676))*treble;
        }
        var skull: vec3f = neck+rise*0.119+face*0.166;
        var size: vec3f = vec3f(0.198,0.161,0.212);
        var head: vec4f = ovalHit(rd,skull,rise,widthAxis,size);
        if (head.w<nearT) {
            nearT = head.w;
            var n: vec3f = ovalNormal(head.xyz,rise,widthAxis,size);
            var gem: f32 = ridge(cos(16.0*head.x+3.0*cos(9.0*head.y)));
            // Slender recesses in the scales catch light along one lip.
            var lateral: f32 = abs(head.y)-0.548;
            var furrow: f32 = head.x-0.193-0.46*lateral+0.62*lateral*lateral;
            var bevel: f32 = abs(furrow)+0.39*abs(lateral);
            var hollow: f32 = (1.0-smoothstep(0.066,0.164,bevel))*smoothstep(0.17,0.46,head.z);
            var slope: vec3f = rise*(1.0-0.28*abs(lateral))-widthAxis*sign(head.y)*(0.46-1.24*lateral);
            var facet: vec3f = normalize(n-0.62*hollow*clamp(furrow*19.0,-1.0,1.0)*slope);
            var ripple: f32 = ridge(cos(34.0*head.x-4.0*cos(9.0*head.y)));
            var scales: vec3f = pigment(tint-0.153)*(0.41+0.34*gem+0.17*ripple)+bronze*0.21*gem;
            col = glazeSurface(scales,facet,rd,key,gem)*(1.0-0.86*hollow);
            var incision: f32 = bell(44.0*(furrow+0.011))*bell(6.4*lateral);
            var iridescence: f32 = 0.26+0.51*ridge(cos(7.0*lateral-2.0*t+side));
            col += (pigment(tint+0.038)+vec3f(0.17))*incision*hollow*(0.67+iridescence+0.42*treble);
            var jaw: f32 = head.x + 0.39 - 0.17 * head.z + 0.19 * head.y * head.y;
            col *= 1.0 - 0.83 * bell(34.0 * jaw) * smoothstep(-0.36, 0.54, head.z);
            col += bronze * (0.36 + treble) * bell(46.0 * (jaw + 0.071));
            col += bronze * bell(42.0 * (bevel - 0.112)) * hollow * (0.29 + 0.38 * gem);
        }
    }
    // Carry linear light and coverage separately until the final resolve.
    col *= 0.86 + 0.26 * glow;
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
