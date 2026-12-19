const nmExtendedColor: bool = false;

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> form: f32;
@group(0) @binding(7) var<uniform> spread: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn abRotate(u: vec2f, a: f32) -> vec2f {
    return cos(a)*u+sin(a)*vec2f(-u.y,u.x);
}
// Preserve the original lattice phases with Q24 fixed-point products.
// Split the operands so both backends need only unsigned 32-bit arithmetic.
fn phaseProduct(a: u32, b: u32) -> u32 {
    let ah: u32 = a >> 16u;
    let bh: u32 = b >> 16u;
    let al: u32 = a & 65535u;
    let bl: u32 = b & 65535u;
    // Overflow in the final mix discards only whole cycles.
    return ((ah * bh) << 8u) + ((ah * bl + al * bh + ((al * bl) >> 16u) + 128u) >> 8u);
}

fn phaseMix(p: vec3u) -> f32 {
    let q: vec3u = p.yzx + vec3u(657163520u);
    let d: u32 = phaseProduct(p.x, q.x) + phaseProduct(p.y, q.y) + phaseProduct(p.z, q.z);
    return f32(phaseProduct(p.x + p.y + d + d, p.z + d) & 16777215u) / 16777216.0;
}

fn latticePhase(cell: vec2i) -> vec3u {
    let key: vec3u = vec3u(13837848u, 13824426u, 13059385u);
    var r: vec3u = bitcast<vec3u>(cell.xyx) * key;
    // Retain the original phase spacing farther from the image center.
    var mask: vec3u = (vec3u(abs(cell.xyx)) * (key >> vec3u(8u))) >> vec3u(16u);
    mask |= mask >> vec3u(1u);
    mask |= mask >> vec3u(2u);
    mask |= mask >> vec3u(4u);
    mask |= mask >> vec3u(8u);
    let odd: vec3u = min(min(mask, r & (mask + vec3u(1u))), vec3u(1u));
    r = (r + (mask >> vec3u(1u)) + odd) & ~mask;
    return ((r + vec3u(3u) + ((r >> vec3u(3u)) & vec3u(1u))) >> vec3u(3u)) & vec3u(16777215u);
}

fn abHash(cell: vec2i) -> f32 {
    return phaseMix(latticePhase(cell));
}
fn abVelvet(h: f32, widthV: f32) -> f32 {
    var v: f32 = h/max(0.00001,widthV);
    return exp(-v*v);
}
fn abPulse(p: vec2f) -> f32 {
    return exp(-dot(p,p));
}
fn abShade(d: f32, a: vec3f, b: vec3f, c: vec3f) -> vec3f {
    var mid: vec3f = mix(a,b,smoothstep(0.04,0.62,d));
    return mix(mid,c,smoothstep(0.58,1.0,d));
}
fn abOver(under: vec4f, tint: vec3f, alpha: f32, z: f32) -> vec4f {
    var w: f32 = clamp(alpha,0.0,1.0);
    return mix(under,vec4f(tint,z),w);
}
fn abGlow(under: vec4f, tint: vec3f, amount: f32, z: f32) -> vec4f {
    var intensity: f32 = max(0.0,amount);
    return vec4f(under.rgb+tint*intensity,mix(under.w,z,1.0-exp(-intensity)));
}
fn abDust(p: vec2f, a: f32, softness: f32) -> f32 {
    var cell: vec2f = floor(p);
    var u: vec2f = fract(p)-vec2f(0.5);
    var id: f32 = abHash(vec2i(cell));
    var offset: vec2f = vec2f(0.063*sin(a+id*17.3),0.16*cos(a+0.38*cell.x+id));
    var sizeV: f32 = softness*(0.04+0.11*id)*(0.81+0.38*sin(2.0*a+0.42*cell.y+6.3*id));
    return abPulse((u-offset)/sizeV)*smoothstep(0.48,0.96,id);
}
fn abSwirl(p: vec2f, a: f32, power: f32) -> vec2f {
    var m: f32 = dot(p,p);
    return abRotate(p,(power+0.34*sin(a-5.8*m+1.6*p.y))/(1.0+m*4.21));
}
fn abVolume(pos: vec3f, angleV: f32) -> f32 {
    var f: vec3f = pos;
    var pattern: f32 = 0.0;
    var weight: f32 = 0.56;
    for(var i: i32 =0;i<4;i++){
        f += 0.74*cos(f.yzx+vec3f(angleV,-angleV,angleV));
        var densityV: f32 = dot(sin(f),cos(f.zxy+vec3f(0.62)))*0.48;
        pattern += weight*densityV;
        f = vec3f(abRotate(f.yz,0.76),f.x)*1.87+vec3f(1.67,3.93,0.67);
        weight *= 0.51;
    }
    return pattern;
}
fn scene(p: vec2f, cyclePhase: f32) -> vec4f {
    var A: vec3f = vec3f(0.00383,0.00234,0.00564);
    var B: vec3f = vec3f(0.07986,0.02185,0.06071);
    var C: vec3f = vec3f(0.49989,0.09891,0.03741);
    var D: vec3f = vec3f(0.87896,0.39418,0.10914);
    var E: vec3f = vec3f(0.98538,0.82452,0.52135);
    let t = cyclePhase - (3.35*length(p)+0.53*sin(3.9*p.y-1.7*p.x))*0.560;
    var l: vec2f = vec2f(0.88*sin(t-1.4*length(p)),0.52*sin(2.0*t+1.7*p.x));
    var gain: f32 = 0.54+0.92*form;
    var soft: f32 = 0.58+0.84*spread;
    var q: vec2f = p*(0.82+0.36*form);
    var ink: vec4f = vec4f(A,0.8);
    q = abRotate(p-vec2f(0.78000,0.37000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q = abSwirl(q,t,0.81000*gain);
    {
        var delta: f32 = length(q)-0.48-0.1*cos(t+0.71*q.x);
        var w: f32 = 0.34000*soft;
        var radiance: f32 = 0.81000*abVelvet(delta,w);

        ink = abGlow(ink,C,radiance,0.40000);
    }
    {
        var rel: vec2f = abRotate(q-vec2f(-0.49000,0.12000),0.00000)/(vec2f(0.23000,0.44000)*soft);
        var energy: f32 = 0.72000*abPulse(rel);
        ink = abGlow(ink,D,energy,0.38000);
    }
    {
        var rel: vec2f = abRotate(q-vec2f(0.36000,-0.13000),0.27000)/(vec2f(0.47000,0.66000)*soft);
        var energy: f32 = 0.98000*abPulse(rel);
        ink = abOver(ink,A,energy,0.52000);
    }
    q = abRotate(p-vec2f(0.43000,-0.08000),-0.51000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q = abSwirl(q,t,0.43000*gain);
    {
        var trans: f32 = 1.0;
        var fogColor: vec3f = vec3f(0.0);
        var focusW: f32 = 0.0;
        for(var j: i32 =0;j<16;j++){
            var section: f32 = (f32(j)+0.5)/16.0;
            var pos: vec3f = vec3f(q*(0.88+0.27*section),section*1.74000-0.71);
            pos += vec3f(0.11*l*(1.0-section),0.23*sin(t-3.18*section));
            var valueV: f32 = abVolume(pos*3.36000,t-2.6*section);
            var extinction: f32 = smoothstep(0.07000-0.11,0.07000+0.41*soft,valueV);
            var weightV: f32 = (1.0-exp(-extinction*0.44000))*trans;
            var albedo: vec3f = abShade(0.44+0.38*valueV+0.35*section,B,C,D);
            fogColor += albedo*weightV*(0.68+0.53*lighting);
            focusW += weightV*(0.2+0.61*section);
            trans *= 1.0-weightV/max(trans,0.00001);
        }
        var gate: f32 = abPulse(q*vec2f(2.53,1.28));
        var cover: f32 = max(0.00001,1.0-trans);
        ink = abOver(ink,fogColor/cover,cover*gate,focusW/cover);
    }
    {
        var motes: f32 = abDust(q*21.00000,t,soft)*(abPulse(q*2.41));
        ink = abGlow(ink,E,motes*0.61000*detail,0.26000);
    }
    var luminanceV: f32 = 0.56+0.77*lighting;
    var grain: f32 = (abHash(vec2i(floor(p*fullResolution.y)))-0.5)*0.006*detail;
    var col: vec3f = max(ink.rgb*luminanceV,vec3f(0.0));
    if (nmExtendedColor) { return vec4f(max(vec3f(0.0), pow(vec3f(1.0)-exp(-1.57*col),vec3f(0.53)) + nmHighlight(1.57 * col) + vec3f(grain)), clamp(ink.w,0.06,0.98)); }
    col = pow(vec3f(1.0)-exp(-1.57*col),vec3f(0.53));
    return vec4f(clamp(col+vec3f(grain),vec3f(0.0),vec3f(1.0)),clamp(ink.w,0.06,0.98));
}

fn renderAt(coord: vec2f) -> vec4f {
    let uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    let theta = rotation * PI / 180.0;
    let p = cos(theta) * uv + sin(theta) * vec2f(-uv.y, uv.x);
    let t = TAU * fract(select(time + phase, phase, motion == 0.0));
    return scene(p, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
