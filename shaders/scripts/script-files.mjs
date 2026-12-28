import fs from 'node:fs'
import path from 'node:path'

// File names in the catalogs, case files and pin lists use forward slashes.
// Check each existing component, including the root, before reading or writing.
export function isRelativeName(name) {
    return typeof name === 'string' && Boolean(name.trim()) && !/[\\:\0]/.test(name) &&
        name.split('/').every(part => part && part !== '.' && part !== '..')
}

export function childPath(root, name) {
    if (!isRelativeName(name)) {
        throw new Error('Expected a relative path within the selected directory')
    }
    let current = path.resolve(root)
    for (const part of ['', ...name.split('/')]) {
        if (part) current = path.join(current, part)
        if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
            throw new Error('Expected a path without symbolic links')
        }
    }
    return current
}

export function generatedText(file) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return null
    if (!stat.isFile()) throw new Error('Generated target must be a regular file')
    return fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
}
