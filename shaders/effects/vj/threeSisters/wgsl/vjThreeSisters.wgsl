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
@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var theta: f32 = angleOf(p);
    var sun: f32 = length(p);
    var star: f32 = sun - 0.315 - 0.28 * ridge(cos(6.0 * theta + 6.0 * t));
    var dark: f32 = ridge(cos(11.0 * sun - 6.0 * theta - 8.0 * t));
    col = pigment(0.872) * (0.186 + 0.49 * dark) * bell(2.21 * (sun - 1.07));
    // The far vault refracts the central light through successive layers of vapour.
    var radial: f32 = length(p);
    var bearing: f32 = angleOf(p);
    var spiralFlow: f32 = -2.49 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    var sootUV: vec2f = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2f(-p.y, p.x));
    var soot: f32 = relief(sootUV);
    var patina: f32 = relief(4.86 * sootUV + vec2f(1.29 * soot));
    var fume: f32 = bell(13.5 * (soot + 0.26 * patina - 0.71));
    var beam: f32 = ridge(cos(3.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    var bronze: vec3f = mix(pigment(0.183), vec3f(1.0, 0.95, 0.66), 0.18);
    var indigo: vec3f = mix(pigment(0.681), vec3f(0.86, 0.91, 1.0), 0.083);
    var descent: f32 = bell(1.79 * (radial - 1.123));
    var vault: vec3f = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.35 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Feathered eddies and a train of down mark the wake of each orbit.
    var gyre: f32 = 3.0 * (theta + t) - 3.76 * radial + 0.27 * sin(6.0 * theta + 3.0 * t);
    var vane: f32 = ridge(cos(gyre));
    var spray: f32 = cell(8.0 * radial + 0.54 * sin(gyre + 0.871 * soot) - 6.0 * t / TAU);
    var wake: f32 = smoothstep(0.53, 1.39, sun);
    col *= 1.0 - 0.57 * wake;
    col += indigo * (vane + 0.17) * (0.137 + 0.86 * bell(11.7 * spray)) * wake * (0.41 + patina);
    var divide: f32 = pulse(3.0*t+2.67);
    col += pigment(0.137)*(0.36+1.89*divide)*bell(4.17*sun);
    var rd: vec3f = normalize(vec3f(p,3.06));
    var rayEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.06);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var key: vec3f = normalize(vec3f(-0.56,0.72,-0.63));
    var nearest: f32 = 90.0;
    for (var j: i32 = 0; j < 3; j++) {
        var q: f32 = f32(j)*TAU/3.0;
        var orbit: f32 = q+t+0.4*sin(2.0*t)+0.61*mid;
        var beat: f32 = 6.0*t+q;
        var reach: f32 = 0.41+0.343*divide+0.086*bass;
        var pos: vec3f = vec3f(reach*cos(orbit),0.81*reach*sin(orbit),3.12+0.64*sin(orbit)+0.096*cos(beat));
        if (rigChanged()) { pos -= rayEye; }
        var axis: vec3f = normalize(vec3f(-sin(orbit),0.81*cos(orbit),0.59*cos(orbit)));
        var radialDir: vec3f = normalize(cross(axis,vec3f(0.0,0.0,1.0)));
        var bank: f32 = 0.55*sin(3.0*t+q);
        var wingDir: vec3f = radialDir*cos(bank)+cross(axis,radialDir)*sin(bank);
        var face: vec3f = cross(axis,wingDir);
        var shell: vec3f = vec3f(0.269,0.212+0.04*bass,0.205);
        var body: vec4f = ovalHit(rd,pos,axis,wingDir,shell);
        if (body.w<nearest) {
            nearest = body.w;
            var n: vec3f = ovalNormal(body.xyz,axis,wingDir,shell);
            var meridian: f32 = atan2(body.y,body.x+0.00001);
            var patternD: f32 = 16.0*body.z+4.0*meridian+1.41*cos(7.0*meridian+t);
            var etch: f32 = bell(6.3*sin(patternD));
            var pearl: f32 = ridge(cos(24.0*body.x+0.84*sin(9.3*body.y)));
            var surface: vec3f = pigment(0.04*f32(j))*(0.26+0.34*pearl)+bronze*(0.251+0.63*etch);
            // The shell folds in toward an iridescent seam on either flank.
            var offset: f32 = abs(body.y)-0.44;
            var slit: f32 = body.x-0.43+0.53*offset+0.31*offset*offset;
            var seam: f32 = abs(slit)+0.49*abs(offset);
            var recess: f32 = (1.0-smoothstep(0.071,0.166,seam))*smoothstep(0.12,0.36,body.z);
            var slope: vec3f = axis+wingDir*sign(body.y)*(0.53+0.62*offset);
            var facet: vec3f = normalize(n-0.46*slope*recess*clamp(19.0*slit,-1.0,1.0));
            col = glazeSurface(surface,facet,rd,key,etch)*(1.0-0.89*recess);
            col += indigo*bell(16.0*body.y)*(0.74+treble);
            var gleam: f32 = bell(39.0*(slit-0.012))*bell(5.3*offset);
            var grain: f32 = 0.29+0.68*ridge(cos(11.0*offset-beat));
            col += (indigo+vec3f(0.21))*gleam*recess*(0.69+grain+0.46*treble);
            col += bronze*recess*bell(49.0*(seam-0.126))*(0.11+0.41*etch);
        }
        for (var k: i32 = 0; k < 2; k++) {
            var side: f32 = f32(k)*2.0-1.0;
            var root: vec3f = pos+wingDir*side*0.153;
            for (var kFeather: i32 = 0; kFeather < 4; kFeather++) {
                var f: f32 = f32(kFeather);
                var angle: f32 = 0.861*sin(beat-0.29*f);
                var stem: vec3f = normalize(side*wingDir*cos(angle)+face*sin(angle)-axis*(0.91-0.38*f));
                var tangent: vec3f = normalize(cross(axis,stem));
                var span: f32 = 0.167+0.085*divide-0.023*f;
                var radii: vec3f = vec3f(span,0.025,0.071);
                var wing: vec4f = ovalHit(rd,root+stem*span*0.821,stem,tangent,radii);
                if (wing.w<nearest) {
                    nearest = wing.w;
                    var n: vec3f = ovalNormal(wing.xyz,stem,tangent,radii);
                    var vein: f32 = ridge(cos(34.0*wing.x+7.0*abs(wing.z)));
                    var plume: vec3f = mix(indigo,bronze,0.37+0.28*sin(q+f))*(0.41+0.64*vein);
                    col = glazeSurface(plume,n,rd,key,vein)+vec3f(0.27*bell(21.0*wing.z));
                }
            }
        }
    }
    // Carry linear light and coverage separately until the final resolve.
    col *= 0.86 + 0.26 * glow;
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
