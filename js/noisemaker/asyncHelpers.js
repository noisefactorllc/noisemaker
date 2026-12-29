/**
 * Async utilities to make expensive CPU operations browser-friendly
 * by yielding control back to the main thread periodically.
 */

/**
 * Yields control back to the browser's main thread.
 * Uses scheduler.yield() if available (Chrome 115+), falls back to
 * requestIdleCallback, or setTimeout.
 *
 * @returns {Promise<void>}
 */
export async function yieldToMain() {
  return new Promise(resolve => {
    try {
      const host = globalThis.scheduler
      const yieldTask = host?.yield
      if (typeof yieldTask === 'function') {
        Promise.resolve(yieldTask.call(host)).then(resolve, () => setTimeout(resolve, 0))
        return
      }
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => resolve(), { timeout: 16 })
        return
      }
    } catch {
      // Host scheduling APIs may be present but unavailable.
    }
    setTimeout(resolve, 0)
  })
}

/**
 * Tracks when to yield based on elapsed time or iteration count.
 */
export class YieldController {
  constructor(options = {}) {
    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
    const yieldIntervalMs = Object.hasOwn(opts, 'yieldIntervalMs') ? opts.yieldIntervalMs : undefined
    const yieldEveryNOps = Object.hasOwn(opts, 'yieldEveryNOps') ? opts.yieldEveryNOps : undefined
    const enabled = Object.hasOwn(opts, 'enabled') ? opts.enabled : undefined
    const progressCallback = Object.hasOwn(opts, 'progressCallback') ? opts.progressCallback : undefined
    const totalSteps = Object.hasOwn(opts, 'totalSteps') ? opts.totalSteps : undefined
    this.yieldIntervalMs = Number.isFinite(yieldIntervalMs) && yieldIntervalMs > 0 ? yieldIntervalMs : 16 // ~60fps
    this.yieldEveryNOps = Number.isFinite(yieldEveryNOps) && yieldEveryNOps > 0 ? yieldEveryNOps : 100
    this.lastYieldTime = performance.now()
    this.opCount = 0
    this.enabled = enabled ?? true
    this.progressCallback = typeof progressCallback === 'function' ? progressCallback : null
    this.totalSteps = Number.isFinite(totalSteps) && totalSteps > 0 ? totalSteps : 100
    this.currentStep = 0
  }

  /**
   * Check if we should yield, and yield if necessary.
   * @returns {Promise<void>}
   */
  async checkYield() {
    if (!this.enabled) {
      return
    }

    this.opCount++
    this.currentStep++
    const now = performance.now()
    const timeElapsed = now - this.lastYieldTime

    if (this.opCount >= this.yieldEveryNOps || timeElapsed >= this.yieldIntervalMs) {
      // Call progress callback if available
      if (typeof this.progressCallback === 'function' && Number.isFinite(this.totalSteps) && this.totalSteps > 0) {
        const progress = Math.min(100, (this.currentStep / this.totalSteps) * 100)
        this.progressCallback(progress)
      }

      await yieldToMain()
      this.lastYieldTime = performance.now()
      this.opCount = 0
    }
  }

  /**
   * Reset the yield controller state
   */
  reset() {
    this.lastYieldTime = performance.now()
    this.opCount = 0
    this.currentStep = 0
  }

  /**
   * Set total steps for progress calculation
   */
  setTotalSteps(steps) {
    this.totalSteps = Number.isFinite(steps) && steps > 0 ? steps : 0
    this.currentStep = 0
  }
}

/**
 * Wraps an async loop to yield periodically.
 *
 * @param {number} count - Number of iterations
 * @param {Function} callback - Async callback to run each iteration: (index) => Promise<void>
 * @param {YieldController} [controller] - Optional yield controller
 * @returns {Promise<void>}
 */
export async function asyncLoop(count, callback, controller = null) {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError('asyncLoop count must be a non-negative safe integer')
  }
  if (typeof callback !== 'function') {
    throw new TypeError('asyncLoop callback must be a function')
  }
  if (controller != null && (typeof controller !== 'object' || typeof controller.checkYield !== 'function')) {
    throw new TypeError('asyncLoop controller must provide a checkYield() method')
  }
  const yieldCtrl = controller ?? new YieldController()
  for (let i = 0; i < count; i++) {
    await callback(i)
    await yieldCtrl.checkYield()
  }
}
