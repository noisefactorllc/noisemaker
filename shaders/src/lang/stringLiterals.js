/**
 * Decode the raw content of a JSON-escaped DSL string.
 *
 * The lexer deliberately retains escapes for legacy string consumers. Hosts
 * emit device identity with JSON.stringify(), so explicitly allowlisted input
 * identity fields opt into decoding through this helper while invalid legacy
 * escapes remain byte-for-byte compatible.
 */
export function decodeJsonStringLiteralContent(raw) {
    if (typeof raw !== 'string') {
        throw new TypeError('decodeJsonStringLiteralContent requires a string')
    }
    try {
        return JSON.parse(`"${raw}"`)
    } catch {
        // A raw double quote means the source used single quotes. Decode the
        // small escape set the lexer accepts there, preserving unknown escapes
        // so legacy hand-authored identifiers do not silently change.
        let decoded = ''
        for (let i = 0; i < raw.length; i++) {
            if (raw[i] !== '\\' || i + 1 >= raw.length) {
                decoded += raw[i]
                continue
            }
            const next = raw[++i]
            if (next === 'u') {
                const hex = raw.slice(i + 1, i + 5)
                if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                    decoded += String.fromCharCode(parseInt(hex, 16))
                    i += 4
                } else {
                    decoded += '\\u'
                }
                continue
            }
            const escapes = {
                "'": "'",
                '"': '"',
                '/': '/',
                '\\': '\\',
                n: '\n',
                r: '\r',
                t: '\t',
                b: '\b',
                f: '\f',
                v: '\v',
                0: '\0'
            }
            if (Object.prototype.hasOwnProperty.call(escapes, next)) {
                decoded += escapes[next]
            } else {
                decoded += `\\${next}`
            }
        }
        return decoded
    }
}
