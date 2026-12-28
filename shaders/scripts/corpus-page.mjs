// The HTML parser recognizes closing tags even inside a JavaScript string.
export function jsonForScript(value) {
    return JSON.stringify(value)?.replaceAll('<', '\\u003c')
}
