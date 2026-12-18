const nmExtendedColor: bool = false;

// OSD: On-screen display overlay with bank_ocr digit bitmaps.
// Renders a small readout of 3-6 digits at the bottom-right corner,
// with time-cycling digit values and green/white OSD tint.

const GLYPH_W : i32 = 7;
const GLYPH_H : i32 = 8;
const BASE_SCALE : i32 = 3;
const BASE_PADDING : i32 = 25;

// Bank OCR bitmaps: 10 digits, 7 wide x 8 tall each
const GLYPHS = array<i32, 80>(
    // Digit 0
    0x3C, 0x42, 0x42, 0x42, 0x42, 0x42, 0x3C, 0x00,
    // Digit 1
    0x18, 0x08, 0x08, 0x08, 0x1C, 0x1C, 0x1C, 0x00,
    // Digit 2
    0x1C, 0x04, 0x04, 0x1C, 0x10, 0x10, 0x1C, 0x00,
    // Digit 3
    0x1C, 0x04, 0x04, 0x1C, 0x06, 0x06, 0x1E, 0x00,
    // Digit 4
    0x60, 0x60, 0x60, 0x60, 0x66, 0x7E, 0x06, 0x00,
    // Digit 5
    0x3C, 0x20, 0x20, 0x3C, 0x04, 0x04, 0x3C, 0x00,
    // Digit 6
    0x78, 0x48, 0x40, 0x40, 0x7E, 0x42, 0x7E, 0x00,
    // Digit 7
    0x3C, 0x24, 0x04, 0x0C, 0x08, 0x08, 0x08, 0x00,
    // Digit 8
    0x3C, 0x24, 0x24, 0x7E, 0x66, 0x66, 0x7E, 0x00,
    // Digit 9
    0x3E, 0x22, 0x22, 0x3E, 0x06, 0x06, 0x06, 0x00
);

struct OsdParams {
    width : f32,
    height : f32,
    channels : f32,
    alpha : f32,
    seed : f32,
    speed : f32,
    time : f32,
    corner : f32,
    tileOffset : vec2<f32>,
    fullResolution : vec2<f32>,
    renderScale : f32,
    _pad0 : f32,
}

@group(0) @binding(0) var inputTex : texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> output_buffer : array<f32>;
@group(0) @binding(2) var<uniform> params : OsdParams;

fn pcg(v_in : u32) -> u32 {
    let state : u32 = v_in * 747796405u + 2891336453u;
    let word : u32 = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn hash2(a : u32, b : u32) -> u32 {
    return pcg(a ^ (b * 0x9e3779b9u + 0x632be59bu));
}

fn hash3(a : u32, b : u32, c : u32) -> u32 {
    return pcg(hash2(a, b) ^ (c * 0x94d049bbu + 0x5bf03635u));
}

fn sample_glyph(digit : i32, localX : i32, localY : i32, iScale : i32) -> f32 {
    let gx : i32 = localX / iScale;
    let gy : i32 = localY / iScale;
    if (gx < 0 || gx >= GLYPH_W || gy < 0 || gy >= GLYPH_H) {
        return 0.0;
    }
    let row : i32 = GLYPHS[digit * 8 + gy];
    // WGSL requires the right-hand side of `>>` to be a u32 (or vecN<u32>)
    return f32((row >> u32(6 - gx)) & 1);
}

fn write_pixel(base_index : u32, rgba : vec4<f32>) {
    output_buffer[base_index + 0u] = rgba.x;
    output_buffer[base_index + 1u] = rgba.y;
    output_buffer[base_index + 2u] = rgba.z;
    output_buffer[base_index + 3u] = rgba.w;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
    let w : u32 = max(u32(max(round(params.width), 0.0)), 1u);
    let h : u32 = max(u32(max(round(params.height), 0.0)), 1u);
    if (gid.x >= w || gid.y >= h) {
        return;
    }

    // Scale all pixel-space sizes by renderScale for high-res export
    let iScale : i32 = max(i32(f32(BASE_SCALE) * params.renderScale), 1);
    let CELL_W : i32 = GLYPH_W * iScale;
    let CELL_H : i32 = GLYPH_H * iScale;
    let GAP : i32 = iScale;
    let PADDING : i32 = i32(f32(BASE_PADDING) * params.renderScale);

    let coord : vec2<i32> = vec2<i32>(i32(gid.x), i32(gid.y));
    let texDims : vec2<u32> = textureDimensions(inputTex, 0);
    // Use full image dimensions for corner positioning so OSD appears in the correct corner
    let fullRes : vec2<f32> = select(vec2<f32>(texDims), params.fullResolution, params.fullResolution.x > 0.0);
    let width : i32 = max(i32(fullRes.x), 1);
    let height : i32 = max(i32(fullRes.y), 1);
    // Adjust coord by tileOffset for global pixel position
    let globalCoord : vec2<i32> = coord + vec2<i32>(params.tileOffset);

    let texel : vec4<f32> = textureLoad(inputTex, coord, 0);
    let pixel_index : u32 = gid.y * w + gid.x;
    let base_index : u32 = pixel_index * 4u;

    let blend_alpha : f32 = clamp(params.alpha, 0.0, 1.0);

    // Subtle scanline tint across entire image (OSD monitor feel)
    let scanlineStep : i32 = max(iScale / BASE_SCALE, 1);
    let scanline : f32 = 1.0 - 0.03 * blend_alpha * f32((globalCoord.y / scanlineStep) & 1);
    let base_rgb : vec3<f32> = texel.rgb * scanline;

    if (blend_alpha <= 0.0) {
        write_pixel(base_index, vec4<f32>(base_rgb.x, base_rgb.y, base_rgb.z, texel.a));
        return;
    }

    let base_seed : u32 = u32(max(params.seed, 1.0));

    // Glyph count: 3-6 from seed
    let glyph_count : i32 = 3 + i32(hash2(base_seed, 42u) % 4u);

    // Overlay dimensions
    let overlay_w : i32 = glyph_count * CELL_W + (glyph_count - 1) * GAP;
    let overlay_h : i32 = CELL_H;

    // Position based on corner (surfaces are bottom-first: y=0 is bottom)
    // 0=TL, 1=TR, 2=BL, 3=BR
    let corner_val : i32 = i32(params.corner);
    var origin_x : i32;
    var origin_y : i32;
    if (corner_val == 0) { // top-left
        origin_x = PADDING;
        origin_y = height - overlay_h - PADDING;
    } else if (corner_val == 1) { // top-right
        origin_x = width - overlay_w - PADDING;
        origin_y = height - overlay_h - PADDING;
    } else if (corner_val == 2) { // bottom-left
        origin_x = PADDING;
        origin_y = PADDING;
    } else { // bottom-right (default)
        origin_x = width - overlay_w - PADDING;
        origin_y = PADDING;
    }
    if (origin_x < 0) {
        origin_x = 0;
    }
    if (origin_y < 0) {
        origin_y = 0;
    }

    // Expand OSD region with padding for background panel
    let panel_pad : i32 = GAP * 2;
    let panel_x0 : i32 = origin_x - panel_pad;
    let panel_y0 : i32 = origin_y - panel_pad;
    let panel_x1 : i32 = origin_x + overlay_w + panel_pad;
    let panel_y1 : i32 = origin_y + overlay_h + panel_pad;

    // Outside panel region: just scanline
    if (globalCoord.x < panel_x0 || globalCoord.x >= panel_x1 || globalCoord.y < panel_y0 || globalCoord.y >= panel_y1) {
        write_pixel(base_index, vec4<f32>(base_rgb.x, base_rgb.y, base_rgb.z, texel.a));
        return;
    }

    // Check if pixel is in OSD glyph region
    let lx : i32 = globalCoord.x - origin_x;
    let ly : i32 = globalCoord.y - origin_y;

    var mask : f32 = 0.0;
    if (lx >= 0 && lx < overlay_w && ly >= 0 && ly < overlay_h) {
        // Determine which glyph
        let cell_stride : i32 = CELL_W + GAP;
        let glyph_idx : i32 = lx / cell_stride;
        let within_glyph_x : i32 = lx - glyph_idx * cell_stride;

        if (within_glyph_x < CELL_W && glyph_idx < glyph_count) {
            // Local Y within glyph (flip so row 0 is top of glyph)
            let local_y : i32 = (CELL_H - 1) - ly;

            // Wrap the phase before scaling to preserve fractional speeds.
            let phase = fract(params.time);
            let time_cell : i32 = i32(floor(phase * max(params.speed, 0.001)));
            let digit_hash : u32 = hash3(base_seed, u32(glyph_idx), u32(time_cell));
            let digit : i32 = i32(digit_hash % 10u);

            mask = sample_glyph(digit, within_glyph_x, local_y, iScale);
        }
    }

    // Dark background panel behind digits
    let panel_bg : vec3<f32> = base_rgb * (1.0 - 0.5 * blend_alpha);

    if (mask < 0.5) {
        write_pixel(base_index, vec4<f32>(
            select(clamp(panel_bg.x, 0.0, 1.0), panel_bg.x, nmExtendedColor),
            select(clamp(panel_bg.y, 0.0, 1.0), panel_bg.y, nmExtendedColor),
            select(clamp(panel_bg.z, 0.0, 1.0), panel_bg.z, nmExtendedColor),
            texel.a,
        ));
        return;
    }

    // Green/white OSD tint
    let osd_color : vec3<f32> = vec3<f32>(0.7, 1.0, 0.75);
    let highlight : vec3<f32> = max(panel_bg, osd_color * mask);
    let blended : vec3<f32> = mix(panel_bg, highlight, blend_alpha);
    write_pixel(base_index, vec4<f32>(
        select(clamp(blended.x, 0.0, 1.0), blended.x, nmExtendedColor),
        select(clamp(blended.y, 0.0, 1.0), blended.y, nmExtendedColor),
        select(clamp(blended.z, 0.0, 1.0), blended.z, nmExtendedColor),
        texel.a,
    ));
}
