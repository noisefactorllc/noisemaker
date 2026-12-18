const nmExtendedColor: bool = false;

// Spooky ticker - scrolling bank_ocr digit rows at the bottom of the screen

@group(0) @binding(0) var inputTex : texture_2d<f32>;
@group(0) @binding(1) var<uniform> time : f32;
@group(0) @binding(2) var<uniform> speed : f32;
@group(0) @binding(3) var<uniform> alpha : f32;
@group(0) @binding(4) var<uniform> rows : i32;
@group(0) @binding(5) var<uniform> seed : i32;
@group(0) @binding(6) var<uniform> renderScale : f32;
@group(0) @binding(7) var<uniform> tileOffset : vec2<f32>;
@group(0) @binding(8) var<uniform> fullResolution : vec2<f32>;

// Bank OCR bitmaps: 10 digits, 7 wide x 8 tall each
// Index as GLYPHS[digit * 8 + row], test bit (val >> (6 - col)) & 1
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

const GLYPH_W : i32 = 7;
const GLYPH_H : i32 = 8;
const BASE_SCALE : i32 = 3;
const BASE_ROW_GAP : i32 = 4;

fn hash_mix(v : u32) -> u32 {
    var r = v;
    r = r ^ (r >> 16u);
    r = r * 0x7feb352du;
    r = r ^ (r >> 15u);
    r = r * 0x846ca68bu;
    r = r ^ (r >> 16u);
    return r;
}

fn sample_glyph(digit : i32, localX : i32, localY : i32, iScale : i32) -> f32 {
    let gx = localX / iScale;
    let gy = localY / iScale;
    if (gx < 0 || gx >= GLYPH_W || gy < 0 || gy >= GLYPH_H) {
        return 0.0;
    }
    let row = GLYPHS[digit * 8 + gy];
    // WGSL requires the right-hand side of `>>` to be a u32 (or vecN<u32>)
    return f32((row >> u32(6 - gx)) & 1);
}

fn ticker_row_mask(pixelX : i32, pixelY : i32, rowSeed : i32, loopT : f32, spd : f32, CELL_W : i32, iScale : i32) -> f32 {
    let baseCells = 12 + i32(hash_mix(u32(rowSeed) ^ 17u) % 13u);
    var loopCells : i32 = 0;
    if (spd > 0.0) {
        loopCells = max(i32(round(f32(baseCells) * spd)), 1);
    }
    var offset : i32 = 0;
    if (loopCells > 0) {
        offset = i32(floor(loopT * f32(loopCells * CELL_W)));
    }

    let sx = pixelX + offset;
    var cellX : i32;
    if (sx >= 0) {
        cellX = sx / CELL_W;
    } else {
        cellX = (sx - CELL_W + 1) / CELL_W;
    }
    let localX = sx - cellX * CELL_W;
    var wrappedCellX : i32 = cellX;
    if (loopCells > 0) {
        wrappedCellX = ((cellX % loopCells) + loopCells) % loopCells;
    }

    // WGSL requires explicit parens when mixing ^ and * (no implicit precedence)
    let h = hash_mix(u32(wrappedCellX) ^ (u32(rowSeed) * 997u));
    let digit = i32(h % 10u);

    return sample_glyph(digit, localX, pixelY, iScale);
}

@fragment
fn main(@builtin(position) position : vec4<f32>) -> @location(0) vec4<f32> {
    // Scale pixel-space sizes by renderScale for high-res export
    let iScale = max(i32(f32(BASE_SCALE) * renderScale), 1);
    let CELL_W = GLYPH_W * iScale;
    let CELL_H = GLYPH_H * iScale;
    let ROW_GAP = max(i32(f32(BASE_ROW_GAP) * renderScale), 1);

    let dims = vec2<f32>(textureDimensions(inputTex, 0));
    let fullRes = select(dims, fullResolution, fullResolution.x > 0.0);
    let globalCoord = position.xy + tileOffset;
    let src = textureLoad(inputTex, vec2<i32>(position.xy), 0);

    let loopT = fract(time);
    let spd = max(speed, 0.0);
    let baseSeed = hash_mix(u32(seed) * 7919u);

    let totalH = rows * (CELL_H + ROW_GAP);

    let px = i32(floor(globalCoord.x));
    let pyFromBottom = i32(floor(fullRes.y - globalCoord.y));

    if (pyFromBottom >= totalH) {
        return src;
    }

    let rowStride = CELL_H + ROW_GAP;
    let rowIdx = pyFromBottom / rowStride;
    let localY = pyFromBottom - rowIdx * rowStride;

    if (rowIdx >= rows || localY >= CELL_H) {
        return src;
    }

    let rowSeed = i32(hash_mix(u32(rowIdx) + baseSeed));

    let mask = ticker_row_mask(px, localY, rowSeed, loopT, spd, CELL_W, iScale);

    var shadow = 0.0;
    let shadowOff = max(i32(2.0 * renderScale), 1);
    let shadowLocalY = localY + shadowOff;
    if (shadowLocalY < CELL_H) {
        shadow = ticker_row_mask(px + shadowOff, shadowLocalY, rowSeed, loopT, spd, CELL_W, iScale);
    }

    var result = src.rgb;
    result = result * (1.0 - shadow * 0.4 * alpha);
    result = max(result, vec3<f32>(mask) * alpha);

    return vec4<f32>(select(clamp(result, vec3<f32>(0.0), vec3<f32>(1.0)), result, nmExtendedColor), src.a);
}
