import { useEffect, useState } from 'react'
import { ApiError, api } from './lib/api'

interface User {
  id: number
  name: string
  email: string
}

export function App() {
  const [hello, setHello] = useState('…')
  const [user, setUser] = useState('…')

  useEffect(() => {
    api<{ message: string }>('/api/hello')
      .then((body) => setHello(body.message))
      .catch(() => setHello('The API did not answer.'))
    api<User>('/api/user')
      .then((body) => setUser(body.name))
      .catch((error) => {
        setUser(error instanceof ApiError && error.status === 401 ? 'a guest' : 'unknown')
      })
  }, [])

  return (
    <main className="grid min-h-screen place-items-center bg-stone-50 p-6 text-stone-800">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-sm ring-1 ring-stone-200">
        <h1 className="text-2xl font-semibold">Marg</h1>
        <p className="mt-1 text-stone-500">React, Vite and Tailwind on NestJS.</p>

        <dl className="mt-6 space-y-3 text-sm">
          <Row label="GET /api/hello" value={hello} />
          <Row label="GET /api/user" value={user} />
        </dl>

        <p className="mt-6 text-xs text-stone-400">
          Edit <code>resources/js/App.tsx</code> and save: the page updates.
        </p>
      </div>
    </main>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 rounded-lg bg-stone-50 px-4 py-3">
      <dt className="font-mono text-stone-500">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  )
}
