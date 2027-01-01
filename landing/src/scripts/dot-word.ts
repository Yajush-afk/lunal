/*
 * A word as a flip-dot board (DotWord.astro): the dots the cursor passes
 * over turn to their other side and, a moment later, back. A click or tap turns
 * the whole word over, outwards from where it lands. Left alone, the dots only
 * swell and shrink slowly. With reduced motion the still SVG letters stay.
 */
const MARGIN = 8 // Room around the letters for the biggest dots (also in the CSS).
const TURN = 340 // Milliseconds for a dot to turn over.
const SPREAD = 1.1 // How fast a click travels, in pixels a millisecond.
const NEVER = Infinity

function start(art: HTMLElement) {
  const canvas = art.querySelector<HTMLCanvasElement>('[data-dots-canvas]')
  const letters = art.querySelector<SVGSVGElement>('[data-dots-letters]')
  const shape = letters?.querySelector('path')?.getAttribute('d')
  const ctx = canvas?.getContext('2d')
  if (!canvas || !letters || !shape || !ctx) return

  const path = new Path2D(shape)
  const box = letters.viewBox.baseVal
  const none = new Float32Array(0)
  let count = 0
  let pitch = 6
  let reach = 60
  let x = none
  let y = none
  let share = none // How much of a dot's place is inside the letter.
  let luck = none // 0 to 1, so neighbours don't turn in step.
  let turn = none // 0 shows the front, 1 the back.
  let over = new Float64Array(0) // When a dot is due to turn over, and back.
  let back = over
  let front = ''
  let rear = ''
  let width = 0
  let height = 0
  let pointer: { x: number; y: number } | null = null
  let frame = 0
  let last = 0
  let clock = 0
  let onScreen = false
  let arrived = false
  let turning = true

  const paint = () => {
    const style = getComputedStyle(canvas)
    front = style.color
    rear = style.outlineColor
  }

  // One dot for each step of the grid inside a letter. On a letter's edge it's
  // smaller and set inwards, which keeps the slanted strokes smooth.
  const lay = () => {
    const size = letters.getBoundingClientRect()
    if (!size.width || (size.width === width && size.height === height)) return
    width = size.width
    height = size.height
    const scale = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round((width + MARGIN * 2) * scale)
    canvas.height = Math.round((height + MARGIN * 2) * scale)
    const unit = box.width / width
    pitch = Math.max(3.4, 7.2 / unit)
    reach = Math.min(76, Math.max(30, 70 / unit))
    const xs: number[] = []
    const ys: number[] = []
    const shares: number[] = []
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    for (let py = pitch / 2; py < height + pitch / 2; py += pitch)
      for (let px = pitch / 2; px < width + pitch / 2; px += pitch) {
        let inside = 0
        let sumX = 0
        let sumY = 0
        for (let sy = -1.5; sy <= 1.5; sy++)
          for (let sx = -1.5; sx <= 1.5; sx++)
            if (ctx.isPointInPath(path, box.x + (px + (sx * pitch) / 4) * unit, box.y + (py + (sy * pitch) / 4) * unit)) {
              inside++
              sumX += (sx * pitch) / 4
              sumY += (sy * pitch) / 4
            }
        if (inside < 3) continue
        xs.push(px + sumX / inside + MARGIN)
        ys.push(py + sumY / inside + MARGIN)
        shares.push(Math.sqrt(inside / 16))
      }
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    count = xs.length
    x = Float32Array.from(xs)
    y = Float32Array.from(ys)
    share = Float32Array.from(shares)
    luck = Float32Array.from(xs, () => Math.random())
    turn = new Float32Array(count)
    over = new Float64Array(count).fill(NEVER)
    back = new Float64Array(count).fill(NEVER)
    // Until it's first seen, the word shows its back, ready to turn over.
    if (!arrived) turn.fill(1)
    draw()
  }

  const greet = () => {
    arrived = true
    for (let i = 0; i < count; i++) back[i] = clock + 150 + x[i]! * 0.9 + luck[i]! * 220
  }

  // The dots along the cursor's way since it was last heard from, so a quick
  // move leaves no gaps. Uneven at the edges.
  const brush = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const dx = to.x - from.x
    const dy = to.y - from.y
    const length = dx * dx + dy * dy
    for (let i = 0; i < count; i++) {
      const along = length ? Math.min(1, Math.max(0, ((x[i]! - from.x) * dx + (y[i]! - from.y) * dy) / length)) : 0
      const away = Math.hypot(x[i]! - from.x - dx * along, y[i]! - from.y - dy * along)
      if (away > reach * (0.62 + luck[i]! * 0.38)) continue
      over[i] = Math.min(over[i]!, clock)
      back[i] = clock + 650 + luck[i]! * 700
    }
    turning = true
  }

  const flood = (from: { x: number; y: number }) => {
    for (let i = 0; i < count; i++) {
      over[i] = clock + Math.hypot(x[i]! - from.x, y[i]! - from.y) / SPREAD + luck[i]! * 90
      back[i] = over[i]! + 900 + luck[i]! * 120
    }
    turning = true
  }

  const step = (spent: number) => {
    let busy = false
    for (let i = 0; i < count; i++) {
      if (clock >= back[i]!) {
        turn[i] = Math.max(0, turn[i]! - spent / TURN)
        if (!turn[i]) over[i] = back[i] = NEVER
      } else if (clock >= over[i]!) turn[i] = Math.min(1, turn[i]! + spent / TURN)
      if (back[i] !== NEVER) busy = true
    }
    return busy
  }

  const draw = () => {
    ctx.clearRect(0, 0, width + MARGIN * 2, height + MARGIN * 2)
    for (const rearSide of [false, true]) {
      ctx.fillStyle = rearSide ? rear : front
      for (let i = 0; i < count; i++) {
        const t = turn[i]!
        if (t > 0.5 !== rearSide) continue
        // Two slow swells crossing the word.
        const swell = Math.sin(x[i]! * 0.011 + y[i]! * 0.018 - clock * 0.0011) + Math.sin(x[i]! * -0.017 + y[i]! * 0.009 + clock * 0.0008)
        const side = pitch * share[i]! * (0.7 + swell * 0.085)
        // Edge on halfway through, and a little nearer the eye.
        const tall = side * (1 + Math.sin(Math.PI * t) * 0.35)
        const wide = Math.max(0.5, side * Math.abs(Math.cos(Math.PI * t)))
        ctx.fillRect(x[i]! - wide / 2, y[i]! - tall / 2, wide, tall)
      }
    }
  }

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick)
    const gap = now - last
    // At rest only the swell is left, and that needs few frames.
    if (!turning && gap < 40) return
    last = now
    const spent = Math.min(gap, 50)
    clock += spent
    turning = step(spent)
    draw()
  }
  const run = () => {
    const wanted = onScreen && !document.hidden
    if (wanted && !frame) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    } else if (!wanted && frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
  }

  const at = (event: PointerEvent) => {
    const from = canvas.getBoundingClientRect()
    return { x: event.clientX - from.left, y: event.clientY - from.top }
  }
  art.addEventListener('pointermove', (event) => {
    const to = at(event)
    brush(pointer ?? to, to)
    pointer = to
  })
  const leave = () => {
    pointer = null
  }
  art.addEventListener('pointerleave', leave)
  art.addEventListener('pointercancel', leave)
  art.addEventListener('click', (event) => flood(at(event as PointerEvent)))
  window.addEventListener('themechange', () => {
    paint()
    draw()
  })

  paint()
  lay()
  art.dataset.live = ''
  new ResizeObserver(lay).observe(letters)
  new IntersectionObserver(
    ([entry]) => {
      onScreen = !!entry?.isIntersecting
      if (onScreen && !arrived) greet()
      if (onScreen) turning = true
      run()
    },
    { threshold: 0.35 },
  ).observe(canvas)
  document.addEventListener('visibilitychange', run)
}

if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) document.querySelectorAll<HTMLElement>('[data-dots]').forEach(start)
