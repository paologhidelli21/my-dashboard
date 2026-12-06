import { useEffect, useState } from 'react'
import { checkSession, logout } from './auth'
import { Login } from './Login'
import { Dashboard } from './Dashboard'
import { Markets } from './Markets'
import { Sidebar } from './Sidebar'
import type { Page } from './Sidebar'

type AuthState = 'checking' | 'out' | 'in'

const PAGE_KEY = 'my-dashboard-page'

function loadPage(): Page {
  return localStorage.getItem(PAGE_KEY) === 'markets' ? 'markets' : 'overview'
}

export default function App() {
  const [authState, setAuthState] = useState<AuthState>('checking')
  const [page, setPage] = useState<Page>(loadPage)

  useEffect(() => {
    let cancelled = false
    checkSession().then((authenticated) => {
      if (!cancelled) setAuthState(authenticated ? 'in' : 'out')
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    localStorage.setItem(PAGE_KEY, page)
  }, [page])

  async function handleLogout() {
    await logout()
    setAuthState('out')
  }

  if (authState === 'checking') {
    return (
      <main className="login-screen">
        <p className="subtitle">Caricamento…</p>
      </main>
    )
  }

  if (authState === 'out') {
    return <Login onSuccess={() => setAuthState('in')} />
  }

  return (
    <div className="app-shell">
      <Sidebar current={page} onNavigate={setPage} onLogout={handleLogout} />
      <main className="page-content">
        {page === 'overview' ? <Dashboard /> : <Markets />}
      </main>
    </div>
  )
}
