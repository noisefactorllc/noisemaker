@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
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

    // The vortices pull the upper and lower faces of the weave in opposite directions.
    var pole: vec2f = vec2f(0.634 * cos(t), 0.464 * sin(t));
    var warp: f32 = 3.78 + 1.24 * bass + 0.49 * cos(3.0 * t);
    var eye: vec2f = rot(p, 0.14 * cos(2.0 * t));
    col = pigment(-0.209) * (0.043 + 0.28 * bell(3.9 * length(p + pole)));
    col += pigment(0.113) * 0.262 * bell(3.6 * length(p - pole));
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var depth: f32 = 0.33333 * k;
        var clock: f32 = 2.0 * t + k * 1.52;
        var drag: f32 = warp * (0.69 + 0.31 * depth);
        var q: vec2f = rot(eye, 0.12 * sin(clock) + 0.18 * mid) * (1.28 - 0.29 * depth);
        q = rot(q - pole, drag * bell(2.42 * length(q - pole))) + pole;
        q = rot(q + pole, -drag * bell(2.19 * length(q + pole))) - pole;
        var ripple: f32 = sin(3.85 * q.x + clock) + 0.23 * sin(8.32 * q.x - 3.0 * t);
        var width: f32 = 0.277 + 0.117 * cos(3.8 * q.x - clock) + 0.039 * bass;
        var along: f32 = (q.y + 0.198 * ripple + 0.33 * cos(clock)) / width;
        var d: f32 = abs(along) - 1.0;
        var turn: f32 = 2.9 * along + 1.64 * sin(4.72 * q.x - clock);
        var lobe: f32 = ridge(cos(turn + 0.69 * cos(clock + q.x)));
        var sheen: f32 = ridge(cos(2.2 * q.x - 3.0 * t + turn * 0.24));
        var yarn: f32 = cell(8.6 * along + 0.079 * sin(9.5 * q.x - 2.0 * t));
        var weave: f32 = bell(6.81 * yarn) * (1.0 - smoothstep(0.02, 0.084, fwidth(along)));
        var dye: f32 = 0.126 * sin(2.88 * depth + q.x + clock) - 0.054;
        var fabric: vec3f = pigment(dye) * (0.19 + 0.29 * pulse(turn) + 0.53 * lobe);
        fabric *= 0.71 + 0.47 * weave;
        fabric += pigment(0.222) * (0.073 + 0.56 * lobe + 0.32 * weave) * sheen;
        fabric += vec3f(0.67, 0.45, 0.48) * (0.82 * lobe * sheen + 0.14 * weave);
        var cover: f32 = 1.0 - smoothstep(-0.021, 0.023, d);
        col *= 0.47 + 0.53 * smoothstep(0.0, 0.36, d);
        col = mix(col, fabric * (0.6 + 0.41 * depth), cover);
        col += neon(d, 0.018, 0.161) * (0.19 + 0.31 * treble + 0.25 * sheen);
        col += neon(d - 0.143 - 0.041 * ripple, 0.007, -0.338) * (0.16 + 0.41 * sheen);
    }

    // The two swimmers bank through the cloth, turning the dorsal line away from the lens.
    var rd: vec3f = normalize(vec3f(eye,3.19));
    var key: vec3f = normalize(vec3f(-0.59,0.61,-0.57));
    var nearest: f32 = 90.0;
    for (var j: i32 = 0; j < 2; j++) {
        var side: f32 = 1.0-2.0*f32(j);
        var beat: f32 = 4.0*t+side;
        var pos: vec3f = vec3f(pole*side,3.18+0.52*side*cos(t));
        var axis: vec3f = side*normalize(vec3f(-0.65*sin(t),0.51*cos(t),-0.46*sin(t)));
        var base: vec3f = normalize(cross(vec3f(0.0,0.0,1.0),axis));
        var roll: f32 = 0.61*sin(3.0*t+side)+0.24*mid;
        var across: vec3f = base*cos(roll)+cross(axis,base)*sin(roll);
        var dorsal: vec3f = -cross(axis,across);
        var tint: f32 = 0.092+0.128*side;
        var radii: vec3f = vec3f(0.347,0.145+0.016*bass,0.161);
        var body: vec4f = ovalHit(rd,pos,axis,across,radii);
        if (body.w<nearest) {
            nearest = body.w;
            var n: vec3f = ovalNormal(body.xyz,axis,across,radii);
            var a: f32 = atan2(body.y,-body.z+0.00001);
            var scales: f32 = ridge(cos(49.0*body.x+1.89*cos(12.0*a)));
            var cloud: f32 = sin(7.31*body.x+sin(a*3.0))+0.37*sin(19.0*body.x+2.0*a);
            var skin: vec3f = mix(pigment(tint),vec3f(0.96,0.74,0.57),smoothstep(-0.18,0.25,cloud));
            col = glazeSurface(skin*(0.44+0.23*scales),n,rd,key,scales);
            col += pigment(0.176)*bell(a*12.0)*(0.31+treble);
        }
        for (var k: i32 = 0; k < 2; k++) {
            var signFin: f32 = f32(k)*2.0-1.0;
            var swish: f32 = 0.47*sin(beat)+0.159*sin(7.0*t);
            var heel: vec3f = pos-0.295*axis;
            var finAxis: vec3f = normalize(-axis+across*(swish+0.43*signFin));
            var rib: vec3f = normalize(cross(dorsal,finAxis));
            var finSize: vec3f = vec3f(0.157,0.055,0.035);
            var fin: vec4f = ovalHit(rd,heel+finAxis*0.126,finAxis,rib,finSize);
            if (fin.w<nearest) {
                nearest = fin.w;
                var n: vec3f = ovalNormal(fin.xyz,finAxis,rib,finSize);
                var vein: f32 = ridge(cos(18.7*fin.y+1.7*fin.x));
                col = glazeSurface(pigment(tint)*(0.43+vein),n,rd,key,vein);
            }
            var lens: vec3f = pos+0.238*axis+0.08*across*signFin+0.073*dorsal;
            var pearl: vec4f = ovalHit(rd,lens,axis,across,vec3f(0.031));
            if (pearl.w<nearest) {
                nearest = pearl.w;
                col = vec3f(0.034,0.017,0.053)+vec3f(0.82)*bell(length(pearl.xy-vec2f(-0.18,0.31))*6.4);
            }
        }
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = eye + 0.16 * vec2f(sin(2.0 * t + depth), cos(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck * vec2f(0.62, 1.18)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.203) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.07;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
