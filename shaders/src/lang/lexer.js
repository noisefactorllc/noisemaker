import diagnostics from './diagnostics.js'

/**
 * Reserved DSL keyword → token-type map.
 * Single source of truth shared by the lexer and namespace validation
 * (shaders/src/runtime/tags.js → registerNamespace).
 */
export const RESERVED_KEYWORDS = Object.freeze({
    let: 'LET',
    render: 'RENDER',
    write: 'WRITE',
    write3d: 'WRITE3D',
    true: 'TRUE',
    false: 'FALSE',
    if: 'IF',
    elif: 'ELIF',
    else: 'ELSE',
    break: 'BREAK',
    continue: 'CONTINUE',
    return: 'RETURN',
    search: 'SEARCH',
    subchain: 'SUBCHAIN'
})

function appendOwnArrayItem(list, item) {
    Object.defineProperty(list, list.length, {
        __proto__: null,
        value: item, writable: true, enumerable: true, configurable: true
    })
}

// Walk the JavaScript expression once for both delimiter matching and draw checks.
// With a diagnostic callback, a top-level delimiter belongs to the surrounding DSL.
export function scanArrowSource(src, start, fail, visit) {
    if (typeof src !== 'string') return { end: 0, hasContent: false }
    const onFail = typeof fail === 'function' ? fail : null
    const onVisit = typeof visit === 'function' ? visit : null
    // Consume decimal points with the number so only a member dot qualifies a keyword.
    const wordOrNumber = /(?:[0-9][0-9_]*\.[0-9_]*|\.[0-9][0-9_]*)(?:[eE][+-]?[0-9_]+)?|[$_\p{ID_Continue}]+/uy
    const stack = []
    let operand = true
    let member = false
    let controlHead = false
    let hasContent = false
    let resumeTemplate = false
    let j = typeof start === 'number' && Number.isFinite(start)
        ? Math.min(src.length, Math.max(0, Math.trunc(start)))
        : 0
    const token = (value, nextOperand) => {
        hasContent = true
        onVisit?.(value, operand)
        controlHead = !member && /^(?:if|while|for|with)$/.test(value)
        operand = nextOperand
        member = value === '.' || value === '?.'
    }
    while (j < src.length || resumeTemplate) {
        const c = src[j]
        if (!resumeTemplate) {
            if (onFail && !stack.length && (c === ',' || c === ';' || /[\r\n\u2028\u2029]/.test(c))) break
            if (/\s/.test(c)) { j++; continue }
            if (c === '/' && src[j + 1] === '/') {
                if (onFail && !stack.length) break
                while (j < src.length && !/[\r\n\u2028\u2029]/.test(src[j])) j++
                continue
            }
            if (c === '/' && src[j + 1] === '*') {
                const end = src.indexOf('*/', j + 2)
                if (end < 0) {
                    onFail?.('L003', 'Unterminated comment', j, src.length)
                    break
                }
                j = end + 2
                continue
            }
        }
        if (resumeTemplate || c === '"' || c === "'" || c === '`') {
            const offset = j
            const quote = resumeTemplate ? '`' : src[j++]
            if (!resumeTemplate) token(quote, false)
            resumeTemplate = false
            let interpolation = false
            while (j < src.length && src[j] !== quote && (quote === '`' || (src[j] !== '\n' && src[j] !== '\r'))) {
                if (src[j] === '\\' && j + 1 < src.length) {
                    j += src[j + 1] === '\r' && src[j + 2] === '\n' ? 3 : 2
                } else if (quote === '`' && src[j] === '$' && src[j + 1] === '{') {
                    appendOwnArrayItem(stack, { open: '{', close: '}', offset: j + 1, template: true, control: false })
                    interpolation = true
                    token('{', true)
                    j += 2
                    break
                } else j++
            }
            if (interpolation) continue
            if (src[j] !== quote) {
                onFail?.('L002', 'Unterminated string literal', offset, j)
                break
            }
            j++
            operand = false
            continue
        }
        if (operand && c === '/') {
            let inClass = false
            let end = j + 1
            for (; end < src.length && !/[\r\n\u2028\u2029]/.test(src[end]); end++) {
                if (src[end] === '\\') {
                    if (/[\r\n\u2028\u2029]/.test(src[end + 1])) break
                    end++
                } else if (src[end] === '[') inClass = true
                else if (src[end] === ']') inClass = false
                else if (src[end] === '/' && !inClass) break
            }
            if (src[end] === '/') {
                j = end + 1
                while (j < src.length && /[a-z]/i.test(src[j])) j++
                token('/', false)
                continue
            }
        }
        wordOrNumber.lastIndex = j
        const word = wordOrNumber.exec(src)
        if (word) {
            token(word[0], !member && /^(?:return|throw|case|typeof|void|delete|new|yield|await|in|instanceof)$/.test(word[0]))
            j = wordOrNumber.lastIndex
            continue
        }
        if (c === '(' || c === '[' || c === '{') {
            appendOwnArrayItem(stack, {
                open: c, close: c === '(' ? ')' : c === '[' ? ']' : '}', offset: j,
                template: false, control: c === '(' && controlHead
            })
            token(c, true)
        } else if (c === ')' || c === ']' || c === '}') {
            if (!stack.length && onFail) break
            const top = stack.length ? stack[stack.length - 1] : undefined
            if (stack.length) stack.length--
            if (top?.close !== c) onFail?.('L001', "Mismatched '" + c + "' in arrow function", j, j + 1, top?.close)
            resumeTemplate = Boolean(top?.template)
            token(c, Boolean(top?.control))
        } else if (src.startsWith('...', j)) {
            token('...', true)
            j += 2
        } else if (c === '?' && src[j + 1] === '.' && !/[0-9]/.test(src[j + 2])) {
            token('?.', false)
            j++
        } else if ((c === '+' || c === '-') && src[j + 1] === c) {
            token(c + c, operand)
            j++
        } else {
            const character = String.fromCodePoint(src.codePointAt(j))
            token(character, character !== '.')
            j += character.length
            continue
        }
        j++
    }
    const unclosed = stack.length ? stack[stack.length - 1] : undefined
    if (unclosed) onFail?.('L001', "Unclosed '" + unclosed.open + "' in arrow function", unclosed.offset, src.length)
    return { end: j, hasContent }
}

/**
 * Lexer for the live-coding DSL
 * Produces an array of tokens: {type, lexeme, line, col}
 * @param {string} src source code
 * @returns {Array}
 */
export function lex(src) {
    if (typeof src !== 'string') {
        throw new TypeError(`lex() expects a string source, got ${src === null ? 'null' : typeof src}`)
    }
    const tokens = []
    let i = 0
    let line = 1
    let col = 1
    // Track source coordinates through the end of each token. A token's
    // lexeme can omit delimiters or whitespace from the consumed text.
    let srcLine = 1
    let srcCol = 1
    let anchor = 0

    function add(type, lexeme, line, col, end) {
        for (let offset = anchor; offset < i; offset++) {
            if (src[offset] === '\n') { srcLine++; srcCol = 1 }
            else { srcCol++ }
        }
        const startLine = srcLine
        const startColumn = srcCol
        for (let offset = i; offset < end; offset++) {
            if (src[offset] === '\n') { srcLine++; srcCol = 1 }
            else { srcCol++ }
        }
        anchor = end
        const token = {type, lexeme, line, col}
        Object.defineProperty(token, 'position', {
            __proto__: null,
            value: { line: startLine, column: startColumn, start: i, end },
            enumerable: false
        })
        appendOwnArrayItem(tokens, token)
    }

    // A failure can start inside a token that has not been emitted.
    function fail(code, message, start, end) {
        let errorLine = 1
        let column = 1
        for (let offset = 0; offset < start; offset++) {
            if (src[offset] === '\n') { errorLine++; column = 1 }
            else { column++ }
        }
        const error = new SyntaxError(message)
        Object.defineProperty(error, 'diagnostic', {
            __proto__: null,
            value: {
                code,
                stage: diagnostics[code].stage,
                severity: diagnostics[code].severity,
                message,
                location: { line: errorLine, column },
                span: { start, end }
            }
        })
        throw error
    }

    const isDigit = c => c >= '0' && c <= '9'
    const isLetter = c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
    const isIdentifierPart = c => isLetter(c) || isDigit(c) || c === '_'
    const isCRLF = offset => src[offset] === '\r' && src[offset + 1] === '\n'
    const keywords = RESERVED_KEYWORDS

    while (i < src.length) {
        let ch = src[i]

        if (ch === ' ' || ch === '\t' || ch === '\r') { i++; col++; continue }
        if (ch === '\n') { i++; line++; col = 1; continue }

        const startLine = line
        const startCol = col

        // line comments - emit as COMMENT token
        if (ch === '/' && src[i + 1] === '/') {
            let j = i + 2
            while (j < src.length && src[j] !== '\n' && src[j] !== '\r') j++
            const text = src.slice(i, j)
            add('COMMENT', text, startLine, startCol, j)
            col += j - i
            i = j
            continue
        }

        // block comments - emit as COMMENT token
        if (ch === '/' && src[i + 1] === '*') {
            let j = i + 2
            let endLine = line
            let endCol = col + 2
            while (j < src.length && !(src[j] === '*' && src[j + 1] === '/')) {
                if (src[j] === '\n') { endLine++; endCol = 1 }
                else { endCol++ }
                j++
            }
            if (j >= src.length) fail('L003', `Unterminated comment at line ${startLine} col ${startCol}`, i, src.length)
            j += 2
            const text = src.slice(i, j)
            add('COMMENT', text, startLine, startCol, j)
            line = endLine
            col = endCol + 2
            i = j
            continue
        }

        // output or source reference
        if ((ch === 'o' || ch === 's') && isDigit(src[i + 1])) {
            let j = i + 1
            while (j < src.length && isDigit(src[j])) j++
            if (!isIdentifierPart(src[j])) {
                const lexeme = src.slice(i, j)
                const tokenType = ch === 'o' ? 'OUTPUT_REF' : 'SOURCE_REF'
                let previous = tokens.length - 1
                while (previous >= 0 && tokens[previous].type === 'COMMENT') previous--
                const isMemberSegment = previous >= 0 && tokens[previous].type === 'DOT'
                if (tokenType === 'OUTPUT_REF' && !isMemberSegment && !/^o[0-7]$/.test(lexeme)) {
                    fail('L004', `Output surface reference '${lexeme}' is out of range; expected o0-o7 at line ${startLine} col ${startCol}`, i, j)
                }
                add(tokenType, lexeme, startLine, startCol, j)
                col += j - i
                i = j
                continue
            }
        }

        // volume reference (vol0-vol7)
        if (ch === 'v' && src[i + 1] === 'o' && src[i + 2] === 'l' && isDigit(src[i + 3])) {
            let j = i + 3
            while (j < src.length && isDigit(src[j])) j++
            if (!isIdentifierPart(src[j])) {
                add('VOL_REF', src.slice(i, j), startLine, startCol, j)
                col += j - i
                i = j
                continue
            }
        }

        // geometry reference (geo0-geo7)
        if (ch === 'g' && src[i + 1] === 'e' && src[i + 2] === 'o' && isDigit(src[i + 3])) {
            let j = i + 3
            while (j < src.length && isDigit(src[j])) j++
            if (!isIdentifierPart(src[j])) {
                add('GEO_REF', src.slice(i, j), startLine, startCol, j)
                col += j - i
                i = j
                continue
            }
        }

        // xyz reference (xyz0-xyz7) - agent position surfaces
        if (ch === 'x' && src[i + 1] === 'y' && src[i + 2] === 'z' && isDigit(src[i + 3])) {
            let j = i + 3
            while (j < src.length && isDigit(src[j])) j++
            if (!isIdentifierPart(src[j])) {
                add('XYZ_REF', src.slice(i, j), startLine, startCol, j)
                col += j - i
                i = j
                continue
            }
        }

        // vel reference (vel0-vel7) - agent velocity surfaces
        if (ch === 'v' && src[i + 1] === 'e' && src[i + 2] === 'l' && isDigit(src[i + 3])) {
            let j = i + 3
            while (j < src.length && isDigit(src[j])) j++
            if (!isIdentifierPart(src[j])) {
                add('VEL_REF', src.slice(i, j), startLine, startCol, j)
                col += j - i
                i = j
                continue
            }
        }

        // rgba reference (rgba0-rgba7) - agent color surfaces
        if (ch === 'r' && src[i + 1] === 'g' && src[i + 2] === 'b' && src[i + 3] === 'a' && isDigit(src[i + 4])) {
            let j = i + 4
            while (j < src.length && isDigit(src[j])) j++
            if (!isIdentifierPart(src[j])) {
                add('RGBA_REF', src.slice(i, j), startLine, startCol, j)
                col += j - i
                i = j
                continue
            }
        }

        // mesh reference (mesh0-mesh7) - mesh geometry surfaces
        if (ch === 'm' && src[i + 1] === 'e' && src[i + 2] === 's' && src[i + 3] === 'h' && isDigit(src[i + 4])) {
            let j = i + 4
            while (j < src.length && isDigit(src[j])) j++
            if (!isIdentifierPart(src[j])) {
                add('MESH_REF', src.slice(i, j), startLine, startCol, j)
                col += j - i
                i = j
                continue
            }
        }

        // html hex color literal
        if (ch === '#') {
            let j = i + 1
            while (j < src.length && /[0-9a-fA-F]/.test(src[j])) j++
            const len = j - i
            if ((len === 4 || len === 7 || len === 9) && !isIdentifierPart(src[j])) {
                const lexeme = src.slice(i, j)
                add('HEX', lexeme, startLine, startCol, j)
                col += len
                i = j
                continue
            }
        }

        // arrow function expression (() => expr)
        if (ch === '(' && src[i + 1] === ')') {
            let j = i + 2
            while (j < src.length && (src[j] === ' ' || src[j] === '\t')) j++
            if (src[j] === '=' && src[j + 1] === '>') {
                j += 2
                while (j < src.length && (src[j] === ' ' || src[j] === '\t')) j++
                const exprStart = j
                const { end, hasContent } = scanArrowSource(src, exprStart, (code, message, offset, to, expected) => {
                    let scanLine = startLine
                    let scanCol = startCol
                    for (let k = i; k < offset; k++) {
                        if (src[k] === '\n') { scanLine++; scanCol = 1 }
                        else scanCol++
                    }
                    const suffix = expected ? ` (expected '${expected}')` : ''
                    fail(code, `${message} at line ${scanLine} col ${scanCol}${suffix}`, offset, to)
                })
                j = end
                const expr = src.slice(exprStart, j).trim()
                if (!hasContent || expr.length === 0) {
                    fail('L001', `Empty arrow function body at line ${startLine} col ${startCol}`, i, Math.max(j, i + 2))
                }
                add('FUNC', expr, startLine, startCol, j)
                line = srcLine
                col = srcCol
                i = j
                continue
            }
        }

        if (ch === '.' && isDigit(src[i + 1])) {
            let j = i + 1
            while (j < src.length && isDigit(src[j])) j++
            const lexeme = src.slice(i, j)
            add('NUMBER', lexeme, startLine, startCol, j)
            col += j - i
            i = j
            continue
        }
        if (ch === '.') { add('DOT', '.', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '(') { add('LPAREN', '(', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === ')') { add('RPAREN', ')', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '{') { add('LBRACE', '{', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '}') { add('RBRACE', '}', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '[') { add('LBRACKET', '[', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === ']') { add('RBRACKET', ']', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === ',') { add('COMMA', ',', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === ':') { add('COLON', ':', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '=') { add('EQUAL', '=', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === ';') { add('SEMICOLON', ';', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '+') { add('PLUS', '+', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '-') { add('MINUS', '-', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '*') { add('STAR', '*', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '/') { add('SLASH', '/', startLine, startCol, i + 1); i++; col++; continue }
        if (ch === '%') { add('PERCENT', '%', startLine, startCol, i + 1); i++; col++; continue }

        // Triple-quoted strings (multi-line) - must check before single quotes
        if (ch === '"' && src[i + 1] === '"' && src[i + 2] === '"') {
            let j = i + 3
            // Find closing """
            while (j < src.length - 2) {
                if (src[j] === '"' && src[j + 1] === '"' && src[j + 2] === '"') {
                    break
                }
                if (src[j] === '\n') {
                    line++
                    col = 0 // Will be set correctly after loop
                }
                j++
            }
            if (j >= src.length - 2 || !(src[j] === '"' && src[j + 1] === '"' && src[j + 2] === '"')) {
                fail('L002', `Unterminated triple-quoted string at line ${startLine} col ${startCol}`, i, src.length)
            }
            // Extract string content without the triple quotes
            const content = src.slice(i + 3, j)
            add('STRING', content, startLine, startCol, j + 3)
            // Update position past closing """
            const lines = content.split('\n')
            if (lines.length > 1) {
                col = lines[lines.length - 1].length + 4 // +3 for closing """ +1 for next char
            } else {
                col += j - i + 3
            }
            i = j + 3
            continue
        }

        if (ch === '"' || ch === '\'') {
            const quote = ch
            let j = i + 1
            while (j < src.length && src[j] !== quote && src[j] !== '\n' && src[j] !== '\r') {
                // Handle escape sequences (preserving escaped-LF continuation contract)
                if (src[j] === '\\' && j + 1 < src.length) {
                    j += isCRLF(j + 1) ? 3 : 2
                } else {
                    j++
                }
            }
            if (src[j] !== quote) {
                fail('L002', `Unterminated string literal at line ${line} col ${col}`, i, j)
            }
            // Extract string content without quotes
            const content = src.slice(i + 1, j)
            add('STRING', content, startLine, startCol, j + 1)
            line = srcLine
            col = srcCol
            i = j + 1
            continue
        }

        if (isDigit(ch)) {
            let j = i
            while (j < src.length && isDigit(src[j])) j++
            if (src[j] === '.' && isDigit(src[j + 1])) {
                j++
                while (j < src.length && isDigit(src[j])) j++
            }
            const lexeme = src.slice(i, j)
            add('NUMBER', lexeme, startLine, startCol, j)
            col += j - i
            i = j
            continue
        }

        if (isLetter(ch) || ch === '_') {
            let j = i
            while (isIdentifierPart(src[j])) j++
            const lexeme = src.slice(i, j)
            if (Object.hasOwn(keywords, lexeme)) {
                add(keywords[lexeme], lexeme, startLine, startCol, j)
            } else {
                add('IDENT', lexeme, startLine, startCol, j)
            }
            col += j - i
            i = j
            continue
        }

        const character = String.fromCodePoint(src.codePointAt(i))
        fail('L001', `Unexpected character '${character}' at line ${line} col ${col}`, i, i + character.length)
    }

    add('EOF', '', line, col, src.length)
    return tokens
}
