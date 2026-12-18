import { signal } from '@preact/signals'
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { Icon } from './Icon'

export type MenuItem = { label: string; icon?: string; run: () => void; danger?: boolean } | 'sep'
const menu = signal<{ x: number; y: number; items: MenuItem[] } | null>(null)

export function openMenu(e: MouseEvent | { clientX: number; clientY: number }, items: MenuItem[]) {
  if ('preventDefault' in e) {
    e.preventDefault()
    e.stopPropagation()
  }
  menu.value = { x: e.clientX, y: e.clientY, items }
}

export function ContextMenu() {
  const m = menu.value
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!m) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e.type === 'pointerdown' && ref.current?.contains(e.target as Node)) return
      menu.value = null
    }
    addEventListener('pointerdown', close, true)
    addEventListener('keydown', close, true)
    addEventListener('blur', close)
    return () => {
      removeEventListener('pointerdown', close, true)
      removeEventListener('keydown', close, true)
      removeEventListener('blur', close)
    }
  }, [m])
  // Keep the menu on screen.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !m) return
    const r = el.getBoundingClientRect()
    el.style.left = Math.max(4, Math.min(m.x, innerWidth - r.width - 4)) + 'px'
    el.style.top = Math.max(4, Math.min(m.y, innerHeight - r.height - 4)) + 'px'
  }, [m])
  if (!m) return null
  return (
    <div class="context-menu" ref={ref} style={{ left: m.x, top: m.y }}>
      {m.items.map((item, i) =>
        item === 'sep' ? (
          <div key={i} class="menu-sep" />
        ) : (
          <button
            key={i}
            class={'menu-item' + (item.danger ? ' danger' : '')}
            onClick={() => {
              menu.value = null
              item.run()
            }}
          >
            {item.icon && <Icon name={item.icon} size={16} />}
            {item.label}
          </button>
        ),
      )}
    </div>
  )
}
