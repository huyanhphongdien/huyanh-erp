// Sổ sự cố tuần tra — xem ảnh, vị trí, ghi nhận xử lý. Đường dẫn từ chuông/email: ?tab=su-co&id=<id>
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Descriptions, Drawer, Input, Segmented, message } from 'antd'
import AdvancedDataTable, { type ColumnDef } from '../../components/common/AdvancedDataTable'
import EnumTag from '../../components/common/EnumTag'
import {
  patrolService, dichLoiTuanTra,
  PATROL_KIND_LABELS, SEVERITY_LABELS, SEVERITY_COLORS, INCIDENT_STATUS_LABELS, INCIDENT_STATUS_COLORS,
  type Incident, type IncidentStatus,
} from '../../services/patrolService'
import { fmtDateTime } from '../../utils/format'
import { Photos } from './PatrolMonitor'

const viTri = (i: Incident) => i.checkpoint ? `${i.checkpoint.code} · ${i.checkpoint.name}` : 'Ngoài điểm tuần tra'
const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }))

export default function PatrolIncidents({ rows, loading, error, onRefresh, openId, onClose }: {
  rows: Incident[]; loading: boolean; error: unknown; onRefresh: () => void
  /** id mở sẵn (từ đường dẫn chuông/email) */
  openId: string | null
  onClose: () => void
}) {
  const qc = useQueryClient()
  const [picked, setPicked] = useState<string | null>(openId)
  useEffect(() => { if (openId) setPicked(openId) }, [openId])
  // Sự cố cũ ngoài khoảng đang tải → lấy riêng
  const inList = rows.find(r => r.id === picked)
  const one = useQuery({ queryKey: ['patrol-incident', picked], queryFn: () => patrolService.incident(picked!), enabled: !!picked && !inList && !loading })
  const cur = inList ?? one.data ?? null

  const [status, setStatus] = useState<IncidentStatus>('moi')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (cur) { setStatus(cur.status); setNote(cur.handle_note || '') } }, [cur?.id, cur?.status, cur?.handle_note])

  const close = () => { setPicked(null); onClose() }
  const save = async () => {
    setSaving(true)
    try {
      await patrolService.handleIncident(cur!.id, { status, handle_note: note.trim() || null })
      message.success('Đã ghi nhận xử lý')
      await Promise.all([qc.invalidateQueries({ queryKey: ['patrol-incidents'] }), qc.invalidateQueries({ queryKey: ['patrol-incident'] })])
      close()
    } catch (e) { message.error(dichLoiTuanTra(e, 'Lưu thất bại')) } finally { setSaving(false) }
  }

  const cols: ColumnDef<Incident>[] = [
    { key: 'so', title: '#', dataIndex: 'so', width: 70, sortable: true },
    { key: 'reported_at', title: 'Lúc', dataIndex: 'reported_at', width: 130, sortable: true, render: v => fmtDateTime(v), exportRender: v => fmtDateTime(v) },
    { key: 'vitri', title: 'Ở đâu', render: (_, r) => viTri(r), exportRender: (_, r) => viTri(r) },
    { key: 'kind', title: 'Loại', dataIndex: 'kind', filterable: true, filterType: 'select', filterOptions: opts(PATROL_KIND_LABELS), render: v => PATROL_KIND_LABELS[v as Incident['kind']], exportRender: v => PATROL_KIND_LABELS[v as Incident['kind']] },
    { key: 'severity', title: 'Mức độ', dataIndex: 'severity', width: 120, filterable: true, filterType: 'select', filterOptions: opts(SEVERITY_LABELS), render: v => <EnumTag value={v} labels={SEVERITY_LABELS} colors={SEVERITY_COLORS} />, exportRender: v => SEVERITY_LABELS[v as Incident['severity']] },
    { key: 'description', title: 'Mô tả', dataIndex: 'description', ellipsis: true },
    { key: 'reporter', title: 'Người báo', dataIndex: ['reporter', 'full_name'], filterable: true },
    { key: 'status', title: 'Xử lý', dataIndex: 'status', width: 120, filterable: true, filterType: 'select', filterOptions: opts(INCIDENT_STATUS_LABELS), render: v => <EnumTag value={v} labels={INCIDENT_STATUS_LABELS} colors={INCIDENT_STATUS_COLORS} />, exportRender: v => INCIDENT_STATUS_LABELS[v as IncidentStatus] },
  ]

  return (
    <>
      <AdvancedDataTable<Incident> columns={cols} dataSource={rows} rowKey="id" loading={loading} error={error} onRefresh={onRefresh}
        onRowClick={r => setPicked(r.id)} exportFileName="Su_co_tuan_tra" loadLimit={500} emptyText="Chưa có sự cố nào" />
      <Drawer open={!!cur} onClose={close} size={Math.min(560, window.innerWidth)} title={cur ? `Sự cố #${cur.so} — ${PATROL_KIND_LABELS[cur.kind]}` : ''}>
        {cur && (
          <>
            <Descriptions column={1} size="small" bordered items={[
              { key: 'sev', label: 'Mức độ', children: <EnumTag value={cur.severity} labels={SEVERITY_LABELS} colors={SEVERITY_COLORS} /> },
              { key: 'at', label: 'Lúc', children: fmtDateTime(cur.reported_at) },
              { key: 'cp', label: 'Ở đâu', children: <>{viTri(cur)}{cur.lat != null && <> · <a href={`https://maps.google.com/?q=${cur.lat},${cur.lng}`} target="_blank" rel="noreferrer">xem vị trí</a></>}</> },
              { key: 'who', label: 'Người báo', children: cur.reporter?.full_name || '—' },
              { key: 'desc', label: 'Mô tả', children: <span style={{ whiteSpace: 'pre-line' }}>{cur.description || '—'}</span> },
              ...(cur.handled_at ? [{ key: 'h', label: 'Cập nhật', children: `${cur.handler?.full_name || '—'} · ${fmtDateTime(cur.handled_at)}` }] : []),
            ]} />
            <div style={{ margin: '12px 0' }}><Photos urls={cur.photos} /></div>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>Xử lý</div>
            <Segmented block value={status} onChange={v => setStatus(v as IncidentStatus)} options={opts(INCIDENT_STATUS_LABELS)} />
            <Input.TextArea rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="Đã làm gì, ai phụ trách" style={{ margin: '10px 0' }} />
            <Button type="primary" loading={saving} onClick={save}>Lưu</Button>
          </>
        )}
      </Drawer>
    </>
  )
}
