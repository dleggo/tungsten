// A segmented control in the manner of macOS 26/27. The selected segment sits under a
// solid pill. Click another segment and the pill slides over to it. Press the pill and
// it lifts into a clear glass lens, a little bigger than the track, that magnifies the
// labels beneath it; drag it along the track and let go, and it springs onto the
// nearest segment and settles back into a pill.
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'

export type SegmentOption<T extends string> = {
  value: T
  /** Text, or an icon (give it a title then). */
  label: ComponentChildren
  /** A tooltip, which also names the segment when its label is an icon. */
  title?: string
}

type Props<T extends string> = {
  options: SegmentOption<T>[]
  value: T
  onChange: (value: T) => void
  /** Pressing the segment that's already selected, without dragging it. */
  onReselect?: () => void
  /** Names the group for screen readers. */
  label: string
  class?: string
}

/** A damped spring easing `x` toward `to`. */
class Spring {
  v = 0
  to: number
  constructor(public x: number) {
    this.to = x
  }
  step(dt: number, stiffness: number, damping: number) {
    const a = -stiffness * (this.x - this.to) - 2 * Math.sqrt(stiffness) * damping * this.v
    this.v += a * dt
    this.x += this.v * dt
  }
  rest(eps: number) {
    return Math.abs(this.x - this.to) < eps && Math.abs(this.v) < eps * 10
  }
  jump(x: number) {
    this.x = this.to = x
    this.v = 0
  }
}

type Mode = 'drag' | 'release' | 'slide'
type Drag = { id: number; grab: number; startX: number; moved: boolean; trail: { t: number; x: number }[] }
type State = {
  segs: { x: number; w: number }[]
  top: number
  h: number
  x: Spring
  w: Spring
  lift: Spring
  stretch: Spring
  mode: Mode
  drag: Drag | null
  frame: number
  last: number
  /** Swallows a click that follows a drag (reset at each press). */
  dragged: boolean
}

// Stiffness and damping ratio for each kind of motion. Below 1 the spring overshoots.
const MOTION: Record<Mode, [number, number]> = {
  drag: [1100, 0.8], // keeps up with the pointer, with a little liquid lag
  release: [420, 0.58], // lands with a bounce
  slide: [380, 0.68],
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function Segmented<T extends string>({ options, value, onChange, onReselect, label, class: cls }: Props<T>) {
  const root = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const lens = useRef<HTMLSpanElement>(null)
  const mag = useRef<HTMLSpanElement>(null)
  const magRow = useRef<HTMLSpanElement>(null)
  const st = useRef<State | null>(null)
  const selected = Math.max(0, options.findIndex((o) => o.value === value))
  // Handlers see the latest props through these.
  const props = useRef({ options, value, onChange, onReselect })
  props.current = { options, value, onChange, onReselect }

  const measure = () => {
    const el = root.current!
    // The buttons only, not their copies in the magnifier.
    const items = [...el.querySelectorAll<HTMLElement>(':scope > .seg-item')]
    const s = st.current!
    s.segs = items.map((b) => ({ x: b.offsetLeft, w: b.offsetWidth }))
    s.top = items[0]?.offsetTop ?? 0
    s.h = items[0]?.offsetHeight ?? 0
  }

  const paint = () => {
    const s = st.current!
    const el = root.current!
    const lift = clamp(s.lift.x, 0, 1.15)
    const stretch = Math.abs(s.stretch.x)
    // Lifted, the lens grows past the track; moving, it stretches along the motion.
    const W = s.w.x * (1 + 0.12 * lift) * (1 + stretch)
    const H = s.h * (1 + 0.36 * lift) * (1 - stretch * 0.45)
    const cx = s.x.x + s.w.x / 2
    const cy = s.top + s.h / 2
    const box = `translate3d(${cx - W / 2}px, ${cy - H / 2}px, 0)`
    for (const e of [thumb.current!, lens.current!]) {
      e.style.width = W + 'px'
      e.style.height = H + 'px'
      e.style.transform = box
    }
    el.style.setProperty('--lift', String(clamp(lift, 0, 1)))
    mag.current!.style.visibility = lift > 0.004 ? 'visible' : 'hidden'
    // The magnifier shows a scaled copy of the labels, clipped to the lens.
    const r = H / 2
    mag.current!.style.clipPath = `inset(${cy - H / 2}px ${el.clientWidth - cx - W / 2}px ${el.clientHeight - cy - H / 2}px ${cx - W / 2}px round ${r}px)`
    magRow.current!.style.transformOrigin = `${cx}px ${cy}px`
    magRow.current!.style.transform = `scale(${1 + 0.18 * lift})`
  }

  const tick = (t: number) => {
    const s = st.current!
    const dt = Math.min(0.032, (t - s.last) / 1000 || 0.016)
    s.last = t
    const [k, d] = reducedMotion() ? [1400, 1] : MOTION[s.mode]
    s.x.step(dt, k, d)
    s.w.step(dt, k, d)
    s.lift.step(dt, 520, 0.72)
    s.stretch.to = reducedMotion() ? 0 : clamp(s.x.v / 4200, -0.2, 0.2)
    s.stretch.step(dt, 700, 0.85)
    paint()
    const resting = !s.drag && s.x.rest(0.05) && s.w.rest(0.05) && s.lift.rest(0.002) && s.stretch.rest(0.002)
    if (resting) {
      s.x.jump(s.x.to)
      s.w.jump(s.w.to)
      s.lift.jump(s.lift.to)
      s.stretch.jump(0)
      paint()
      s.frame = 0
    } else s.frame = requestAnimationFrame(tick)
  }

  const run = () => {
    const s = st.current!
    if (s.frame) return
    s.last = performance.now()
    s.frame = requestAnimationFrame(tick)
  }

  const aim = (i: number, mode: Mode) => {
    const s = st.current!
    const seg = s.segs[i]
    if (!seg) return
    s.mode = mode
    s.x.to = seg.x
    s.w.to = seg.w
    run()
  }

  // Set up once the segments can be measured, and keep up with size changes.
  useLayoutEffect(() => {
    st.current = {
      segs: [],
      top: 0,
      h: 0,
      x: new Spring(0),
      w: new Spring(0),
      lift: new Spring(0),
      stretch: new Spring(0),
      mode: 'slide',
      drag: null,
      frame: 0,
      last: 0,
      dragged: false,
    }
    const place = () => {
      const s = st.current!
      measure()
      if (s.drag) return
      const seg = s.segs[Math.max(0, props.current.options.findIndex((o) => o.value === props.current.value))]
      if (!seg) return
      s.x.jump(seg.x)
      s.w.jump(seg.w)
      paint()
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(root.current!)
    document.fonts?.ready.then(place)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(st.current!.frame)
    }
  }, [options.length])

  // A new value (from a click, a key, or elsewhere in the app): slide to it.
  useLayoutEffect(() => {
    const s = st.current
    if (!s || s.drag) return
    measure()
    if (Math.abs(s.x.to - (s.segs[selected]?.x ?? 0)) > 0.5) aim(selected, s.mode === 'release' ? 'release' : 'slide')
  }, [selected])

  const pointerX = (e: PointerEvent) => e.clientX - root.current!.getBoundingClientRect().left - root.current!.clientLeft

  const onPointerDown = (e: PointerEvent) => {
    const s = st.current!
    if (e.button !== 0 || s.drag) return
    s.dragged = false
    const px = pointerX(e)
    if (px < s.x.x - 2 || px > s.x.x + s.w.x + 2) return // not on the pill: a click will select
    e.preventDefault()
    root.current!.setPointerCapture(e.pointerId)
    s.drag = { id: e.pointerId, grab: px - s.x.x, startX: px, moved: false, trail: [{ t: performance.now(), x: px }] }
    s.mode = 'drag'
    s.lift.to = reducedMotion() ? 0 : 1
    run()
  }

  const onPointerMove = (e: PointerEvent) => {
    const s = st.current!
    const d = s.drag
    if (!d || e.pointerId !== d.id) return
    const px = pointerX(e)
    if (Math.abs(px - d.startX) > 3) d.moved = true
    const now = performance.now()
    d.trail.push({ t: now, x: px })
    while (d.trail.length > 2 && now - d.trail[0].t > 100) d.trail.shift()
    // Width blends between the segments either side of the lens's centre.
    let x = px - d.grab
    const centres = s.segs.map((g) => g.x + g.w / 2)
    const c = clamp(x + s.w.to / 2, centres[0], centres[centres.length - 1])
    let i = 0
    while (i < centres.length - 2 && c > centres[i + 1]) i++
    const t = centres.length > 1 ? (c - centres[i]) / (centres[i + 1] - centres[i]) : 0
    const w = s.segs.length > 1 ? s.segs[i].w + (s.segs[i + 1].w - s.segs[i].w) * t : s.segs[0].w
    // Past either end the lens gives a little, like rubber, then stops.
    const lo = s.segs[0].x
    const hi = s.segs[s.segs.length - 1].x + s.segs[s.segs.length - 1].w - w
    const give = (over: number) => 10 * (1 - Math.exp(-over / 30))
    if (x < lo) x = lo - give(lo - x)
    if (x > hi) x = hi + give(x - hi)
    s.x.to = x
    s.w.to = w
    run()
  }

  const finish = (e: PointerEvent, cancelled: boolean) => {
    const s = st.current!
    const d = s.drag
    if (!d || e.pointerId !== d.id) return
    s.drag = null
    s.dragged = d.moved
    s.lift.to = 0
    const { options, value, onChange } = props.current
    let i = Math.max(0, options.findIndex((o) => o.value === value))
    if (!cancelled && d.moved) {
      // Land on the segment nearest where the pointer was heading, so a flick carries.
      const first = d.trail[0]
      const last = d.trail[d.trail.length - 1]
      const still = performance.now() - last.t > 80
      const v = !still && last.t - first.t > 8 ? ((last.x - first.x) / (last.t - first.t)) * 1000 : 0
      const aimAt = s.x.to + s.w.to / 2 + v * 0.15
      let best = Infinity
      s.segs.forEach((g, j) => {
        const dist = Math.abs(g.x + g.w / 2 - aimAt)
        if (dist < best) (best = dist), (i = j)
      })
    }
    aim(i, 'release')
    if (options[i].value !== value) onChange(options[i].value)
    // A press on the pill that went nowhere. (The pointer is captured, so no click follows.)
    else if (!cancelled && !d.moved) props.current.onReselect?.()
  }

  const choose = (i: number, e?: MouseEvent) => {
    const s = st.current!
    if (s.dragged) return void (s.dragged = false)
    const { options, value, onChange, onReselect } = props.current
    if (options[i].value === value) {
      // Enter or Space on the selected segment. A pointer press is handled in finish.
      if (e?.detail === 0) onReselect?.()
      return
    }
    // A tap lifts the pill into glass for a moment as it slides.
    if (!reducedMotion()) {
      s.lift.to = 0.7
      setTimeout(() => st.current && !st.current.drag && (st.current.lift.to = 0), 150)
    }
    aim(i, 'slide')
    onChange(options[i].value)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : step ? clamp(selected + step, 0, options.length - 1) : -1
    if (to < 0) return
    e.preventDefault()
    choose(to)
    ;(root.current!.querySelectorAll<HTMLElement>('.seg-item')[to] as HTMLElement | undefined)?.focus()
  }

  return (
    <div
      ref={root}
      class={'seg' + (cls ? ' ' + cls : '')}
      role="radiogroup"
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
      onLostPointerCapture={(e) => finish(e, true)}
      onKeyDown={onKeyDown}
    >
      <span ref={thumb} class="seg-thumb" aria-hidden="true" />
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={i === selected}
          tabIndex={i === selected ? 0 : -1}
          title={o.title}
          class={'seg-item' + (i === selected ? ' on' : '')}
          onClick={(e) => choose(i, e)}
        >
          {o.label}
        </button>
      ))}
      <span ref={mag} class="seg-mag" aria-hidden="true">
        <span ref={magRow} class="seg-mag-row">
          {options.map((o, i) => (
            <span key={o.value} class={'seg-item' + (i === selected ? ' on' : '')}>
              {o.label}
            </span>
          ))}
        </span>
      </span>
      <span ref={lens} class="seg-lens" aria-hidden="true" />
    </div>
  )
}
