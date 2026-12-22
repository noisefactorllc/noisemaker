// Generated from Hub's shaders/shared/ by shaders/scripts/generate-light-kernel.mjs.
// Do not edit. The comments and the layout are in the source.

export const GI_GLSL = `const float NM_GI_PI = 3.141592653589793;
const int NM_GI_STEPS = 6;
const float NM_GI_THICKNESS = 0.02;
vec2 nm_gi_at(ivec2 p) {
return (vec2(p) * 2.0 + 1.0) / vec2(nm_gi_size()) - 1.0;
}
int nm_gi_order(ivec2 p) {
int a = p.x ^ p.y;
int b = p.y;
return ((a & 1) << 3) | ((b & 1) << 2) | (a & 2) | ((b & 2) >> 1);
}
int nm_gi_block(ivec2 p) {
return ((p.x >> 2) % 3) * 3 + (p.y >> 2) % 3;
}
highp uint nm_gi_span(float lo, float hi) {
float first = clamp(floor(lo), 0.0, 32.0);
float count = clamp(floor(hi), 0.0, 32.0) - first;
if (count < 0.5) return 0u;
highp uint mask = count > 31.5 ? 0xffffffffu : (1u << uint(count)) - 1u;
return mask << uint(first);
}
float nm_gi_count(highp uint sectors) {
highp uint v = sectors - ((sectors >> 1u) & 0x55555555u);
v = (v & 0x33333333u) + ((v >> 2u) & 0x33333333u);
return float((((v + (v >> 4u)) & 0x0f0f0f0fu) * 0x01010101u) >> 24u);
}
vec3 nm_gi_turn(vec2 v) {
v.x = max(v.x, 0.0);
v *= inversesqrt(max(dot(v, v), 1e-30));
float x = min(abs(v.y), 1.0);
float angle = sqrt(1.0 - x) * (1.5707288 + (-0.2121144 + (0.0742610 - 0.0187293 * x) * x) * x);
return vec3(v.y, v.x, v.y < 0.0 ? NM_GI_PI - angle : angle);
}
float nm_gi_arc(vec3 turn, vec2 lean) {
return 0.5 * turn.z * lean.x - 0.25 * ((2.0 * turn.x * turn.x - 1.0) * lean.y + 2.0 * turn.x * turn.y * lean.x);
}
vec2 nm_gi_meet(vec2 side, vec2 ray, vec2 face, float beside, float back, float reach) {
float facing = dot(ray, face);
float t = facing < -0.0001 ? (beside - dot(side, face)) / facing : reach;
return side + ray * clamp(t, -back, reach);
}
vec4 nm_gi_gather(ivec2 p, float radius) {
float depth = nm_gi_texel(p).a;
if (depth <= 0.0) return vec4(0.0);
vec4 dark = vec4(0.0, 0.0, 0.0, depth);
if (radius <= 0.0) return dark;
bool parallel = nm_gi_parallel();
vec2 size = vec2(nm_gi_size());
vec3 right = nm_gi_right();
vec3 up = nm_gi_up();
vec2 at = nm_gi_at(p);
vec3 ray = nm_gi_forward();
if (!parallel) ray += right * at.x + up * at.y;
float ray_length = length(ray);
vec3 view = -ray / ray_length;
int order = nm_gi_order(p);
int block = nm_gi_block(p);
vec3 offset = (vec3(order, (order * 5 + 3) & 15, (order * 11 + 6) & 15) +
(vec3(block, (block * 2 + 5) % 9, (block * 4 + 7) % 9) + 0.5) / 9.0) / 16.0;
vec2 lift = vec2(dot(right, view), dot(up, view));
vec3 x_axis = right - view * lift.x;
vec3 north = up - view * lift.y;
float wide = length(x_axis);
if (!(wide > 0.0)) return dark;
x_axis /= wide;
vec3 y_axis = cross(view, x_axis);
float high = dot(north, y_axis);
if (high < 0.0) {
y_axis = -y_axis;
high = -high;
}
if (!(high > 0.0)) return dark;
float turn = NM_GI_PI * offset.x;
vec3 across = x_axis * cos(turn) + y_axis * sin(turn);
vec2 line = vec2((cos(turn) * high - sin(turn) * dot(north, x_axis)) / wide, sin(turn)) * size;
float stretch = max(abs(line.x), abs(line.y));
line /= stretch;
float line_length = length(line);
vec2 pixel = line / line_length;
vec2 rise = vec2(2.0 * high / (stretch * line_length), dot(lift, pixel * 2.0 / size));
vec3 out_axis = cross(across, view);
vec2 spread = vec2(dot(right, across), dot(up, across));
vec2 aside = vec2(dot(right, out_axis), dot(up, out_axis));
vec3 normal = nm_gi_normal(p);
vec2 lean = vec2(dot(normal, across), dot(normal, view));
float share = length(lean);
if (share < 0.0001) return dark;
lean /= share;
float tilt = atan(lean.x, lean.y);
vec2 here = vec2(p) + 0.5;
float reach = radius / (rise.x * (parallel ? 1.0 : depth));
float deep = radius / ray_length;
vec3 light = vec3(0.0);
highp uint blocked = 0u;
for (int side = 0; side < 2; side++) {
float sign_side = side == 0 ? 1.0 : -1.0;
vec2 way = pixel * sign_side;
vec2 room = vec2(way.x < 0.0 ? here.x : size.x - here.x, way.y < 0.0 ? here.y : size.y - here.y) / max(abs(way), vec2(0.000000001));
float span = min(reach, min(room.x, room.y) - 1.0);
if (span <= 0.0) continue;
vec2 gain = vec2(rise.x, rise.y * sign_side);
vec2 slope = vec2(lean.x * sign_side, lean.y);
float top = clamp(0.5 * NM_GI_PI + tilt * sign_side, 0.0, NM_GI_PI);
float top_arc = nm_gi_arc(vec3(cos(top), sin(top), top), slope);
float far_step = 1.0;
for (int i = 0; i < NM_GI_STEPS; i++) {
float middle = (float(i) + offset.y) / float(NM_GI_STEPS);
float end = (float(i) + 1.0) / float(NM_GI_STEPS);
float near_step = far_step;
far_step = end * end * span + 1.0;
ivec2 q = ivec2(clamp(here + way * (middle * middle * span + 1.0), vec2(0.0), size - 1.0));
vec4 texel = nm_gi_texel(q);
if (texel.a <= 0.0) continue;
float scale = parallel ? 1.0 : texel.a;
vec2 apart = nm_gi_at(q) - at;
vec2 q_fan = vec2(dot(apart, spread) * sign_side, dot(apart, lift));
vec2 q_side = q_fan * scale;
vec2 gap = q_side + vec2(0.0, ray_length * (depth - texel.a));
float off = dot(apart, aside) * scale;
vec3 share_of_radius = vec3(gap, off) / radius;
if (dot(share_of_radius, share_of_radius) > 1.0) continue;
vec3 q_normal = nm_gi_normal(q);
vec2 face = vec2(dot(q_normal, across) * sign_side, dot(q_normal, view));
vec2 fan = parallel ? vec2(0.0) : gain;
vec2 axis = vec2(0.0, -ray_length);
float beside = off * dot(q_normal, out_axis);
float back = parallel ? deep : min(texel.a, deep);
vec3 a = nm_gi_turn(gap + nm_gi_meet(gain * (near_step * scale) - q_side, axis + fan * near_step, face, beside, back, deep));
vec3 b = nm_gi_turn(gap + nm_gi_meet(gain * (far_step * scale) - q_side, axis + fan * far_step, face, beside, back, deep));
vec3 lo = a.z < b.z ? a : b;
vec3 hi = a.z < b.z ? b : a;
float behind = max(hi.z, nm_gi_turn(gap + (parallel ? axis : axis + q_fan) * (deep * NM_GI_THICKNESS)).z);
vec3 sector = (sign_side * min(vec3(lo.z, hi.z, behind), vec3(top)) - tilt + 0.5 * NM_GI_PI) * (32.0 / NM_GI_PI) + offset.z;
highp uint front = side == 0 ? nm_gi_span(sector.x, sector.y) : nm_gi_span(sector.y, sector.x);
highp uint whole = side == 0 ? nm_gi_span(sector.x, sector.z) : nm_gi_span(sector.z, sector.x);
highp uint seen = front & ~blocked;
if (seen != 0u && dot(face, gap) + beside < 0.0) {
float lo_arc = lo.z < top ? nm_gi_arc(lo, slope) : top_arc;
float hi_arc = hi.z < top ? nm_gi_arc(hi, slope) : top_arc;
light += texel.rgb * max((hi_arc - lo_arc) / abs(sector.y - sector.x) * nm_gi_count(seen), 0.0);
}
blocked |= whole;
}
}
return vec4(light * share, depth);
}
vec4 nm_gi_plane(vec2 at, float depth, vec3 normal) {
vec2 slope = vec2(dot(normal, nm_gi_right()), dot(normal, nm_gi_up()));
float facing = dot(normal, nm_gi_forward());
float near = 12.0 * length(nm_gi_up()) / float(nm_gi_size().y);
if (nm_gi_parallel()) return vec4(slope, facing, max(near, 1e-30));
return vec4(slope, facing + dot(slope, at), max(near * depth, 1e-30));
}
float nm_gi_match(ivec2 p, float p_depth, vec2 at, float depth, vec3 normal, vec4 plane) {
if (p_depth <= 0.0) return 0.0;
float aside = dot(plane.xy, nm_gi_at(p) - at);
float apart = nm_gi_parallel() ? aside + (p_depth - depth) * plane.z : aside * depth + (p_depth - depth) * (plane.z + aside);
float turn = max(dot(normal, nm_gi_normal(p)), 0.0);
turn *= turn;
turn *= turn;
return exp(-abs(apart) / plane.w) * turn * turn;
}
vec4 nm_gi_filter(ivec2 p, int spacing) {
vec4 center = nm_gi_texel(p);
if (center.a <= 0.0) return vec4(0.0);
ivec2 last = nm_gi_size() - 1;
vec2 at = nm_gi_at(p);
vec3 normal = nm_gi_normal(p);
vec4 plane = nm_gi_plane(at, center.a, normal);
int end = spacing == 1 ? 2 : 1;
vec4 sum = vec4(0.0);
for (int y = -1; y <= end; y++) {
for (int x = -1; x <= end; x++) {
ivec2 q = p + ivec2(x, y) * spacing;
if (q.x < 0 || q.y < 0 || q.x > last.x || q.y > last.y) continue;
vec4 texel = nm_gi_texel(q);
sum += vec4(texel.rgb, 1.0) * nm_gi_match(q, texel.a, at, center.a, normal, plane);
}
}
return sum.a > 0.0001 ? vec4(sum.rgb / sum.a, center.a) : center;
}
vec3 nm_gi_upsample(vec2 uv, float depth, vec3 normal) {
ivec2 last = nm_gi_size() - 1;
vec2 place = uv * vec2(nm_gi_size()) - 0.5;
ivec2 corner = ivec2(floor(place));
vec2 part = place - vec2(corner);
vec2 at = uv * 2.0 - 1.0;
vec4 plane = nm_gi_plane(at, depth, normal);
vec4 sum = vec4(0.0);
for (int y = 0; y < 2; y++) {
for (int x = 0; x < 2; x++) {
ivec2 q = clamp(corner + ivec2(x, y), ivec2(0), last);
vec4 texel = nm_gi_texel(q);
float nearness = (x == 0 ? 1.0 - part.x : part.x) * (y == 0 ? 1.0 - part.y : part.y) + 0.001;
float weight = texel.a > 0.0 ? nearness * (nm_gi_match(q, texel.a, at, depth, normal, plane) + 0.00001) : 0.0;
sum += vec4(texel.rgb, 1.0) * weight;
}
}
return sum.a > 0.0 ? sum.rgb / sum.a : vec3(0.0);
}
`

export const GI_WGSL = `const NM_GI_PI: f32 = 3.141592653589793;
const NM_GI_STEPS: i32 = 6;
const NM_GI_THICKNESS: f32 = 0.02;
fn nm_gi_at(p: vec2<i32>) -> vec2<f32> {
return (vec2<f32>(p) * 2.0 + 1.0) / vec2<f32>(nm_gi_size()) - 1.0;
}
fn nm_gi_order(p: vec2<i32>) -> i32 {
let a = p.x ^ p.y;
let b = p.y;
return ((a & 1) << 3u) | ((b & 1) << 2u) | (a & 2) | ((b & 2) >> 1u);
}
fn nm_gi_block(p: vec2<i32>) -> i32 {
return ((p.x >> 2u) % 3) * 3 + (p.y >> 2u) % 3;
}
fn nm_gi_span(lo: f32, hi: f32) -> u32 {
let first = clamp(floor(lo), 0.0, 32.0);
let count = clamp(floor(hi), 0.0, 32.0) - first;
if (count < 0.5) { return 0u; }
var mask = 0xffffffffu;
if (count < 31.5) { mask = (1u << u32(count)) - 1u; }
return mask << u32(first);
}
fn nm_gi_count(sectors: u32) -> f32 {
var v = sectors - ((sectors >> 1u) & 0x55555555u);
v = (v & 0x33333333u) + ((v >> 2u) & 0x33333333u);
return f32((((v + (v >> 4u)) & 0x0f0f0f0fu) * 0x01010101u) >> 24u);
}
fn nm_gi_turn(v_in: vec2<f32>) -> vec3<f32> {
var v = vec2<f32>(max(v_in.x, 0.0), v_in.y);
v *= inverseSqrt(max(dot(v, v), 1e-30));
let x = min(abs(v.y), 1.0);
let angle = sqrt(1.0 - x) * (1.5707288 + (-0.2121144 + (0.0742610 - 0.0187293 * x) * x) * x);
return vec3<f32>(v.y, v.x, select(angle, NM_GI_PI - angle, v.y < 0.0));
}
fn nm_gi_arc(turn: vec3<f32>, lean: vec2<f32>) -> f32 {
return 0.5 * turn.z * lean.x - 0.25 * ((2.0 * turn.x * turn.x - 1.0) * lean.y + 2.0 * turn.x * turn.y * lean.x);
}
fn nm_gi_meet(side: vec2<f32>, ray: vec2<f32>, face: vec2<f32>, beside: f32, back: f32, reach: f32) -> vec2<f32> {
let facing = dot(ray, face);
var t = reach;
if (facing < -0.0001) { t = (beside - dot(side, face)) / facing; }
return side + ray * clamp(t, -back, reach);
}
fn nm_gi_gather(p: vec2<i32>, radius: f32) -> vec4<f32> {
let depth = nm_gi_texel(p).a;
if (depth <= 0.0) { return vec4<f32>(0.0); }
let dark = vec4<f32>(0.0, 0.0, 0.0, depth);
if (radius <= 0.0) { return dark; }
let parallel = nm_gi_parallel();
let size = vec2<f32>(nm_gi_size());
let right = nm_gi_right();
let up = nm_gi_up();
let at = nm_gi_at(p);
var ray = nm_gi_forward();
if (!parallel) { ray += right * at.x + up * at.y; }
let ray_length = length(ray);
let view = -ray / ray_length;
let order = nm_gi_order(p);
let block = nm_gi_block(p);
let offset = (vec3<f32>(vec3<i32>(order, (order * 5 + 3) & 15, (order * 11 + 6) & 15)) +
(vec3<f32>(vec3<i32>(block, (block * 2 + 5) % 9, (block * 4 + 7) % 9)) + 0.5) / 9.0) / 16.0;
let lift = vec2<f32>(dot(right, view), dot(up, view));
var x_axis = right - view * lift.x;
let north = up - view * lift.y;
let wide = length(x_axis);
if (!(wide > 0.0)) { return dark; }
x_axis /= wide;
var y_axis = cross(view, x_axis);
var high = dot(north, y_axis);
if (high < 0.0) {
y_axis = -y_axis;
high = -high;
}
if (!(high > 0.0)) { return dark; }
let turn = NM_GI_PI * offset.x;
let across = x_axis * cos(turn) + y_axis * sin(turn);
var line = vec2<f32>((cos(turn) * high - sin(turn) * dot(north, x_axis)) / wide, sin(turn)) * size;
let stretch = max(abs(line.x), abs(line.y));
line /= stretch;
let line_length = length(line);
let pixel = line / line_length;
let rise = vec2<f32>(2.0 * high / (stretch * line_length), dot(lift, pixel * 2.0 / size));
let out_axis = cross(across, view);
let spread = vec2<f32>(dot(right, across), dot(up, across));
let aside = vec2<f32>(dot(right, out_axis), dot(up, out_axis));
let normal = nm_gi_normal(p);
var lean = vec2<f32>(dot(normal, across), dot(normal, view));
let share = length(lean);
if (share < 0.0001) { return dark; }
lean /= share;
let tilt = atan2(lean.x, lean.y);
let here = vec2<f32>(p) + 0.5;
let reach = radius / (rise.x * select(depth, 1.0, parallel));
let deep = radius / ray_length;
var light = vec3<f32>(0.0);
var blocked = 0u;
for (var side = 0; side < 2; side++) {
let sign_side = select(-1.0, 1.0, side == 0);
let way = pixel * sign_side;
let room = select(size - here, here, way < vec2<f32>(0.0)) / max(abs(way), vec2<f32>(0.000000001));
let span = min(reach, min(room.x, room.y) - 1.0);
if (span <= 0.0) { continue; }
let gain = vec2<f32>(rise.x, rise.y * sign_side);
let slope = vec2<f32>(lean.x * sign_side, lean.y);
let top = clamp(0.5 * NM_GI_PI + tilt * sign_side, 0.0, NM_GI_PI);
let top_arc = nm_gi_arc(vec3<f32>(cos(top), sin(top), top), slope);
var far_step = 1.0;
for (var i = 0; i < NM_GI_STEPS; i++) {
let middle = (f32(i) + offset.y) / f32(NM_GI_STEPS);
let end = (f32(i) + 1.0) / f32(NM_GI_STEPS);
let near_step = far_step;
far_step = end * end * span + 1.0;
let q = vec2<i32>(clamp(here + way * (middle * middle * span + 1.0), vec2<f32>(0.0), size - 1.0));
let texel = nm_gi_texel(q);
if (texel.a <= 0.0) { continue; }
let scale = select(texel.a, 1.0, parallel);
let apart = nm_gi_at(q) - at;
let q_fan = vec2<f32>(dot(apart, spread) * sign_side, dot(apart, lift));
let q_side = q_fan * scale;
let gap = q_side + vec2<f32>(0.0, ray_length * (depth - texel.a));
let off = dot(apart, aside) * scale;
let share_of_radius = vec3<f32>(gap, off) / radius;
if (dot(share_of_radius, share_of_radius) > 1.0) { continue; }
let q_normal = nm_gi_normal(q);
let face = vec2<f32>(dot(q_normal, across) * sign_side, dot(q_normal, view));
let fan = select(gain, vec2<f32>(0.0), parallel);
let axis = vec2<f32>(0.0, -ray_length);
let beside = off * dot(q_normal, out_axis);
let back = select(min(texel.a, deep), deep, parallel);
let a = nm_gi_turn(gap + nm_gi_meet(gain * (near_step * scale) - q_side, axis + fan * near_step, face, beside, back, deep));
let b = nm_gi_turn(gap + nm_gi_meet(gain * (far_step * scale) - q_side, axis + fan * far_step, face, beside, back, deep));
let lo = select(b, a, a.z < b.z);
let hi = select(a, b, a.z < b.z);
let behind = max(hi.z, nm_gi_turn(gap + (axis + select(q_fan, vec2<f32>(0.0), parallel)) * (deep * NM_GI_THICKNESS)).z);
let sector = (sign_side * min(vec3<f32>(lo.z, hi.z, behind), vec3<f32>(top)) - tilt + 0.5 * NM_GI_PI) * (32.0 / NM_GI_PI) + offset.z;
var front = 0u;
var whole = 0u;
if (side == 0) {
front = nm_gi_span(sector.x, sector.y);
whole = nm_gi_span(sector.x, sector.z);
} else {
front = nm_gi_span(sector.y, sector.x);
whole = nm_gi_span(sector.z, sector.x);
}
let seen = front & ~blocked;
if (seen != 0u && dot(face, gap) + beside < 0.0) {
var lo_arc = top_arc;
var hi_arc = top_arc;
if (lo.z < top) { lo_arc = nm_gi_arc(lo, slope); }
if (hi.z < top) { hi_arc = nm_gi_arc(hi, slope); }
light += texel.rgb * max((hi_arc - lo_arc) / abs(sector.y - sector.x) * nm_gi_count(seen), 0.0);
}
blocked |= whole;
}
}
return vec4<f32>(light * share, depth);
}
fn nm_gi_plane(at: vec2<f32>, depth: f32, normal: vec3<f32>) -> vec4<f32> {
let slope = vec2<f32>(dot(normal, nm_gi_right()), dot(normal, nm_gi_up()));
let facing = dot(normal, nm_gi_forward());
let near = 12.0 * length(nm_gi_up()) / f32(nm_gi_size().y);
if (nm_gi_parallel()) { return vec4<f32>(slope, facing, max(near, 1e-30)); }
return vec4<f32>(slope, facing + dot(slope, at), max(near * depth, 1e-30));
}
fn nm_gi_match(p: vec2<i32>, p_depth: f32, at: vec2<f32>, depth: f32, normal: vec3<f32>, plane: vec4<f32>) -> f32 {
if (p_depth <= 0.0) { return 0.0; }
let aside = dot(plane.xy, nm_gi_at(p) - at);
let apart = select(aside * depth + (p_depth - depth) * (plane.z + aside), aside + (p_depth - depth) * plane.z, nm_gi_parallel());
var turn = max(dot(normal, nm_gi_normal(p)), 0.0);
turn *= turn;
turn *= turn;
return exp(-abs(apart) / plane.w) * turn * turn;
}
fn nm_gi_filter(p: vec2<i32>, spacing: i32) -> vec4<f32> {
let center = nm_gi_texel(p);
if (center.a <= 0.0) { return vec4<f32>(0.0); }
let last = nm_gi_size() - 1;
let at = nm_gi_at(p);
let normal = nm_gi_normal(p);
let plane = nm_gi_plane(at, center.a, normal);
let end = select(1, 2, spacing == 1);
var sum = vec4<f32>(0.0);
for (var y = -1; y <= end; y++) {
for (var x = -1; x <= end; x++) {
let q = p + vec2<i32>(x, y) * spacing;
if (q.x < 0 || q.y < 0 || q.x > last.x || q.y > last.y) { continue; }
let texel = nm_gi_texel(q);
sum += vec4<f32>(texel.rgb, 1.0) * nm_gi_match(q, texel.a, at, center.a, normal, plane);
}
}
if (sum.a > 0.0001) { return vec4<f32>(sum.rgb / sum.a, center.a); }
return center;
}
fn nm_gi_upsample(uv: vec2<f32>, depth: f32, normal: vec3<f32>) -> vec3<f32> {
let last = nm_gi_size() - 1;
let place = uv * vec2<f32>(nm_gi_size()) - 0.5;
let corner = vec2<i32>(floor(place));
let part = place - vec2<f32>(corner);
let at = uv * 2.0 - 1.0;
let plane = nm_gi_plane(at, depth, normal);
var sum = vec4<f32>(0.0);
for (var y = 0; y < 2; y++) {
for (var x = 0; x < 2; x++) {
let q = clamp(corner + vec2<i32>(x, y), vec2<i32>(0), last);
let texel = nm_gi_texel(q);
let nearness = select(part.x, 1.0 - part.x, x == 0) * select(part.y, 1.0 - part.y, y == 0) + 0.001;
var weight = 0.0;
if (texel.a > 0.0) { weight = nearness * (nm_gi_match(q, texel.a, at, depth, normal, plane) + 0.00001); }
sum += vec4<f32>(texel.rgb, 1.0) * weight;
}
}
if (sum.a > 0.0) { return sum.rgb / sum.a; }
return vec3<f32>(0.0);
}
`

export const EMITTER_GLSL = `const float NM_EMITTER_PI = 3.141592653589793;
float nm_emitter_reach(vec3 v) {
vec3 a = abs(v);
return max(a.x, max(a.y, a.z));
}
float nm_emitter_unit(float size) {
return uintBitsToFloat(0x7f000000u - min(floatBitsToUint(size) & 0x7f800000u, 0x7e800000u));
}
float nm_emitter_edge(vec3 from, vec3 to, vec3 normal) {
vec3 turn = cross(to, from);
float along = dot(from, to);
float square = dot(turn, turn);
if (square <= 0.0) return 0.0;
float scale = inversesqrt(square + along * along);
float x = abs(along) * scale;
float fit = (1.5707956 + (0.9094041 + 0.0263629 * x) * x) / (1.0 + (1.2155301 + 0.2910308 * x) * x) * scale;
return (along >= 0.0 ? fit : NM_EMITTER_PI * inversesqrt(square) - fit) * dot(turn, normal);
}
vec4 nm_emitter_corner(vec3 at, vec3 normal) {
return vec4(at, dot(at, normal));
}
float nm_emitter_side(vec4 from, vec4 to, vec3 normal, inout vec3 leave, inout vec3 enter) {
if (from.w <= 0.0 && to.w <= 0.0) return 0.0;
vec3 a = from.xyz;
vec3 b = to.xyz;
if (from.w <= 0.0) {
a = mix(a, b, from.w / (from.w - to.w));
enter = a;
} else if (to.w <= 0.0) {
b = mix(a, b, from.w / (from.w - to.w));
leave = b;
}
return nm_emitter_edge(a, b, normal);
}
float nm_emitter_panel(vec3 point, vec3 normal, vec3 center, vec3 u, vec3 v, vec3 face) {
vec3 to_center = center - point;
if (dot(to_center, face) >= 0.0) return 0.0;
float unit = nm_emitter_unit(nm_emitter_reach(to_center) + nm_emitter_reach(u) + nm_emitter_reach(v));
to_center *= unit;
u *= unit;
v *= unit;
bool turned = dot(cross(u, v), face) < 0.0;
vec4 p0 = nm_emitter_corner(to_center - u - v, normal);
vec4 p1 = nm_emitter_corner(turned ? to_center - u + v : to_center + u - v, normal);
vec4 p2 = nm_emitter_corner(to_center + u + v, normal);
vec4 p3 = nm_emitter_corner(turned ? to_center + u - v : to_center - u + v, normal);
vec3 leave = vec3(0.0);
vec3 enter = vec3(0.0);
float sum = nm_emitter_side(p0, p1, normal, leave, enter);
sum += nm_emitter_side(p1, p2, normal, leave, enter);
sum += nm_emitter_side(p2, p3, normal, leave, enter);
sum += nm_emitter_side(p3, p0, normal, leave, enter);
if (leave != enter) sum += nm_emitter_edge(leave, enter, normal);
return max(sum, 0.0) / (2.0 * NM_EMITTER_PI);
}
float nm_emitter_box(vec3 point, vec3 normal, vec3 center, vec3 a, vec3 b, vec3 c) {
vec3 to_center = center - point;
float unit = nm_emitter_unit(nm_emitter_reach(to_center) + nm_emitter_reach(a) + nm_emitter_reach(b) + nm_emitter_reach(c));
to_center *= unit;
a *= unit;
b *= unit;
c *= unit;
if (dot(to_center, normal) + abs(dot(a, normal)) + abs(dot(b, normal)) + abs(dot(c, normal)) <= 0.0) return 0.0;
vec3 across = cross(b, c);
float volume = dot(a, across);
if (volume == 0.0) return 0.0;
vec3 at = -vec3(dot(to_center, across), dot(to_center, cross(c, a)), dot(to_center, cross(a, b))) / volume;
vec3 flip = vec3(at.x < 0.0 ? -1.0 : 1.0, at.y < 0.0 ? -1.0 : 1.0, at.z < 0.0 ? -1.0 : 1.0);
a *= flip.x;
b *= flip.y;
c *= flip.z;
bvec3 facing = greaterThan(abs(at), vec3(1.0));
if (flip.x * flip.y * flip.z * volume < 0.0) {
vec3 other = a;
a = b;
b = other;
facing = facing.yxz;
}
vec4 ppp = nm_emitter_corner(to_center + a + b + c, normal);
vec4 mpp = nm_emitter_corner(to_center - a + b + c, normal);
vec4 pmp = nm_emitter_corner(to_center + a - b + c, normal);
vec4 ppm = nm_emitter_corner(to_center + a + b - c, normal);
vec4 mmp = nm_emitter_corner(to_center - a - b + c, normal);
vec4 mpm = nm_emitter_corner(to_center - a + b - c, normal);
vec4 pmm = nm_emitter_corner(to_center + a - b - c, normal);
vec3 leave = vec3(0.0);
vec3 enter = vec3(0.0);
float sum = 0.0;
if (facing.x) {
sum += nm_emitter_side(pmp, pmm, normal, leave, enter);
sum += nm_emitter_side(pmm, ppm, normal, leave, enter);
}
if (facing.y) {
sum += nm_emitter_side(ppm, mpm, normal, leave, enter);
sum += nm_emitter_side(mpm, mpp, normal, leave, enter);
}
if (facing.z) {
sum += nm_emitter_side(mpp, mmp, normal, leave, enter);
sum += nm_emitter_side(mmp, pmp, normal, leave, enter);
}
if (facing.y != facing.z) sum += nm_emitter_side(facing.y ? mpp : ppp, facing.y ? ppp : mpp, normal, leave, enter);
if (facing.z != facing.x) sum += nm_emitter_side(facing.z ? pmp : ppp, facing.z ? ppp : pmp, normal, leave, enter);
if (facing.x != facing.y) sum += nm_emitter_side(facing.x ? ppm : ppp, facing.x ? ppp : ppm, normal, leave, enter);
if (leave != enter) sum += nm_emitter_edge(leave, enter, normal);
return max(sum, 0.0) / (2.0 * NM_EMITTER_PI);
}
float nm_emitter_ball(vec3 to_center, vec3 normal, float inner) {
float square = dot(to_center, to_center);
if (inner <= 0.0 || square <= inner) return 0.0;
float scale = inversesqrt(square);
float size = inner * scale * scale;
float high = dot(to_center, normal) * scale;
if (high * high > size || size < 0.0000000001) return max(high, 0.0) * size;
float side = sqrt(max(1.0 - high * high, 0.000000000001));
float x = sqrt(max(1.0 / size - 1.0, 0.0));
float y = clamp(-x * high / side, -1.0, 1.0);
float z = side * sqrt(1.0 - y * y);
return max((high * acos(y) - x * z) * size + atan(z, x), 0.0) / NM_EMITTER_PI;
}
float nm_emitter_sphere(vec3 point, vec3 normal, vec3 center, float radius) {
if (radius <= 0.0) return 0.0;
vec3 to_center = center - point;
float unit = nm_emitter_unit(max(nm_emitter_reach(to_center), radius));
radius *= unit;
return nm_emitter_ball(to_center * unit, normal, radius * radius);
}
float nm_emitter_tube(vec3 from, vec3 to, vec3 normal, float radius) {
vec3 along = to - from;
float size = length(along);
if (size <= 0.0) return 0.0;
along /= size;
float start = dot(from, along);
float stop = start + size;
vec3 foot = from - along * start;
float high = dot(foot, normal);
float rise = dot(along, normal);
if (rise > 0.0) start = max(start, -high / rise);
else if (rise < 0.0) stop = min(stop, -high / rise);
else if (high <= 0.0) return 0.0;
if (stop <= start) return 0.0;
float square = max(dot(foot, foot), radius * radius);
float dist = sqrt(square);
float a = 1.0 / (square + start * start);
float b = 1.0 / (square + stop * stop);
float angle = atan(dist * (stop - start), square + start * stop);
float level = high * ((stop * b - start * a) / dist + angle / square);
return max(radius * (level + rise * dist * (a - b)), 0.0) / NM_EMITTER_PI;
}
float nm_emitter_ring(vec3 point, vec3 normal, vec3 center, vec3 u, vec3 v, float radius) {
vec3 to_center = center - point;
float unit = nm_emitter_unit(nm_emitter_reach(to_center) + nm_emitter_reach(u) + nm_emitter_reach(v));
to_center *= unit;
u *= unit;
v *= unit;
radius *= unit;
float size = length(u);
if (size <= 0.0 || radius <= 0.0) return 0.0;
if (dot(to_center, normal) + abs(dot(u, normal)) + abs(dot(v, normal)) <= 0.0) return 0.0;
vec2 side = -vec2(dot(to_center, u), dot(to_center, v));
float reach = length(side);
side = reach > 0.0 ? side / reach : vec2(1.0, 0.0);
vec3 toward = u * side.x + v * side.y;
vec3 around = v * side.x - u * side.y;
float close = min(max(length(to_center + toward), radius) / size, 32.0);
float turns = NM_EMITTER_PI / close;
float grow = exp(log(turns + sqrt(turns * turns + 1.0)) / 7.0);
float twice_cosh = grow + 1.0 / grow;
float before = 0.0;
float now = 0.5 * (grow - 1.0 / grow);
float angle = 0.0;
vec2 from = vec2(1.0, 0.0);
float sum = 0.0;
for (int i = 1; i <= 7; i++) {
float next_angle = i == 7 ? NM_EMITTER_PI : close * now;
vec2 to = vec2(cos(next_angle), sin(next_angle));
float half_arc = 0.5 * (next_angle - angle);
float chord = half_arc > 0.001 ? half_arc / sin(half_arc) : 1.0;
vec3 near_x = to_center + toward * (from.x * chord);
vec3 far_x = to_center + toward * (to.x * chord);
vec3 near_y = around * (from.y * chord);
vec3 far_y = around * (to.y * chord);
sum += nm_emitter_tube(near_x + near_y, far_x + far_y, normal, radius);
sum += nm_emitter_tube(near_x - near_y, far_x - far_y, normal, radius);
float next = twice_cosh * now - before;
before = now;
now = next;
angle = next_angle;
from = to;
}
return min(sum, 1.0);
}
float nm_emitter_share(vec3 point, vec3 normal, float kind, vec3 center, vec3 a, vec3 b, vec3 c) {
vec3 way = center - point;
if (kind < 0.5) return nm_emitter_ball(way, normal, a.x * a.x);
float size = dot(a, a) + dot(b, b) + (kind < 1.5 ? dot(c, c) : 0.0);
float high = dot(way, normal);
if (high < 0.0 && high * high >= 3.0 * size) return 0.0;
float square = dot(way, way);
float near = 1.0 - smoothstep(16.0, 42.0, square / size);
float share = 0.0;
if (near < 1.0) {
vec3 ray = way * inversesqrt(square);
float seen;
if (kind < 1.5) {
vec3 side = cross(b, c);
if (dot(a, side) == 0.0) return 0.0;
seen = 4.0 * (abs(dot(ray, side)) + abs(dot(ray, cross(c, a))) + abs(dot(ray, cross(a, b))));
} else if (kind < 2.5) {
seen = dot(way, c) < 0.0 ? 4.0 * abs(dot(ray, cross(a, b))) : 0.0;
} else {
vec3 axis = cross(a, b);
float area = length(axis);
if (area <= 0.0) return 0.0;
float facing = abs(dot(ray, axis)) / area;
seen = 4.0 * NM_EMITTER_PI * sqrt(area) * c.x * (0.63662 + 0.36338 * facing * sqrt(facing));
}
share = nm_emitter_ball(way, normal, seen / NM_EMITTER_PI);
}
if (near > 0.0) {
float exact;
if (kind < 1.5) exact = nm_emitter_box(point, normal, center, a, b, c);
else if (kind < 2.5) exact = nm_emitter_panel(point, normal, center, a, b, c);
else exact = nm_emitter_ring(point, normal, center, a, b, c.x);
share = mix(share, exact, near);
}
return share;
}
`

export const EMITTER_WGSL = `const NM_EMITTER_PI: f32 = 3.141592653589793;
struct NmEmitterCut {
leave: vec3<f32>,
enter: vec3<f32>,
}
fn nm_emitter_reach(v: vec3<f32>) -> f32 {
let a = abs(v);
return max(a.x, max(a.y, a.z));
}
fn nm_emitter_unit(size: f32) -> f32 {
return bitcast<f32>(0x7f000000u - min(bitcast<u32>(size) & 0x7f800000u, 0x7e800000u));
}
fn nm_emitter_edge(start: vec3<f32>, stop: vec3<f32>, normal: vec3<f32>) -> f32 {
let turn = cross(stop, start);
let along = dot(start, stop);
let square = dot(turn, turn);
if (square <= 0.0) { return 0.0; }
let scale = inverseSqrt(square + along * along);
let x = abs(along) * scale;
var fit = (1.5707956 + (0.9094041 + 0.0263629 * x) * x) / (1.0 + (1.2155301 + 0.2910308 * x) * x) * scale;
if (along < 0.0) { fit = NM_EMITTER_PI * inverseSqrt(square) - fit; }
return fit * dot(turn, normal);
}
fn nm_emitter_corner(at: vec3<f32>, normal: vec3<f32>) -> vec4<f32> {
return vec4<f32>(at, dot(at, normal));
}
fn nm_emitter_side(start: vec4<f32>, stop: vec4<f32>, normal: vec3<f32>, cut: ptr<function, NmEmitterCut>) -> f32 {
if (start.w <= 0.0 && stop.w <= 0.0) { return 0.0; }
var a = start.xyz;
var b = stop.xyz;
if (start.w <= 0.0) {
a = mix(a, b, start.w / (start.w - stop.w));
(*cut).enter = a;
} else if (stop.w <= 0.0) {
b = mix(a, b, start.w / (start.w - stop.w));
(*cut).leave = b;
}
return nm_emitter_edge(a, b, normal);
}
fn nm_emitter_panel(point: vec3<f32>, normal: vec3<f32>, center: vec3<f32>, u_in: vec3<f32>, v_in: vec3<f32>, face: vec3<f32>) -> f32 {
var to_center = center - point;
if (dot(to_center, face) >= 0.0) { return 0.0; }
let unit = nm_emitter_unit(nm_emitter_reach(to_center) + nm_emitter_reach(u_in) + nm_emitter_reach(v_in));
to_center *= unit;
let u = u_in * unit;
let v = v_in * unit;
let turned = dot(cross(u, v), face) < 0.0;
let p0 = nm_emitter_corner(to_center - u - v, normal);
let p1 = nm_emitter_corner(select(to_center + u - v, to_center - u + v, turned), normal);
let p2 = nm_emitter_corner(to_center + u + v, normal);
let p3 = nm_emitter_corner(select(to_center - u + v, to_center + u - v, turned), normal);
var cut = NmEmitterCut(vec3<f32>(0.0), vec3<f32>(0.0));
var sum = nm_emitter_side(p0, p1, normal, &cut);
sum += nm_emitter_side(p1, p2, normal, &cut);
sum += nm_emitter_side(p2, p3, normal, &cut);
sum += nm_emitter_side(p3, p0, normal, &cut);
if (any(cut.leave != cut.enter)) { sum += nm_emitter_edge(cut.leave, cut.enter, normal); }
return max(sum, 0.0) / (2.0 * NM_EMITTER_PI);
}
fn nm_emitter_box(point: vec3<f32>, normal: vec3<f32>, center: vec3<f32>, a_in: vec3<f32>, b_in: vec3<f32>, c_in: vec3<f32>) -> f32 {
var to_center = center - point;
let unit = nm_emitter_unit(nm_emitter_reach(to_center) + nm_emitter_reach(a_in) + nm_emitter_reach(b_in) + nm_emitter_reach(c_in));
to_center *= unit;
var a = a_in * unit;
var b = b_in * unit;
var c = c_in * unit;
if (dot(to_center, normal) + abs(dot(a, normal)) + abs(dot(b, normal)) + abs(dot(c, normal)) <= 0.0) { return 0.0; }
let across = cross(b, c);
let volume = dot(a, across);
if (volume == 0.0) { return 0.0; }
let at = -vec3<f32>(dot(to_center, across), dot(to_center, cross(c, a)), dot(to_center, cross(a, b))) / volume;
let flip = select(vec3<f32>(1.0), vec3<f32>(-1.0), at < vec3<f32>(0.0));
a *= flip.x;
b *= flip.y;
c *= flip.z;
var facing = abs(at) > vec3<f32>(1.0);
if (flip.x * flip.y * flip.z * volume < 0.0) {
let other = a;
a = b;
b = other;
facing = facing.yxz;
}
let ppp = nm_emitter_corner(to_center + a + b + c, normal);
let mpp = nm_emitter_corner(to_center - a + b + c, normal);
let pmp = nm_emitter_corner(to_center + a - b + c, normal);
let ppm = nm_emitter_corner(to_center + a + b - c, normal);
let mmp = nm_emitter_corner(to_center - a - b + c, normal);
let mpm = nm_emitter_corner(to_center - a + b - c, normal);
let pmm = nm_emitter_corner(to_center + a - b - c, normal);
var cut = NmEmitterCut(vec3<f32>(0.0), vec3<f32>(0.0));
var sum = 0.0;
if (facing.x) {
sum += nm_emitter_side(pmp, pmm, normal, &cut);
sum += nm_emitter_side(pmm, ppm, normal, &cut);
}
if (facing.y) {
sum += nm_emitter_side(ppm, mpm, normal, &cut);
sum += nm_emitter_side(mpm, mpp, normal, &cut);
}
if (facing.z) {
sum += nm_emitter_side(mpp, mmp, normal, &cut);
sum += nm_emitter_side(mmp, pmp, normal, &cut);
}
if (facing.y != facing.z) { sum += nm_emitter_side(select(ppp, mpp, facing.y), select(mpp, ppp, facing.y), normal, &cut); }
if (facing.z != facing.x) { sum += nm_emitter_side(select(ppp, pmp, facing.z), select(pmp, ppp, facing.z), normal, &cut); }
if (facing.x != facing.y) { sum += nm_emitter_side(select(ppp, ppm, facing.x), select(ppm, ppp, facing.x), normal, &cut); }
if (any(cut.leave != cut.enter)) { sum += nm_emitter_edge(cut.leave, cut.enter, normal); }
return max(sum, 0.0) / (2.0 * NM_EMITTER_PI);
}
fn nm_emitter_ball(to_center: vec3<f32>, normal: vec3<f32>, inner: f32) -> f32 {
let square = dot(to_center, to_center);
if (inner <= 0.0 || square <= inner) { return 0.0; }
let scale = inverseSqrt(square);
let size = inner * scale * scale;
let high = dot(to_center, normal) * scale;
if (high * high > size || size < 0.0000000001) { return max(high, 0.0) * size; }
let side = sqrt(max(1.0 - high * high, 0.000000000001));
let x = sqrt(max(1.0 / size - 1.0, 0.0));
let y = clamp(-x * high / side, -1.0, 1.0);
let z = side * sqrt(1.0 - y * y);
return max((high * acos(y) - x * z) * size + atan2(z, x), 0.0) / NM_EMITTER_PI;
}
fn nm_emitter_sphere(point: vec3<f32>, normal: vec3<f32>, center: vec3<f32>, radius_in: f32) -> f32 {
if (radius_in <= 0.0) { return 0.0; }
let to_center = center - point;
let unit = nm_emitter_unit(max(nm_emitter_reach(to_center), radius_in));
let radius = radius_in * unit;
return nm_emitter_ball(to_center * unit, normal, radius * radius);
}
fn nm_emitter_tube(tube_start: vec3<f32>, tube_stop: vec3<f32>, normal: vec3<f32>, radius: f32) -> f32 {
var along = tube_stop - tube_start;
let size = length(along);
if (size <= 0.0) { return 0.0; }
along /= size;
var start = dot(tube_start, along);
var stop = start + size;
let foot = tube_start - along * start;
let high = dot(foot, normal);
let rise = dot(along, normal);
if (rise > 0.0) { start = max(start, -high / rise); }
else if (rise < 0.0) { stop = min(stop, -high / rise); }
else if (high <= 0.0) { return 0.0; }
if (stop <= start) { return 0.0; }
let square = max(dot(foot, foot), radius * radius);
let dist = sqrt(square);
let a = 1.0 / (square + start * start);
let b = 1.0 / (square + stop * stop);
let angle = atan2(dist * (stop - start), square + start * stop);
let level = high * ((stop * b - start * a) / dist + angle / square);
return max(radius * (level + rise * dist * (a - b)), 0.0) / NM_EMITTER_PI;
}
fn nm_emitter_ring(point: vec3<f32>, normal: vec3<f32>, center: vec3<f32>, u_in: vec3<f32>, v_in: vec3<f32>, radius_in: f32) -> f32 {
var to_center = center - point;
let unit = nm_emitter_unit(nm_emitter_reach(to_center) + nm_emitter_reach(u_in) + nm_emitter_reach(v_in));
to_center *= unit;
let u = u_in * unit;
let v = v_in * unit;
let radius = radius_in * unit;
let size = length(u);
if (size <= 0.0 || radius <= 0.0) { return 0.0; }
if (dot(to_center, normal) + abs(dot(u, normal)) + abs(dot(v, normal)) <= 0.0) { return 0.0; }
var side = -vec2<f32>(dot(to_center, u), dot(to_center, v));
let reach = length(side);
if (reach > 0.0) { side /= reach; } else { side = vec2<f32>(1.0, 0.0); }
let toward = u * side.x + v * side.y;
let around = v * side.x - u * side.y;
let close = min(max(length(to_center + toward), radius) / size, 32.0);
let turns = NM_EMITTER_PI / close;
let grow = exp(log(turns + sqrt(turns * turns + 1.0)) / 7.0);
let twice_cosh = grow + 1.0 / grow;
var before = 0.0;
var now = 0.5 * (grow - 1.0 / grow);
var angle = 0.0;
var start = vec2<f32>(1.0, 0.0);
var sum = 0.0;
for (var i = 1; i <= 7; i++) {
let next_angle = select(close * now, NM_EMITTER_PI, i == 7);
let stop = vec2<f32>(cos(next_angle), sin(next_angle));
let half_arc = 0.5 * (next_angle - angle);
var chord = 1.0;
if (half_arc > 0.001) { chord = half_arc / sin(half_arc); }
let near_x = to_center + toward * (start.x * chord);
let far_x = to_center + toward * (stop.x * chord);
let near_y = around * (start.y * chord);
let far_y = around * (stop.y * chord);
sum += nm_emitter_tube(near_x + near_y, far_x + far_y, normal, radius);
sum += nm_emitter_tube(near_x - near_y, far_x - far_y, normal, radius);
let next = twice_cosh * now - before;
before = now;
now = next;
angle = next_angle;
start = stop;
}
return min(sum, 1.0);
}
fn nm_emitter_share(point: vec3<f32>, normal: vec3<f32>, kind: f32, center: vec3<f32>, a: vec3<f32>, b: vec3<f32>, c: vec3<f32>) -> f32 {
let way = center - point;
if (kind < 0.5) { return nm_emitter_ball(way, normal, a.x * a.x); }
let size = dot(a, a) + dot(b, b) + select(0.0, dot(c, c), kind < 1.5);
let high = dot(way, normal);
if (high < 0.0 && high * high >= 3.0 * size) { return 0.0; }
let square = dot(way, way);
let near = 1.0 - smoothstep(16.0, 42.0, square / size);
var share = 0.0;
if (near < 1.0) {
let ray = way * inverseSqrt(square);
var seen = 0.0;
if (kind < 1.5) {
let side = cross(b, c);
if (dot(a, side) == 0.0) { return 0.0; }
seen = 4.0 * (abs(dot(ray, side)) + abs(dot(ray, cross(c, a))) + abs(dot(ray, cross(a, b))));
} else if (kind < 2.5) {
seen = select(0.0, 4.0 * abs(dot(ray, cross(a, b))), dot(way, c) < 0.0);
} else {
let axis = cross(a, b);
let area = length(axis);
if (area <= 0.0) { return 0.0; }
let facing = abs(dot(ray, axis)) / area;
seen = 4.0 * NM_EMITTER_PI * sqrt(area) * c.x * (0.63662 + 0.36338 * facing * sqrt(facing));
}
share = nm_emitter_ball(way, normal, seen / NM_EMITTER_PI);
}
if (near > 0.0) {
var exact = 0.0;
if (kind < 1.5) { exact = nm_emitter_box(point, normal, center, a, b, c); }
else if (kind < 2.5) { exact = nm_emitter_panel(point, normal, center, a, b, c); }
else { exact = nm_emitter_ring(point, normal, center, a, b, c.x); }
share = mix(share, exact, near);
}
return share;
}
`
