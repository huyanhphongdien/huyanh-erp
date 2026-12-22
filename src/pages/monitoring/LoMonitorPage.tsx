// ============================================================================
// /monitoring/lo-dot — Giám sát lò đốt / Apron, xem được ở mọi nơi.
// Người xem: minhld + danh sách minhld cấp (tab "Phân quyền", chỉ minhld thấy) — luật ở DB.
// Số do máy đọc PLC trong mạng nội bộ nhà máy (apps/lo-monitor) đẩy lên mỗi 2 giây.
// CHỈ XEM — ERP không gửi được lệnh nào xuống lò. Bảng + luật: docs/migrations/lo_monitor_p1.sql, p2_phan_quyen.sql
// ============================================================================
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Alert, Segmented, Select, Tabs, Tag, Tooltip } from 'antd'
import LoPhanQuyen from './LoPhanQuyen'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RTooltip, Legend, ResponsiveContainer } from 'recharts'
import PageState from '../../components/common/PageState'
import { useLoMe } from '../../hooks/useLoMe'
import { loMonitorService, LO_STALE_SEC, LO_NHOM_LABELS, type LoLive, type LoTag } from '../../services/loMonitorService'
import { fmtNum } from '../../utils/format'
import { palette } from '../../theme/palette'

const SERIES_COLORS = [palette.danger, palette.brand, palette.info, palette.accent, palette.success, palette.brandHover, palette.warning, palette.brandActive]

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

/** Số hiển thị: null → '—'; số lẻ tối đa 1–2 chữ theo độ lớn */
function so(v: number | boolean | null | undefined, d = 1): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'boolean') return v ? 'Có' : 'Không'
  return fmtNum(v, d)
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
    <div className="p-4 max-w-[1400px]">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div>
          <h1 className="text-xl font-extrabold m-0">{d?.ten || 'Giám sát lò đốt · Apron'}</h1>
          <div className="text-xs text-gray-500 mt-0.5">Chỉ xem — không điều khiển được lò từ ERP. Số cập nhật mỗi 2 giây.</div>
        </div>
        {viewer && d && <TrangThai live={d} ageSec={ageSec} stale={stale} />}
      </div>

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
          <>
            {stale && (
              <Alert type="error" showIcon className="mb-3"
                message={`Mất tín hiệu — số cuối nhận lúc ${new Date(d.received_at).toLocaleString('vi-VN')}`}
                description="Máy đọc tại nhà máy đang tắt, mất mạng nội bộ hoặc mất Internet. Các số bên dưới là số CŨ, không phải tình trạng lò hiện tại." />
            )}
            {!stale && d.devices.plc && !d.devices.plc.ok && (
              <Alert type="warning" showIcon className="mb-3"
                message="Máy đọc vẫn chạy nhưng không đọc được PLC lò"
                description={`Lỗi: ${d.devices.plc.error ?? 'không rõ'} — kiểm dây mạng / nguồn tủ điện lò.`} />
            )}
            <div className={stale ? 'opacity-50' : ''}>
              <Bang live={d} />
            </div>
            <BieuDo live={d} />
          </>
        )}
      </PageState>
    </div>
  )
}

// ── Trạng thái kết nối ──
function TrangThai({ live, ageSec, stale }: { live: LoLive; ageSec: number | null; stale: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {stale
        ? <Tag color="red" className="m-0">● Mất tín hiệu</Tag>
        : <Tag color="green" className="m-0">● Trực tiếp</Tag>}
      <span className="text-gray-500 tabular-nums">Cập nhật {gio(live.received_at)}{ageSec !== null && ` · ${ageSec} giây trước`}</span>
      {Object.entries(live.devices).map(([id, dv]) => (
        <Tooltip key={id} title={dv.ok ? `Đọc được lúc ${gio(dv.lastOk)}` : (dv.error ?? 'Không đọc được')}>
          <Tag color={dv.ok ? 'green' : 'default'} className="m-0">{dv.ten}: {dv.ok ? 'đọc được' : 'chưa đọc được'}</Tag>
        </Tooltip>
      ))}
    </div>
  )
}

// ── Bảng số trực tiếp ──
function Bang({ live }: { live: LoLive }) {
  const v = live.vals
  const tags = live.meta?.tags ?? []
  const quat = live.meta?.quat ?? []
  const tag = (k: string) => tags.find((t) => t.key === k)
  const n = (k: string) => (typeof v[k] === 'number' ? (v[k] as number) : null)

  const heThongChay = v.systemRun === true
  return (
    <div className="flex flex-col gap-3">
      {/* Lò đốt — số quan trọng nhất */}
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
        <O lon nhan="Nhiệt độ lò đốt" gt={so(n('burnerT'), 0)} dv="°C" />
        {/* 40025 / 40029 / 40009 là thanh ghi CÀI ĐẶT (cùng vùng với tần số cài của quạt): lò dừng vẫn hiện 50 Hz → ghi rõ "cài" */}
        <O nhan="Quạt lò · tần số cài" gt={so(n('burnerHz1'), 2)} dv="Hz" />
        <O nhan="Cấp liệu lò · tần số cài" gt={so(n('material1'), 2)} dv="Hz" />
        <O nhan="Apron · tần số cài" gt={so(n('convHz'), 2)} dv="Hz" phu={`tốc độ thực ${so(n('convRpm'), 0)} RPM`} />
        <O nhan="Hệ thống" chuaRo gt={v.systemRun === null || v.systemRun === undefined ? '—' : heThongChay ? 'Đang chạy' : 'Dừng'}
          mau={heThongChay ? 'text-green-700' : 'text-gray-600'} />
      </div>

      {/* 4 van */}
      <Khoi tieuDe="Van nhiệt F1 – F4">
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          {[1, 2, 3, 4].map((i) => {
            const pct = n(`f${i}pct`)
            return (
              <div key={i} className="rounded-lg border border-gray-200 p-3 bg-white">
                <div className="flex items-baseline justify-between">
                  <span className="font-semibold">Van F{i}</span>
                  <span className="text-xs text-gray-500">lệnh mở {so(n(`f${i}wt`), 0)} %</span>
                </div>
                <div className="text-2xl font-bold tabular-nums mt-1">{so(n(`f${i}rt`), 0)} <span className="text-sm font-normal text-gray-500">°C</span></div>
                <div className="mt-2 h-2 rounded bg-gray-100 overflow-hidden">
                  <div className="h-full bg-primary" style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%` }} />
                </div>
                <div className="text-xs text-gray-500 mt-1 tabular-nums">
                  độ mở {so(pct, 1)} %{tag(`f${i}pct`)?.chuaRo && <ChuaRo />}
                </div>
              </div>
            )
          })}
        </div>
      </Khoi>

      {/* Quạt */}
      <Khoi tieuDe="Quạt (biến tần)">
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          {quat.map((q) => {
            const hz = n(`fan${q.id}`)
            const chay = hz !== null && hz > 0
            return (
              <div key={q.id} className="rounded-lg border border-gray-200 p-2.5 bg-white">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold">{q.nhan}{!q.chac && <ChuaRo text="Nhãn quạt này chưa thử tại chỗ" />}</span>
                  <Tag color={hz === null ? 'default' : chay ? 'green' : 'default'} className="m-0">{hz === null ? '—' : chay ? 'Chạy' : 'Dừng'}</Tag>
                </div>
                <div className="text-lg font-bold tabular-nums mt-1">{so(hz, 2)} <span className="text-xs font-normal text-gray-500">Hz</span></div>
                <div className="text-xs text-gray-500 tabular-nums">cài {so(n(`sfan${q.id}`), 2)} Hz</div>
              </div>
            )
          })}
        </div>
      </Khoi>

      {/* Các khối khác */}
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        {(['dao', 'mix', 'dien', 'dien3pha'] as const).map((g) => {
          const ds = tags.filter((t) => t.nhom === g)
          if (!ds.length) return null
          const chuaCo = ds.every((t) => v[t.key] === null || v[t.key] === undefined)
          return (
            <Khoi key={g} tieuDe={LO_NHOM_LABELS[g] ?? g}>
              {g === 'dien3pha' && chuaCo ? (
                <div className="text-sm text-gray-500">Chưa nối được đồng hồ điện (đồng hồ đang tắt nguồn).</div>
              ) : (
                <table className="w-full text-sm">
                  <tbody>
                    {ds.map((t) => <Dong key={t.key} t={t} val={v[t.key]} />)}
                  </tbody>
                </table>
              )}
            </Khoi>
          )
        })}
      </div>
    </div>
  )
}

function O({ nhan, gt, dv, phu, lon, mau, chuaRo }: { nhan: string; gt: string; dv?: string; phu?: string; lon?: boolean; mau?: string; chuaRo?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${lon ? 'border-primary' : 'border-gray-200 bg-white'}`} style={lon ? { background: palette.brandBg } : undefined}>
      <div className="text-xs uppercase tracking-wide text-gray-500">{nhan}{chuaRo && <ChuaRo text="Ý nghĩa cờ này chưa xác minh tại chỗ (có lúc báo chạy khi mọi quạt đều dừng)" />}</div>
      <div className={`${lon ? 'text-4xl' : 'text-2xl'} font-extrabold tabular-nums mt-1 ${mau ?? ''}`}>
        {gt}{dv && gt !== '—' && <span className="text-base font-normal text-gray-500"> {dv}</span>}
      </div>
      {phu && <div className="text-xs text-gray-500 tabular-nums">{phu}</div>}
    </div>
  )
}

function Khoi({ tieuDe, children }: { tieuDe: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-gray-50 p-3">
      <h2 className="text-sm font-bold text-gray-700 mt-0 mb-2">{tieuDe}</h2>
      {children}
    </section>
  )
}

function Dong({ t, val }: { t: LoTag; val: number | boolean | null | undefined }) {
  const ten = t.ten.includes('·') ? t.ten.split('·').slice(1).join('·').trim() : t.ten
  return (
    <tr className="border-b border-gray-100 last:border-0">
      <td className="py-1 text-gray-600">{ten}{t.chuaRo && <ChuaRo />}</td>
      <td className="py-1 text-right font-semibold tabular-nums">{so(val, 1)} <span className="text-gray-500 font-normal">{t.dv}</span></td>
    </tr>
  )
}

function ChuaRo({ text = 'Hệ số / ý nghĩa chưa xác nhận tại chỗ — đừng dựa vào số này' }: { text?: string }) {
  return <Tooltip title={text}><span className="ml-1 text-xs text-amber-600 cursor-help">(?)</span></Tooltip>
}

// ── Biểu đồ lịch sử ──
function BieuDo({ live }: { live: LoLive }) {
  const [range, setRange] = useState<RangeKey>('2h')
  const [keys, setKeys] = useState<string[]>(() => {
    try { const s = JSON.parse(localStorage.getItem(LUU_KEYS) || 'null'); if (Array.isArray(s) && s.length) return s } catch { /* bỏ qua */ }
    return DEFAULT_KEYS
  })
  const options = useMemo(
    () => (live.meta?.tags ?? []).filter((t) => !t.bool && t.vai !== 'onoff').map((t) => ({ value: t.key, label: `${t.ten}${t.dv ? ` (${t.dv})` : ''}` })),
    [live.meta],
  )
  const nameOf = (k: string) => options.find((o) => o.value === k)?.label ?? k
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
    <section className="rounded-xl border border-gray-200 bg-white p-3 mt-3">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h2 className="text-sm font-bold text-gray-700 m-0">Lịch sử</h2>
        <Segmented size="small" value={range} onChange={(x) => setRange(x as RangeKey)} options={RANGES.map(({ value, label }) => ({ value, label }))} />
      </div>
      <Select mode="multiple" className="w-full mb-2" placeholder="Chọn thông số để vẽ" value={keys} options={options} maxTagCount="responsive"
        onChange={(k: string[]) => { setKeys(k); localStorage.setItem(LUU_KEYS, JSON.stringify(k)) }} />
      <PageState loading={hist.isLoading} error={hist.error} onRetry={() => hist.refetch()} minHeight={280}
        empty={keys.length > 0 && data.length === 0}
        emptyText="Chưa có số trong khoảng này (lịch sử bắt đầu lưu từ 22/12/2026; lò dừng thì chỉ lưu một mốc mỗi 5 phút).">
        {keys.length > 0 && (
          <div style={{ width: '100%', height: 320, minWidth: 0 }}>
            <ResponsiveContainer width="100%" height={320} minWidth={0} initialDimension={{ width: 600, height: 320 }}>
              <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
                <XAxis dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={fmtX} fontSize={11} />
                <YAxis fontSize={11} width={48} tickFormatter={(x: number) => fmtNum(x, 0)} />
                <RTooltip labelFormatter={(x) => new Date(Number(x)).toLocaleString('vi-VN')}
                  formatter={(val, name) => [fmtNum(Number(val), 2), nameOf(String(name))]} />
                <Legend formatter={(k) => nameOf(String(k))} wrapperStyle={{ fontSize: 12 }} />
                {keys.map((k, i) => (
                  <Line key={k} type="monotone" dataKey={k} stroke={SERIES_COLORS[i % SERIES_COLORS.length]} dot={false} strokeWidth={1.6} connectNulls isAnimationActive={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </PageState>
    </section>
  )
}
