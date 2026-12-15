// Nhập điểm tuần tra + lộ trình từ bản đồ vẽ trên Google My Maps (tệp KML / KMZ).
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Checkbox, Input, Modal, Table, Tag, Upload, message } from 'antd'
import { patrolService, dichLoiTuanTra, type Facility } from '../../services/patrolService'
import { docTepBanDo, ghepDiem, type DongNhap, type TepBanDo } from '../../lib/patrolKml'
import { RouteMap } from './PatrolMap'

export default function PatrolKmlImport({ facility, open, onClose }: { facility: Facility; open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const cps = useQuery({ queryKey: ['patrol-checkpoints', facility.id], queryFn: () => patrolService.checkpoints(facility.id) })
  const routes = useQuery({ queryKey: ['patrol-routes', facility.id], queryFn: () => patrolService.routes(facility.id), enabled: open })
  const [tep, setTep] = useState<TepBanDo | null>(null)
  const [taoLoTrinh, setTaoLoTrinh] = useState(true)
  const [ten, setTen] = useState('')
  const [saving, setSaving] = useState(false)

  const rows = tep ? ghepDiem(tep.ghim, cps.data ?? []) : []
  const loTrinhCu = routes.data?.find(r => r.name.trim().toLowerCase() === ten.trim().toLowerCase())
  const dong = () => { setTep(null); setTaoLoTrinh(true); onClose() }

  const chon = async (file: File) => {
    try {
      const t = await docTepBanDo(file)
      if (!t.ghim.length) throw new Error('Tệp chưa có ghim nào — hãy thả ghim tại từng điểm dán tem (đường vẽ không được tính)')
      setTep(t); setTen(t.tenBanDo || 'Lộ trình từ Google My Maps')
    } catch (e) { setTep(null); message.error(e instanceof Error ? e.message : 'Không đọc được tệp') }
  }

  const nhap = async () => {
    setSaving(true)
    try {
      const ids: string[] = []
      for (const r of rows) {
        ids.push(await patrolService.saveCheckpoint(r.cu
          ? { id: r.cu.id, latitude: r.lat, longitude: r.lng, is_active: true }
          : { facility_id: facility.id, code: r.code, name: r.ten, latitude: r.lat, longitude: r.lng, radius_m: 100, require_photo: false, is_active: true, sort_order: r.sort_order }))
      }
      if (taoLoTrinh) await patrolService.saveRoute({ id: loTrinhCu?.id, facility_id: facility.id, name: ten.trim(), is_active: true }, ids)
      message.success(`Đã nhập ${ids.length} điểm${taoLoTrinh ? ' và lộ trình' : ''}`)
      dong()
    } catch (e) {
      message.error(dichLoiTuanTra(e, 'Nhập chưa xong — chọn lại đúng tệp này để nhập tiếp'))
    } finally {
      setSaving(false)
      qc.invalidateQueries({ queryKey: ['patrol-checkpoints'] }); qc.invalidateQueries({ queryKey: ['patrol-routes'] })
    }
  }

  return (
    <Modal open={open} title="Nhập điểm từ Google My Maps" width={720} style={{ top: 24 }} onCancel={dong} destroyOnHidden
      okText={rows.length ? `Nhập ${rows.length} điểm` : 'Nhập'} cancelText="Huỷ" onOk={nhap} confirmLoading={saving}
      okButtonProps={{ disabled: !rows.length || !cps.data || (taoLoTrinh && (!ten.trim() || !routes.data)) }}>
      <ol style={{ paddingLeft: 18, margin: '0 0 12px', color: '#4B5563' }}>
        <li>Trên máy tính, mở <a href="https://www.google.com/maps/d/" target="_blank" rel="noreferrer">Google My Maps</a> → Tạo bản đồ mới → Bản đồ cơ sở: <b>Vệ tinh</b>.</li>
        <li>Thả ghim tại từng chỗ sẽ dán tem, <b>theo đúng thứ tự đi</b>, đặt tên cho ghim (vd Cổng chính).</li>
        <li>Menu ⋮ → <b>Xuất sang KML/KMZ</b> → chọn tệp vừa tải ở đây.</li>
      </ol>
      <Upload accept=".kml,.kmz" showUploadList={false} beforeUpload={f => { chon(f); return false }}><Button>Chọn tệp KML / KMZ</Button></Upload>
      {rows.length > 0 && (
        <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 10 }}>
          <RouteMap height={210} points={rows.map((r, i) => ({ so: i + 1, ten: r.ten, lat: r.lat, lng: r.lng }))} />
          <Table<DongNhap> rowKey="code" size="small" dataSource={rows} pagination={false} scroll={{ x: 560, y: 170 }}
            columns={[
              { title: '#', width: 44, render: (_, __, i) => i + 1 },
              { title: 'Tên ghim', dataIndex: 'ten' },
              { title: 'Toạ độ', width: 170, render: (_, r) => `${r.lat.toFixed(6)}, ${r.lng.toFixed(6)}` },
              { title: 'Sẽ làm', width: 170, render: (_, r) => r.cu ? <Tag color="blue">Đổi vị trí {r.code}{r.cu.is_active ? '' : ' + bật lại'}</Tag> : <Tag color="green">Thêm mới {r.code}</Tag> },
            ]} />
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <Checkbox checked={taoLoTrinh} onChange={e => setTaoLoTrinh(e.target.checked)}>Lập lộ trình theo thứ tự này, tên:</Checkbox>
            <Input value={ten} onChange={e => setTen(e.target.value)} disabled={!taoLoTrinh} style={{ width: 300, maxWidth: '100%' }} />
          </div>
          {taoLoTrinh && loTrinhCu && <div style={{ color: '#B45309' }}>Lộ trình «{loTrinhCu.name}» đã có — danh sách điểm của nó sẽ được thay bằng các ghim trên.</div>}
        </div>
      )}
    </Modal>
  )
}
