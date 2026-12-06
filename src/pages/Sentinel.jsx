import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient.js'
import TopBar from '../components/TopBar.jsx'
import { formatNaira, formatDate, formatDateTime, lagosToday } from '../lib/format.js'

function Card({ title, children, right }) {
  return (
    <section className="bg-white rounded-md border border-navy-950/10 mb-6">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-navy-950/10">
        <h2 className="font-display font-bold text-navy-950">{title}</h2>
        {right}
      </div>
      <div className="p-5">{children}</div>
    </section>
  )
}

function Button({ children, tone = 'navy', ...props }) {
  const tones = {
    navy: 'bg-navy-900 text-white hover:bg-navy-800',
    gold: 'bg-gold-500 text-white hover:bg-gold-600',
    plain: 'bg-white border border-navy-950/20 text-navy-950 hover:bg-surface',
    danger: 'bg-white border border-bad/40 text-bad hover:bg-bad/5',
  }
  return (
    <button
      {...props}
      className={`text-sm font-medium px-4 py-2 rounded-md disabled:opacity-50 disabled:cursor-not-allowed ${tones[tone]}`}
    >
      {children}
    </button>
  )
}

function Stat({ label, value, sub }) {
  return (
    <div className="rounded-md bg-surface px-4 py-3">
      <p className="text-xs text-navy-950/60">{label}</p>
      <p className="font-display font-bold text-lg text-navy-950">{value}</p>
      {sub && <p className="text-xs text-navy-950/50">{sub}</p>}
    </div>
  )
}

const RESULT_LABEL = { funded: 'Funded', not_funded: 'Not funded', unclear: 'Unclear', error: 'Error' }
const RESULT_CLASS = {
  funded: 'text-good',
  not_funded: 'text-navy-950/70',
  unclear: 'text-warn',
  error: 'text-bad',
}
const PHASE_LABEL = {
  canary: 'Sample attempted, waiting for the result',
  released: 'Released: whole bank is being debited',
  worked: 'Worked: most members collected',
  false_alarm: 'False alarm: held back, sentinels replaced',
}
const ROLE_LABEL = { sentinel: 'Sentinel', backup: 'Backup', high_risk: 'High-risk' }

export default function Sentinel() {
  const [settings, setSettings] = useState(null)
  const [today, setToday] = useState(null)
  const [members, setMembers] = useState([])
  const [banks, setBanks] = useState({})
  const [checks, setChecks] = useState([])
  const [spent, setSpent] = useState({ total: 0, count: 0 })
  const [suggest, setSuggest] = useState([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  // form
  const [start, setStart] = useState(lagosToday())
  const [days, setDays] = useState(2)
  const [live, setLive] = useState(false)
  const [amount, setAmount] = useState(250000)
  const [cap, setCap] = useState(20000)

  const load = useCallback(async () => {
    setErr('')
    const day = lagosToday()
    const [s, d, m, c] = await Promise.all([
      supabase.from('sentinel_settings').select('*').maybeSingle(),
      supabase.from('sentinel_days').select('*').eq('day', day).maybeSingle(),
      supabase.from('sentinel_members').select('role,priority,active,member_id,member:members(ogfza_member_id,full_name)').order('role').order('priority'),
      supabase
        .from('sentinel_checks')
        .select('id,checked_at,result,amount,cost_naira,purpose,member:members(ogfza_member_id,full_name)')
        .in('purpose', ['sentinel', 'highrisk', 'watch'])
        .order('checked_at', { ascending: false })
        .limit(60),
    ])
    if (s.error) { setErr(s.error.message); setLoading(false); return }
    setSettings(s.data)
    setToday(d.data ?? null)
    setMembers(m.data ?? [])
    setChecks(c.data ?? [])
    if (s.data) {
      setAmount(Number(s.data.check_amount_naira))
      setCap(Number(s.data.spend_cap_naira))
      // Money spent on engine checks since the armed period began.
      let q = supabase.from('sentinel_checks').select('cost_naira').in('purpose', ['sentinel', 'highrisk', 'watch'])
      if (s.data.armed_from) q = q.gte('checked_at', new Date(Date.parse(s.data.armed_from + 'T00:00:00Z') - 3600_000).toISOString())
      const { data: sp } = await q
      setSpent({ total: (sp ?? []).reduce((t, r) => t + Number(r.cost_naira || 0), 0), count: (sp ?? []).length })
    }
    const { data: sg } = await supabase.rpc('sentinel_suggestions')
    setSuggest(sg ?? [])
    const ids = (m.data ?? []).map((x) => x.member_id)
    if (ids.length) {
      const { data: mds } = await supabase.from('mandates').select('member_id,bank_name').in('member_id', ids).eq('ready_to_debit', true)
      setBanks(Object.fromEntries((mds ?? []).map((x) => [x.member_id, x.bank_name])))
    }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  async function setMode(armed) {
    setErr(''); setMsg('')
    if (armed && live) {
      const ok = window.confirm(
        `Switch the sentinel engine to LIVE for ${days} day(s) from ${formatDate(start)}?\n\nOnce a bank's sentinels show funds, real debits will be attempted for that bank's members.`
      )
      if (!ok) return
    }
    setBusy(true)
    const { error } = await supabase.rpc('sentinel_set_mode', {
      p_armed: armed, p_dry_run: !live, p_start: start, p_days: Number(days),
      p_amount: Number(amount), p_cap: Number(cap),
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setMsg(armed ? 'Sentinel engine is armed.' : 'Sentinel engine is switched off.')
    load()
  }

  const todayD = lagosToday()
  const expired = settings?.armed && settings.armed_until && todayD > settings.armed_until
  const waiting = settings?.armed && settings.armed_from && todayD < settings.armed_from
  let status = 'Off'
  let statusTone = 'text-navy-950/70'
  if (settings?.armed && !expired) {
    status = waiting ? 'Armed, waiting for the start date' : 'Armed'
    status += settings.dry_run ? ' (practice run)' : ' (LIVE)'
    statusTone = settings.dry_run ? 'text-warn' : 'text-good'
  } else if (expired) {
    status = 'Window ended (switches off tonight)'
  }

  const triggers = today?.bank_triggers ?? {}
  const triggerBanks = Object.keys(triggers)

  return (
    <>
      <TopBar
        title="Payday sentinel engine"
        description="Watches a few sentinel accounts for the salary credit, then starts debits for each bank once its own sentinels show funds. Switch it on for payday only: it turns itself off when the window ends."
      />
      <div className="px-4 md:px-8 pb-12 max-w-5xl">
        {loading && <p className="text-sm text-navy-950/60">Loading…</p>}
        {err && <p className="text-sm text-bad mb-4">{err}</p>}
        {msg && <p className="text-sm text-good mb-4">{msg}</p>}

        {settings && (
          <>
            <Card title="Status">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <Stat label="Engine" value={<span className={statusTone}>{status}</span>} />
                <Stat
                  label="Armed days"
                  value={settings.armed_from ? `${formatDate(settings.armed_from)} to ${formatDate(settings.armed_until)}` : 'None set'}
                />
                <Stat label="Check amount" value={formatNaira(settings.check_amount_naira)} sub="a sentinel is funded at or above this" />
                <Stat
                  label="Spent on checks"
                  value={`₦${spent.total.toFixed(2)}`}
                  sub={`${spent.count} checks, cap ${formatNaira(settings.spend_cap_naira)}`}
                />
              </div>
              <div className="mt-4 text-sm text-navy-950/80">
                <p className="font-medium text-navy-950 mb-1">Today</p>
                {triggerBanks.length === 0 ? (
                  <p>No bank has triggered yet today.</p>
                ) : (
                  <ul className="list-disc pl-5">
                    {triggerBanks.map((b) => {
                      const t = triggers[b]
                      const phase = typeof t === 'string' ? 'released' : t.phase
                      const at = typeof t === 'string' ? t : t.at
                      return (
                        <li key={b}>
                          {b}: {PHASE_LABEL[phase] ?? phase} (triggered {formatDateTime(at)}
                          {t.note ? `, ${t.note}` : ''})
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </Card>

            <Card title="Switch">
              <div className="grid md:grid-cols-4 gap-4">
                <label className="text-sm">
                  <span className="block text-navy-950/70 mb-1">Start date</span>
                  <input type="date" min={todayD} value={start} onChange={(e) => setStart(e.target.value)}
                    className="w-full border border-navy-950/20 rounded-md px-3 py-2" />
                </label>
                <label className="text-sm">
                  <span className="block text-navy-950/70 mb-1">Number of days (max 3)</span>
                  <select value={days} onChange={(e) => setDays(e.target.value)}
                    className="w-full border border-navy-950/20 rounded-md px-3 py-2">
                    <option value={1}>1 day</option>
                    <option value={2}>2 days</option>
                    <option value={3}>3 days</option>
                  </select>
                </label>
                <label className="text-sm">
                  <span className="block text-navy-950/70 mb-1">Check amount (₦)</span>
                  <input type="number" min={200} step={1000} value={amount} onChange={(e) => setAmount(e.target.value)}
                    className="w-full border border-navy-950/20 rounded-md px-3 py-2" />
                </label>
                <label className="text-sm">
                  <span className="block text-navy-950/70 mb-1">Spending cap (₦)</span>
                  <input type="number" min={0} step={1000} value={cap} onChange={(e) => setCap(e.target.value)}
                    className="w-full border border-navy-950/20 rounded-md px-3 py-2" />
                </label>
              </div>
              <div className="mt-4 space-y-2 text-sm">
                <label className="flex items-start gap-2">
                  <input type="radio" checked={!live} onChange={() => setLive(false)} className="mt-1" />
                  <span><b>Practice run</b>: the checks are real and cost ₦10.75 each, but no debit is attempted. The normal debit slots keep running as usual.</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="radio" checked={live} onChange={() => setLive(true)} className="mt-1" />
                  <span><b>Live</b>: when a bank's sentinels show funds, that bank's members are debited. The normal 10:00 and 18:00 slots are replaced; 14:00 and 21:00 stay as a fallback for banks that have not triggered.</span>
                </label>
              </div>
              <div className="mt-5 flex flex-wrap gap-3">
                <Button tone="gold" disabled={busy} onClick={() => setMode(true)}>
                  {settings.armed ? 'Update and arm' : 'Arm the engine'}
                </Button>
                <Button tone="danger" disabled={busy || !settings.armed} onClick={() => setMode(false)}>
                  Switch off now
                </Button>
              </div>
              <p className="text-xs text-navy-950/50 mt-3">
                The engine only works between 05:00 and 21:59 Lagos time. It switches itself off at 22:30 on the last armed day. A start date in the future arms it in advance.
              </p>
            </Card>

            <Card title="Sentinels and others">
              {members.length === 0 ? (
                <p className="text-sm text-navy-950/60">No sentinels set up.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-navy-950/60">
                        <th className="py-2 pr-4 font-medium">Member</th>
                        <th className="py-2 pr-4 font-medium">Bank</th>
                        <th className="py-2 pr-4 font-medium">Role</th>
                        <th className="py-2 font-medium">Active</th>
                      </tr>
                    </thead>
                    <tbody>
                      {members.map((r) => (
                        <tr key={r.member_id + r.role} className="border-t border-navy-950/10">
                          <td className="py-2 pr-4">{r.member?.full_name} <span className="text-navy-950/40">({r.member?.ogfza_member_id})</span></td>
                          <td className="py-2 pr-4">{banks[r.member_id] ?? '—'}</td>
                          <td className="py-2 pr-4">{ROLE_LABEL[r.role] ?? r.role}</td>
                          <td className="py-2">{r.active ? 'Yes' : 'No'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-xs text-navy-950/50 mt-3">
                Only a yes or no answer is asked of the bank ("does the account hold at least the check amount?"). No member's actual balance is read. To add or remove sentinels, backups or high-risk members, ask the developer.
              </p>
            </Card>

            <Card title="Suggested sentinels for the next cycle">
              {suggest.length === 0 ? (
                <p className="text-sm text-navy-950/60">Nothing yet. After a live run, the members debited earliest at each bank are listed here as candidates.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-navy-950/60">
                        <th className="py-2 pr-4 font-medium">Bank</th>
                        <th className="py-2 pr-4 font-medium">Member</th>
                        <th className="py-2 font-medium">First debited</th>
                      </tr>
                    </thead>
                    <tbody>
                      {suggest.filter((x) => x.rank <= 5).map((x) => (
                        <tr key={x.ogfza_member_id} className="border-t border-navy-950/10">
                          <td className="py-2 pr-4">{x.bank}</td>
                          <td className="py-2 pr-4">{x.full_name} <span className="text-navy-950/40">({x.ogfza_member_id})</span></td>
                          <td className="py-2">{formatDateTime(x.first_paid)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-xs text-navy-950/50 mt-3">The earliest members debited are the proven early-funded accounts. Tell the developer which ones to make sentinels; nothing changes without your approval.</p>
            </Card>

            <Card title="Recent checks" right={<Button tone="plain" onClick={load}>Refresh</Button>}>
              {checks.length === 0 ? (
                <p className="text-sm text-navy-950/60">No checks yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-navy-950/60">
                        <th className="py-2 pr-4 font-medium">When</th>
                        <th className="py-2 pr-4 font-medium">Member</th>
                        <th className="py-2 pr-4 font-medium">Result</th>
                        <th className="py-2 pr-4 font-medium">Amount</th>
                        <th className="py-2 font-medium">Cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {checks.map((c) => (
                        <tr key={c.id} className="border-t border-navy-950/10">
                          <td className="py-2 pr-4 whitespace-nowrap">{formatDateTime(c.checked_at)}</td>
                          <td className="py-2 pr-4">{c.member?.full_name}</td>
                          <td className={`py-2 pr-4 font-medium ${RESULT_CLASS[c.result] ?? ''}`}>{RESULT_LABEL[c.result] ?? c.result}</td>
                          <td className="py-2 pr-4">{formatNaira(c.amount)}</td>
                          <td className="py-2">₦{Number(c.cost_naira || 0).toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </>
        )}
      </div>
    </>
  )
}
