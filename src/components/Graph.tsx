// Force-directed graph of notes and links, drawn on a canvas. The global graph
// shows every note; the local graph shows the active note's neighborhood.
import { useEffect, useRef, useState } from 'preact/hooks'
import { forceSimulation, forceLink, forceManyBody, forceX, forceY, forceCollide, type Simulation, type SimulationNodeDatum } from 'd3-force'
import { linkIndex } from '../links'
import { openPath } from '../layout'
import { files, theme, vaultRev } from '../store'
import { fuzzy, isNote, stem } from '../util'
import { Icon } from './Icon'

type GNode = SimulationNodeDatum & { id: string; label: string; degree: number }
type GLink = { source: GNode | string; target: GNode | string }

function graphData(center: string | null, depth: number) {
  const { outgoing } = linkIndex.value
  const adj = new Map<string, Set<string>>()
  const add = (a: string, b: string) => {
    if (!adj.has(a)) adj.set(a, new Set())
    adj.get(a)!.add(b)
  }
  for (const [src, links] of outgoing)
    for (const l of links)
      if (l.path && l.path !== src && isNote(l.path)) {
        add(src, l.path)
        add(l.path, src)
      }
  let ids: string[]
  if (center) {
    const seen = new Set([center])
    let frontier = [center]
    for (let d = 0; d < depth; d++) {
      const next: string[] = []
      for (const id of frontier) for (const n of adj.get(id) ?? []) if (!seen.has(n)) seen.add(n), next.push(n)
      frontier = next
    }
    ids = [...seen]
  } else ids = [...files.keys()].filter(isNote)
  const set = new Set(ids)
  const links: { source: string; target: string }[] = []
  for (const a of ids) for (const b of adj.get(a) ?? []) if (a < b && set.has(b)) links.push({ source: a, target: b })
  return { ids, links, adj }
}

export function Graph({ center = null, local = false }: { center?: string | null; local?: boolean }) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [filter, setFilter] = useState('')
  const [depth, setDepth] = useState(1)
  const st = useRef({
    nodes: new Map<string, GNode>(),
    links: [] as GLink[],
    adj: new Map<string, Set<string>>(),
    sim: null as Simulation<GNode, GLink> | null,
    view: { x: 0, y: 0, k: 1 },
    hover: null as GNode | null,
    filter: '',
    center: null as string | null,
    draw: () => {},
    shape: '',
  })
  const rev = vaultRev.value
  void theme.value

  // Canvas setup, drawing and interaction: once.
  useEffect(() => {
    const s = st.current
    const cv = canvas.current!
    const ctx = cv.getContext('2d')!
    let w = 0
    let h = 0
    let frame = 0
    const resize = () => {
      // The observer can still report once after the graph has gone.
      if (!wrap.current) return
      const r = wrap.current.getBoundingClientRect()
      w = r.width
      h = r.height
      cv.width = w * devicePixelRatio
      cv.height = h * devicePixelRatio
      cv.style.width = w + 'px'
      cv.style.height = h + 'px'
      s.draw()
    }
    const radius = (n: GNode) => 3 + Math.sqrt(n.degree) * 1.6
    // Asking for a draw while one is pending does nothing: the pending frame
    // reads the latest positions and view. Cancelling and re-requesting instead
    // starved the canvas while panning a running layout, because d3-force ticks
    // in animation frames too: each pointer move queued the draw behind the
    // tick, and the tick then pushed it to the next frame, every frame.
    const draw = () => {
      if (!frame) frame = requestAnimationFrame(render)
    }
    const render = () => {
      frame = 0
      const css = getComputedStyle(cv)
      const col = (v: string) => css.getPropertyValue(v).trim()
      const accent = col('--accent')
      const line = col('--graph-line')
      const node = col('--graph-node')
      const textNormal = col('--text-normal')
      const textMuted = col('--text-muted')
      const { x: vx, y: vy, k } = s.view
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
      ctx.clearRect(0, 0, w, h)
      ctx.translate(w / 2 + vx, h / 2 + vy)
      ctx.scale(k, k)
      const focus = s.hover
      const near = focus ? s.adj.get(focus.id) : null
      const matches = (n: GNode) => !s.filter || !!fuzzy(s.filter, n.label)
      const lit = (n: GNode) => (focus ? n === focus || !!near?.has(n.id) : matches(n))
      // Links in two strokes, not one per link: the rest, then the hovered node's on top.
      ctx.lineWidth = 1 / k
      const rest = new Path2D()
      const hot = new Path2D()
      for (const l of s.links) {
        const a = l.source as GNode
        const b = l.target as GNode
        const p = focus && (a === focus || b === focus) ? hot : rest
        p.moveTo(a.x!, a.y!)
        p.lineTo(b.x!, b.y!)
      }
      ctx.strokeStyle = line
      ctx.globalAlpha = focus ? 0.25 : 1
      ctx.stroke(rest)
      ctx.strokeStyle = accent
      ctx.globalAlpha = 1
      ctx.stroke(hot)
      for (const n of s.nodes.values()) {
        const isCenter = n.id === s.center
        ctx.globalAlpha = lit(n) ? 1 : 0.2
        ctx.fillStyle = n === focus || isCenter ? accent : node
        ctx.beginPath()
        ctx.arc(n.x!, n.y!, radius(n) + (isCenter ? 1.5 : 0), 0, Math.PI * 2)
        ctx.fill()
      }
      // Labels in screen space, so they stay readable at any zoom.
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
      ctx.font = '12px ' + col('--font-ui')
      ctx.textAlign = 'center'
      const showAll = k > 1.1 || s.nodes.size < 40
      for (const n of s.nodes.values()) {
        const important = n === focus || near?.has(n.id) || n.id === s.center
        if (!showAll && !important) continue
        ctx.globalAlpha = lit(n) ? (important || !focus ? 1 : 0.6) : 0.15
        ctx.fillStyle = n === focus ? textNormal : textMuted
        ctx.fillText(n.label, w / 2 + vx + n.x! * k, h / 2 + vy + (n.y! + radius(n)) * k + 13)
      }
      ctx.globalAlpha = 1
    }
    s.draw = draw

    const toWorld = (cx: number, cy: number) => {
      const r = cv.getBoundingClientRect()
      return { x: (cx - r.left - w / 2 - s.view.x) / s.view.k, y: (cy - r.top - h / 2 - s.view.y) / s.view.k }
    }
    const hit = (cx: number, cy: number) => {
      const p = toWorld(cx, cy)
      let best: GNode | null = null
      let bestD = Infinity
      for (const n of s.nodes.values()) {
        const d = Math.hypot(n.x! - p.x, n.y! - p.y)
        if (d < radius(n) + 6 / s.view.k && d < bestD) (best = n), (bestD = d)
      }
      return best
    }

    // Pointer handling: drag nodes, pan the background, pinch or wheel to zoom.
    const pointers = new Map<number, { x: number; y: number }>()
    let drag: { node: GNode | null; sx: number; sy: number; moved: boolean } | null = null
    let pinch: { d: number; k: number } | null = null
    const down = (e: PointerEvent) => {
      cv.setPointerCapture(e.pointerId)
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()]
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: s.view.k }
        drag = null
        return
      }
      const node = hit(e.clientX, e.clientY)
      drag = { node, sx: e.clientX, sy: e.clientY, moved: false }
      if (node) {
        node.fx = node.x
        node.fy = node.y
        s.sim?.alphaTarget(0.3).restart()
      }
    }
    const move = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId)
      if (prev) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()]
        s.view.k = Math.min(6, Math.max(0.1, (pinch.k * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d))
        return draw()
      }
      if (!drag) {
        const n = hit(e.clientX, e.clientY)
        if (n !== s.hover) {
          s.hover = n
          cv.style.cursor = n ? 'pointer' : 'grab'
          draw()
        }
        return
      }
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) drag.moved = true
      if (drag.node) {
        const p = toWorld(e.clientX, e.clientY)
        drag.node.fx = p.x
        drag.node.fy = p.y
      } else if (prev) {
        s.view.x += e.clientX - prev.x
        s.view.y += e.clientY - prev.y
        draw()
      }
    }
    const up = (e: PointerEvent) => {
      pointers.delete(e.pointerId)
      if (pointers.size < 2) pinch = null
      if (!drag) return
      if (drag.node) {
        drag.node.fx = drag.node.fy = null
        s.sim?.alphaTarget(0)
        if (!drag.moved) openPath(drag.node.id, { newTab: e.ctrlKey || e.metaKey })
      }
      drag = null
    }
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = cv.getBoundingClientRect()
      const mx = e.clientX - r.left - w / 2
      const my = e.clientY - r.top - h / 2
      const k2 = Math.min(6, Math.max(0.1, s.view.k * Math.exp(-e.deltaY * 0.0015)))
      s.view.x = mx - ((mx - s.view.x) * k2) / s.view.k
      s.view.y = my - ((my - s.view.y) * k2) / s.view.k
      s.view.k = k2
      draw()
    }
    const leave = () => {
      if (s.hover) (s.hover = null), draw()
    }
    cv.addEventListener('pointerdown', down)
    cv.addEventListener('pointermove', move)
    cv.addEventListener('pointerup', up)
    cv.addEventListener('pointercancel', up)
    cv.addEventListener('pointerleave', leave)
    cv.addEventListener('wheel', wheel, { passive: false })
    const ro = new ResizeObserver(resize)
    ro.observe(wrap.current!)
    resize()
    return () => {
      ro.disconnect()
      s.sim?.stop()
      cancelAnimationFrame(frame)
    }
  }, [])

  // (Re)build the simulation when the data changes, keeping known positions.
  useEffect(() => {
    const s = st.current
    const { ids, links, adj } = graphData(local ? center : null, depth)
    // Saving a note bumps the vault; don't re-heat the layout unless notes or links changed.
    const shape = ids.join('\n') + '|' + links.map((l) => l.source + '>' + l.target).join('\n') + '|' + center
    if (shape === s.shape) return
    s.shape = shape
    const old = s.nodes
    s.nodes = new Map()
    for (const id of ids) {
      const prev = old.get(id)
      s.nodes.set(id, prev ?? { id, label: stem(id), degree: 0, x: (Math.random() - 0.5) * 200, y: (Math.random() - 0.5) * 200 })
    }
    for (const n of s.nodes.values()) {
      n.degree = adj.get(n.id)?.size ?? 0
      n.label = stem(n.id)
    }
    s.links = links
    s.adj = adj
    s.center = local ? center : null
    if (local && center && s.nodes.get(center) && !old.has(center)) {
      const c = s.nodes.get(center)!
      c.x = c.y = 0
      s.view = { x: 0, y: 0, k: 1 }
    }
    s.sim?.stop()
    const many = s.nodes.size > 400
    s.sim = forceSimulation([...s.nodes.values()])
      .force('link', forceLink<GNode, GLink>(s.links).id((d) => d.id).distance(local ? 90 : 70).strength(0.5))
      .force('charge', forceManyBody().strength(local ? -260 : many ? -80 : -200).distanceMax(600))
      .force('x', forceX(0).strength(0.06))
      .force('y', forceY(0).strength(0.06))
      .force('collide', forceCollide<GNode>((d) => 12 + Math.sqrt(d.degree) * 1.6))
      .alpha(old.size ? 0.3 : 1)
      .on('tick', () => s.draw())
    s.draw()
  }, [rev, center, local, depth])

  useEffect(() => {
    st.current.filter = filter
    st.current.draw()
  }, [filter, theme.value])

  return (
    <div class={'graph' + (local ? ' graph-local' : '')} ref={wrap}>
      <canvas ref={canvas} />
      <div class="graph-controls">
        {!local && <input class="text-input small" placeholder="Filter…" value={filter} onInput={(e) => setFilter(e.currentTarget.value)} />}
        {local && (
          <label class="graph-depth" title="Link distance shown">
            Depth
            <input type="range" min={1} max={3} value={depth} onInput={(e) => setDepth(Number(e.currentTarget.value))} />
            {depth}
          </label>
        )}
        <button
          class="icon-btn"
          title="Reset view"
          onClick={() => {
            st.current.view = { x: 0, y: 0, k: 1 }
            st.current.draw()
          }}
        >
          <Icon name="restore" size={16} />
        </button>
      </div>
      {local && !center && <div class="graph-empty">Open a note to see its neighborhood.</div>}
    </div>
  )
}
