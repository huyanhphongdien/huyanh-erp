// ============================================================================
// Thiết lập tuần tra: điểm (in tem QR) → lộ trình → lịch; tài khoản bảo vệ; người nhận cảnh báo.
// ============================================================================
import { useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Button, Checkbox, Form, Input, InputNumber, Modal, Popconfirm, QRCode, Select, Space, Switch, Table, Tabs, Tag, TimePicker, message } from 'antd'
import PageState from '../../components/common/PageState'
import { stdPagination } from '../../components/common/tableDefaults'
import PhieuKhoPrintPortal from '../wms/PhieuKhoPrintPortal'
import {
  patrolService, dichLoiTuanTra, DOW_LABELS,
  type Checkpoint, type Facility, type Guard, type PatrolRoute, type Schedule,
} from '../../services/patrolService'
import { fmtDateTime } from '../../utils/format'
import { loginToDisplay } from '../../lib/guardLogin'
import { maTiepTheo, thuTuTiepTheo } from '../../lib/patrolKml'
import { RouteMap } from './PatrolMap'
import PatrolKmlImport from './PatrolKmlImport'

/** Tem in ra phải trỏ về bản thật, kể cả khi in từ máy thử */
const QR_BASE = 'https://huyanhrubber.vn/m/bao-ve/diem/'

async function chay(viec: () => Promise<unknown>, ok: string): Promise<boolean> {
  try { await viec(); message.success(ok); return true } catch (e) { message.error(dichLoiTuanTra(e)); return false }
}

function Head({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
      <div style={{ color: '#4B5563', maxWidth: 720 }}>{children}</div>
      <Space wrap>{action}</Space>
    </div>
  )
}

// ── Điểm tuần tra ──
const toaDo = (s: string | undefined) => {
  const m = (s || '').match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/)
  return m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180 ? { latitude: +m[1], longitude: +m[2] } : null
}

function Checkpoints({ facility }: { facility: Facility }) {
  const q = useQuery({ queryKey: ['patrol-checkpoints', facility.id], queryFn: () => patrolService.checkpoints(facility.id) })
  const [edit, setEdit] = useState<Partial<Checkpoint> | null>(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const [printing, setPrinting] = useState<Checkpoint[]>([])
  const [nhapBanDo, setNhapBanDo] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const rows = q.data ?? []

  const moSua = (c?: Checkpoint) => {
    const v: Partial<Checkpoint> = c ?? { code: maTiepTheo(rows), radius_m: 100, require_photo: false, is_active: true, sort_order: thuTuTiepTheo(rows) }
    setEdit(v)
    form.resetFields()
    form.setFieldsValue({ ...v, toado: v.latitude != null ? `${v.latitude}, ${v.longitude}` : '' })
  }
  const layViTri = () => navigator.geolocation?.getCurrentPosition(
    p => { form.setFieldValue('toado', `${p.coords.latitude.toFixed(6)}, ${p.coords.longitude.toFixed(6)}`); message.info(`Sai số ±${Math.round(p.coords.accuracy)} m`) },
    () => message.error('Không lấy được vị trí máy này'), { enableHighAccuracy: true, timeout: 15000 })

  const luu = async () => {
    const { toado, ...v } = await form.validateFields()
    setSaving(true)
    const ok = await chay(() => patrolService.saveCheckpoint({
      ...v, id: edit?.id, facility_id: facility.id, code: v.code.trim().toUpperCase(),
      latitude: null, longitude: null, ...toaDo(toado),
    }), 'Đã lưu điểm')
    setSaving(false)
    if (ok) { setEdit(null); q.refetch() }
  }

  const inTem = (list: Checkpoint[]) => {
    setPrinting(list)
    setTimeout(() => window.print(), 300)   // chờ vẽ xong mã QR
  }

  return (
    <div ref={rootRef}>
      <Head action={<>
        <Button onClick={() => inTem(rows.filter(c => c.is_active))} disabled={!rows.some(c => c.is_active)}>In tem QR tất cả</Button>
        <Button onClick={() => setNhapBanDo(true)}>Nhập từ Google My Maps</Button>
        <Button type="primary" onClick={() => moSua()}>+ Thêm điểm</Button>
      </>}>
        Mỗi điểm một tem QR dán tại chỗ. Bảo vệ quét tem bằng app Tuần tra (hoặc camera điện thoại).
      </Head>
      <PageState error={q.error} onRetry={() => q.refetch()}>
        <Table<Checkpoint> rowKey="id" size="small" loading={q.isLoading} dataSource={rows} pagination={stdPagination(50)} scroll={{ x: 700 }}
          columns={[
            { title: 'Mã', dataIndex: 'code', width: 80 },
            { title: 'Tên điểm', dataIndex: 'name' },
            { title: 'Toạ độ', width: 130, render: (_, c) => c.latitude != null
              ? <a href={`https://www.google.com/maps/search/?api=1&query=${c.latitude},${c.longitude}`} target="_blank" rel="noreferrer" title="Xem trên Google Maps"><Tag color="green" style={{ cursor: 'pointer' }}>Bán kính {c.radius_m} m ↗</Tag></a>
              : <Tag color="gold">Chưa có</Tag> },
            { title: 'Ảnh', dataIndex: 'require_photo', width: 90, render: v => v ? 'Bắt buộc' : '—' },
            { title: 'Trạng thái', dataIndex: 'is_active', width: 100, render: v => v ? <Tag color="green">Đang dùng</Tag> : <Tag>Đã tắt</Tag> },
            {
              title: '', width: 200, render: (_, c) => (
                <Space>
                  <Button size="small" onClick={() => moSua(c)}>Sửa</Button>
                  <Button size="small" onClick={() => inTem([c])}>In tem</Button>
                  <Popconfirm title="Xoá điểm này?" description="Điểm đã có lịch sử tuần tra thì không xoá được — hãy tắt." okText="Xoá" cancelText="Huỷ"
                    onConfirm={async () => { if (await chay(() => patrolService.deleteCheckpoint(c.id), 'Đã xoá')) q.refetch() }}>
                    <Button size="small" danger>Xoá</Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]} />
      </PageState>

      <Modal open={!!edit} title={edit?.id ? 'Sửa điểm tuần tra' : 'Thêm điểm tuần tra'} onCancel={() => setEdit(null)} onOk={luu} okText="Lưu" cancelText="Huỷ" confirmLoading={saving} destroyOnHidden>
        <Form form={form} layout="vertical">
          <Space.Compact block>
            <Form.Item name="code" label="Mã" rules={[{ required: true, message: 'Nhập mã' }]} style={{ width: 110 }}><Input maxLength={10} /></Form.Item>
            <Form.Item name="name" label="Tên điểm" rules={[{ required: true, message: 'Nhập tên điểm' }]} style={{ flex: 1 }}><Input placeholder="Cổng chính, kho thành phẩm…" /></Form.Item>
          </Space.Compact>
          <Form.Item name="instructions" label="Cần kiểm tra gì (hiện cho bảo vệ)"><Input.TextArea rows={2} placeholder="Khoá cửa, đèn, bình chữa cháy…" /></Form.Item>
          <Form.Item label="Toạ độ" extra="Dán từ Google Maps (vd 16.532000, 107.272200), hoặc đứng tại điểm bằng điện thoại rồi bấm lấy vị trí.">
            <Space.Compact block>
              <Form.Item name="toado" noStyle rules={[{ validator: (_, v) => !v?.trim() || toaDo(v) ? Promise.resolve() : Promise.reject(new Error('Toạ độ dạng: vĩ độ, kinh độ')) }]}><Input placeholder="Để trống nếu chưa có" /></Form.Item>
              <Button onClick={layViTri}>Lấy vị trí máy này</Button>
            </Space.Compact>
          </Form.Item>
          <Space size="large" wrap>
            <Form.Item name="radius_m" label="Bán kính cho phép (m)" rules={[{ required: true }]}><InputNumber min={10} max={5000} /></Form.Item>
            <Form.Item name="sort_order" label="Thứ tự"><InputNumber min={0} /></Form.Item>
            <Form.Item name="require_photo" label="Bắt chụp ảnh" valuePropName="checked"><Switch /></Form.Item>
            <Form.Item name="is_active" label="Đang dùng" valuePropName="checked"><Switch /></Form.Item>
          </Space>
        </Form>
      </Modal>

      <PatrolKmlImport facility={facility} open={nhapBanDo} onClose={() => setNhapBanDo(false)} />

      <PhieuKhoPrintPortal rootRef={rootRef}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6mm', fontFamily: 'Arial, sans-serif', color: '#000' }}>
          {printing.map(c => (
            <div key={c.id} style={{ border: '2px solid #000', borderRadius: 8, padding: '5mm', textAlign: 'center', breakInside: 'avoid', height: '128mm', boxSizing: 'border-box' }}>
              <div style={{ fontSize: 12 }}>CAO SU HUY ANH · {facility.name}</div>
              <div style={{ fontSize: 17, fontWeight: 700, margin: '2mm 0' }}>ĐIỂM TUẦN TRA</div>
              <div style={{ fontSize: 30, fontWeight: 800 }}>{c.code}</div>
              <div style={{ fontSize: 15, marginBottom: '3mm' }}>{c.name}</div>
              <div style={{ display: 'flex', justifyContent: 'center' }}><QRCode value={QR_BASE + c.qr_token} type="svg" size={230} bordered={false} color="#000000" bgColor="#ffffff" errorLevel="M" /></div>
              <div style={{ fontFamily: 'monospace', fontSize: 14, letterSpacing: 2, marginTop: '2mm' }}>{c.qr_token}</div>
              <div style={{ fontSize: 11 }}>Bảo vệ quét bằng app Tuần tra — không chụp lại tem</div>
            </div>
          ))}
        </div>
      </PhieuKhoPrintPortal>
    </div>
  )
}

// ── Lộ trình ──
function Routes({ facility }: { facility: Facility }) {
  const q = useQuery({ queryKey: ['patrol-routes', facility.id], queryFn: () => patrolService.routes(facility.id) })
  const cps = useQuery({ queryKey: ['patrol-checkpoints', facility.id], queryFn: () => patrolService.checkpoints(facility.id) })
  const [edit, setEdit] = useState<Partial<PatrolRoute> | null>(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const byId = new Map((cps.data ?? []).map(c => [c.id, c]))
  const picked: string[] = Form.useWatch('checkpoints', form) ?? []
  const diemDaChon = picked.map((id, i) => ({ so: i + 1, c: byId.get(id) }))
  const trenBanDo = diemDaChon.flatMap(({ so, c }) => c?.latitude != null && c.longitude != null ? [{ so, ten: c.name, lat: c.latitude, lng: c.longitude }] : [])

  const moSua = (r?: PatrolRoute) => {
    setEdit(r ?? {})
    form.resetFields()
    form.setFieldsValue({ name: r?.name, is_active: r?.is_active ?? true, checkpoints: r?.points.map(p => p.checkpoint_id) ?? [] })
  }
  const luu = async () => {
    const v = await form.validateFields()
    setSaving(true)
    const ok = await chay(() => patrolService.saveRoute({ id: edit?.id, facility_id: facility.id, name: v.name.trim(), is_active: v.is_active }, v.checkpoints), 'Đã lưu lộ trình')
    setSaving(false)
    if (ok) { setEdit(null); q.refetch() }
  }

  return (
    <>
      <Head action={<Button type="primary" onClick={() => moSua()}>+ Thêm lộ trình</Button>}>Lộ trình là danh sách điểm phải đi trong một vòng, theo thứ tự.</Head>
      <PageState error={q.error ?? cps.error} onRetry={() => { q.refetch(); cps.refetch() }}>
        <Table<PatrolRoute> rowKey="id" size="small" loading={q.isLoading} dataSource={q.data ?? []} pagination={stdPagination()}
          columns={[
            { title: 'Lộ trình', dataIndex: 'name', width: 220 },
            { title: 'Các điểm theo thứ tự', render: (_, r) => r.points.map(p => byId.get(p.checkpoint_id)?.code ?? '?').join(' → ') || <Tag color="gold">Chưa có điểm</Tag> },
            { title: 'Trạng thái', dataIndex: 'is_active', width: 110, render: v => v ? <Tag color="green">Đang dùng</Tag> : <Tag>Đã tắt</Tag> },
            {
              title: '', width: 130, render: (_, r) => (
                <Space>
                  <Button size="small" onClick={() => moSua(r)}>Sửa</Button>
                  <Popconfirm title="Xoá lộ trình?" description="Lịch dùng lộ trình này cũng bị xoá. Lịch sử tuần tra vẫn giữ." okText="Xoá" cancelText="Huỷ"
                    onConfirm={async () => { if (await chay(() => patrolService.deleteRoute(r.id), 'Đã xoá')) q.refetch() }}>
                    <Button size="small" danger>Xoá</Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]} />
      </PageState>
      <Modal open={!!edit} title={edit?.id ? 'Sửa lộ trình' : 'Thêm lộ trình'} onCancel={() => setEdit(null)} onOk={luu} okText="Lưu" cancelText="Huỷ" confirmLoading={saving} destroyOnHidden width={640}>
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="Tên" rules={[{ required: true, message: 'Nhập tên' }]}><Input placeholder="Vòng ngoài hàng rào" /></Form.Item>
          <Form.Item name="checkpoints" label="Điểm (chọn lần lượt theo thứ tự đi)" rules={[{ required: true, message: 'Chọn ít nhất 1 điểm' }]}>
            <Select mode="multiple" optionFilterProp="label" options={(cps.data ?? []).filter(c => c.is_active).map(c => ({ value: c.id, label: `${c.code} · ${c.name}` }))} />
          </Form.Item>
          {picked.length > 1 && <div style={{ marginTop: -12, marginBottom: 12, color: '#6B7280' }}>Thứ tự: {picked.map(id => byId.get(id)?.code).join(' → ')}</div>}
          {trenBanDo.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <RouteMap points={trenBanDo} />
              {trenBanDo.length < picked.length && <div style={{ fontSize: 12, color: '#B45309' }}>{picked.length - trenBanDo.length} điểm chưa có toạ độ nên không hiện trên bản đồ.</div>}
            </div>
          )}
          <Form.Item name="is_active" label="Đang dùng" valuePropName="checked"><Switch /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}

// ── Lịch ──
const hhmm = (t: string) => t.slice(0, 5)
/** Sinh giờ từ → đến, cách nhau n giờ, cho phép vắt qua nửa đêm (18:00 → 06:00) */
export function sinhGio(tu: string, den: string, moi: number): string[] {
  const phut = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3, 5)
  const a = phut(tu)
  const dai = ((phut(den) - a) + 1440) % 1440 || 1439
  const out: string[] = []
  for (let d = 0; d <= dai && moi > 0; d += moi * 60) {
    const m = (a + d) % 1440
    out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`)
  }
  return out
}

function Schedules({ facility }: { facility: Facility }) {
  const q = useQuery({ queryKey: ['patrol-schedules', facility.id], queryFn: () => patrolService.schedules(facility.id) })
  const routes = useQuery({ queryKey: ['patrol-routes', facility.id], queryFn: () => patrolService.routes(facility.id) })
  const [edit, setEdit] = useState<Partial<Schedule> | null>(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const [gen, setGen] = useState<{ tu: string; den: string; moi: number }>({ tu: '18:00', den: '06:00', moi: 2 })
  const qc = useQueryClient()
  const tenLoTrinh = (id: string) => routes.data?.find(r => r.id === id)?.name ?? '—'

  const moSua = (s?: Schedule) => {
    setEdit(s ?? {})
    form.resetFields()
    form.setFieldsValue(s ? { ...s, start_times: s.start_times.map(hhmm) } : { window_minutes: 60, days_of_week: [1, 2, 3, 4, 5, 6, 7], is_active: true, start_times: [] })
  }
  const sauKhiDoi = async () => {
    await patrolService.refreshRounds().catch(() => {})
    q.refetch(); qc.invalidateQueries({ queryKey: ['patrol-rounds'] })
  }
  const luu = async () => {
    const v = await form.validateFields()
    setSaving(true)
    const ok = await chay(() => patrolService.saveSchedule({ ...v, id: edit?.id, facility_id: facility.id, name: v.name.trim(), start_times: [...v.start_times].sort() }), 'Đã lưu lịch')
    setSaving(false)
    if (ok) { setEdit(null); sauKhiDoi() }
  }

  return (
    <>
      <Head action={<Button type="primary" onClick={() => moSua()} disabled={!routes.data?.length}>+ Thêm lịch</Button>}>
        Đến giờ là mở một vòng. Quá hạn mà chưa đủ điểm thì người nhận cảnh báo được báo chuông.
      </Head>
      <PageState error={q.error} onRetry={() => q.refetch()}>
        <Table<Schedule> rowKey="id" size="small" loading={q.isLoading} dataSource={q.data ?? []} pagination={stdPagination()} scroll={{ x: 800 }}
          columns={[
            { title: 'Lịch', dataIndex: 'name', width: 180 },
            { title: 'Lộ trình', dataIndex: 'route_id', width: 180, render: tenLoTrinh },
            { title: 'Giờ bắt đầu', dataIndex: 'start_times', render: (v: string[]) => v.map(hhmm).join(', ') },
            { title: 'Hạn (phút)', dataIndex: 'window_minutes', width: 90, align: 'right' },
            { title: 'Ngày', dataIndex: 'days_of_week', width: 150, render: (v: number[]) => v.length === 7 ? 'Cả tuần' : v.map(d => DOW_LABELS[d]).join(' ') },
            { title: 'Trạng thái', dataIndex: 'is_active', width: 110, render: v => v ? <Tag color="green">Đang chạy</Tag> : <Tag>Tạm dừng</Tag> },
            {
              title: '', width: 130, render: (_, s) => (
                <Space>
                  <Button size="small" onClick={() => moSua(s)}>Sửa</Button>
                  <Popconfirm title="Xoá lịch?" description="Lịch sử tuần tra vẫn giữ." okText="Xoá" cancelText="Huỷ"
                    onConfirm={async () => { if (await chay(() => patrolService.deleteSchedule(s.id), 'Đã xoá')) sauKhiDoi() }}>
                    <Button size="small" danger>Xoá</Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]} />
      </PageState>
      <Modal open={!!edit} title={edit?.id ? 'Sửa lịch' : 'Thêm lịch tuần tra'} onCancel={() => setEdit(null)} onOk={luu} okText="Lưu" cancelText="Huỷ" confirmLoading={saving} destroyOnHidden width={560}>
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="Tên lịch" rules={[{ required: true, message: 'Nhập tên' }]}><Input placeholder="Tuần đêm" /></Form.Item>
          <Form.Item name="route_id" label="Lộ trình" rules={[{ required: true, message: 'Chọn lộ trình' }]}>
            <Select options={(routes.data ?? []).map(r => ({ value: r.id, label: r.name }))} />
          </Form.Item>
          <Form.Item label="Tạo nhanh giờ">
            <Space wrap>
              <TimePicker.RangePicker format="HH:mm" order={false} allowClear={false}
                onChange={(_, s) => s[0] && s[1] && setGen(g => ({ ...g, tu: s[0], den: s[1] }))} placeholder={[gen.tu, gen.den]} />
              <span>mỗi</span><InputNumber min={1} max={12} value={gen.moi} onChange={v => setGen(g => ({ ...g, moi: v || 1 }))} style={{ width: 64 }} /><span>giờ</span>
              <Button onClick={() => form.setFieldValue('start_times', sinhGio(gen.tu, gen.den, gen.moi))}>Điền {gen.tu}–{gen.den}</Button>
            </Space>
          </Form.Item>
          <Form.Item name="start_times" label="Giờ bắt đầu mỗi vòng" extra="Gõ HH:mm rồi Enter để thêm. Giờ sau nửa đêm tính theo ngày lịch."
            rules={[{ required: true, message: 'Thêm ít nhất 1 giờ' }, { validator: (_, v: string[]) => (v ?? []).every(t => /^([01]?\d|2[0-3]):[0-5]\d$/.test(t)) ? Promise.resolve() : Promise.reject(new Error('Giờ dạng HH:mm')) }]}>
            <Select mode="tags" open={false} suffixIcon={null} tokenSeparators={[',', ' ']} />
          </Form.Item>
          <Form.Item name="window_minutes" label="Phải đi xong trong (phút)" rules={[{ required: true }]}><InputNumber min={5} max={720} /></Form.Item>
          <Form.Item name="days_of_week" label="Ngày trong tuần" rules={[{ required: true, message: 'Chọn ngày' }]}>
            <Checkbox.Group options={Object.entries(DOW_LABELS).map(([v, label]) => ({ value: +v, label }))} />
          </Form.Item>
          <Form.Item name="is_active" label="Đang chạy" valuePropName="checked"><Switch /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}

// ── Bảo vệ ──
function Guards({ facility, facilities }: { facility: Facility; facilities: Facility[] }) {
  const q = useQuery({ queryKey: ['patrol-guards'], queryFn: patrolService.guards })
  const [adding, setAdding] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()

  const hienMatKhau = (r: { login?: string; password?: string }, ten: string) => Modal.success({
    title: `Tài khoản của ${ten}`,
    content: (
      <div>
        <p>Đăng nhập tại <b>huyanhrubber.vn</b></p>
        <p>Đăng nhập: <b style={{ fontSize: 18 }}>{r.login}</b><br />Mật khẩu:<b style={{ fontSize: 18, fontFamily: 'monospace' }}>{r.password}</b></p>
        <p style={{ color: '#B45309' }}>Mật khẩu chỉ hiện một lần — ghi lại và đưa cho bảo vệ.</p>
      </div>
    ),
    okText: 'Đã ghi lại',
  })

  const them = async () => {
    const v = await form.validateFields()
    setSaving(true)
    try {
      const r = await patrolService.guardAccount({ action: 'create', ...v })
      setAdding(false); q.refetch(); hienMatKhau(r, v.full_name)
    } catch (e) { message.error(dichLoiTuanTra(e, 'Không tạo được tài khoản')) } finally { setSaving(false) }
  }
  const capLai = async (g: Guard) => {
    try { hienMatKhau(await patrolService.guardAccount({ action: 'reset', employee_id: g.employee_id }), g.employee?.full_name || '') }
    catch (e) { message.error(dichLoiTuanTra(e, 'Không cấp lại được')) }
  }

  return (
    <>
      <Head action={<Button type="primary" onClick={() => { form.resetFields(); form.setFieldsValue({ facility_id: facility.id }); setAdding(true) }}>+ Thêm bảo vệ</Button>}>
        Mỗi bảo vệ một tài khoản, đăng nhập bằng số điện thoại (hoặc email công ty nếu đã có) và chỉ vào được app Tuần tra. Bảo vệ được tạo thành hồ sơ nhân viên (Tổ Bảo vệ).
      </Head>
      <PageState error={q.error} onRetry={() => q.refetch()}>
        <Table<Guard> rowKey="employee_id" size="small" loading={q.isLoading} dataSource={q.data ?? []} pagination={stdPagination()} scroll={{ x: 700 }}
          columns={[
            { title: 'Họ tên', render: (_, g) => g.employee?.full_name },
            { title: 'Đăng nhập', width: 200, render: (_, g) => loginToDisplay(g) },
            {
              title: 'Nhà máy', dataIndex: 'facility_id', width: 210, render: (v, g) => (
                <Select size="small" value={v} style={{ width: 200 }} options={facilities.map(f => ({ value: f.id, label: f.name }))}
                  onChange={async f => { if (await chay(() => patrolService.setGuardFacility(g.employee_id, f), 'Đã chuyển')) q.refetch() }} />
              ),
            },
            { title: 'Trạng thái', dataIndex: 'is_active', width: 110, render: v => v ? <Tag color="green">Đang làm</Tag> : <Tag>Đã khoá</Tag> },
            { title: 'Tạo lúc', dataIndex: 'created_at', width: 110, render: v => fmtDateTime(v) },
            {
              title: '', width: 220, render: (_, g) => (
                <Space>
                  <Popconfirm title="Cấp mật khẩu mới?" okText="Cấp" cancelText="Huỷ" onConfirm={() => capLai(g)}><Button size="small">Cấp lại mật khẩu</Button></Popconfirm>
                  <Popconfirm title={g.is_active ? 'Khoá tài khoản này?' : 'Mở lại tài khoản?'} okText="Đồng ý" cancelText="Huỷ"
                    onConfirm={async () => { if (await chay(() => patrolService.guardAccount({ action: 'set_active', employee_id: g.employee_id, active: !g.is_active }), g.is_active ? 'Đã khoá' : 'Đã mở')) q.refetch() }}>
                    <Button size="small" danger={g.is_active}>{g.is_active ? 'Khoá' : 'Mở'}</Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]} />
      </PageState>
      <Modal open={adding} title="Thêm bảo vệ" onCancel={() => setAdding(false)} onOk={them} okText="Tạo tài khoản" cancelText="Huỷ" confirmLoading={saving} destroyOnHidden>
        <Form form={form} layout="vertical">
          <Form.Item name="full_name" label="Họ tên" rules={[{ required: true, message: 'Nhập họ tên' }]}><Input /></Form.Item>
          <Form.Item name="phone" label="Số điện thoại (dùng để đăng nhập)" rules={[{ required: true, message: 'Nhập số điện thoại' }, { pattern: /^0\d{8,10}$/, message: 'Số bắt đầu bằng 0, viết liền' }]}><Input inputMode="tel" /></Form.Item>
          <Form.Item name="facility_id" label="Nhà máy" rules={[{ required: true }]}><Select options={facilities.map(f => ({ value: f.id, label: f.name }))} /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}

// ── Người nhận cảnh báo ──
function Recipients({ facilities }: { facilities: Facility[] }) {
  const q = useQuery({ queryKey: ['patrol-recipients'], queryFn: patrolService.recipients })
  const staff = useQuery({ queryKey: ['patrol-staff'], queryFn: patrolService.staff, staleTime: 5 * 60_000 })
  const [emp, setEmp] = useState<string>()
  const [fac, setFac] = useState<string>('')
  const [email, setEmail] = useState(true)
  const rows = q.data ?? []

  const them = async () => {
    if (await chay(() => patrolService.saveRecipient({ employee_id: emp!, facility_id: fac || null, send_email: email }), 'Đã lưu')) { setEmp(undefined); q.refetch() }
  }
  const tenNM = (id: string | null) => id ? facilities.find(f => f.id === id)?.name ?? '—' : 'Mọi nhà máy'

  return (
    <>
      <Head>Người được chọn nhận chuông khi có sự cố hoặc bỏ vòng; bật Email thì sự cố <b>nghiêm trọng</b> gửi thêm email kèm ảnh. Chỉ chọn được người của Ban giám đốc, phòng HC-TH và quản trị.</Head>
      {!q.isLoading && !q.error && !rows.some(r => r.send_email) && (
        <Alert type="warning" showIcon style={{ marginBottom: 10 }}
          title={rows.length ? 'Chưa ai bật Email — sự cố nghiêm trọng sẽ không gửi email.' : 'Chưa chọn ai — chuông đang gửi cho Ban giám đốc và trưởng/phó phòng HC-TH, chưa gửi email cho ai.'} />
      )}
      <Space wrap style={{ marginBottom: 10 }}>
        <Select showSearch optionFilterProp="label" placeholder="Chọn người" style={{ width: 280 }} value={emp} onChange={setEmp} loading={staff.isLoading}
          options={(staff.data ?? []).map(s => ({ value: s.id, label: s.email ? `${s.full_name} — ${s.email}` : s.full_name }))} />
        <Select style={{ width: 220 }} value={fac} onChange={setFac} options={[{ value: '', label: 'Mọi nhà máy' }, ...facilities.map(f => ({ value: f.id, label: f.name }))]} />
        <Checkbox checked={email} onChange={e => setEmail(e.target.checked)}>Gửi email</Checkbox>
        <Button type="primary" disabled={!emp} onClick={them}>Thêm</Button>
      </Space>
      <PageState error={q.error} onRetry={() => q.refetch()}>
        <Table rowKey="employee_id" size="small" loading={q.isLoading} dataSource={rows} pagination={false}
          columns={[
            { title: 'Người nhận', render: (_, r) => r.employee?.full_name },
            { title: 'Email', render: (_, r) => r.employee?.email || '—' },
            { title: 'Nhà máy', dataIndex: 'facility_id', render: tenNM },
            { title: 'Gửi email', dataIndex: 'send_email', width: 100, render: (v, r) => <Switch size="small" checked={v} onChange={async x => { if (await chay(() => patrolService.saveRecipient({ employee_id: r.employee_id, facility_id: r.facility_id, send_email: x }), 'Đã lưu')) q.refetch() }} /> },
            { title: '', width: 80, render: (_, r) => <Button size="small" danger onClick={async () => { if (await chay(() => patrolService.removeRecipient(r.employee_id), 'Đã bỏ')) q.refetch() }}>Bỏ</Button> },
          ]} />
      </PageState>
    </>
  )
}

export default function PatrolSetup({ facility, facilities }: { facility: Facility; facilities: Facility[] }) {
  return (
    <Tabs destroyOnHidden items={[
      { key: 'diem', label: 'Điểm tuần tra', children: <Checkpoints key={facility.id} facility={facility} /> },
      { key: 'lotrinh', label: 'Lộ trình', children: <Routes key={facility.id} facility={facility} /> },
      { key: 'lich', label: 'Lịch tuần tra', children: <Schedules key={facility.id} facility={facility} /> },
      { key: 'baove', label: 'Bảo vệ', children: <Guards facility={facility} facilities={facilities} /> },
      { key: 'nhan', label: 'Người nhận cảnh báo', children: <Recipients facilities={facilities} /> },
    ]} />
  )
}
