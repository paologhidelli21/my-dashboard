import { useState } from 'react'

export type Page = 'overview' | 'markets' | 'chart' | 'investments' | 'trade'

interface SidebarProps {
  current: Page
  onNavigate: (page: Page) => void
  onLogout: () => void
}

const ITEMS: { id: Page; label: string; icon: string }[] = [
  { id: 'overview', label: 'Panoramica', icon: '🏠' },
  { id: 'markets', label: 'Mercati', icon: '📈' },
  { id: 'chart', label: 'Grafico', icon: '🕯️' },
  { id: 'investments', label: 'Investimenti', icon: '💼' },
]

export function Sidebar({ current, onNavigate, onLogout }: SidebarProps) {
  const [open, setOpen] = useState(false)

  function go(page: Page) {
    onNavigate(page)
    setOpen(false)
  }

  return (
    <>
      <button className="hamburger" aria-label="Apri il menu" onClick={() => setOpen(true)}>
        ☰
      </button>
      {open && <div className="overlay" onClick={() => setOpen(false)} />}
      <nav className={open ? 'sidebar open' : 'sidebar'} aria-label="Navigazione principale">
        <div className="sidebar-head">
          <span className="sidebar-brand">My Dashboard</span>
          <button className="sidebar-close" aria-label="Chiudi il menu" onClick={() => setOpen(false)}>
            ×
          </button>
        </div>
        <div className="sidebar-nav">
          {ITEMS.map((item) => (
            <button
              key={item.id}
              className={item.id === current ? 'nav-item active' : 'nav-item'}
              onClick={() => go(item.id)}
              aria-current={item.id === current ? 'page' : undefined}
            >
              <span aria-hidden="true">{item.icon}</span> {item.label}
            </button>
          ))}
        </div>
        <button
          className="nav-item nav-logout"
          onClick={() => {
            setOpen(false)
            onLogout()
          }}
        >
          <span aria-hidden="true">⎋</span> Esci
        </button>
      </nav>
    </>
  )
}
