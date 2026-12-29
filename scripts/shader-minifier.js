/**
 * Simple GLSL/WGSL shader minifier.
 *
 * - Removes line and block comments
 * - Collapses unnecessary whitespace
 * - Preserves preprocessor directives (#version, #define, etc.)
 * - Does NOT rename any identifiers, so uniform names remain unchanged
 */

const OPS3 = new Set(['<<=', '>>='])

const OPS2 = new Set([
    '++', '--',
    '+=', '-=', '*=', '/=', '%=',
    '==', '!=', '<=', '>=',
    '&&', '||',
    '<<', '>>',
    '&=', '|=', '^=',
    '->', '::'
])

const OPS1 = new Set('+-*/%<>=!&|^~?:.,;()[]{}')

/**
 * Replace block comments with whitespace without splitting preprocessor directives.
 * @param {string} src - Source code
 * @param {boolean} nested - Whether block comments may nest
 * @returns {string} Source without comments
 */
function stripComments(src, nested) {
    const out = []
    let i = 0
    const n = src.length
    let blockDepth = 0
    let state = 'NORMAL' // NORMAL, SLASH_LINE, SLASH_BLOCK, STRING

    while (i < n) {
        // Let both comment handling and tokenization see lone CR as a newline.
        const ch = src[i] === '\r' && src[i + 1] !== '\n' && state !== 'STRING' ? '\n' : src[i]

        if (state === 'NORMAL') {
            if (ch === '"') {
                state = 'STRING'
                out.push(ch)
                i++
                continue
            }

            if (ch === '/' && i + 1 < n) {
                const nxt = src[i + 1]
                if (nxt === '/') {
                    state = 'SLASH_LINE'
                    i += 2
                    continue
                }
                if (nxt === '*') {
                    blockDepth = 1
                    state = 'SLASH_BLOCK'
                    i += 2
                    continue
                }
            }

            out.push(ch)
            i++
        } else if (state === 'STRING') {
            out.push(ch)

            if (ch === '\\' && i + 1 < n) {
                out.push(src[i + 1])
                i += 2
                continue
            }

            if (ch === '"') {
                state = 'NORMAL'
            }

            i++
        } else if (state === 'SLASH_LINE') {
            if (ch === '\n') {
                out.push('\n')
                state = 'NORMAL'
            }
            i++
        } else if (state === 'SLASH_BLOCK') {
            if (nested && ch === '/' && src[i + 1] === '*') {
                blockDepth++
                i += 2
                continue
            }
            if (ch === '*' && src[i + 1] === '/') {
                blockDepth--
                if (blockDepth === 0) {
                    out.push(' ')
                    state = 'NORMAL'
                }
                i += 2
                continue
            }
            i++
        }
    }

    return out.join('')
}

/**
 * Tokenize comment-free GLSL/WGSL source into tokens.
 * @param {string} src - Source code without comments
 * @param {boolean} wgsl - Allow WGSL Unicode identifiers
 * @returns {Array<[string, string]>} Array of [type, value] tokens
 */
function tokenize(src, wgsl) {
    const tokens = []
    const identifier = wgsl ? /[_\p{XID_Start}][_\p{XID_Continue}]*/uy : /[a-zA-Z_][a-zA-Z0-9_]*/y
    let i = 0
    const n = src.length
    let startOfLine = true

    while (i < n) {
        const ch = src[i]

        // Skip whitespace (but not newlines)
        if (ch === ' ' || ch === '\t' || ch === '\r') {
            i++
            continue
        }

        // Newline
        if (ch === '\n') {
            startOfLine = true
            i++
            continue
        }

        // Preprocessor directive (keeping backslash line continuations intact)
        if (startOfLine && ch === '#') {
            let j = i + 1
            while (j < n) {
                while (j < n && src[j] !== '\n') {
                    j++
                }
                const lineEnd = j > i && src[j - 1] === '\r' ? j - 1 : j
                const continued = lineEnd > i && src[lineEnd - 1] === '\\'
                if (j < n && src[j] === '\n') {
                    j++
                }
                if (!continued) {
                    break
                }
            }
            let text = src.slice(i, j)
            if (!text.endsWith('\n')) {
                text += '\n'
            }
            tokens.push(['PREPROC', text])
            startOfLine = true
            i = j
            continue
        }

        startOfLine = false

        // String literal
        if (ch === '"') {
            let j = i + 1
            while (j < n) {
                const c = src[j]
                if (c === '\\' && j + 1 < n) {
                    j += 2
                    continue
                }
                if (c === '"') {
                    j++
                    break
                }
                j++
            }
            tokens.push(['STRING', src.slice(i, j)])
            i = j
            continue
        }

        // Identifier
        identifier.lastIndex = i
        if (identifier.test(src)) {
            tokens.push(['IDENT', src.slice(i, identifier.lastIndex)])
            i = identifier.lastIndex
            continue
        }

        // Number literal
        if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(src[i + 1]))) {
            let j = i

            // Hex, binary, octal (including WGSL hex float literals like 0x1.8p+2, 0x1p-4)
            if (ch === '0' && i + 1 < n && /[xXbBoO]/.test(src[i + 1])) {
                const isHex = src[i + 1] === 'x' || src[i + 1] === 'X'
                j += 2
                while (j < n && /[0-9a-fA-F]/.test(src[j])) {
                    j++
                }
                if (isHex) {
                    const scanHexExponent = (pos) => {
                        if (pos >= n || !/[pP]/.test(src[pos])) return pos
                        let k = pos + 1
                        if (k < n && /[+-]/.test(src[k])) k++
                        if (k >= n || !/[0-9]/.test(src[k])) return pos
                        while (k < n && /[0-9]/.test(src[k])) k++
                        return k
                    }
                    if (j < n && src[j] === '.') {
                        let k = j + 1
                        while (k < n && /[0-9a-fA-F]/.test(src[k])) {
                            k++
                        }
                        const expEnd = scanHexExponent(k)
                        if (expEnd > k) {
                            j = expEnd
                        }
                    } else {
                        const expEnd = scanHexExponent(j)
                        if (expEnd > j) {
                            j = expEnd
                        }
                    }
                }
            } else {
                // Decimal/float
                let seenDot = false
                let seenExp = false
                while (j < n) {
                    const c = src[j]
                    if (/[0-9]/.test(c)) {
                        j++
                    } else if (c === '.' && !seenDot && !seenExp) {
                        seenDot = true
                        j++
                    } else if (/[eE]/.test(c) && !seenExp) {
                        let k = j + 1
                        if (k < n && /[+-]/.test(src[k])) {
                            k++
                        }
                        if (k < n && /[0-9]/.test(src[k])) {
                            seenExp = true
                            j = k
                        } else {
                            break
                        }
                    } else {
                        break
                    }
                }
            }

            // Suffix (GLSL u/U/l/L/f/F and WGSL i/u/f/h)
            while (j < n && /[uUlLfFiIhH]/.test(src[j])) {
                j++
            }

            tokens.push(['NUMBER', src.slice(i, j)])
            i = j
            continue
        }

        // 3-char operators
        if (i + 3 <= n && OPS3.has(src.slice(i, i + 3))) {
            tokens.push(['OP', src.slice(i, i + 3)])
            i += 3
            continue
        }

        // 2-char operators
        if (i + 2 <= n && OPS2.has(src.slice(i, i + 2))) {
            tokens.push(['OP', src.slice(i, i + 2)])
            i += 2
            continue
        }

        // 1-char operators
        if (OPS1.has(ch)) {
            tokens.push(['OP', ch])
            i++
            continue
        }

        // Unknown character - pass through
        tokens.push(['OP', ch])
        i++
    }

    return tokens
}

function opsWouldFuse(prevVal, nextVal) {
    if (!prevVal || !nextVal) return false
    const pair = prevVal[prevVal.length - 1] + nextVal[0]
    if (pair === '/*' || pair === '//' || OPS2.has(pair)) {
        return true
    }
    const combined = prevVal + nextVal
    if (OPS3.has(combined)) {
        return true
    }
    if (prevVal.length >= 2 && OPS3.has(prevVal.slice(-2) + nextVal[0])) {
        return true
    }
    if (nextVal.length >= 2 && OPS3.has(prevVal[prevVal.length - 1] + nextVal.slice(0, 2))) {
        return true
    }
    return false
}

/**
 * Reconstruct source from tokens with minimal safe whitespace.
 * @param {Array<[string, string]>} tokens - Token array
 * @returns {string} Minified source
 */
function minifyTokens(tokens) {
    const outParts = []
    let prevType = null
    let prevVal = null
    const wordTypes = new Set(['IDENT', 'NUMBER', 'STRING'])

    for (const [ttype, val] of tokens) {
        if (ttype === 'PREPROC') {
            // Preprocessor directives need their own line
            if (outParts.length > 0 && !outParts[outParts.length - 1].endsWith('\n')) {
                outParts.push('\n')
            }
            outParts.push(val.trimEnd() + '\n')
            prevType = null
            prevVal = null
            continue
        }

        // Add space between adjacent word-like tokens
        if (wordTypes.has(prevType) && wordTypes.has(ttype)) {
            outParts.push(' ')
        }
        // WGSL: Add space after closing generic '>' or '>>' when followed by identifier
        // This preserves "var<uniform> name" and nested generic closings before identifiers
        else if (prevType === 'OP' && (prevVal === '>' || prevVal === '>>') && ttype === 'IDENT') {
            outParts.push(' ')
        }
        // Prevent adjacent operators from fusing into multi-char operators or comments
        else if (prevType === 'OP' && ttype === 'OP' && opsWouldFuse(prevVal, val)) {
            outParts.push(' ')
        }

        outParts.push(val)

        // Add newline after semicolons and opening braces to preserve line-based parsing
        // This is critical for WebGPU uniform parsing which uses [^\n] patterns
        if (ttype === 'OP' && (val === ';' || val === '{')) {
            outParts.push('\n')
        }

        prevType = ttype
        prevVal = val
    }

    let result = outParts.join('')
    if (!result.endsWith('\n')) {
        result += '\n'
    }
    return result
}

/**
 * Minify GLSL or WGSL shader source code.
 * @param {string} src - Shader source code
 * @param {'glsl'|'wgsl'} [language] - Shader stage language when known
 * @returns {string} Minified shader source
 */
export function minifyShader(src, language) {
    if (typeof src !== 'string') {
        throw new TypeError('minifyShader requires a string input')
    }
    if (src.includes('\0')) {
        throw new TypeError('minifyShader input must not contain NUL bytes')
    }
    const wgsl = language === undefined ? !/^\s*#\s*version\b/.test(src) : language === 'wgsl'
    const withoutComments = stripComments(src, wgsl)
    const tokens = tokenize(withoutComments, wgsl)
    return minifyTokens(tokens)
}

export default minifyShader
