// ============================================================================
// Theo dõi tuần tra: vòng theo lịch, từng lượt quét, tỷ lệ hoàn thành theo bảo vệ, sơ đồ điểm.
// ============================================================================
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { DatePicker, Drawer, Image, Segmented, Space, Tag } from 'antd'
import dayjs from 'dayjs'
import AdvancedDataTable, { type ColumnDef } from '../../components/common/AdvancedDataTable'
import PageState from '../../components/common/PageState'
import EnumTag from '../../components/common/EnumTag'
import {
  patrolService, guiTre, xongTre, PATROL_ROUND_LABELS, PATROL_ROUND_COLORS, PATROL_KIND_LABELS,
  type Facility, type Round, type Scan, type Incident,
} from '../../services/patrolService'
import { fmtDateTime, fmtTime, fmtPct } from '../../utils/format'
import { todayVN, addDaysStr } from '../../utils/dateVN'
import PatrolMap from './PatrolMap'

export function ScanFlags({ s }: { s: Scan }) {
  return (
    <Space size={4} wrap>
      {s.status === 'issue' && <Tag color="red">Bất thường</Tag>}
      {s.out_of_range && <Tag color="orange">Cách điểm {s.distance_m} m</Tag>}
      {s.lat == null && <Tag>Không có GPS</Tag>}
      {guiTre(s) && <Tag color="gold">Gửi trễ · nhận {fmtDateTime(s.received_at)}</Tag>}
      {s.method === 'manual' && <Tag>Gõ mã tay</Tag>}
    </Space>
  )
}

export const Photos = ({ urls }: { urls: string[] }) => urls.length ? (
  <Image.PreviewGroup>
    <Space size={6} wrap>{urls.map(u => <Image key={u} src={u} width={88} height={88} style={{ objectFit: 'cover', borderRadius: 8 }} />)}</Space>
  </Image.PreviewGroup>
) : null

function RoundDrawer({ round, incidents, onClose }: { round: Round | null; incidents: Incident[]; onClose: () => void }) {
  const q = useQuery({ queryKey: ['patrol-round', round?.id], queryFn: () => patrolService.roundDetail(round!.id), enabled: !!round })
  return (
    <Drawer open={!!round} onClose={onClose} size={Math.min(640, window.innerWidth)}
      title={round ? `${round.name} · ${fmtDateTime(round.due_at)} → ${fmtTime(round.deadline_at)}` : ''}>
      <PageState loading={q.isLoading} error={q.error} onRetry={() => q.refetch()}>
        {q.data?.points.map((p, i) => {
          const scans = q.data.scans.filter(s => s.checkpoint_id === p.checkpoint_id)
          return (
            <div key={p.checkpoint_id} style={{ padding: '10px 0', borderBottom: '1px solid #F0F0F0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <b>{i + 1}. {p.checkpoint?.code} · {p.checkpoint?.name}</b>
                {!scans.length && <Tag color={round!.status === 'pending' || round!.status === 'in_progress' ? 'default' : 'red'}>Chưa quét</Tag>}
              </div>
              {scans.map(s => (
                <div key={s.id} style={{ marginTop: 6 }}>
                  <div style={{ color: '#4B5563' }}>{fmtDateTime(s.scanned_at)} · {s.guard?.full_name} <ScanFlags s={s} /></div>
                  {s.note && <div>{s.note}</div>}
                  <Photos urls={s.photos} />
                  {incidents.filter(x => x.scan_id === s.id).map(x => (
                    <div key={x.id} style={{ marginTop: 6, padding: 8, borderRadius: 8, background: '#FEF2F2' }}>
                      <b>Sự cố #{x.so} — {PATROL_KIND_LABELS[x.kind]}</b>{x.description ? `: ${x.description}` : ''}
                      <div><Photos urls={x.photos} /></div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )
        })}
      </PageState>
    </Drawer>
  )
}

export default function PatrolMonitor({ facility, incidents }: { facility: Facility; incidents: Incident[] }) {
  const [range, setRange] = useState<[string, string]>([todayVN(), todayVN()])
  const [view, setView] = useState<'vong' | 'luot' | 'nguoi' | 'sodo'>('vong')
  const [opened, setOpened] = useState<Round | null>(null)
  const [from, to] = range

  const rounds = useQuery({ queryKey: ['patrol-rounds', facility.id, from, to], queryFn: () => patrolService.rounds(facility.id, from, to), refetchInterval: 60_000 })
  const scans = useQuery({ queryKey: ['patrol-scans', facility.id, from, to], queryFn: () => patrolService.scans(facility.id, from, to), refetchInterval: 60_000 })
  const checkpoints = useQuery({ queryKey: ['patrol-checkpoints', facility.id], queryFn: () => patrolService.checkpoints(facility.id) })

  // Mở màn là sinh ngay vòng của hôm nay theo lịch mới nhất (không đợi nhịp 10 phút)
  const refetchRounds = rounds.refetch
  useEffect(() => { patrolService.refreshRounds().then(() => refetchRounds()).catch(() => { /* bảng vẫn tải */ }) }, [facility.id, refetchRounds])

  const stats = useMemo(() => {
    const rs = rounds.data ?? []
    const chot = rs.filter(r => r.status === 'done' || r.status === 'partial' || r.status === 'missed')
    const du = chot.filter(r => r.status === 'done')
    const diem = chot.reduce((s, r) => s + r.total_points, 0)
    return {
      chot: chot.length, du: du.length, tre: du.filter(xongTre).length,
      thieu: chot.filter(r => r.status === 'partial').length, bo: chot.filter(r => r.status === 'missed').length,
      phuDiem: diem ? chot.reduce((s, r) => s + r.done_points, 0) / diem * 100 : null,
      cho: incidents.filter(i => i.status !== 'da_xu_ly').length,
    }
  }, [rounds.data, incidents])

  const theoNguoi = useMemo(() => {
    const m = new Map<string, { guard_id: string; ten: string; luot: number; vong: Set<string>; vongDu: Set<string>; xa: number; tre: number; suco: number }>()
    const du = new Set((rounds.data ?? []).filter(r => r.status === 'done').map(r => r.id))
    for (const s of scans.data ?? []) {
      const x = m.get(s.guard_id) ?? { guard_id: s.guard_id, ten: s.guard?.full_name ?? '—', luot: 0, vong: new Set<string>(), vongDu: new Set<string>(), xa: 0, tre: 0, suco: 0 }
      x.luot++
      if (s.round_id) { x.vong.add(s.round_id); if (du.has(s.round_id)) x.vongDu.add(s.round_id) }
      if (s.out_of_range) x.xa++
      if (guiTre(s)) x.tre++
      if (s.status === 'issue') x.suco++
      m.set(s.guard_id, x)
    }
    return [...m.values()].map(x => ({ ...x, soVong: x.vong.size, soVongDu: x.vongDu.size, tyLe: x.vong.size ? x.vongDu.size / x.vong.size * 100 : null }))
  }, [scans.data, rounds.data])

  const roundCols: ColumnDef<Round>[] = [
    { key: 'due_at', title: 'Giờ vòng', dataIndex: 'due_at', width: 130, sortable: true, render: v => fmtDateTime(v), exportRender: v => fmtDateTime(v) },
    { key: 'name', title: 'Lịch', dataIndex: 'name', filterable: true },
    { key: 'guard', title: 'Bảo vệ', dataIndex: ['guard', 'full_name'], filterable: true, render: v => v || '—' },
    { key: 'done', title: 'Điểm đã quét', width: 120, align: 'center', render: (_, r) => `${r.done_points}/${r.total_points}`, exportRender: (_, r) => `${r.done_points}/${r.total_points}` },
    {
      key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 170, filterable: true, filterType: 'select',
      filterOptions: Object.entries(PATROL_ROUND_LABELS).map(([value, label]) => ({ value, label })),
      render: (v, r) => <Space size={4}><EnumTag value={v} labels={PATROL_ROUND_LABELS} colors={PATROL_ROUND_COLORS} />{xongTre(r) && <Tag color="gold">Trễ</Tag>}</Space>,
      exportRender: (v, r) => PATROL_ROUND_LABELS[v as Round['status']] + (xongTre(r) ? ' (trễ)' : ''),
    },
    { key: 'issue_points', title: 'Bất thường', dataIndex: 'issue_points', width: 100, align: 'center', render: v => v ? <Tag color="red">{v}</Tag> : '' },
  ]

  const scanCols: ColumnDef<Scan>[] = [
    { key: 'scanned_at', title: 'Giờ quét', dataIndex: 'scanned_at', width: 130, sortable: true, render: v => fmtDateTime(v), exportRender: v => fmtDateTime(v) },
    { key: 'cp', title: 'Điểm', dataIndex: ['checkpoint', 'name'], filterable: true, render: (_, s) => `${s.checkpoint?.code} · ${s.checkpoint?.name}`, exportRender: (_, s) => `${s.checkpoint?.code} · ${s.checkpoint?.name}` },
    { key: 'guard', title: 'Bảo vệ', dataIndex: ['guard', 'full_name'], filterable: true },
    { key: 'round', title: 'Vòng', width: 100, render: (_, s) => s.round_id ? 'Theo lịch' : <Tag>Ngoài lịch</Tag>, exportRender: (_, s) => s.round_id ? 'Theo lịch' : 'Ngoài lịch' },
    { key: 'distance_m', title: 'Cách điểm (m)', dataIndex: 'distance_m', width: 110, align: 'right', render: v => v ?? '—' },
    {
      key: 'flags', title: 'Ghi nhận', render: (_, s) => <ScanFlags s={s} />,
      exportRender: (_, s) => [s.status === 'issue' && 'Bất thường', s.out_of_range && 'Ngoài bán kính', s.lat == null && 'Không GPS', guiTre(s) && 'Gửi trễ', s.method === 'manual' && 'Gõ mã', s.note].filter(Boolean).join('; '),
    },
    { key: 'photos', title: 'Ảnh', width: 130, render: (_, s) => <Photos urls={s.photos.slice(0, 1)} />, exportRender: (_, s) => s.photos.join(' ') },
  ]

  const nguoiCols: ColumnDef<(typeof theoNguoi)[number]>[] = [
    { key: 'ten', title: 'Bảo vệ', dataIndex: 'ten' },
    { key: 'soVong', title: 'Vòng tham gia', dataIndex: 'soVong', align: 'right' },
    { key: 'soVongDu', title: 'Vòng đủ điểm', dataIndex: 'soVongDu', align: 'right' },
    { key: 'tyLe', title: 'Tỷ lệ đủ', dataIndex: 'tyLe', align: 'right', render: v => fmtPct(v, 0), exportRender: v => v == null ? '' : Math.round(v) },
    { key: 'luot', title: 'Lượt quét', dataIndex: 'luot', align: 'right', sortable: true },
    { key: 'xa', title: 'Ngoài bán kính', dataIndex: 'xa', align: 'right' },
    { key: 'tre', title: 'Gửi trễ', dataIndex: 'tre', align: 'right' },
    { key: 'suco', title: 'Lượt bất thường', dataIndex: 'suco', align: 'right' },
  ]

  const o = (label: string, value: string | number, color?: string) => (
    <div style={{ flex: '1 1 150px', background: '#fff', border: '1px solid #EEE', borderRadius: 12, padding: '12px 16px' }}>
      <div style={{ fontSize: 12, color: '#6B7280' }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 800, color: color || '#111827', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
    </div>
  )

  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <DatePicker.RangePicker allowClear={false} format="DD/MM/YYYY" value={[dayjs(from), dayjs(to)]}
          presets={[
            { label: 'Hôm nay', value: [dayjs(), dayjs()] },
            { label: 'Hôm qua', value: [dayjs(addDaysStr(todayVN(), -1)), dayjs(addDaysStr(todayVN(), -1))] },
            { label: '7 ngày', value: [dayjs(addDaysStr(todayVN(), -6)), dayjs()] },
            { label: 'Tháng này', value: [dayjs().startOf('month'), dayjs()] },
          ]}
          onChange={v => v?.[0] && v[1] && setRange([v[0].format('YYYY-MM-DD'), v[1].format('YYYY-MM-DD')])} />
        <Segmented value={view} onChange={v => setView(v as typeof view)}
          options={[{ value: 'vong', label: 'Vòng tuần tra' }, { value: 'luot', label: 'Lượt quét' }, { value: 'nguoi', label: 'Theo bảo vệ' }, { value: 'sodo', label: 'Sơ đồ' }]} />
      </Space>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
        {o('Vòng đủ điểm', `${stats.du}/${stats.chot}`, stats.chot && stats.du === stats.chot ? '#15803D' : undefined)}
        {o('Phủ điểm', fmtPct(stats.phuDiem, 0))}
        {o('Xong trễ', stats.tre, stats.tre ? '#B45309' : undefined)}
        {o('Thiếu điểm / Bỏ vòng', `${stats.thieu} / ${stats.bo}`, stats.thieu + stats.bo ? '#B91C1C' : undefined)}
        {o('Sự cố chờ xử lý', stats.cho, stats.cho ? '#B91C1C' : undefined)}
      </div>

      {view === 'vong' && (
        <AdvancedDataTable<Round> columns={roundCols} dataSource={rounds.data ?? []} rowKey="id" loading={rounds.isLoading} error={rounds.error}
          onRefresh={() => rounds.refetch()} onRowClick={setOpened} exportFileName="Vong_tuan_tra" loadLimit={1000}
          emptyText="Không có vòng nào — tạo lịch ở tab Thiết lập" />
      )}
      {view === 'luot' && (
        <AdvancedDataTable<Scan> columns={scanCols} dataSource={scans.data ?? []} rowKey="id" loading={scans.isLoading} error={scans.error}
          onRefresh={() => scans.refetch()} exportFileName="Luot_quet_tuan_tra" loadLimit={2000} emptyText="Chưa có lượt quét" />
      )}
      {view === 'nguoi' && (
        <AdvancedDataTable<(typeof theoNguoi)[number]> columns={nguoiCols} dataSource={theoNguoi} rowKey="guard_id" loading={scans.isLoading} error={scans.error}
          exportFileName="Tuan_tra_theo_bao_ve" emptyText="Chưa có lượt quét" />
      )}
      {view === 'sodo' && (
        <PageState loading={checkpoints.isLoading} error={checkpoints.error} onRetry={() => checkpoints.refetch()}>
          <PatrolMap facility={facility} checkpoints={checkpoints.data ?? []} scans={scans.data ?? []} />
        </PageState>
      )}

      <RoundDrawer round={opened} incidents={incidents} onClose={() => setOpened(null)} />
    </>
  )
}
