import { describe, it, expect } from 'vitest'
import { applyWeek, staleRoutines, dropRoutines, withRides, workoutOut, outbox, cleanUrl, cleanWeek, daysOf, addDays } from './allena.js'
import { dayPick } from './day-pick.ts'
import { withActivity } from './activities.js'

const TODAY = '2026-12-17'
const gym = (data, routine = 'c5-1', altro = {}) => ({ data, nome: 'Gambe e core', emoji: '🦵', minuti: 30, routine, esercizi: [{ id: '3743', nome: 'split squat', sets: 2, reps: 8, repsMin: 8, repsMax: 12, side: true, restSec: 60 }], ...altro })
const week = (altro = {}) => ({ id: 5, lunedi: '2026-12-21', stato: 'approvata', valida_dal: '2026-12-21', bici: [{ data: '2026-12-22', nome: 'Z2', dove: 'rulli', minuti: 60 }], forza: [gym('2026-12-22'), gym('2026-12-25')], ...altro })
const state = (altro = {}) => ({ unit: 'kg', routines: [{ id: 'mia', name: 'Mia', ex: [{ id: '0662', sets: 3, reps: 10 }] }], week: { 2: ['mia'] }, dayPlan: {}, workouts: [], bodyweight: [], customEx: [], ...altro })

describe('applyWeek', () => {
  it('puts each session on its date, beside the routine of your own, and leaves the weekly plan alone', () => {
    const s = state()
    applyWeek(s, week(), TODAY)
    expect(s.routines.map(r => r.id)).toEqual(['mia', 'allena-c5-1'])
    expect(s.routines[1]).toMatchObject({ name: 'Gambe e core', folder: 'Coach' })
    expect(s.routines[1].ex[0]).toMatchObject({ id: '3743', sets: 2, reps: 24, repsMin: 16, prog: 'double', side: true, restSec: 60 })
    expect(s.routines[1].ex[0].nome).toBeUndefined()
    expect([dayPick(s, '2026-12-22'), dayPick(s, '2026-12-25')]).toEqual([['mia', 'allena-c5-1'], ['allena-c5-1']])
    expect(s.week).toEqual({ 2: ['mia'] })
    const once = JSON.stringify(s)
    applyWeek(s, week(), TODAY)
    expect(JSON.stringify(s)).toBe(once)
  })
  it('reps per side count both sides here, a fixed number and a hold stay as the coach wrote them', () => {
    const s = state()
    applyWeek(s, week({ forza: [gym('2026-12-22', 'c5-1', { esercizi: [{ id: '3743', sets: 2, reps: 10, side: true }, { id: '0662', sets: 3, reps: 10 }, { id: '3743', sets: 2, mode: 'time', sec: 30, side: true }] })] }), TODAY)
    const [a, b, c] = s.routines[1].ex
    expect([a.reps, a.prog, b.reps, b.repsMin, c.sec, c.reps]).toEqual([20, 'off', 10, undefined, 30, undefined])
  })
  it('a new version mid-week replaces only the days from today on', () => {
    const s = state({ week: {} })
    applyWeek(s, week(), TODAY)
    applyWeek(s, week({ id: 6, valida_dal: '2026-12-23', forza: [gym('2026-12-22', undefined), gym('2026-12-24', 'c6-1')] }), '2026-12-23')
    expect(['22', '24', '25'].map(d => dayPick(s, '2026-12-' + d))).toEqual([['allena-c5-1'], ['allena-c6-1'], []])
  })
  it('drops an exercise the catalogue does not have, and a session left with none', () => {
    const s = state()
    applyWeek(s, week({ forza: [gym('2026-12-25', 'c5-1', { esercizi: [{ id: 'non-esiste', sets: 1 }] })] }), TODAY)
    expect([s.routines.length, dayPick(s, '2026-12-25')]).toEqual([1, []])
  })
})

it('staleRoutines: replaced ones at once, an old week after two weeks, never yours or the running one', () => {
  const s = state({ week: {} })
  applyWeek(s, week(), TODAY)
  expect(staleRoutines(s, '2026-12-28')).toEqual([])
  expect(staleRoutines(s, '2027-01-20')).toEqual(['allena-c5-1'])
  expect(staleRoutines({ ...s, active: { routineIds: ['allena-c5-1'] } }, '2027-01-20')).toEqual([])
  dropRoutines(s, ['allena-c5-1'])
  expect([s.routines.map(r => r.id), s.dayPlan]).toEqual([['mia'], {}])
})

describe('withRides', () => {
  const ride = { id: 'b1', inizio: '2026-12-16 13:02:00', nome: 'bike161300', minuti: 93, km: 31.6 }
  it('adds a ride once, and one you removed stays removed', () => {
    const a = withRides({}, [ride])
    expect(a['allena-b1']).toMatchObject({ d: '2026-12-16', sport: 'ride', min: 93, km: 31.6 })
    expect(withRides({ activities: a }, [ride])).toBeNull()
    expect(withRides({ activities: withActivity(a, 'allena-b1', null) }, [ride])).toBeNull()
  })
  it('the same ride from Health Connect wins, whichever came first', () => {
    const at = new Date('2026-12-16T13:04:00').getTime()
    const hc = { hc1: { d: '2026-12-16', sport: 'ride', min: 95, at, src: 'hc', _ts: 1 } }
    expect(withRides({ activities: hc }, [ride])).toBeNull()
    const both = { ...withRides({}, [ride]), ...hc }
    expect(withRides({ activities: both }, [ride])['allena-b1'].d).toBeUndefined()
  })
})

describe('what goes to allena', () => {
  const w = { id: 'w1', d: TODAY, start: 1000, end: 1000 + 31 * 60e3, name: 'Gambe', routineIds: ['mia', 'allena-c5-1'], entries: [{ id: '3743', sets: [
    { w: 5, r: 10, done: true, warmup: true, phase: 'warmup' }, { w: 10, r: 12, done: true, rir: 2 }, { w: 10, r: 9, done: false },
    { done: true, w: 10, sides: { L: { r: 8, w: 10 }, R: { r: 7, w: 10 } } }, { sec: 45, done: true }] }] }
  it('only the sets done, warm-ups out, sides apart, pounds in kilos', () => {
    const o = workoutOut(w)
    expect(o).toMatchObject({ id: 'w1', data: TODAY, nome: 'Gambe', routine: 'c5-1', minuti: 31 })
    expect(o.serie.map(({ esercizio_id, nome, ...s }) => s)).toEqual([{ serie: 1, reps: 12, kg: 10, rir: 2 }, { serie: 2, reps: 8, kg: 10, lato: 'L' }, { serie: 2, reps: 7, kg: 10, lato: 'R' }, { serie: 3, sec: 45 }])
    expect(workoutOut(w, 'lb').serie[0].kg).toBeCloseTo(4.54, 1)
    expect(workoutOut({ ...w, entries: [] })).toBeNull()
  })
  it('outbox: sends once, again when edited, a removal only when it was one', () => {
    const S = state({ workouts: [w, { ...w, id: 'old', d: addDays(TODAY, -90) }], bodyweight: [{ d: TODAY, w: 80.4 }] })
    const a = outbox(S, {}, TODAY)
    expect([a.body.allenamenti.length, a.body.pesate, a.body.eliminati]).toEqual([1, [{ data: TODAY, kg: 80.4 }], []])
    expect(outbox(S, a.sent, TODAY)).toBeNull()
    expect(outbox({ ...S, workouts: [{ ...w, note: 'dura' }] }, a.sent, TODAY).body).toMatchObject({ allenamenti: [{ note: 'dura' }], pesate: [] })
    expect(outbox({ ...S, workouts: [] }, a.sent, TODAY)).toBeNull()
    expect(outbox({ ...S, workouts: [], deleted: { workouts: { w1: 5 } } }, a.sent, TODAY).body.eliminati).toEqual(['w1'])
  })
})

it('cleanUrl and cleanWeek turn away what is not allena', () => {
  expect(['allena.example.com/x', 'https://a.example', 'http://a.example', 'http://localhost:3919', 'https://u:p@a.example', ''].map(cleanUrl))
    .toEqual(['https://allena.example.com', 'https://a.example', null, 'http://localhost:3919', null, null])
  expect([cleanWeek(null), cleanWeek({ versione: 2, proposte: [] }), cleanWeek('<html>')]).toEqual([null, null, null])
  expect(cleanWeek({ versione: 1, proposte: [{ id: 1 }, week()], fatte: [{}] })).toMatchObject({ proposte: [{ id: 5 }], fatte: [] })
})

it('daysOf ticks a ride done and a session trained from its routine', () => {
  const d = daysOf(week(), { fatte: [{ inizio: '2026-12-22 18:00' }], workouts: [{ d: '2026-12-25', routineIds: ['allena-c5-1'] }] })
  expect([d.length, d[1].bici[0].fatta, d[1].forza[0].fatta, d[4].forza[0].fatta]).toEqual([7, true, false, true])
})
