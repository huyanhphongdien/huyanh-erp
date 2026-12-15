// ============================================================================
// App bảo vệ đi tuần tra — /m/bao-ve  (và /m/bao-ve/diem/<mã tem> khi quét bằng camera của máy)
// Vòng đang đi → quét tem từng điểm → Bình thường / Báo sự cố. Ghi vào máy trước, tự gửi khi có mạng.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import OpsQrScanner, { parseEquipCode } from '../OpsQrScanner'
import { useAuthStore } from '../../../stores/authStore'
import { usePatrolMe } from '../../../hooks/usePatrolMe'
import {
  patrolService, sha256Hex, dichLoiTuanTra,
  PATROL_KIND_LABELS, INCIDENT_STATUS_LABELS,
  type GuardState, type GuardRound, type GuardCheckpoint, type ScanResult,
} from '../../../services/patrolService'
import { fmtDateTime, fmtTime } from '../../../utils/format'
import { queueFlush, queueList, queuePut, queueRemove, type QueueItem } from './patrolQueue'
import { PointForm, IncidentForm, type Pos } from './PatrolForms'
import '../opsTheme.css'
import './patrol.css'

const SOM = 30 * 60_000      // được quét sớm 30 phút
const AN_HAN = 60 * 60_000   // quét trễ 60 phút vẫn tính (khớp fn_patrol_submit_scan)

type CachQuet = 'scan' | 'link' | 'manual'
interface Ctx { cp: GuardCheckpoint | null; token: string; method: CachQuet; photos: File[]; pos: Pos | null; at: string }
const CTX_RONG: Ctx = { cp: null, token: '', method: 'scan', photos: [], pos: null, at: '' }

const cacheKey = (emp: string) => `patrol_state_${emp}`
const readCache = (emp: string): GuardState | null => {
  try { return JSON.parse(localStorage.getItem(cacheKey(emp)) || 'null') } catch { return null }
}

/** Vòng đang phải đi (còn hạn trước, rồi tới vòng trong ân hạn); không có thì vòng kế tiếp. */
function chonVong(rounds: GuardRound[], now: number): GuardRound | null {
  const t = (s: string) => new Date(s).getTime()
  const mo = rounds
    .filter(r => r.status !== 'done' && now >= t(r.due_at) - SOM && now <= t(r.deadline_at) + AN_HAN)
    .sort((a, b) => Number(now > t(a.deadline_at)) - Number(now > t(b.deadline_at)) || t(a.due_at) - t(b.due_at))
  return mo[0] ?? rounds.filter(r => t(r.due_at) > now).sort((a, b) => t(a.due_at) - t(b.due_at))[0] ?? null
}

const conLai = (ms: number) => {
  const p = Math.round(ms / 60_000)
  return p >= 60 ? `${Math.floor(p / 60)} giờ ${p % 60} phút` : `${p} phút`
}

export default function PatrolApp() {
  const { user, logout } = useAuthStore()
  const owner = user?.employee_id || ''
  const nav = useNavigate()
  const loc = useLocation()
  const tokenUrl = (useParams()['*'] || '').match(/^diem\/([A-Za-z0-9]+)/)?.[1]
  const screen = (loc.state as { pt?: string } | null)?.pt || 'home'

  const [state, setState] = useState<GuardState | null>(() => readCache(owner))
  const [loadError, setLoadError] = useState<string | null>(null)
  const patrolMe = usePatrolMe(!!loadError)   // chỉ cần khi không vào được app: có được mời sang trang quản lý không
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [tab, setTab] = useState<'tuan' | 'su'>('tuan')
  const [ctx, setCtx] = useState<Ctx>(CTX_RONG)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const stateRef = useRef(state)
  stateRef.current = state

  const open = useCallback((pt: string, replace = false) => nav('/m/bao-ve', { state: { pt }, replace }), [nav])
  const close = useCallback(() => nav('/m/bao-ve', { replace: true }), [nav])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 4500)
    return () => clearTimeout(t)
  }, [toast])

  const load = useCallback(async (): Promise<GuardState | null> => {
    try {
      const s = await patrolService.guardState()
      setState(s); setLoadError(null); stateRef.current = s
      try { localStorage.setItem(cacheKey(owner), JSON.stringify(s)) } catch { /* đầy bộ nhớ: bỏ qua */ }
      return s
    } catch (e) {
      setLoadError(dichLoiTuanTra(e, 'Không tải được lịch tuần tra'))
      if (String((e as { message?: string })?.message).includes('PATROL_NOT_GUARD')) {
        setState(null); localStorage.removeItem(cacheKey(owner))
      }
      return stateRef.current
    }
  }, [owner])

  const baoKetQua = (r: ScanResult) => setToast(
    `✓ Đã ghi ${r.checkpoint_name}${r.total_points ? ` — ${r.done_points}/${r.total_points} điểm` : ' (ngoài lịch)'}`
    + (r.out_of_range && r.distance_m != null ? ` · ⚠ cách điểm ${r.distance_m} m` : ''))

  const sync = useCallback(async () => {
    if (!owner) return
    const res = await queueFlush(owner)
    setQueue(await queueList(owner))
    if (res.sent.length || res.incidents) await load()
    return res
  }, [owner, load])

  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')
    const prev = link?.getAttribute('href') || '/manifest.json'
    link?.setAttribute('href', '/manifest-patrol.json')
    return () => { link?.setAttribute('href', prev) }
  }, [])

  useEffect(() => {
    if (!owner) return
    load()
    sync().catch(() => { /* lần sau gửi */ })
    const lai = () => { if (document.visibilityState === 'visible') { setNow(Date.now()); sync().then(load).catch(() => {}) } }
    const t = setInterval(() => { setNow(Date.now()); sync().catch(() => {}) }, 30_000)
    window.addEventListener('online', lai)
    document.addEventListener('visibilitychange', lai)
    return () => { clearInterval(t); window.removeEventListener('online', lai); document.removeEventListener('visibilitychange', lai) }
  }, [owner, load, sync])

  /** Đọc được mã tem (quét trong app hoặc mở bằng camera máy) → mở màn xác nhận điểm */
  const nhanMa = useCallback(async (token: string, method: CachQuet) => {
    const hash = await sha256Hex(token)
    let cp = stateRef.current?.checkpoints.find(c => c.token_hash === hash)
    if (!cp) cp = (await load())?.checkpoints.find(c => c.token_hash === hash)   // điểm mới khai
    if (!cp) { setToast('Tem này không phải điểm tuần tra của nhà máy bạn'); close(); return }
    setCtx({ ...CTX_RONG, cp, token, method, at: new Date().toISOString() })
    open('point', true)
  }, [load, open, close])

  const daMoLink = useRef(false)
  useEffect(() => {
    if (!tokenUrl || !owner || daMoLink.current) return
    daMoLink.current = true
    nhanMa(parseEquipCode(tokenUrl) || '', 'link')
  }, [tokenUrl, owner, nhanMa])

  const onDetect = useCallback((code: string, goTay?: boolean) => { nhanMa(code, goTay ? 'manual' : 'scan') }, [nhanMa])

  // ── Ghi ──
  async function xepLuotQuet(status: 'ok' | 'issue', note: string, photos: File[], pos: Pos | null) {
    const id = crypto.randomUUID()
    await queuePut({
      key: id, type: 'scan', owner, facility_id: state!.guard.facility_id, createdAt: Date.now(),
      payload: { id, token: ctx.token, scanned_at: ctx.at, status, note, photos: [], method: ctx.method, ...pos },
      photos, uploaded: [], checkpoint_id: ctx.cp!.id, label: `${ctx.cp!.code} · ${ctx.cp!.name}`,
    })
    return id
  }

  /** Ghi vào máy rồi gửi ngay. Thông báo xét đúng các mục VỪA ghi: còn nằm trong máy thì không được báo "đã gửi". */
  async function ghi(viec: () => Promise<string[]>, daGui: string, laSuCo = false) {
    setBusy(true)
    try {
      const keys = await viec()
      close()
      const res = await sync()
      const conLai = (await queueList(owner)).find(i => keys.includes(i.key))
      if (conLai) setToast(`Đã lưu trên máy, CHƯA gửi — ${conLai.error || res?.error || 'sẽ tự gửi khi có mạng'}`)
      else if (!laSuCo && res?.sent.length) baoKetQua(res.sent[res.sent.length - 1])
      else setToast(daGui)
    } catch (e) {
      setToast(dichLoiTuanTra(e, 'Không lưu được vào máy'))
    } finally { setBusy(false) }
  }

  const xacNhan = (v: { note: string; photos: File[]; pos: Pos | null }) =>
    ghi(async () => [await xepLuotQuet('ok', v.note, v.photos, v.pos)], '✓ Đã ghi điểm')

  const guiSuCo = (v: Parameters<React.ComponentProps<typeof IncidentForm>['onSubmit']>[0]) =>
    ghi(async () => {
      // Báo từ màn điểm: ghi luôn lượt quét (có bất thường) rồi mới tới sự cố
      const scanId = ctx.cp ? await xepLuotQuet('issue', v.description, [], ctx.pos ?? v.pos) : null
      const id = crypto.randomUUID()
      await queuePut({
        key: id, type: 'incident', owner, facility_id: state!.guard.facility_id, createdAt: Date.now() + 1,
        payload: {
          id, scan_id: scanId, checkpoint_id: v.checkpoint_id, kind: v.kind, severity: v.severity,
          description: v.description, photos: [], reported_at: new Date().toISOString(), ...(v.pos && { lat: v.pos.lat, lng: v.pos.lng }),
        },
        photos: v.photos, uploaded: [], label: `Sự cố: ${PATROL_KIND_LABELS[v.kind]}`,
      })
      return scanId ? [scanId, id] : [id]
    }, '✓ Đã gửi báo cáo sự cố', true)

  const dangXuat = async () => {
    const hoi = queue.length
      ? `Còn ${queue.length} mục chưa gửi. Mục vẫn nằm trên máy, đăng nhập lại tài khoản này để gửi. Đăng xuất?`
      : 'Đăng xuất?'
    if (!window.confirm(hoi)) return
    await logout()
    nav('/login', { replace: true })
  }

  // ── Vẽ ──
  const appbar = (title: string, sub: string, back?: boolean) => (
    <div className="ops-appbar">
      {back
        ? <button type="button" className="pt-back" onClick={close} aria-label="Quay lại">←</button>
        : <div className="ops-av">🛡</div>}
      <div><div className="ops-tt">{title}</div><div className="ops-su">{sub}</div></div>
      {!back && <div className="ops-r"><button type="button" className="ops-bell" style={{ fontSize: 13, fontWeight: 700 }} onClick={dangXuat}>Thoát</button></div>}
    </div>
  )
  const toastEl = toast && <div className="pt-toast" role="status">{toast}</div>

  if (!state) {
    return (
      <div className="ops-root pt-root">
        {appbar('Tuần tra', user?.full_name || '')}
        <div className="ops-body">
          {loadError
            ? <div className="ops-empty"><div className="em">🛡</div><div className="et">{loadError}</div>
                <button type="button" className="ops-btn o" style={{ marginTop: 14 }} onClick={() => load()}>Thử lại</button>
                {patrolMe.data?.is_manager && <button type="button" className="ops-btn o" style={{ marginTop: 8 }} onClick={() => nav('/security/patrol')}>Sang trang quản lý tuần tra</button>}
              </div>
            : <><div className="ops-skel" /><div className="ops-skel" /></>}
        </div>
      </div>
    )
  }

  if (screen === 'scan') {
    return <OpsQrScanner onDetect={onDetect} onClose={close} title="Quét tem điểm tuần tra" hint="Camera không đọc được thì gõ mã in dưới tem" placeholder="Mã trên tem" />
  }

  const vong = chonVong(state.rounds, now)

  if (screen === 'point' && ctx.cp) {
    const cuaVong = vong?.points.some(p => p.checkpoint_id === ctx.cp!.id) && now >= new Date(vong.due_at).getTime() - SOM
    return (
      <div className="ops-root pt-root">
        {appbar('Tại điểm tuần tra', state.guard.facility_name, true)}
        <div className="ops-body"><div className="ops-inner">
          <PointForm key={ctx.at} checkpoint={ctx.cp} roundName={cuaVong ? `${vong!.name} · vòng ${fmtTime(vong!.due_at)}` : null} busy={busy}
            onOk={xacNhan}
            onIssue={v => { setCtx(c => ({ ...c, photos: v.photos, pos: v.pos })); open('incident', true) }} />
        </div></div>
        {toastEl}
      </div>
    )
  }

  if (screen === 'incident') {
    return (
      <div className="ops-root pt-root">
        {appbar('Báo sự cố', state.guard.facility_name, true)}
        <div className="ops-body"><div className="ops-inner">
          <IncidentForm checkpoint={ctx.cp} checkpoints={state.checkpoints} initialPhotos={ctx.photos} busy={busy} onSubmit={guiSuCo} />
        </div></div>
        {toastEl}
      </div>
    )
  }

  const cpById = new Map(state.checkpoints.map(c => [c.id, c]))
  const choGui = (cpId: string, r: GuardRound) => queue.find(q => q.type === 'scan' && !q.error && q.checkpoint_id === cpId
    && q.createdAt >= new Date(r.due_at).getTime() - SOM && q.createdAt <= new Date(r.deadline_at).getTime() + AN_HAN)
  const daQuet = vong ? vong.points.filter(p => p.scanned_at || choGui(p.checkpoint_id, vong)).length : 0
  const tre = vong ? now - new Date(vong.deadline_at).getTime() : 0
  const chuaToi = vong ? new Date(vong.due_at).getTime() - SOM > now : false

  return (
    <div className="ops-root pt-root">
      {appbar(state.guard.full_name, `Bảo vệ · ${state.guard.facility_name}`)}
      <div className="ops-body pt-body"><div className="ops-inner">
        {queue.filter(q => !q.error).length > 0 && (
          <div className="pt-banner">⏳ {queue.filter(q => !q.error).length} mục chờ gửi — tự gửi khi có mạng
            <button type="button" onClick={() => sync().then(r => r?.error && setToast(r.error))}>Gửi ngay</button>
          </div>
        )}
        {queue.filter(q => q.error).map(q => (
          <div key={q.key} className="pt-banner red">{q.label}: {q.error}
            <button type="button" onClick={() => queueRemove(q.key).then(() => queueList(owner)).then(setQueue)}>Bỏ</button>
          </div>
        ))}
        {loadError && <div className="pt-banner">Đang hiện lịch đã lưu trên máy. {loadError}</div>}

        {tab === 'tuan' && (
          <>
            {vong ? (
              <div className="ops-card">
                <div className="ops-rw">
                  <div className="ops-lbl">{vong.name}</div>
                  <span className={`ops-chip ${chuaToi ? 'mut' : tre > 0 ? 'red' : 'lime'}`}>
                    {chuaToi ? 'Vòng kế tiếp' : tre > 0 ? `Trễ ${conLai(tre)}` : `Còn ${conLai(-tre)}`}
                  </span>
                </div>
                <div className="ops-rw">
                  <div className="ops-big">{daQuet}/{vong.points.length}</div>
                  <div className="ops-sm">Vòng {fmtTime(vong.due_at)} · hạn {fmtTime(vong.deadline_at)}</div>
                </div>
              </div>
            ) : (
              <div className="ops-card"><div className="ops-mid">Không có vòng nào sắp tới</div><div className="ops-sm">Vẫn quét được tem — lượt quét ghi là ngoài lịch.</div></div>
            )}

            <button type="button" className="ops-btn l pt-big" onClick={() => { setCtx(CTX_RONG); open('scan') }}>📷 Quét tem điểm</button>
            <button type="button" className="ops-btn o pt-danger" onClick={() => { setCtx(CTX_RONG); open('incident') }}>⚠ Báo sự cố</button>

            {vong?.points.map((p, i) => {
              const cp = cpById.get(p.checkpoint_id)
              const cho = !p.scanned_at && choGui(p.checkpoint_id, vong)
              const xong = !!p.scanned_at || !!cho
              return (
                <div key={p.checkpoint_id} className={`ops-pt${xong ? ' done' : ''}`}>
                  <div className="ops-ptn">{xong ? '✓' : i + 1}</div>
                  <div>
                    <div className="ops-ptt">{cp ? `${cp.code} · ${cp.name}` : 'Điểm đã tắt'}</div>
                    <div className="ops-ptm">{p.scanned_at ? `Đã quét ${fmtTime(p.scanned_at)}` : cho ? 'Đã quét — chờ gửi' : 'Chưa quét'}</div>
                  </div>
                </div>
              )
            })}

            {state.rounds.filter(r => r.id !== vong?.id).length > 0 && <div className="ops-sh">Các vòng khác</div>}
            {state.rounds.filter(r => r.id !== vong?.id).map(r => {
              const n = r.points.filter(p => p.scanned_at).length
              const qua = new Date(r.deadline_at).getTime() < now
              return (
                <div key={r.id} className="ops-card ops-rw">
                  <div><div className="ops-ptt">{fmtDateTime(r.due_at)}</div><div className="ops-sm">{r.name}</div></div>
                  <span className={`ops-chip ${n >= r.points.length ? 'ok' : qua ? 'red' : 'mut'}`}>
                    {n >= r.points.length ? 'Đủ điểm' : qua ? `${n}/${r.points.length} điểm` : 'Chưa tới giờ'}
                  </span>
                </div>
              )
            })}
          </>
        )}

        {tab === 'su' && (
          <>
            <div className="ops-sh">Sự cố bạn đã báo (7 ngày)</div>
            {state.my_incidents.length === 0 && <div className="ops-sm">Chưa báo sự cố nào.</div>}
            {state.my_incidents.map(i => (
              <div key={i.id} className="ops-card">
                <div className="ops-rw">
                  <div className="ops-ptt">#{i.so} {PATROL_KIND_LABELS[i.kind]}</div>
                  <span className={`ops-chip ${i.status === 'da_xu_ly' ? 'ok' : 'amb'}`}>{INCIDENT_STATUS_LABELS[i.status]}</span>
                </div>
                <div className="ops-sm">{fmtDateTime(i.reported_at)}{i.handle_note ? ` · ${i.handle_note}` : ''}</div>
              </div>
            ))}
            <div className="ops-sh">Lượt quét của bạn (36 giờ)</div>
            {state.my_scans.length === 0 && <div className="ops-sm">Chưa có lượt quét nào.</div>}
            {state.my_scans.map(s => (
              <div key={s.id} className="ops-card ops-rw">
                <div>
                  <div className="ops-ptt">{cpById.get(s.checkpoint_id)?.name ?? 'Điểm đã tắt'}</div>
                  <div className="ops-sm">{fmtDateTime(s.scanned_at)}{s.out_of_range && s.distance_m != null ? ` · cách điểm ${s.distance_m} m` : ''}</div>
                </div>
                <span className={`ops-chip ${s.status === 'issue' ? 'red' : 'ok'}`}>{s.status === 'issue' ? 'Bất thường' : 'Bình thường'}</span>
              </div>
            ))}
          </>
        )}
      </div></div>

      <nav className="ops-botnav">
        {([['tuan', '🛡', 'Tuần tra'], ['su', '🕘', 'Lịch sử']] as const).map(([k, ico, label]) => (
          <button key={k} type="button" className={`it${tab === k ? ' on' : ''}`} onClick={() => setTab(k)}>
            <span className="ico">{ico}</span>{label}
          </button>
        ))}
      </nav>
      {toastEl}
    </div>
  )
}
