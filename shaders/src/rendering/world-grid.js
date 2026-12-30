// shaders/src/rendering/world-grid.js
/**
 * Where the probes of gi() stand. The grid fits itself to the bodies of the scene.
 *
 * It takes the box that they fill during the whole loop, so it stands still while a scene
 * plays, and a seek finds the same one. A body leaves that box only by a live value, by a host
 * that writes to the tree, or by a motion that the looks at the loop miss. See measureLoop().
 */

import { numericViewLength } from '../scene/linalg.js'
import { MAX_WORLD_BODIES } from './world-bodies.js'

/** Most probes of a grid. */
export const MAX_PROBES = 512
/** The side of a cell is a power of 2 to this part. */
const SIZES = 8
/**
 * A flat body does not count when it is so many times as long as the box around all others,
 * like a floor without end. The grid then takes the others and what lies around them, as far
 * as their box is long: a probe has to stand off from a thing to see the side that it lights.
 */
const ENDLESS = 4
/** So many flat bodies can be set aside together. Any three walls of a closed room leave three that span it. */
const MOST_ASIDE = 3

/**
 * Between two of the times that were looked at a body leaves their box a little. Most of all one
 * that goes at a steady pace and then starts again: up to a thirtieth of its way, when the loop is
 * looked at 31 times. That does not count.
 */
const ROOM = 0.034

const MAX_ARRAY_LENGTH = 0xffffffff

function safeArrayLength(value) {
  if (!Array.isArray(value)) return 0
  const length = value.length
  return Number.isSafeInteger(length) && length >= 0 && length <= MAX_ARRAY_LENGTH ? length : 0
}

function defineOwnArrayItem(list, index, value) {
  Object.defineProperty(list, index, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true
  })
}

function bodyCount(bodies) {
  const count = Object.hasOwn(bodies, 'count') ? bodies.count : undefined
  if (!Number.isInteger(count) || count < 0 || count > MAX_WORLD_BODIES) {
    throw new RangeError('Invalid world grid body count')
  }
  return count
}

// The renderer supplies typed buffers. For ordinary arrays, read each
// coordinate once before any repeated passes or changes to the loop.
function gridSlots(values, length) {
  if (!Array.isArray(values)) {
    if (numericViewLength(values) < length) throw new RangeError('Missing world grid values')
    return values
  }
  if (safeArrayLength(values) < length) throw new RangeError('Missing world grid values')
  const snapshot = new Float64Array(length)
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(values, i)) throw new RangeError('Missing world grid values')
    snapshot[i] = values[i]
  }
  return snapshot
}

function gridInputs(bodies) {
  const count = bodyCount(bodies)
  const boxes = Object.hasOwn(bodies, 'boxes') ? bodies.boxes : undefined
  const flats = Object.hasOwn(bodies, 'flats') ? bodies.flats : undefined
  // Finish all array getters before validating views that they could detach.
  const flatValues = Array.isArray(flats) ? gridSlots(flats, count) : null
  return {
    count,
    boxes: gridSlots(boxes, count * 6),
    flats: flatValues ?? gridSlots(flats, count)
  }
}

/** The box of each body of a scene, over several times. */
export class LoopBoxes {
  constructor() {
    this.count = 0
    this.boxes = new Float64Array(0)
    this.flats = new Float64Array(0)
  }

  /**
   * Widen each box by that of the same body at another time.
   * @param {{count: number, boxes: Float64Array, flats: Float64Array}} bodies
   */
  widen(bodies) {
    this._widen(bodies, false)
  }

  _widen(bodies, replace) {
    const { count, boxes, flats } = gridInputs(bodies)
    if (replace) {
      this.count = 0
      this.boxes = new Float64Array(0)
      this.flats = new Float64Array(0)
    }
    if (count > this.count) {
      const oldBoxes = this.boxes
      const oldFlats = this.flats
      this.boxes = new Float64Array(count * 6)
      this.flats = new Float64Array(count)
      this.boxes.set(oldBoxes)
      this.flats.set(oldFlats)
      for (let i = this.count; i < count; i++) {
        this.boxes.fill(Infinity, i * 6, i * 6 + 3)
        this.boxes.fill(-Infinity, i * 6 + 3, i * 6 + 6)
      }
      this.count = count
    }
    for (let i = 0; i < count; i++) {
      this.flats[i] = Math.max(this.flats[i], flats[i])
      for (let k = 0; k < 3; k++) {
        this.boxes[i * 6 + k] = Math.min(this.boxes[i * 6 + k], boxes[i * 6 + k])
        this.boxes[i * 6 + 3 + k] = Math.max(this.boxes[i * 6 + 3 + k], boxes[i * 6 + 3 + k])
      }
    }
  }

  /** Whether every body lies in its box, but for rounding. */
  holds(bodies) {
    const count = bodyCount(bodies)
    if (count > this.count) return false
    const boxes = gridSlots(Object.hasOwn(bodies, 'boxes') ? bodies.boxes : undefined, count * 6)
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) {
        const room = (this.boxes[i * 6 + 3 + k] - this.boxes[i * 6 + k]) * ROOM
        if (boxes[i * 6 + k] < this.boxes[i * 6 + k] - room || boxes[i * 6 + 3 + k] > this.boxes[i * 6 + 3 + k] + room) return false
      }
    }
    return true
  }

  copy(bodies) {
    this._widen(bodies, true)
    return this
  }
}

export class WorldGrid {
  constructor() {
    /** The place of the first probe. */
    this.first = [0.5, 0.5, 0.5]
    /** From one probe to the next, along each axis. */
    this.step = 1
    /** Probes along each axis. */
    this.many = [2, 2, 2]
    /** Tiles in a row of the texture that holds one tile for each probe. */
    this.tilesAcross = 3
    this._aside = []
    this._low = [0, 0, 0]
    this._high = [0, 0, 0]
  }

  get count() {
    return this.many[0] * this.many[1] * this.many[2]
  }

  get tilesDown() {
    return Math.ceil(this.count / this.tilesAcross)
  }

  /**
   * @param {{count: number, boxes: Float64Array, flats: Float64Array}} bodies
   * @returns {boolean} Whether the grid has changed
   */
  fit(bodies) {
    const first = [0, 0, 0]
    const many = [0, 0, 0]
    this._setAside(bodies)
    const low = this._low
    const high = this._high
    if (!(low[0] <= high[0])) {
      low[0] = 0
      low[1] = 0
      low[2] = 0
      high[0] = 1
      high[1] = 1
      high[2] = 1
    }
    let largest = 0
    let farthest = 0
    for (let k = 0; k < 3; k++) {
      largest = Math.max(largest, high[k] - low[k])
      farthest = Math.max(farthest, Math.abs(low[k]), Math.abs(high[k]))
    }
    // Check the bounds before computing the cell size or changing the probe counts.
    if (!Number.isFinite(Math.fround(farthest))) {
      throw new RangeError('World grid bounds must fit finite 32-bit coordinates')
    }
    // A cell stays large enough for 32-bit places.
    let size = Math.ceil(Math.log2(Math.max(largest / MAX_PROBES, farthest * 2 ** -16, 1e-6)) * SIZES)
    while (this._cells(2 ** (size / SIZES), many) > MAX_PROBES) size++
    const step = 2 ** (size / SIZES)
    for (let k = 0; k < 3; k++) {
      first[k] = (Math.floor(low[k] / step) + 0.5) * step
      // worldPlace adds a float32 offset to the first probe. Even a point
      // scene needs room for the next probe along each axis.
      const offset = Math.fround((many[k] - 1) * Math.fround(step))
      if (!Number.isFinite(Math.fround(Math.fround(first[k]) + offset))) {
        throw new RangeError('World grid probes must fit finite 32-bit coordinates')
      }
    }
    let changed = step !== this.step
    if (!changed) {
      for (let k = 0; k < 3; k++) {
        if (first[k] !== this.first[k] || many[k] !== this.many[k]) {
          changed = true
          break
        }
      }
    }
    this.step = step
    for (let k = 0; k < 3; k++) {
      this.first[k] = first[k]
      this.many[k] = many[k]
    }
    this.tilesAcross = Math.ceil(Math.sqrt(this.count))
    return changed
  }

  /** Cells with this side over the box, at least two along each axis. */
  _cells(step, many) {
    let product = 1
    for (let k = 0; k < 3; k++) {
      many[k] = Math.max(2, Math.floor(this._high[k] / step) - Math.floor(this._low[k] / step) + 1)
      product *= many[k]
    }
    return product
  }

  /** Take the box of the bodies, without floors that have no end. */
  _setAside(bodies) {
    const { count, boxes, flats } = gridInputs(bodies)
    const longest = []
    for (let i = 0; i < count; i++) {
      if (!(flats[i] > 0)) continue
      let at = longest.length
      while (at > 0 && flats[longest[at - 1]] < flats[i]) at--
      if (at < MOST_ASIDE) {
        const nextLen = Math.min(longest.length + 1, MOST_ASIDE)
        for (let j = nextLen - 1; j > at; j--) defineOwnArrayItem(longest, j, longest[j - 1])
        defineOwnArrayItem(longest, at, i)
      }
    }
    const low = this._low
    const high = this._high
    for (let aside = longest.length; aside >= 0; aside--) {
      low[0] = Infinity
      low[1] = Infinity
      low[2] = Infinity
      high[0] = -Infinity
      high[1] = -Infinity
      high[2] = -Infinity
      for (let i = 0; i < count; i++) {
        let isAside = false
        for (let j = 0; j < aside; j++) {
          if (longest[j] === i) {
            isAside = true
            break
          }
        }
        if (isAside) continue
        for (let k = 0; k < 3; k++) {
          low[k] = Math.min(low[k], boxes[i * 6 + k])
          high[k] = Math.max(high[k], boxes[i * 6 + 3 + k])
        }
      }
      if (aside === 0) return
      const rest = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2])
      if (!(rest >= 0 && flats[longest[aside - 1]] > ENDLESS * rest)) continue
      // Not below the floor, where no light is wanted.
      for (let k = 0; k < 3; k++) {
        let least = Infinity
        let most = -Infinity
        for (let i = 0; i < count; i++) {
          least = Math.min(least, boxes[i * 6 + k])
          most = Math.max(most, boxes[i * 6 + 3 + k])
        }
        low[k] = Math.max(low[k] - rest, least)
        high[k] = Math.min(high[k] + rest, most)
      }
      return
    }
  }
}
