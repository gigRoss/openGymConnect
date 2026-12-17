// Allena (openGym Connect, this fork only): the coach's week, from the owner's own "allena" server.
// Pure rules, tested beside this file; the network and the device's copy are lib/allena-run.js, the
// screens components/Allena.jsx. Allena speaks Italian only, so its few texts are not in the packs.
//
// What comes in (GET /api/connect/settimana): proposed and approved weeks, and the rides done.
//   - an approved week's gym sessions become routines `allena-<id>` (folder "Coach"), given to their
//     dates with lib/day-pick.ts. The weekly plan and the owner's own routines are never changed.
//   - rides become activities `allena-<id>`, unless the same ride is already there (Health Connect).
// What goes out (POST /api/connect/dati): finished workouts and weigh-ins of the last WINDOW_DAYS,
// compared with what was already sent, so whatever failed simply goes with the next try.
import { parsePlan, mergePlan } from './plan-share.js'
import { dayPick, setDayPick } from './day-pick.ts'
import { deleteRoutine } from './routines.ts'
import { effectiveRoutineIds } from './history.ts'
import { EXIDX } from './exercises.ts'
import { exerciseNameFor } from './i18n-core.ts'
import { isWarmupRow } from './workout-model.ts'
import { activitiesOf, withActivity } from './activities.js'
import { convertWeight } from './units.js'
import { isoOf } from './format.ts'
import { hashId } from './weigh-ins.js'

export const PREFIX = 'allena-'
export const FOLDER = 'Coach'
export const WINDOW_DAYS = 60
const KEEP_DAYS = 14          // a finished week's routines stay this long, for the calendar
const SAME_RIDE_MS = 10 * 60e3

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const list = v => (Array.isArray(v) ? v : [])
const ISO = /^\d{4}-\d{2}-\d{2}$/
export const isOurs = id => typeof id === 'string' && id.startsWith(PREFIX)
export const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoOf(d) }

/** The address as typed, cleaned to its origin; null when it is not an https one (http only on this device's own network name). */
export function cleanUrl(raw) {
  let s = String(raw || '').trim()
  if (!s) return null
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s
  try {
    const u = new URL(s)
    const local = /^(localhost|127\.0\.0\.1|10\.0\.2\.2)$/.test(u.hostname)
    return (u.protocol === 'https:' || (u.protocol === 'http:' && local)) && !u.username && !u.password ? u.origin : null
  } catch { return null }
}

/** The server's answer, checked enough that a screen can draw it; null when it is something else. */
export function cleanWeek(body) {
  if (!isMap(body) || body.versione !== 1 || !Array.isArray(body.proposte)) return null
  const session = s => isMap(s) && ISO.test(String(s.data || '')) && typeof s.nome === 'string'
  return {
    avvisi: list(body.avvisi).filter(a => typeof a === 'string'),
    fatte: list(body.fatte).filter(u => isMap(u) && u.id != null && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(String(u.inizio || ''))),
    proposte: body.proposte.filter(p => isMap(p) && Number.isInteger(p.id) && ISO.test(String(p.lunedi || '')) && (p.stato === 'proposta' || p.stato === 'approvata'))
      .map(p => ({ ...p, avvisi: list(p.avvisi), bici: list(p.bici).filter(session), forza: list(p.forza).filter(s => session(s) && Array.isArray(s.esercizi)) })),
  }
}

/** The week to show: the one waiting for an answer, and the approved one that is on (or next). */
export const openProposal = week => week?.proposte.find(p => p.stato === 'proposta') || null
export const activeWeek = week => week?.proposte.find(p => p.stato === 'approvata') || null

/** Monday to Sunday of a week: [{ iso, bici: [{ …, fatta }], forza: [{ …, fatta }] }]. */
export function daysOf(p, { fatte = [], workouts = [] } = {}) {
  return [0, 1, 2, 3, 4, 5, 6].map(n => addDays(p.lunedi, n)).map(iso => {
    const rides = fatte.filter(u => String(u.inizio).slice(0, 10) === iso)
    return {
      iso,
      bici: p.bici.filter(s => s.data === iso).map((s, i) => ({ ...s, fatta: rides.length > i })),
      forza: p.forza.filter(s => s.data === iso).map(s => ({ ...s, fatta: !!s.routine && workouts.some(w => w.d === iso && list(w.routineIds).includes(PREFIX + s.routine)) })),
    }
  })
}

// The coach writes reps the way they are done: a range from the bottom, and for one side. Here the
// top of a range is `reps`, and an exercise done per side counts both sides together. A range climbs
// on its own inside what the coach gave; a fixed number stays, the next week is the coach's to write.
function slotOf({ nome, repsMax, repsMin, ...e }) {
  if (e.mode === 'time') return e
  const low = repsMin ?? e.reps, high = Math.max(low, repsMax ?? low), n = e.side ? 2 : 1
  return { ...e, reps: high * n, ...(high > low ? { repsMin: low * n, prog: 'double' } : { prog: 'off' }) }
}

// The coach's exercises as this profile's routine slots: unknown ids dropped, weights in its unit.
function slotsOf(s, sessione) {
  const ex = sessione.esercizi.map(slotOf)
  const unit = s.unit === 'lb' ? 'lb' : 'kg'
  const tmp = { unit, routines: [], week: {}, customEx: [] }
  mergePlan(tmp, parsePlan({ opengym_plan: 1, unit: 'kg', routines: [{ id: 'r', name: sessione.nome, ex }] }, unit))
  return tmp.routines[0]?.ex || []
}

/**
 * Puts an approved week on its dates, in place on a store draft. Only from `today` on; a day keeps
 * the routines of its own it already had. Sessions of an earlier version of the week leave those days.
 */
export function applyWeek(s, p, today) {
  const from = [p.valida_dal || p.lunedi, today, p.lunedi].sort().at(-1), to = addDays(p.lunedi, 6)
  for (let iso = from; iso <= to; iso = addDays(iso, 1)) {
    const had = dayPick(s, iso)
    if (had.some(isOurs)) setDayPick(s, iso, had.filter(id => !isOurs(id)))
  }
  for (const f of p.forza) {
    if (!f.routine || f.data < from || f.data > to) continue
    const id = PREFIX + f.routine
    if (!s.routines.some(r => r.id === id)) {
      const ex = slotsOf(s, f)
      if (!ex.length) continue
      s.routines.push({ id, name: f.nome, emoji: f.emoji, folder: FOLDER, allenaAl: to, ex })
    }
    setDayPick(s, f.data, [...effectiveRoutineIds(s, f.data, today).filter(x => x !== id), id])
  }
}

/** The coach's routines nothing uses any more: replaced before they were trained, or of a week long over. */
export function staleRoutines(S, today) {
  const dates = Object.keys(S.dayPlan || {})
  const active = list(S.active?.routineIds)
  return (S.routines || []).filter(r => isOurs(r.id) && !active.includes(r.id)
    && (!dates.some(iso => dayPick(S, iso).includes(r.id)) || (r.allenaAl && r.allenaAl < addDays(today, -KEEP_DAYS)))).map(r => r.id)
}
export function dropRoutines(s, ids) { for (const id of ids) deleteRoutine(s, id) }

/** S.activities with allena's rides, or null when nothing changes. A ride removed here stays removed. */
export function withRides(S, fatte) {
  let map = isMap(S.activities) ? S.activities : {}, changed = false
  const others = activitiesOf(S).filter(a => !isOurs(a.id) && a.sport === 'ride')
  for (const u of fatte) {
    const id = PREFIX + u.id, start = new Date(String(u.inizio).slice(0, 19).replace(' ', 'T')).getTime()
    if (!(start > 0) || !(u.minuti >= 1)) continue
    const d = String(u.inizio).slice(0, 10)
    const twin = others.some(a => (a.at ? Math.abs(a.at - start) < SAME_RIDE_MS : a.d === d && Math.abs(a.min - u.minuti) <= 10))
    const there = map[id]
    if (twin ? there?.d : !there) {
      map = withActivity(map, id, twin ? null : { d, sport: 'ride', min: u.minuti, km: u.km || undefined, at: start, title: u.nome, src: 'import' })
      changed = true
    }
  }
  return changed ? map : null
}

const round = (v, n = 100) => Math.round(v * n) / n
const pos = v => (Number(v) > 0 ? Number(v) : null)

/** A finished workout in allena's words, or null when nothing in it was done. */
export function workoutOut(w, unit = 'kg') {
  const kg = v => (pos(v) ? { kg: round(convertWeight(Number(v), unit === 'lb' ? 'lb' : 'kg', 'kg')) } : {})
  const serie = []
  for (const e of list(w.entries)) {
    const ex = EXIDX[e.id] || e.exercise
    const nome = (ex && exerciseNameFor(ex)) || String(e.id)
    let n = 0
    for (const s of list(e.sets)) {
      if (!s?.done || isWarmupRow(s)) continue
      n++
      const row = (x, lato) => {
        const sec = pos(x.sec) || (pos(x.min) ? x.min * 60 : null)
        const what = pos(x.r) ? { reps: Number(x.r) } : sec ? { sec: Math.round(sec) } : pos(x.m) ? { metri: Number(x.m) } : pos(x.km) ? { metri: Math.round(x.km * 1000) } : null
        if (!what) return
        serie.push({ esercizio_id: String(e.id), nome, serie: n, ...what, ...kg(x.w ?? s.w), ...(s.rir != null ? { rir: Number(s.rir) } : {}), ...(s.rpe != null ? { rpe: Number(s.rpe) } : {}), ...(lato ? { lato } : {}) })
      }
      if (s.sides && (s.sides.L || s.sides.R)) { if (s.sides.L) row(s.sides.L, 'L'); if (s.sides.R) row(s.sides.R, 'R') }
      else row(s, s.side === 'L' || s.side === 'R' ? s.side : null)
    }
  }
  if (!serie.length) return null
  const ids = list(w.routineIds).length ? w.routineIds : [w.routineId]
  const ours = ids.find(isOurs)
  return { id: String(w.id), data: w.d, nome: w.name || '', ...(ours ? { routine: ours.slice(PREFIX.length) } : {}),
    ...(w.end > w.start ? { minuti: Math.min(1440, Math.round((w.end - w.start) / 60e3)) } : {}), ...(w.note ? { note: w.note } : {}), serie }
}

/**
 * What allena does not have yet. `sent` is { '<kind>:<id>': hash } of what it took before.
 * Answers { body, sent } with the record to keep once it went through, or null when all is there.
 * Removals go only for workouts this device saw removed (S.deleted), never for ones merely missing.
 */
export function outbox(S, sent, today) {
  const from = addDays(today, -WINDOW_DAYS), next = {}, body = { allenamenti: [], pesate: [], eliminati: [] }
  const had = isMap(sent) ? sent : {}
  const add = (key, to, item) => {
    next[key] = hashId(JSON.stringify(item))
    if (had[key] !== next[key]) to.push(item)
  }
  for (const w of list(S.workouts)) {
    if (w?.id == null || !(w.d >= from && w.d <= today)) continue
    const o = workoutOut(w, S.unit)
    if (o) add('w:' + w.id, body.allenamenti, o)
  }
  for (const b of list(S.bodyweight)) {
    if (!(b?.d >= from && b.d <= today) || !pos(b.w)) continue
    add('p:' + b.d, body.pesate, { data: b.d, kg: round(convertWeight(Number(b.w), S.unit === 'lb' ? 'lb' : 'kg', 'kg'), 10) })
  }
  for (const key of Object.keys(had)) if (key.startsWith('w:') && !next[key] && S.deleted?.workouts?.[key.slice(2)] > 0) body.eliminati.push(key.slice(2))
  return body.allenamenti.length || body.pesate.length || body.eliminati.length ? { body, sent: next } : null
}
