/** Capture the canvas that the renderer presents to the user. */
export function readPresentedCanvas(canvas) {
    if (!(canvas instanceof HTMLCanvasElement) || canvas.width < 1 || canvas.height < 1) {
        throw new Error('A non-empty presented canvas is required')
    }
    const copy = document.createElement('canvas')
    copy.width = canvas.width
    copy.height = canvas.height
    const context = copy.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Presented canvas readback is unavailable')
    context.drawImage(canvas, 0, 0)
    const { data, width, height } = context.getImageData(0, 0, copy.width, copy.height)
    return { width, height, data: Array.from(data), presented: true }
}
