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
fn abNoise(p: vec2f) -> f32 {
    var i: vec2f = floor(p);
    var f: vec2f = fract(p);
    var u: vec2f = f*f*f*(f*(f*6.0-vec2f(15.0))+vec2f(10.0));
    let loPhase = latticePhase(vec2i(i));
    let hiPhase = latticePhase(vec2i(i) + vec2i(1));
    var a: f32 = mix(phaseMix(loPhase),phaseMix(vec3u(hiPhase.x, loPhase.y, hiPhase.z)),u.x);
    var b: f32 = mix(phaseMix(vec3u(loPhase.x, hiPhase.y, loPhase.z)),phaseMix(hiPhase),u.x);
    return mix(a,b,u.y);
}
fn abFog(p: vec2f, a: f32) -> f32 {
    var f: vec2f = p;
    var strength: f32 = 0.5;
    var total: f32 = 0.0;
    for(var j: i32 =0;j<5;j++){
        var k: f32 = f32(j);
        f += 0.66*vec2f(cos(f.y+a+k),sin(f.x-2.0*a+k+0.36*sin(a-k)));
        total += strength*abNoise(f+vec2f(4.51,1.59));
        strength *= 0.51;
        f = abRotate(f*2.07,0.82);
    }
    return total;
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
fn abSwirl(p: vec2f, a: f32, power: f32) -> vec2f {
    var m: f32 = dot(p,p);
    return abRotate(p,(power+0.34*sin(a-5.8*m+1.6*p.y))/(1.0+m*4.21));
}
fn scene(p: vec2f, cyclePhase: f32) -> vec4f {
    var A: vec3f = vec3f(0.00012,0.00280,0.02310);
    var B: vec3f = vec3f(0.00564,0.01501,0.16725);
    var C: vec3f = vec3f(0.02986,0.33022,0.55432);
    var D: vec3f = vec3f(0.82452,0.37537,0.05873);
    var E: vec3f = vec3f(0.97811,0.87896,0.48408);
    let t = cyclePhase - (2.21*p.y+0.55*p.x*p.x)*0.780;
    var gain: f32 = 0.54+0.92*form;
    var soft: f32 = 0.58+0.84*spread;
    var q: vec2f = p*(0.82+0.36*form);
    var ink: vec4f = vec4f(A,0.8);
    q = abRotate(p-vec2f(0.09000,-0.09000),0.41000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q = abSwirl(q,t,1.53000*gain);
    {
        var field: f32 = 0.49+0.42*sin(16.7*q.x*q.y+0.91*cos(t+3.1*q.x));
        ink = abOver(ink,abShade(field,B,C,D),1.00000,0.70000);
    }
    {
        var delta: f32 = q.y+0.22*sin(3.5*q.x+t);
        var w: f32 = 0.22000*soft;
        var radiance: f32 = 0.00000*abVelvet(delta,w);
        ink = abOver(ink,A,smoothstep(-w,w,delta*1.00000)*0.72000,0.52000);
        ink = abGlow(ink,A,radiance,0.40000);
    }
    q = abSwirl(q,t,-1.37000*gain);
    {
        var delta: f32 = q.x+0.27*q.y+0.13*cos(t+q.y*3.7);
        var w: f32 = 0.21000*soft;
        var radiance: f32 = 0.00000*abVelvet(delta,w);
        ink = abOver(ink,A,smoothstep(-w,w,delta*-1.00000)*0.79000,0.52000);
        ink = abGlow(ink,A,radiance,0.40000);
    }
    {
        var smoke: f32 = abFog(q*3.14000+vec2f(0.36*sin(t+2.1*q.y),0.21*cos(2.0*t-1.3*q.x)),t);
        var amountV: f32 = smoothstep(0.22,0.82,smoke)*0.41000*(abPulse(q*1.82));
        ink = abOver(ink,C,amountV,0.55000);
    }
    {
        var u: vec2f = abRotate(q,-0.71000);
        var beam: vec3f = vec3f(0.0);
        for(var j: i32 =0;j<9;j++){
            var k: f32 = f32(j)/8.0-0.5;
            var h: f32 = u.y+k*0.41000*(0.78+u.x*0.37)+0.13*sin(u.x*5.21+t+k*3.0);
            var flash: f32 = abVelvet(h,0.036*soft)*abVelvet(u.x+0.27*cos(t+k),0.74);
            beam += abShade(0.5+k,E,D,C)*flash;
        }
        ink = abGlow(ink,beam,0.62000,0.36);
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
