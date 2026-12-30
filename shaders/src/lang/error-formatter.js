/**
 * Error formatter for DSL syntax errors.
 * Provides nicely formatted error messages with source context.
 */

/**
 * Parse line and column from a SyntaxError message.
 * Matches patterns like "at line 8 col 28" or "at line 8 column 28"
 * @param {string} message - Error message
 * @returns {{line: number, col: number}|null}
 */
function messageCoordinates(message) {
    const match = message.match(/at line (\d+) col(?:umn)? (\d+)/)
    if (match) {
        const line = Number(match[1])
        const col = Number(match[2])
        if (Number.isSafeInteger(line) && Number.isSafeInteger(col) && col > 0) {
            return { line, col }
        }
    }
    return null
}

function parseLocation(message) {
    const loc = messageCoordinates(message)
    return loc?.line > 0 ? loc : null
}

function readErrorMessage(error) {
    if (!error || (typeof error !== 'object' && typeof error !== 'function')) return null
    try {
        if (!Object.hasOwn(error, 'message') && !(error instanceof Error)) return null
        const message = error.message
        return typeof message === 'string' ? message : undefined
    } catch {
        return undefined
    }
}

function readContextLines(options) {
    try {
        if (!options || typeof options !== 'object' || Array.isArray(options) || ArrayBuffer.isView(options)) return undefined
        return Object.hasOwn(options, 'contextLines') ? options.contextLines : undefined
    } catch {
        return undefined
    }
}

// Multiline tokens can put legacy message coordinates behind the source.
// Some parser errors carry a location only on the structured diagnostic.
function errorLocation(error, source, message, parseMessage = parseLocation) {
    const maxColumn = typeof source === 'string' ? source.length + 1 : Number.MAX_SAFE_INTEGER
    try {
        const diag = Object.hasOwn(error, 'diagnostic') ? error.diagnostic : undefined
        const loc = diag && typeof diag === 'object' && !Array.isArray(diag) && !ArrayBuffer.isView(diag) && Object.hasOwn(diag, 'location')
            ? diag.location
            : undefined
        if (loc && typeof loc === 'object' && !Array.isArray(loc) && !ArrayBuffer.isView(loc)) {
            const line = Object.hasOwn(loc, 'line') ? loc.line : undefined
            if (Number.isSafeInteger(line) && line > 0) {
                const ownColumn = Object.hasOwn(loc, 'column') ? loc.column : undefined
                const col = ownColumn ?? (Object.hasOwn(loc, 'col') ? loc.col : undefined)
                if (Number.isSafeInteger(col) && col > 0 && col <= maxColumn) return { line, col }
            }
        }
    } catch {
        // A caller-supplied error can have an unreadable diagnostic.
    }
    return typeof message === 'string' ? parseMessage(message) : null
}

/**
 * Extract the core error message (without location suffix).
 * @param {string} message - Full error message
 * @returns {string}
 */
function extractMessage(message) {
    return message.replace(/\s+at line \d+ col(?:umn)? \d+(?=$|\. Valid:)/, '').trim()
}

function safeErrorString(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable error]'
        }
    }
}

/**
 * Format a DSL syntax error with source context.
 * @param {string} source - The DSL source code
 * @param {Error} error - The SyntaxError
 * @param {object} [options] - Formatting options
 * @param {number} [options.contextLines=2] - Number of context lines before/after error
 * @returns {string} Formatted error string
 */
export function formatDslError(source, error, options = {}) {
    const rawContextLines = readContextLines(options)
    const contextLines = typeof rawContextLines === 'number' && Number.isFinite(rawContextLines)
        ? Math.max(0, Math.floor(rawContextLines))
        : 2

    const message = readErrorMessage(error)
    // String(error) can call the same unavailable getter through toString.
    if (message === undefined) return '[unformattable error]'
    if (message === null) {
        return error ? safeErrorString(error) : 'Unknown error'
    }

    // A line-zero header can be printed but never identifies a source location.
    const loc = errorLocation(error, source, message, messageCoordinates)
    const coreMessage = extractMessage(message)

    if (!loc || typeof source !== 'string' || !source) {
        // No location info, just return the message without stack
        return `SyntaxError: ${coreMessage}`
    }

    // A bare CR occupies one column but would move a terminal cursor back to the gutter.
    const lines = source.replace(/\r(?!\n)/g, ' ').split(/\r?\n/)
    const errorLine = loc.line
    const errorCol = loc.col

    // Build the formatted output
    const parts = []
    const appendLine = value => {
        Object.defineProperty(parts, parts.length, {
            value, writable: true, enumerable: true, configurable: true
        })
    }

    // Header
    appendLine(`SyntaxError: ${coreMessage}`)
    appendLine(`  --> line ${errorLine}, column ${errorCol}`)

    // A line before the program has no source to show.
    if (errorLine < 1) {
        return parts.join('\n')
    }

    // Preserve tab stops under the source without changing the reported column.
    const marker = (lineNumWidth, text) => {
        const width = Math.min(source.length, Math.max(0, errorCol - 1))
        const line = lines[Math.min(errorLine, lines.length) - 1]
        const padding = line.slice(0, width).replace(/[^\t]/g, ' ').padEnd(width)
        return `${' '.repeat(lineNumWidth + 5)}${padding}^-- ${text}`
    }

    // A line past the end shows the program's last lines (at least the final
    // one) and marks the end of the program after the final line.
    if (errorLine > lines.length) {
        const firstLine = Math.max(1, lines.length - Math.max(1, contextLines) + 1)
        const lineNumWidth = String(lines.length).length
        appendLine('')
        for (let i = firstLine; i <= lines.length; i++) {
            const lineNum = String(i).padStart(lineNumWidth, ' ')
            appendLine(`  ${lineNum} | ${lines[i - 1]}`)
        }
        appendLine(marker(lineNumWidth, 'end of program'))
        return parts.join('\n')
    }

    // Calculate line number width for padding
    const startLine = Math.max(1, errorLine - contextLines)
    const endLine = Math.min(lines.length, errorLine + contextLines)
    const lineNumWidth = String(endLine).length

    appendLine('')

    // Context lines before
    for (let i = startLine; i < errorLine; i++) {
        const lineNum = String(i).padStart(lineNumWidth, ' ')
        appendLine(`  ${lineNum} | ${lines[i - 1]}`)
    }

    // Error line
    const errorLineNum = String(errorLine).padStart(lineNumWidth, ' ')
    appendLine(`  ${errorLineNum} | ${lines[errorLine - 1]}`)

    // Pointer line
    appendLine(marker(lineNumWidth, 'error here'))

    // Context lines after
    for (let i = errorLine + 1; i <= endLine; i++) {
        const lineNum = String(i).padStart(lineNumWidth, ' ')
        appendLine(`  ${lineNum} | ${lines[i - 1]}`)
    }

    return parts.join('\n')
}

/**
 * Check if an error is a DSL syntax error with location information.
 * @param {Error} error
 * @returns {boolean}
 */
export function isDslSyntaxError(error) {
    try {
        if (!(error instanceof SyntaxError)) return false
    } catch {
        return false
    }
    const message = readErrorMessage(error)
    return typeof message === 'string' && errorLocation(error, undefined, message) !== null
}
