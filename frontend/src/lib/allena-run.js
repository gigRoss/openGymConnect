// Allena on this device (see lib/allena.js): the address, the last week received and what was sent
// live in localStorage, never in S, so nothing of it syncs or rides in a backup. The key is in the
// phone's secure storage, like the Coach's API key. Off until connected; when allena does not
// answer, the week received last stays and everything else of openGym goes on as before.
import { nativeFetch } from './capacitor-fetch.js'
import { secureGet, secureSet, secureRemove } from './coach-secrets.js'
import { currentOwner } from './webdav-run.js'
import { useStore } from '../store/useStore.js'
import { todayISO } from './format.ts'
import { applyWeek, cleanUrl, cleanWeek, dropRoutines, outbox, staleRoutines, withRides } from './allena.js'

export const CONFIG_KEY = 'gym_allena_v1'
export const SECRET_KEY = 'allena.key'
const FRESH_MS = 10 * 60e3

const store = () => { try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null } }
const listeners = new Set()
export const onAllenaChange = fn => { listeners.add(fn); return () => listeners.delete(fn) }

/** { url, owner, at, week, error, applied: [ids], sent } or null when not connected. */
export function loadAllena() {
  try {
    const c = JSON.parse(store()?.getItem(CONFIG_KEY) || 'null')
    return c && cleanUrl(c.url) ? c : null
  } catch { return null }
}
function save(c) {
  try { if (c) store()?.setItem(CONFIG_KEY, JSON.stringify(c)); else store()?.removeItem(CONFIG_KEY) } catch { /* not kept */ }
  for (const fn of listeners) fn(c)
  return c
}
const patch = p => { const c = loadAllena(); return c ? save({ ...c, ...p }) : null }
/** This device's link, when it belongs to whoever is using the app now. */
export const mine = () => { const c = loadAllena(), o = currentOwner(); return c && o && c.owner === o ? c : null }

async function call(url, key, action, body, ms = 25000) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms)
  let res, data = null
  try {
    res = await nativeFetch(url + '/api/connect/' + action, {
      method: body ? 'POST' : 'GET', signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    data = await res.json().catch(() => null)
  } catch { throw new Error('Allena non risponde. Controlla la connessione.') } finally { clearTimeout(timer) }
  if (!res.ok) throw new Error(typeof data?.errore === 'string' ? data.errore : `Allena ha risposto con un errore (${res.status}).`)
  if (!data) throw new Error('A questo indirizzo non c’è Allena.')
  return data
}
async function ask(action, body, ms) {
  const c = mine(), key = c && await secureGet(SECRET_KEY)
  if (!c) throw new Error('Allena non è collegata.')
  if (!key) throw new Error('Manca la chiave: collega di nuovo Allena.')
  return call(c.url, key, action, body, ms)
}

// The week as it arrived: kept for the screens, then put into the plan and the activities.
function receive(body) {
  const week = cleanWeek(body)
  if (!week) throw new Error('A questo indirizzo non c’è Allena, o è di un’altra versione.')
  const c = patch({ week, at: Date.now(), error: null })
  if (!c) return
  const today = todayISO(), { S, update } = useStore.getState()
  const fresh = week.proposte.filter(p => p.stato === 'approvata' && !(c.applied || []).includes(p.id))
  const rides = withRides(S, week.fatte)
  if (fresh.length || rides || staleRoutines(S, today).length) {
    update(s => {
      for (const p of fresh) applyWeek(s, p, today)
      if (rides) s.activities = rides
      dropRoutines(s, staleRoutines(s, today))
    })
  }
  if (fresh.length) patch({ applied: [...(c.applied || []), ...fresh.map(p => p.id)].slice(-30) })
}

async function send() {
  const c = mine(), out = c && outbox(useStore.getState().S, c.sent, todayISO())
  if (!out) return
  await ask('dati', out.body)
  patch({ sent: out.sent })
}

// One thing at a time: a tap on Approve waits for a sync that is under way.
let queue = Promise.resolve()
const inLine = job => { const p = queue.then(job); queue = p.catch(() => {}); return p }

/** Sends what is new and reads the week, at most every ten minutes unless `force`. Never throws: answers the error or null. */
export const syncAllena = ({ force = false } = {}) => inLine(async () => {
  if (!mine()) return null
  try {
    await send()
    if (force || !(Date.now() - (mine()?.at || 0) < FRESH_MS) || mine()?.error) receive(await ask('settimana'))
    return null
  } catch (e) { patch({ error: e.message }); return e.message }
})

/** Tried before anything is kept, so a wrong address or key never replaces a link that works. */
export const connectAllena = (rawUrl, rawKey) => inLine(async () => {
  const url = cleanUrl(rawUrl), key = String(rawKey || '').trim(), owner = currentOwner()
  if (!url) throw new Error('L’indirizzo deve cominciare con https://')
  if (!key) throw new Error('Incolla anche la chiave.')
  if (!owner) throw new Error('Aspetta che openGym finisca di aprirsi.')
  const body = await call(url, key, 'settimana')
  if (!cleanWeek(body)) throw new Error('A questo indirizzo non c’è Allena.')
  await secureSet(SECRET_KEY, key)
  const old = loadAllena(), same = old && old.url === url && old.owner === owner
  save({ url, owner, applied: same ? old.applied : [], sent: same ? old.sent : {} })
  receive(body)
})
export async function disconnectAllena() { save(null); await secureRemove(SECRET_KEY) }

/** 'approva' | 'rifiuta' | 'invia' (send the rides again). Throws with a message for the screen. */
export const decideAllena = (id, azione) => inLine(async () => receive(await ask('decidi', { id, azione }, 70000)))

/** New rides from the Bryton and the trainer, now. Answers { nuove, avvisi }. */
export const fetchRides = () => inLine(async () => {
  const r = await ask('uscite', {}, 70000)
  receive(r.settimana)
  return { nuove: Number(r.nuove) || 0, avvisi: Array.isArray(r.avvisi) ? r.avvisi : [] }
})
