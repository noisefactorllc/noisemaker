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
fn scene(p: vec2f, cyclePhase: f32) -> vec4f {
    var A: vec3f = vec3f(0.02185,0.00090,0.00703);
    var B: vec3f = vec3f(0.19368,0.00856,0.03279);
    var C: vec3f = vec3f(0.82452,0.05113,0.02185);
    var D: vec3f = vec3f(1.00000,0.24425,0.02310);
    var E: vec3f = vec3f(0.97811,0.81116,0.39894);
    let t = cyclePhase - (1.7*p.x-1.43*p.y+0.41*sin(4.6*p.x+2.4*p.y))*0.835;
    var gain: f32 = 0.54+0.92*form;
    var soft: f32 = 0.58+0.84*spread;
    var q: vec2f = p*(0.82+0.36*form);
    var ink: vec4f = vec4f(A,0.8);
    q = abRotate(p-vec2f(-0.33000,0.12000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    {
        var rel: vec2f = abRotate(q-vec2f(0.00000,0.00000),0.00000)/(vec2f(0.61000,0.51000)*soft);
        var energy: f32 = 0.87000*abPulse(rel);
        ink = abGlow(ink,C,energy,0.38000);
    }
    q += gain*vec2f(0.22*sin(3.4*q.y+t),0.16*cos(3.1*q.x-t));
    {
        var signal: f32 = 0.0;
        var directionV: vec2f = vec2f(0.85,0.52);
        for(var j: i32 =0;j<7;j++){
            var k: f32 = f32(j);
            directionV = abRotate(directionV,1.78+0.19*sin(k+t));
            var x: f32 = dot(directionV,q);
            var y: f32 = dot(directionV.yx*vec2f(1.0,-1.0),q);
            signal += sin(24.00000*(x*y+0.6*x)+k*1.69+sin(t+k)*1.61);
        }
        signal *= 0.37796;
        var dye: vec3f = abShade(0.46+0.39*signal,C,D,E);
        ink = abOver(ink,dye,abPulse(q*2.71),0.47+0.14*sin(signal));
    }
    q = abRotate(p-vec2f(0.34000,-0.21000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    {
        var u: vec2f = abRotate(q,0.00000);
        var amountV: f32 = 0.17000*gain;
        for(var k: i32 =0;k<2;k++){
            var stepV: f32 = f32(k);
            u += amountV*vec2f(sin(3.1*u.y+t+stepV),0.63*cos(2.6*u.x-2.0*t+0.7*stepV));
            u = abRotate(u,0.53);
            amountV *= 0.71;
        }
        q = u;
    }
    {
        var u: vec2f = q*7.10000;
        var waves: vec3f = vec3f(0.0);
        var weight: f32 = 1.0;
        for(var j: i32 =0;j<5;j++){
            var k: f32 = f32(j);
            u += (1.27000*gain)*vec2f(cos(u.y+t+0.61*k),sin(u.x-2.0*t+1.4*k));
            var focusV: f32 = cos(u.x+0.8*cos(u.y+t))+cos(u.y-0.57*sin(u.x-t));
            var strand: f32 = abVelvet(focusV,0.17*soft);
            waves += weight*abShade(0.5+0.5*cos(k+u.y*0.34),C,D,E)*(0.35*exp(-abs(focusV))+strand*detail);
            u = abRotate(u,0.93)*1.33;
            weight *= 0.72;
        }
        ink = abGlow(ink,waves,(0.57*abPulse(q*1.82)),0.41000);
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
