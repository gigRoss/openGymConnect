// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ S: null, owner: 'local', secrets: {}, calls: [], answer: null }))
vi.mock('./capacitor-fetch.js', () => ({ nativeFetch: vi.fn(async (url, o) => { m.calls.push([o.method, url.split('/').at(-1), o.body && JSON.parse(o.body)]); return m.answer(url, o) }) }))
vi.mock('./coach-secrets.js', () => ({ secureGet: async k => m.secrets[k] || null, secureSet: async (k, v) => { m.secrets[k] = v }, secureRemove: async k => { delete m.secrets[k] } }))
vi.mock('./webdav-run.js', () => ({ currentOwner: () => m.owner }))
vi.mock('./format.ts', async orig => ({ ...(await orig()), todayISO: () => '2026-12-17' }))
vi.mock('../store/useStore.js', () => ({ useStore: { getState: () => ({ S: m.S, update: fn => { const n = structuredClone(m.S); fn(n); m.S = n } }) } }))

const { connectAllena, disconnectAllena, syncAllena, decideAllena, loadAllena, mine, SECRET_KEY, CONFIG_KEY } = await import('./allena-run.js')

const week = stato => ({ versione: 1, avvisi: [], fatte: [], proposte: [{ id: 5, lunedi: '2026-12-21', valida_dal: '2026-12-21', stato, avvisi: [], bici: [],
  forza: [{ data: '2026-12-22', nome: 'Gambe', emoji: '🦵', ...(stato === 'approvata' ? { routine: 'c5-1' } : {}), esercizi: [{ id: '3743', sets: 2, reps: 8, side: true }] }] }] })
const ok = body => ({ ok: true, status: 200, json: async () => body })
const no = (status, errore) => ({ ok: false, status, json: async () => ({ errore }) })
const weighed = { d: '2026-12-17', w: 73, t: 1 }

beforeEach(() => {
  localStorage.clear()
  Object.assign(m, { owner: 'local', secrets: {}, calls: [], answer: () => ok(week('proposta')) })
  m.S = { unit: 'kg', routines: [], week: {}, dayPlan: {}, workouts: [], bodyweight: [], customEx: [] }
})

describe('connecting', () => {
  it('keeps the key in the secure storage only, and a proposal leaves the plan alone', async () => {
    await connectAllena('https://allena.example.com/profilo', ' chiave ')
    expect(loadAllena()).toMatchObject({ url: 'https://allena.example.com', owner: 'local', error: null })
    expect(m.secrets[SECRET_KEY]).toBe('chiave')
    expect(localStorage.getItem(CONFIG_KEY)).not.toContain('chiave')
    expect(m.S.routines).toEqual([])
  })
  it('a wrong key keeps nothing, and another profile on the phone sees no link', async () => {
    m.answer = () => no(401, 'Chiave non valida')
    await expect(connectAllena('https://allena.example.com', 'x')).rejects.toThrow('Chiave non valida')
    expect([loadAllena(), m.secrets]).toEqual([null, {}])
    m.answer = () => ok(week('proposta'))
    await connectAllena('https://allena.example.com', 'x')
    m.owner = 'altro'; m.calls = []
    expect([mine(), await syncAllena({ force: true }), m.calls]).toEqual([null, null, []])
    await disconnectAllena()
    expect([loadAllena(), m.secrets]).toEqual([null, {}])
  })
})

describe('the week and what goes back', () => {
  beforeEach(() => connectAllena('https://allena.example.com', 'x'))
  it('puts an approved week in the plan once: a day changed by hand afterwards stays changed', async () => {
    m.answer = () => ok(week('approvata'))
    await decideAllena(5, 'approva')
    expect(m.calls.at(-1)).toEqual(['POST', 'decidi', { id: 5, azione: 'approva' }])
    expect([m.S.routines.map(r => r.id), m.S.dayPlan]).toEqual([['allena-c5-1'], { '2026-12-22': 'allena-c5-1' }])
    m.S = { ...m.S, dayPlan: { '2026-12-23': 'allena-c5-1' } }
    await syncAllena({ force: true })
    expect(m.S.dayPlan).toEqual({ '2026-12-23': 'allena-c5-1' })
  })
  it('what did not get through goes with the next try, then not again; the last week stays', async () => {
    m.S = { ...m.S, bodyweight: [weighed] }
    m.answer = () => { throw new Error('offline') }
    expect(await syncAllena()).toMatch(/non risponde/)
    expect([loadAllena().error, loadAllena().week.proposte.length]).toEqual([expect.stringMatching(/non risponde/), 1])
    m.answer = url => ok(url.endsWith('dati') ? { ok: true } : week('proposta')); m.calls = []
    expect(await syncAllena()).toBe(null)
    expect(m.calls).toEqual([['POST', 'dati', { allenamenti: [], pesate: [{ data: '2026-12-17', kg: 73 }], eliminati: [] }], ['GET', 'settimana', undefined]])
    m.calls = []
    await syncAllena()
    expect([m.calls, loadAllena().error]).toEqual([[], null])
  })
})
