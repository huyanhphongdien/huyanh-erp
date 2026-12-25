// ============================================================================
// /monitoring/lo-dot — Giám sát lò đốt / Apron, xem được ở mọi nơi.
// Người xem: minhld + danh sách minhld cấp (tab "Phân quyền", chỉ minhld thấy) — luật ở DB.
// Số do máy đọc PLC trong mạng nội bộ nhà máy (apps/lo-monitor) đẩy lên mỗi 2 giây.
// CHỈ XEM — ERP không gửi được lệnh nào xuống lò. Bảng + luật: docs/migrations/lo_monitor_p1.sql, p2_phan_quyen.sql
// Giao diện tối kiểu phòng điều khiển (loMonitor.css) — cùng tông với màn tại nhà máy.
// ============================================================================
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ConfigProvider, Segmented, Select, Tabs, Tooltip, theme as antdTheme } from 'antd'
import LoPhanQuyen from './LoPhanQuyen'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RTooltip, ResponsiveContainer } from 'recharts'
import { useIsPhone } from '../../hooks/useIsPhone'
import PageState from '../../components/common/PageState'
import { useLoMe } from '../../hooks/useLoMe'
import { loMonitorService, loiThietBi, LO_STALE_SEC, type LoLive, type LoQuat, type LoTag } from '../../services/loMonitorService'
import { fmtDateTime, fmtNum } from '../../utils/format'
import { palette } from '../../theme/palette'
import './loMonitor.css'

// màu đường biểu đồ trên nền tối: cam lò trước, rồi các màu sáng dễ phân biệt
const SERIES_COLORS = ['#ff8a3d', '#43b58a', '#5ab0ff', '#f2b84b', '#c792ea', '#3ddc84', '#ff6b8b', '#9fb3aa']
const DARK_THEME = {
  algorithm: antdTheme.darkAlgorithm,
  token: { colorPrimary: '#43b58a', colorBgContainer: '#182621', colorBgElevated: '#182621', colorBorder: '#24362f' },
}

const RANGES = [
  { value: '2h', label: '2 giờ', sec: 2 * 3600 },
  { value: '12h', label: '12 giờ', sec: 12 * 3600 },
  { value: '24h', label: '24 giờ', sec: 24 * 3600 },
  { value: '7d', label: '7 ngày', sec: 7 * 86400 },
  { value: '30d', label: '30 ngày', sec: 30 * 86400 },
] as const
type RangeKey = (typeof RANGES)[number]['value']
const DEFAULT_KEYS = ['burnerT', 'f1rt', 'f2rt', 'f3rt', 'f4rt']
const LUU_KEYS = 'lo_monitor_chart_keys'

const gio = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'

/** Số hiển thị: null → '—' */
function so(v: number | boolean | null | undefined, d = 1): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'boolean') return v ? 'Có' : 'Không'
  return fmtNum(v, d)
}
const kep = (x: number | null) => Math.max(0, Math.min(100, x ?? 0))

/** Ba quạt làm nguội: máy đọc PLC còn gọi theo công suất (nhãn của dự án Kepware cũ). Chủ nhà máy xác nhận 23/12/2026:
 *  30HP = F1 Cooling · 100HP = F2 Cooling · 10HP = F3 Cooling. ERP đổi tên theo MÃ quạt (mã giữ nguyên nên lịch sử vẫn liền),
 *  xếp F1 → F3 và bỏ dấu "chưa rõ". tags.js của máy đọc đã sửa cùng tên; khi máy đọc chạy lại, meta tự mang tên mới. */
const QUAT_COOLING: Record<string, { nhan: string; thuTu: number }> = {
  Q30: { nhan: 'F1 Cooling', thuTu: 1 },
  Q100: { nhan: 'F2 Cooling', thuTu: 2 },
  Q10: { nhan: 'F3 Cooling', thuTu: 3 },
}

/** Quạt để vẽ: quạt lò giữ thứ tự máy đọc gửi, ba quạt làm nguội xếp cuối theo F1 → F3. */
function quatHienThi(ds: LoQuat[]): LoQuat[] {
  return ds
    .map((q, i) => {
      const c = QUAT_COOLING[q.id]
      return { q: c ? { ...q, nhan: c.nhan, chac: true } : q, k: c ? 1000 + c.thuTu : i }
    })
    .sort((a, b) => a.k - b.k)
    .map((x) => x.q)
}

/** Tên + đơn vị hiển thị của một thẻ. Tên do máy đọc PLC gửi lên (meta.tags); ERP sửa lại những thẻ mà máy đọc đặt tên sai:
 *  f1wt..f4wt là NHIỆT ĐỘ CÀI vùng °C (chương trình PLC ghi chú "SET NHIỆT ĐỘ F1–F4"), không phải "lệnh mở %";
 *  thẻ của ba quạt làm nguội đổi "Quạt 10HP · …" thành "Quạt F3 Cooling · …" (xem QUAT_COOLING). */
function nhanTag(t: LoTag): { ten: string; dv: string } {
  const m = /^f([1-4])wt$/.exec(t.key)
  if (m) return { ten: `Van F${m[1]} · nhiệt độ cài`, dv: '°C' }
  const c = t.quat ? QUAT_COOLING[t.quat] : undefined
  if (c) return { ten: t.ten.replace(/^Quạt .+? ·/, `Quạt ${c.nhan} ·`), dv: t.dv }
  return { ten: t.ten, dv: t.dv }
}

export default function LoMonitorPage() {
  const me = useLoMe()
  const viewer = !!me.data?.viewer
  const admin = !!me.data?.admin
  const [params, setParams] = useSearchParams()
  const tab = admin && params.get('tab') === 'phan-quyen' ? 'phan-quyen' : 'theo-doi'

  const live = useQuery({
    queryKey: ['lo-live'],
    queryFn: () => loMonitorService.live(),
    enabled: viewer,
    refetchInterval: 2000,
    refetchIntervalInBackground: false,
  })

  // đồng hồ 1 giây để "x giây trước" và trạng thái mất tín hiệu tự cập nhật
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])

  const d = live.data
  const ageSec = d ? Math.max(0, Math.round((now - new Date(d.received_at).getTime()) / 1000)) : null
  const stale = ageSec === null || ageSec > LO_STALE_SEC

  return (
    <div className="p-2 sm:p-4 max-w-[1500px]">
      <PageState loading={me.isLoading || (viewer && live.isLoading)} error={me.error ?? live.error}
        onRetry={() => { me.refetch(); live.refetch() }}
        empty={!viewer || (!d && !admin)}
        emptyText={!viewer ? 'Màn này chỉ dành cho người được cấp quyền. Cần xem thì liên hệ quản trị hệ thống.' : 'Chưa nhận được số nào từ máy đọc tại nhà máy.'}>
        {admin && (
          <Tabs activeKey={tab} onChange={(k) => setParams(k === 'theo-doi' ? {} : { tab: k })} className="mb-1"
            items={[{ key: 'theo-doi', label: 'Theo dõi' }, { key: 'phan-quyen', label: 'Phân quyền' }]} />
        )}
        {tab === 'phan-quyen' ? <LoPhanQuyen /> : !d ? (
          <div className="p-8 text-center text-gray-500">Chưa nhận được số nào từ máy đọc tại nhà máy.</div>
        ) : (
          <ConfigProvider theme={DARK_THEME}>
            <div className="lom" style={{ '--brand': palette.brand } as CSSProperties}>
              <Dau live={d} ageSec={ageSec} stale={stale} now={now} />
              {stale && (
                <div className="lom-banner" role="alert">
                  <b>Mất tín hiệu</b> — số cuối nhận lúc {new Date(d.received_at).toLocaleString('vi-VN')}. Máy đọc tại nhà máy đang tắt,
                  mất mạng nội bộ hoặc mất Internet. Các số bên dưới là số CŨ, không phải tình trạng lò hiện tại.
                </div>
              )}
              {!stale && d.devices.plc && !d.devices.plc.ok && (
                <div className="lom-banner warn" role="alert">
                  <b>Máy đọc vẫn chạy nhưng không đọc được PLC lò{d.devices.plc.lastOk ? ` từ ${fmtDateTime(d.devices.plc.lastOk)}` : ''}</b>
                  {' '}— {loiThietBi(d.devices.plc.error)}. Kiểm dây mạng / nguồn tủ điện lò.
                </div>
              )}
              <Bang live={d} stale={stale} />
            </div>
          </ConfigProvider>
        )}
      </PageState>
    </div>
  )
}

// ── Thanh đầu: tên + trạng thái + giờ ──
function Dau({ live, ageSec, stale, now }: { live: LoLive; ageSec: number | null; stale: boolean; now: number }) {
  const sys = live.vals.systemRun
  return (
    <header className="lom-head">
      <h1>{live.ten || 'Giám sát lò đốt · Apron'}</h1>
      <span className="lom-pill"><span className={`lom-dot ${stale ? 'bad' : 'ok'}`} />{stale ? 'Mất tín hiệu' : 'Trực tiếp'}</span>
      {Object.entries(live.devices).map(([id, dv]) => (
        <Tooltip key={id} title={dv.ok ? `Đọc được lúc ${gio(dv.lastOk)}` : `Không đọc được: ${loiThietBi(dv.error)}`}>
          <span className="lom-pill"><span className={`lom-dot ${dv.ok ? 'ok' : 'bad'}`} />{dv.ten} · {dv.ok ? 'đang đọc' : 'chưa đọc được'}</span>
        </Tooltip>
      ))}
      <Tooltip title="Ý nghĩa cờ này chưa xác minh tại chỗ (có lúc báo chạy khi mọi quạt đều dừng)">
        <span className="lom-pill"><span className={`lom-dot ${sys === true ? 'ok' : ''}`} />Hệ thống · {sys === null || sys === undefined ? '—' : sys ? 'đang chạy' : 'dừng'}</span>
      </Tooltip>
      <span className="lom-sp" />
      <span className="lom-age">{ageSec === null ? '' : ageSec <= 3 ? 'cập nhật liên tục' : `cập nhật ${ageSec} giây trước`}</span>
      <span className="lom-clock">{new Date(now).toLocaleString('vi-VN', { hour12: false })}</span>
    </header>
  )
}

// ── Hình minh hoạ ──
function NgonLua({ on }: { on: boolean }) {
  return (
    <span className="lom-flamebox" aria-hidden="true">
      <svg className={`lom-flame${on ? ' on' : ''}`} viewBox="0 0 48 60">
        <path fill="currentColor" d="M24 2c2 10 14 16 14 32a14 14 0 0 1-28 0c0-8 5-13 7-19 2 5 1 9 4 11 1-9 2-16 3-24z" />
        <path className="core" fill={on ? '#ffd27a' : '#0c1411'} opacity={on ? 0.85 : 0.35}
          d="M24 30c1 5 7 7 7 14a7 7 0 0 1-14 0c0-4 3-6 4-9 1 2 1 4 2 5 0-4 1-7 1-10z" />
      </svg>
      {on && <><i className="lom-ember" /><i className="lom-ember" /><i className="lom-ember" /></>}
    </span>
  )
}

/** Số nhấp sáng mỗi khi giá trị đổi (key theo chữ → React gắn lại span → chạy lại hiệu ứng CSS) */
function Nhay({ text }: { text: string }) {
  return <span key={text} className="lom-flash">{text}</span>
}

/** Van bướm: đĩa nằm dọc = đóng, nằm ngang = mở hết; xoay theo độ mở thực */
function VanBuom({ pct }: { pct: number }) {
  const goc = 90 - pct * 0.9
  return (
    <svg viewBox="0 0 54 54" aria-hidden="true">
      <rect x="0" y="20" width="54" height="14" rx="2" fill="currentColor" opacity=".18" />
      <line className="flow" x1="0" y1="24" x2="54" y2="24" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <line className="flow" x1="0" y1="30" x2="54" y2="30" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="27" cy="27" r="16" fill="none" stroke="currentColor" strokeWidth="2.5" />
      <g className="disc" style={{ transform: `rotate(${goc}deg)` }}>
        <ellipse cx="27" cy="27" rx="13" ry="3.2" fill="currentColor" />
      </g>
      <circle cx="27" cy="27" r="2.2" fill="#0c1411" />
      <rect x="25.5" y="2" width="3" height="9" fill="currentColor" opacity=".6" />
    </svg>
  )
}

function CanhQuat() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <g fill="currentColor">
        <circle cx="20" cy="20" r="3.4" />
        {[0, 90, 180, 270].map((a) => <path key={a} transform={`rotate(${a} 20 20)`} d="M20 16.5c-1-5 1-11 6-12 3 4-1 10-6 12z" />)}
      </g>
      <circle cx="20" cy="20" r="18" fill="none" stroke="currentColor" strokeOpacity=".35" strokeWidth="1.5" />
    </svg>
  )
}

function ChuaRo({ text = 'Hệ số / ý nghĩa chưa xác nhận tại chỗ — đừng dựa vào số này' }: { text?: string }) {
  return <Tooltip title={text}><span className="lom-q">?</span></Tooltip>
}

function Panel({ cls, tieuDe, phai, children, live = true }: { cls: string; tieuDe: string; phai?: ReactNode; children: ReactNode; live?: boolean }) {
  return (
    <section className={`lom-panel ${cls}${live ? ' lom-live' : ''}`} aria-label={tieuDe}>
      <h2>{tieuDe}{phai && <span className="r">{phai}</span>}</h2>
      {children}
    </section>
  )
}

// ── Bảng số trực tiếp ──
function Bang({ live, stale }: { live: LoLive; stale: boolean }) {
  const v = live.vals
  const tags = live.meta?.tags ?? []
  const quat = quatHienThi(live.meta?.quat ?? [])
  const n = (k: string) => (typeof v[k] === 'number' ? (v[k] as number) : null)
  const burnerT = n('burnerT')
  const nhomTag = (g: string) => tags.filter((t) => t.nhom === g)
  const dien3 = nhomTag('dien3pha')
  const chuaCoDien = dien3.every((t) => v[t.key] === null || v[t.key] === undefined)

  return (
    <div className={`lom-main${stale ? ' stale' : ''}`}>
      {/* Lò đốt — số quan trọng nhất */}
      <Panel cls="c4" tieuDe="Lò đốt">
        <div className={`lom-hero${(burnerT ?? 0) > 0 ? ' on' : ''}`}>
          <NgonLua on={(burnerT ?? 0) > 0} />
          <span><span className="v"><Nhay text={so(burnerT, 0)} /></span><span className="u">°C</span></span>
        </div>
        {/* 40025 / 40029 / 40009 là thanh ghi CÀI ĐẶT: lò dừng vẫn hiện 50 Hz → ghi rõ "cài" */}
        <div className="lom-kv">
          <span className="k">Quạt lò · tần số cài</span><span className="v">{so(n('burnerHz1'), 2)}<small>Hz</small></span>
          <span className="k">Cấp liệu lò · tần số cài</span><span className="v">{so(n('material1'), 2)}<small>Hz</small></span>
          <span className="k">Apron · tần số cài</span><span className="v">{so(n('convHz'), 2)}<small>Hz</small></span>
          <span className="k">Apron · tốc độ thực</span><span className="v">{so(n('convRpm'), 0)}<small>RPM</small></span>
        </div>
      </Panel>

      <BieuDo live={live} />

      {/* 4 van. Ô fNwt là NHIỆT ĐỘ CÀI từng vùng (°C), KHÔNG phải lệnh mở %: chương trình PLC chuyển nó cho bộ điều khiển
          nhiệt của vùng, bộ này tự đóng/mở van để giữ nhiệt; PLC tự đưa về 0 khi hệ thống DỪNG.
          Độ mở % đọc về từ cảm biến vị trí van. */}
      <Panel cls="c12" tieuDe="Van F1 – F4" phai="số lớn = nhiệt thực · thanh = độ mở thực của van">
        <div className="lom-valves">
          {[1, 2, 3, 4].map((i) => {
            const pct = n(`f${i}pct`)
            const nhietCai = n(`f${i}wt`)
            return (
              <div key={i} className={`lom-valve${kep(pct) > 0 ? ' open' : ''}`}>
                <span className="name">Van F{i}</span>
                <VanBuom pct={kep(pct)} />
                <span className="t"><Nhay text={so(n(`f${i}rt`), 0)} /> <small>°C</small></span>
                <div className="lom-vbar">
                  <div className="fill" style={{ width: `${kep(pct)}%` }} />
                </div>
                <div className="sub">
                  <Tooltip title="Nhiệt độ cài cho vùng này. Bộ điều khiển nhiệt tự đóng/mở van để giữ nhiệt độ đó; khi hệ thống DỪNG, PLC tự đưa về 0.">
                    <span>Nhiệt cài <b>{so(nhietCai, 0)} °C</b></span>
                  </Tooltip>
                  <span>Mở <b>{so(pct ?? 0, 1)} %</b></span>
                </div>
              </div>
            )
          })}
        </div>
      </Panel>

      {/* Quạt — chạy/dừng suy từ TẦN SỐ THỰC (ô ON/OFF của PLC không tin được) */}
      <Panel cls="c7" tieuDe="Quạt" phai="số lớn = tần số thực của biến tần">
        <div className="lom-fans">
          {quat.map((q) => {
            const hz = n(`fan${q.id}`)
            const chay = hz !== null && hz > 0
            // tốc độ quay + gió theo tần số thực: 50 Hz ≈ 0,4 s/vòng
            const style = chay ? ({
              '--spd': `${Math.max(0.25, 2.4 - (hz as number) / 25).toFixed(2)}s`,
              '--wspd': `${Math.max(0.5, 2 - (hz as number) / 35).toFixed(2)}s`,
            } as CSSProperties) : undefined
            return (
              <div key={q.id} className={`lom-fan${chay ? ' run' : ''}`} style={style}>
                <CanhQuat />
                <span className="lom-wind" aria-hidden="true"><i /><i /><i /></span>
                <span className="nm">Quạt {q.nhan}{!q.chac && <ChuaRo text="Nhãn quạt này chưa thử tại chỗ" />}</span>
                <span className="hz"><Nhay text={so(hz, 2)} /> <small>Hz</small></span>
                <span className="meta"><span>cài {so(n(`sfan${q.id}`), 2)} Hz</span>
                  <span className={`lom-chip${chay ? ' run' : ''}`}>{hz === null ? '—' : chay ? 'Chạy' : 'Dừng'}</span></span>
              </div>
            )
          })}
        </div>
      </Panel>

      {/* Dao bay · Mix · Trạm điện */}
      <Panel cls="c5" tieuDe="Dao bay · Máy Mix · Trạm điện">
        {(['dao', 'mix', 'dien'] as const).map((g) => {
          const ds = nhomTag(g)
          if (!ds.length) return null
          return (
            <div key={g} className="lom-grp">
              <h3>{g === 'dao' ? 'Dao bay' : g === 'mix' ? 'Máy Mix' : 'Trạm điện'}</h3>
              <div className="lom-kv">{ds.map((t) => <Dong key={t.key} t={t} val={v[t.key]} />)}</div>
            </div>
          )
        })}
      </Panel>

      {/* Điện 3 pha */}
      {dien3.length > 0 && (
        <Panel cls="c12" tieuDe="Điện 3 pha">
          {chuaCoDien ? (
            <div className="lom-note">Chưa nối được đồng hồ điện (đồng hồ đang tắt nguồn).</div>
          ) : (
            <div className="lom-elec">
              {dien3.map((t) => (
                <div key={t.key} className="lom-meter">
                  <div className="nm">{t.ten}</div>
                  <div className="v">{so(v[t.key], t.key === 'cosphi' ? 2 : 1)} <small>{t.dv}</small></div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}
    </div>
  )
}

function Dong({ t, val }: { t: LoTag; val: number | boolean | null | undefined }) {
  const ten = t.ten.includes('·') ? t.ten.split('·').slice(1).join('·').trim() : t.ten
  return (
    <>
      <span className="k">{ten.charAt(0).toUpperCase() + ten.slice(1)}{t.chuaRo && <ChuaRo />}</span>
      <span className="v"><Nhay text={so(val, 1)} />{t.dv && <small>{t.dv}</small>}</span>
    </>
  )
}

// ── Biểu đồ lịch sử ──
function BieuDo({ live }: { live: LoLive }) {
  const [range, setRange] = useState<RangeKey>('2h')
  const [keys, setKeys] = useState<string[]>(() => {
    try { const s = JSON.parse(localStorage.getItem(LUU_KEYS) || 'null'); if (Array.isArray(s) && s.length) return s } catch { /* bỏ qua */ }
    return DEFAULT_KEYS
  })
  const options = useMemo(
    () => (live.meta?.tags ?? []).filter((t) => !t.bool && t.vai !== 'onoff').map((t) => {
      const { ten, dv } = nhanTag(t)
      return { value: t.key, label: `${ten}${dv ? ` (${dv})` : ''}` }
    }),
    [live.meta],
  )
  const phone = useIsPhone()
  const nameOf = (k: string) => options.find((o) => o.value === k)?.label ?? k
  // tên ngắn cho chú thích / khung số: "Van F1 · nhiệt thực (°C)" → "Van F1 (°C)"
  const shortOf = (k: string) => nameOf(k).replace(' · nhiệt thực', '').replace('Nhiệt độ lò đốt', 'Lò đốt')
  const r = RANGES.find((x) => x.value === range)!
  const bucket = Math.max(10, Math.ceil(r.sec / 720)) // ≤ ~720 điểm mỗi đường

  const hist = useQuery({
    queryKey: ['lo-history', range, keys],
    queryFn: () => {
      const to = new Date()
      const from = new Date(to.getTime() - r.sec * 1000)
      return loMonitorService.history(from.toISOString(), to.toISOString(), keys, bucket)
    },
    enabled: keys.length > 0,
    refetchInterval: range === '2h' ? 30_000 : 5 * 60_000,
  })

  const data = useMemo(() => (hist.data ?? []).map((p) => ({ ts: new Date(p.t).getTime(), ...p.v })), [hist.data])
  const fmtX = (ms: number) => {
    const dt = new Date(ms)
    return r.sec > 86400
      ? dt.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
      : dt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
  }

  return (
    <Panel cls="c8" tieuDe="Lịch sử" live={false}
      phai={<Segmented size="small" value={range} onChange={(x) => setRange(x as RangeKey)} options={RANGES.map(({ value, label }) => ({ value, label }))} />}>
      <Select mode="multiple" className="w-full mb-2" classNames={{ popup: { root: 'lom-pop' } }} placeholder="Chọn thông số để vẽ" value={keys} options={options} maxTagCount="responsive"
        onChange={(k: string[]) => { setKeys(k); localStorage.setItem(LUU_KEYS, JSON.stringify(k)) }} />
      {keys.length === 0 ? (
        <div className="lom-note" style={{ padding: '40px 0', textAlign: 'center' }}>Chọn ít nhất một thông số để vẽ.</div>
      ) : hist.isLoading ? (
        <div className="lom-note" style={{ padding: '40px 0', textAlign: 'center' }}>Đang tải lịch sử…</div>
      ) : hist.error ? (
        <div className="lom-note" style={{ padding: '40px 0', textAlign: 'center' }}>
          Không tải được lịch sử. <a onClick={() => hist.refetch()} style={{ color: '#43b58a', cursor: 'pointer' }}>Thử lại</a>
        </div>
      ) : data.length === 0 ? (
        <div className="lom-note" style={{ padding: '40px 0', textAlign: 'center' }}>
          Chưa có số trong khoảng này (lịch sử bắt đầu lưu từ 22/12/2026; lò dừng thì chỉ lưu một mốc mỗi 5 phút).
        </div>
      ) : (
        <>
          <div style={{ width: '100%', height: phone ? 240 : 280, minWidth: 0 }}>
            <ResponsiveContainer width="100%" height={phone ? 240 : 280} minWidth={0} initialDimension={{ width: 600, height: 280 }}>
              <LineChart data={data} margin={{ top: 8, right: phone ? 6 : 12, left: phone ? -12 : 0, bottom: 0 }}>
                <CartesianGrid stroke="#24362f" vertical={false} />
                <XAxis dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={fmtX} fontSize={11}
                  minTickGap={phone ? 36 : 24} stroke="#5f7269" tick={{ fill: '#8ea299' }} />
                <YAxis fontSize={11} width={48} tickFormatter={(x: number) => fmtNum(x, 0)} stroke="#5f7269" tick={{ fill: '#8ea299' }} />
                <RTooltip labelFormatter={(x) => new Date(Number(x)).toLocaleTimeString('vi-VN')}
                  formatter={(val, name) => [fmtNum(Number(val), phone ? 0 : 1), shortOf(String(name))]}
                  position={phone ? { y: 0 } : undefined}
                  wrapperStyle={phone ? { fontSize: 11, maxWidth: '62%' } : { fontSize: 12 }}
                  contentStyle={{ background: 'rgba(24,38,33,.94)', border: '1px solid #24362f', borderRadius: 8, color: '#e5eee9', padding: phone ? '4px 8px' : '6px 10px' }}
                  itemStyle={{ padding: 0 }}
                  labelStyle={{ color: '#8ea299', marginBottom: 2 }} />
                {keys.map((k, i) => (
                  <Line key={k} type="monotone" dataKey={k} stroke={SERIES_COLORS[i % SERIES_COLORS.length]} dot={false}
                    strokeWidth={k === 'burnerT' ? 2.2 : 1.6} connectNulls isAnimationActive={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          {/* chú thích tự vẽ dưới biểu đồ — legend của recharts đè lên trục giờ trên điện thoại */}
          <div className="lom-legend">
            {keys.map((k, i) => (
              <span key={k}><i style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} />{shortOf(k)}</span>
            ))}
          </div>
        </>
      )}
    </Panel>
  )
}
