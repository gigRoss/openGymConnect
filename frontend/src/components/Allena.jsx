import { useEffect, useState } from 'react'
import { useUI } from '../store/useUI.js'
import { useStore } from '../store/useStore.js'
import { currentOwner } from '../lib/webdav-run.js'
import { fmtAgo, todayISO } from '../lib/format.ts'
import { loadAllena, onAllenaChange, syncAllena, connectAllena, disconnectAllena, decideAllena, fetchRides } from '../lib/allena-run.js'
import { openProposal, activeWeek, daysOf, cleanUrl } from '../lib/allena.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from './Icon.jsx'
import CardHead from './CardHead.jsx'
import { Section, Row, Button, TextField } from './ui.jsx'

/* Allena (openGym Connect, this fork only): Settings → Integrations → Allena, the coach's week on
   Home and the sheet to approve it. Rules in lib/allena.js, network in lib/allena-run.js. Texts are
   in Italian, the only language allena has, so they stay out of the locale packs. */

const INTERVALS = 'https://intervals.icu/'
const toast = m => useUI.getState().toast(m)
const day = (iso, opt = { weekday: 'short', day: 'numeric' }) => new Date(iso + 'T12:00:00').toLocaleDateString('it-IT', opt)
const long = iso => day(iso, { day: 'numeric', month: 'long' })
const time = m => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + '′' : ''}` : `${m}′`)
const sum = p => [p.obiettivo, p.ore ? `${String(p.ore).replace('.', ',')} h di bici` : null, p.forza.length ? `${p.forza.length} di palestra` : null].filter(Boolean).join(' · ')
const sets = e => `${e.sets || 1} × ${e.mode === 'time' ? e.sec + '″' : e.repsMin && e.repsMax && e.repsMin !== e.repsMax ? e.repsMin + '-' + e.repsMax : e.reps ?? e.repsMin ?? '?'}${e.side ? ' per lato' : ''}`

/** This device's link to allena, for whoever is using the app now; null when there is none. */
export function useAllena() {
  const [c, setC] = useState(loadAllena)
  useEffect(() => onAllenaChange(setC), [])
  const owner = useStore(s => currentOwner(s))
  return c && owner && c.owner === owner ? c : null
}

/** Started by the app shell: on start, back on screen, and a little after a workout or a weigh-in. */
export function useAllenaSync(enabled) {
  const workouts = useStore(s => s.S.workouts), bodyweight = useStore(s => s.S.bodyweight)
  useEffect(() => {
    if (!enabled) return
    const tm = setTimeout(() => syncAllena(), 4000)
    return () => clearTimeout(tm)
  }, [enabled, workouts, bodyweight])
  useEffect(() => {
    if (!enabled) return
    const vis = () => { if (!document.hidden) syncAllena() }
    document.addEventListener('visibilitychange', vis)
    return () => document.removeEventListener('visibilitychange', vis)
  }, [enabled])
}

export const allenaSheet = () => useUI.getState().openSheet(close => <AllenaSheet close={close} />)
export const weekSheet = id => useUI.getState().openSheet(close => <WeekSheet id={id} close={close} />)

function Head({ c }) {
  return <div className="intg-head">
    <h3 className="intg-h"><Icon name="bike" /><span translate="no">Allena</span></h3>
    {c && <span className={'intg-pill ' + (c.error ? 'attention' : 'connected')}>{c.error ? 'Da controllare' : 'Collegata'}</span>}
  </div>
}

export function AllenaSheet({ close }) {
  const c = useAllena()
  return c ? <Manage c={c} close={close} /> : <Setup close={close} />
}

function Setup({ close }) {
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const go = async () => {
    setBusy(true); setErr(null)
    try { await connectAllena(url, key); toast('Allena collegata'); close() } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  return <>
    <Head />
    <p className="intg-lead">La settimana del coach arriva qui da sola. Allenamenti e pesate tornano ad Allena, così il coach sa cosa hai fatto.</p>
    <label className="intg-label" htmlFor="al-url">Indirizzo</label>
    <TextField id="al-url" type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="https://" value={url} onChange={e => setUrl(e.target.value)} />
    <label className="intg-label" htmlFor="al-key">Chiave</label>
    <TextField id="al-key" type="password" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={key} onChange={e => setKey(e.target.value)} />
    <p className="sect-f" style={{ marginTop: 6 }}>Li trovi in Allena, pagina Profilo, «Crea la chiave». La chiave resta nell’archivio sicuro di questo telefono.</p>
    {err && <div className="small" role="alert" style={{ color: 'var(--red-ink)', margin: '4px 0 10px' }}>{err}</div>}
    <Button variant="primary" disabled={busy || !cleanUrl(url) || !key.trim()} onClick={go}>{busy ? 'Controllo…' : 'Collega'}</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>Annulla</Button>
  </>
}

/* The two things to do by hand, with the same words wherever they show. */
function useJobs() {
  const [busy, setBusy] = useState(null)
  const run = (name, fn) => async () => { setBusy(name); try { await fn() } catch (e) { toast(e.message) } finally { setBusy(null) } }
  return { busy, run }
}
const ridesNow = async () => {
  const r = await fetchRides()
  toast(r.avvisi[0] || (r.nuove ? `${r.nuove} ${r.nuove === 1 ? 'uscita nuova' : 'uscite nuove'}` : 'Nessuna uscita nuova'))
}

function Manage({ c, close }) {
  const { busy, run } = useJobs()
  const off = () => confirmSheet({
    title: 'Scollegare Allena?', message: 'Questo telefono dimentica la chiave e non riceve più le settimane. Le routine già arrivate restano.',
    confirmText: 'Scollega', danger: true, onConfirm: async () => { await disconnectAllena(); close(); toast('Scollegata') },
  })
  return <>
    <Head c={c} />
    <Section>
      <Row icon="link" iconTint="var(--green)" title={<span translate="no">{new URL(c.url).host}</span>} subtitle={c.at ? 'Aggiornata ' + fmtAgo(c.at) : null} />
      {c.error && <Row icon="warning" iconTint="var(--orange)" title={c.error} />}
    </Section>
    <Button variant="tinted" icon="reset" disabled={!!busy} onClick={run('sync', async () => { const e = await syncAllena({ force: true }); toast(e || 'Tutto aggiornato') })}>{busy === 'sync' ? 'Aggiorno…' : 'Aggiorna adesso'}</Button>
    <div style={{ height: 8 }} />
    <Button variant="tinted" icon="download" disabled={!!busy} onClick={run('rides', ridesNow)}>{busy === 'rides' ? 'Scarico, può volerci un minuto…' : 'Scarica le uscite in bici'}</Button>
    <div className="sect-b intg-end">
      <button type="button" className="lrow tap danger" onClick={off}><Icon name="trash" className="intg-act-i" /><span className="lrow-m"><span className="lrow-t">Scollega</span></span></button>
    </div>
    <div style={{ height: 8 }} />
    <Button variant="plain" onClick={close}>Fine</Button>
  </>
}

const openIntervals = () => window.open(INTERVALS, '_blank', 'noopener')
const tick = <Icon name="checkCircle" style={{ color: 'var(--green)' }} aria-label="fatta" />

function BikeRow({ s, when, live }) {
  return <Row icon="bike" iconTint="var(--blue)" title={s.nome} subtitle={[when, time(s.minuti), s.dove].filter(Boolean).join(' · ')} onClick={live ? openIntervals : undefined}>{s.fatta && tick}</Row>
}
function GymRow({ s, when }) {
  return <Row icon="dumbbell" iconTint="var(--green)" title={s.nome} subtitle={[when, s.minuti ? time(s.minuti) : null, 'palestra'].filter(Boolean).join(' · ')}>{s.fatta && tick}</Row>
}

/* What did not reach intervals.icu or MyWhoosh after approving, with one button to try again. */
function Trouble({ p, brief = false }) {
  const { busy, run } = useJobs()
  const i = p.invio
  // On Home only what leaves the calendar empty; MyWhoosh's own list is said in the week's sheet.
  if (!i || !(i.bici_errore || (!brief && i.mywhoosh_errore))) return null
  return <div style={{ margin: '8px 0' }}>
    {i.bici_errore && <p className="small" style={{ color: 'var(--orange-ink)' }}>Bici non inviata a intervals.icu: {i.bici_errore}</p>}
    {!brief && i.mywhoosh_errore && <p className="small" style={{ color: 'var(--orange-ink)' }}>Rulli non inviati a MyWhoosh: {i.mywhoosh_errore}</p>}
    <Button size="sm" variant="tinted" disabled={!!busy} onClick={run('send', () => decideAllena(p.id, 'invia'))}>{busy ? 'Invio…' : 'Riprova l’invio'}</Button>
  </div>
}

export function WeekSheet({ id, close }) {
  const c = useAllena()
  const workouts = useStore(s => s.S.workouts)
  const { busy, run } = useJobs()
  const p = c?.week?.proposte.find(x => x.id === id)
  if (!p) return <><h3>Settimana</h3><p className="muted small">Questa settimana è stata sostituita o rifiutata.</p><Button variant="plain" onClick={close}>Fine</Button></>
  const open = p.stato === 'proposta'
  const approve = run('approva', async () => {
    await decideAllena(p.id, 'approva')
    const now = loadAllena()?.week?.proposte.find(x => x.id === p.id)
    toast(now?.stato === 'approvata' ? (now.invio?.bici_errore ? 'Approvata, ma la bici non è partita' : 'Settimana approvata') : 'Era già stata sostituita')
  })
  const refuse = run('rifiuta', async () => { await decideAllena(p.id, 'rifiuta'); close(); toast('Rifiutata. Chiedi al coach come la vuoi.') })
  return <>
    <h3>Settimana dal {long(p.lunedi)}</h3>
    <p className="muted small">{sum(p)}</p>
    <p style={{ whiteSpace: 'pre-line', margin: '10px 0' }}>{p.perche}</p>
    {p.avvisi.map(a => <p key={a} className="small" style={{ color: 'var(--orange-ink)' }}>{a}</p>)}
    <Trouble p={p} />
    {daysOf(p, { fatte: c.week.fatte, workouts }).map(d => <Section key={d.iso} title={day(d.iso, { weekday: 'long', day: 'numeric' })}>
      {!d.bici.length && !d.forza.length && <Row title={<span className="muted">Riposo</span>} />}
      {d.bici.map((s, i) => <div key={'b' + i}><BikeRow s={s} live={!open} />{s.descrizione && <p className="small muted" style={{ padding: '0 14px 10px' }}>{s.descrizione}</p>}</div>)}
      {d.forza.map((s, i) => <div key={'f' + i}><GymRow s={s} />
        <ul className="small muted" style={{ margin: 0, padding: '0 14px 10px 30px' }}>{s.esercizi.map((e, n) => <li key={n}>{e.nome || e.id} · {sets(e)}{e.note ? '. ' + e.note : ''}</li>)}</ul></div>)}
    </Section>)}
    {open ? <>
      <Button variant="primary" disabled={!!busy} onClick={approve}>{busy === 'approva' ? 'Approvo e invio…' : 'Approva la settimana'}</Button>
      <div style={{ height: 8 }} />
      <Button disabled={!!busy} onClick={refuse}>{busy === 'rifiuta' ? 'Un attimo…' : 'Rifiuta'}</Button>
      <p className="sect-f">Per cambiarla scrivi al coach: la versione nuova arriva qui.</p>
    </> : <Button variant="plain" onClick={close}>Fine</Button>}
  </>
}

/* Home, at the top: the proposal waiting for an answer. */
export function AllenaProposal() {
  const c = useAllena(), p = openProposal(c?.week)
  if (!p) return null
  return <div className="card tap-host">
    <CardHead icon="sparkles" eyebrow="Il coach ti propone" title={`Settimana dal ${long(p.lunedi)}`} sub={sum(p)} open={{ onClick: () => weekSheet(p.id), haspopup: 'dialog' }} action={<Icon name="chevronRight" className="chev" />} />
  </div>
}

/* Home, under the plan: what is left of the approved week. */
export function AllenaHome() {
  const c = useAllena()
  const workouts = useStore(s => s.S.workouts)
  if (!c?.week) return null
  const p = openProposal(c.week), a = activeWeek(c.week), today = todayISO()
  const rows = a ? daysOf(a, { fatte: c.week.fatte, workouts }).filter(d => d.iso >= today && (d.bici.length || d.forza.length)) : []
  if (p && !a && !c.error) return null
  return <div className="card">
      <CardHead icon="bike" tint="var(--blue)" title={a ? `Settimana dal ${long(a.lunedi)}` : 'Allena'}
        sub={a ? (rows.length ? null : 'Finita. Chiedi al coach la prossima.') : 'Nessuna settimana in programma. Chiedila al coach.'}
        action={<button type="button" className="iconbtn" aria-label={a ? 'Apri la settimana' : 'Apri Allena'} onClick={() => (a ? weekSheet(a.id) : allenaSheet())}><Icon name="chevronRight" className="chev" /></button>} />
      {a && <Trouble p={a} brief />}
      {rows.map(d => <div key={d.iso}>
        {d.bici.map((s, i) => <BikeRow key={'b' + i} s={s} when={d.iso === today ? 'oggi' : day(d.iso)} live />)}
        {d.forza.map((s, i) => <GymRow key={'f' + i} s={s} when={d.iso === today ? 'oggi' : day(d.iso)} />)}
      </div>)}
      {c.error && <p className="small" style={{ color: 'var(--orange-ink)', marginTop: 8 }}>{c.error}{c.at ? ` Ultimo aggiornamento: ${fmtAgo(c.at)}.` : ''}</p>}
  </div>
}
