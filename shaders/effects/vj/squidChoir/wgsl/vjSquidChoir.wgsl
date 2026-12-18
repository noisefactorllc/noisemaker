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

    // Refracted light and suspended motes pass behind the silhouette.
    var waterUV: vec2f = p;
    if (rigChanged()) { waterUV = rigLayerUV(p, 2.83, 13.0); }
    var siltUV: vec2f = p;
    if (rigChanged()) { siltUV = rigLayerUV(p, 2.83, 6.7); }
    var veil: f32 = waterUV.x - 0.26 * waterUV.y + 0.21 * sin(3.7 * waterUV.y + 2.0 * t);
    var ray: f32 = 8.0 * veil + 1.1 * sin(4.5 * veil - t) - 2.0 * t;
    var shaft: f32 = ridge(cos(ray)) + 0.49 * ridge(cos(13.0 * veil + 1.76 * sin(4.5 * veil - t) - 3.0 * t + 0.6 * sin(17.0 * veil + t)));
    var dust: vec2f = siltUV * 5.0 + vec2f(0.34 * sin(2.0 * t + siltUV.y), 8.0 * t / TAU);
    var tile: vec2f = floor(dust);
    var grain: vec2f = fract(vec2f(tile.x, fract(tile.y * 0.125) * 8.0) * vec2f(0.1977, 0.1643));
    grain += vec2f(dot(grain, grain.yx + vec2f(15.19)));
    var scatter: f32 = 18.0 * fract((grain.x + grain.y) * grain.y);
    var mote: vec2f = fract(dust) - vec2f(0.5) - 0.26 * sin(vec2f(scatter, 2.3 * scatter));
    var sparks: f32 = (1.0 - smoothstep(0.08, 0.237, length(mote))) * bell(length(mote) * (17.0 + 10.0 * sin(scatter))) * ridge(cos(4.0 * scatter - 2.0 * t));
    col = pigment(0.935) * (0.14 + 0.14 * shaft) * bell(1.6 * (waterUV.y - 0.76));
    col += pigment(0.138) * (0.16 * bell(1.57 * length(waterUV)) + (0.34 + 0.37 * treble) * sparks);

    // Sun shafts spread from a moving lens on the surface of the water.
    var driftUV: vec2f = waterUV + vec2f(0.21 * sin(t), -0.073 * cos(2.0 * t));
    var depthUV: f32 = max(0.15, 1.47 - waterUV.y);
    var beamUV: f32 = (waterUV.x + 1.13 + 0.28 * cos(t)) / depthUV;
    var mist: f32 = relief(3.7 * driftUV + 0.47 * vec2f(cos(t), sin(t)));
    var shaftField: f32 = relief(vec2f(6.3 * beamUV, 9.87 + 0.89 * sin(t)));
    var lensLight: f32 = smoothstep(0.472, 0.97, shaftField + 0.25 * mist) * bell(0.63 * beamUV);
    var surface: vec2f = vec2f(4.1 * beamUV + 0.46 * cos(t), 7.24 / depthUV + 0.57 * sin(2.0 * t));
    var caustics: f32 = relief(surface + vec2f(mist, shaftField));
    var laceLight: f32 = bell(16.4 * (caustics - 0.528));
    var sunlight: vec3f = mix(pigment(0.867), vec3f(0.89, 0.95, 1.0), 0.233);
    col += sunlight * (0.09 + 1.07 * lensLight + 0.4 * mist) * bell(1.23 * depthUV);
    col += sunlight * (0.26 + 1.42 * lensLight) * laceLight * smoothstep(0.31, 1.16, waterUV.y);
    col += pigment(0.935) * (0.26 + lensLight) * bell((mist - 0.58) * 9.2) * bell(1.8 * waterUV.y);

    // Build a reef of standing corals with a staggered shoal moving between them.
    var rd: vec3f = normalize(vec3f(p,2.83));
    var rayEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.83);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var key: vec3f = normalize(vec3f(-0.48+0.31*sin(t),0.89,-0.38));
    var nearest: f32 = 90.0;
    for (var j: i32 = 0; j < 3; j++) {
        var layer: f32 = f32(j);
        var z: f32 = 2.18+layer*1.35;
        var offset: f32 = 0.19*sin(t)+0.16*layer;
        // Leaning tips can cross a cell edge. Compare depths even where
        // adjacent stems overlap, including the oblique rays near the edges.
        if (rigChanged() && (abs(rd.z) < 0.08 || (z - rayEye.z) * rd.z <= 0.0)) { continue; }
        var nearestId: f32 = floor((p.x*z/2.83-offset)*5.13+0.5);
        if (rigChanged()) { nearestId = floor((rayEye.x + rd.x * (z - rayEye.z) / rd.z - offset) * 5.13 + 0.5); }
        var reach: f32 = 0.247 + 0.145 * abs(rd.x / rd.z);
        var count: i32 = i32(floor(reach * 5.13 + 0.5));
        for (var k: i32 = -count; k <= count; k++) {
            var id: f32 = nearestId + f32(k);
            var seed: f32 = grit(vec2f(id,7.3*layer));
            var axis: vec3f = normalize(vec3f(0.09*sin(t*2.0+id),1.0,0.038));
            var foot: vec3f = vec3f(id/5.13+offset+0.072*(seed-0.5),-1.11*z/2.83,z);
            if (rigChanged()) { foot -= rayEye; }
            var tip: vec3f = foot+axis*(0.085+0.51*seed*seed+0.28*layer);
            var coral: vec4f = spineHit(rd,foot,tip,0.058+seed*0.033);
            if (coral.w<nearest) {
                nearest = coral.w;
                var ridgeLine: f32 = cos(61.0*dot(rd*nearest-foot,axis)+0.83*coral.x);
                var openTop: f32 = max(0.0,dot(axis,coral.xyz));
                var skin: vec3f = pigment(0.852+0.04*seed)*(0.275+0.171*ridgeLine);
                col = glazeSurface(skin,coral.xyz,rd,key,seed)*(1.0-0.83*openTop);
                col += sunlight*bell(17.0*(openTop-0.56))*(0.62+treble);
                col *= 0.29+0.33*seed;
            }
        }
    }
    for (var j: i32 = 0; j < 2; j++) {
        var layer: f32 = f32(j);
        var z: f32 = 2.56+1.66*layer;
        var drift: f32 = 0.43*sin(t+layer);
        var stepX: f32 = 1.06-0.27*layer;
        var across: f32 = p.x * z / 2.83 - drift;
        if (rigChanged()) {
            if (abs(rd.z) < 0.08 || (z - rayEye.z) * rd.z <= 0.0) { continue; }
            across = rayEye.x + rd.x * (z - rayEye.z) / rd.z - drift;
        }
        var nearestId: f32 = floor(across / stepX + 0.5);
        var span: f32 = 0.65 + 0.81 * abs(rd.x / rd.z);
        var neighbours: i32 = i32(floor(span / stepX + 0.5));
        for (var neighbour: i32 = -neighbours; neighbour <= neighbours; neighbour++) {
            var id: f32 = nearestId + f32(neighbour);
            if (abs(across - id * stepX) > span) { continue; }
            var beat: f32 = 4.0*t+id*2.14+1.6*layer;
            var kick: f32 = pulse(beat);
            var spin: f32 = t+0.65*id;
            var pos: vec3f = vec3f(id*stepX+drift,0.16+0.39*sin(2.0*t+id)+0.118*kick,z+0.137*cos(spin));
            if (rigChanged()) { pos -= rayEye; }
            var rayGap: vec3f = cross(pos, rd);
            if (dot(rayGap, rayGap) > 0.95) { continue; }
            var axis: vec3f = normalize(vec3f(0.29*cos(spin),1.0,0.423*sin(spin*2.0)));
            var finAxis: vec3f = normalize(cross(axis,vec3f(sin(spin)*0.67,0.0,1.0)));
            var muzzle: vec3f = cross(axis,finAxis);
            var tint: f32 = 0.094+0.092*cos(id);
            var radii: vec3f = vec3f(0.303+0.062*kick,0.177-0.039*kick+0.036*bass,0.161);
            var mantle: vec4f = ovalHit(rd,pos,axis,finAxis,radii);
            var fog: f32 = 1.0-0.63*layer;
            if (mantle.w<nearest) {
                nearest = mantle.w;
                var n: vec3f = ovalNormal(mantle.xyz,axis,finAxis,radii);
                var meridian: f32 = atan2(mantle.y,mantle.z+0.00001);
                var patches: f32 = relief(mantle.xy*7.8+vec2f(1.71*mantle.z));
                var fleck: f32 = smoothstep(0.63,0.81,patches);
                var line: f32 = ridge(cos(11.0*meridian+1.63*sin(mantle.x*4.0-beat)));
                var skin: vec3f = pigment(tint)*(0.23+0.63*line+0.33*patches);
                skin += pigment(-0.071)*(0.36+0.79*fleck)*pulse(19.0*mantle.x-beat);
                // A chevron of photophores sits under the translucent mantle.
                var lateral: f32 = abs(mantle.y)-0.43;
                var fold: f32 = mantle.x+0.51-0.28*lateral-0.28*lateral*lateral;
                var socket: f32 = abs(fold)+0.31*abs(lateral);
                var inset: f32 = (1.0-smoothstep(0.053,0.139,socket))*smoothstep(0.18,0.41,mantle.z);
                var slope: vec3f = axis-finAxis*sign(mantle.y)*(0.28+0.56*lateral);
                var facet: vec3f = normalize(n-0.56*slope*inset*clamp(fold*22.0,-1.0,1.0));
                var strand: f32 = bell(48.0*(fold-0.013))*bell(5.1*lateral);
                var twinkle: f32 = pulse(9.0*meridian-beat);
                var pearls: f32 = bell(4.8*sin(28.0*lateral))*bell(33.0*(fold+0.053));
                var gleam: vec3f = (sunlight+vec3f(0.21))*(strand+0.49*pearls)*(0.56+0.71*twinkle+0.27*treble);
                var coat: vec3f = glazeSurface(skin,facet,rd,key,patches)+sunlight*fleck*(0.73+treble);
                col = fog*(coat*(1.0-0.83*inset)+gleam*inset);
            }
            for (var k: i32 = 0; k < 2; k++) {
                var side: f32 = f32(k)*2.0-1.0;
                var sail: vec3f = normalize(axis+side*(0.34+0.34*kick)*finAxis);
                var edge: vec3f = cross(muzzle,sail);
                var gill: vec3f = pos+side*0.162*finAxis+0.124*axis;
                var size: vec3f = vec3f(0.183,0.054+0.036*bass,0.044);
                var wing: vec4f = ovalHit(rd,gill,sail,edge,size);
                if (wing.w<nearest) {
                    nearest = wing.w;
                    var n: vec3f = ovalNormal(wing.xyz,sail,edge,size);
                    var ribs: f32 = ridge(cos(23.0*wing.x-beat));
                    col = glazeSurface(pigment(0.216)*(0.21+ribs),n,rd,key,ribs)*fog;
                }
            }
            // Only rays near the trailing cone need the articulated arms.
            var hub: vec3f = pos - axis * 0.48;
            var delta: vec3f = cross(hub, rd);
            if (dot(delta, delta) < 0.48) {
                for (var k: i32 = 0; k < 6; k++) {
                    var strand: f32 = TAU*f32(k)/6.0+spin;
                    var radial: vec3f = finAxis*cos(strand)+muzzle*sin(strand);
                    var end: vec3f = pos-0.186*axis+0.084*radial;
                    // Bound the swept strand around the projected axis.
                    var perpendicular: vec3f = cross(rd, axis);
                    var gap: f32 = dot(perpendicular, end);
                    if (gap * gap > 0.069 * dot(perpendicular, perpendicular)) { continue; }
                    for (var m: i32 = 0; m < 5; m++) {
                        var f: f32 = f32(m+1)*0.2;
                        var start: vec3f = end;
                        end = pos-axis*(0.18+0.615*f)+radial*(0.092+0.079*f*sin(4.1*f-beat+strand));
                        end += finAxis*(0.097+0.055*mid)*f*sin(4.93*f-beat+0.81*sin(strand)+1.31*layer);
                        var arm: vec4f = spineHit(rd,start,end,0.021-0.012*f);
                        if (arm.w<nearest) {
                            nearest = arm.w;
                            var distanceAlong: f32 = dot(rd * arm.w - start, end - start) / dot(end - start, end - start);
                            var lengthwise: f32 = f - 0.2 * (1.0 - clamp(distanceAlong, 0.0, 1.0));
                            var glint: f32 = ridge(cos(lengthwise * 5.3 - beat + strand));
                            var armSkin: vec3f = pigment(tint + 0.036 * f32(k)) * (0.33 + 0.33 * glint);
                            col = fog * (glazeSurface(armSkin, arm.xyz, rd, key, glint) + sunlight * glint * (0.38 + treble));
                            col *= smoothstep(-0.037, 0.31, lengthwise);
                        }
                    }
                }
            }
        }
    }
    // Carry linear light and coverage separately until the final resolve.
    col *= 0.86 + 0.26 * glow;
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
