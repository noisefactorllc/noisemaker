// The HTML parser recognizes closing tags even inside a JavaScript string.
export function jsonForScript(value) {
    const json = JSON.stringify(value)
    if (json === undefined) throw new TypeError('Expected a JSON value')
    return json.replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
        .replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
}
