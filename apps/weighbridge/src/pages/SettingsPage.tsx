import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Card, Button, Typography, Space, Input, Select, InputNumber, Switch,
  Divider, message, Tag, Row, Col, Alert, Image,
} from 'antd'
import {
  ArrowLeftOutlined, SettingOutlined, WifiOutlined, DisconnectOutlined,
  CameraOutlined, PrinterOutlined, SaveOutlined, ReloadOutlined,
  CheckCircleOutlined, CloseCircleOutlined, UserOutlined, ExperimentOutlined,
  RightOutlined,
} from '@ant-design/icons'
import { useAuthStore } from '@/stores/authStore'
import { useScale } from '@/scale/ScaleProvider'

const { Title, Text } = Typography
const PRIMARY = '#1B4D3E'

// ============================================================================
// CONSTANTS
// ============================================================================

const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200]
type Parity = 'none' | 'even' | 'odd'
const PARITY_LABEL: Record<Parity, string> = { none: 'None', even: 'Even', odd: 'Odd' }
const PARITY_OPTIONS = (['none', 'even', 'odd'] as Parity[]).map(p => ({ value: p, label: PARITY_LABEL[p] }))
const DATA_BITS = [7, 8]
const STOP_BITS = [1, 2]

// Thông số đầu cân hay gặp — MỖI NÚT LÀ ĐỦ 4 THÔNG SỐ (bản cũ chỉ đặt baud, tô sáng theo baud nên
// 3 nút cùng sáng; nút "XK3118T1-A3 (Huy Anh)" đặt 2400 trong khi cân PĐ/TL thật là 9600).
// Bấm là LƯU NGAY qua scale.setConfig() — cùng một chỗ lưu với bộ kết nối, không còn form riêng.
// Thông số cân xe PĐ/TL đã kiểm trên máy thật: xem FACILITY_DEFAULT_CONFIG trong useKeliScale.ts.
type ScaleCfg = { baudRate: number; dataBits: number; parity: Parity; stopBits: number }
const SCALE_PRESETS: Array<ScaleCfg & { models: string; note?: string }> = [
  { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, models: 'XK3118K8 · XK3118T-A3 · D2008FA', note: 'Cân xe Phong Điền và Tân Lâm' },
  { baudRate: 9600, dataBits: 8, parity: 'even', stopBits: 1, models: 'XK3190-A9 · A9+ · QS-D' },
  { baudRate: 2400, dataBits: 8, parity: 'none', stopBits: 1, models: 'XK3190-A12 · XK3118T1 đời cũ' },
  { baudRate: 4800, dataBits: 8, parity: 'none', stopBits: 1, models: 'XK3190-A12E' },
]
function cfgText(c: { baudRate: number; dataBits: number; parity: string; stopBits: number }): string {
  return `${c.baudRate} / ${c.dataBits} / ${PARITY_LABEL[c.parity as Parity] ?? c.parity} / ${c.stopBits}`
}
function sameCfg(a: ScaleCfg, b: { baudRate: number; dataBits: number; parity: string; stopBits: number }): boolean {
  return a.baudRate === b.baudRate && a.dataBits === b.dataBits && a.parity === b.parity && a.stopBits === b.stopBits
}

const PAPER_OPTIONS = [
  { value: 'a4', label: 'A4 (210mm)' },
  { value: '80mm', label: 'Nhiệt 80mm (K200L)' },
  { value: '58mm', label: 'Nhiệt 58mm (XP-58)' },
]

const DEFAULT_CAMERAS = [
  { key: 'front', label: 'Trước xe', ip: '', port: '80', username: 'admin', password: '', channel: 1 },
  { key: 'rear', label: 'Sau xe', ip: '', port: '80', username: 'admin', password: '', channel: 1 },
  { key: 'top', label: 'Trên cao', ip: '', port: '80', username: 'admin', password: '', channel: 1 },
]

const PROXY_PORT = 3456

// ============================================================================
// COMPONENT
// ============================================================================

export default function SettingsPage() {
  const navigate = useNavigate()
  const { operator } = useAuthStore()
  const scale = useScale()

  // ── Đầu cân: KHÔNG còn form riêng. Mọi chỗ đọc/ghi thông số đi qua scale.config / scale.setConfig
  // (một nguồn với bộ kết nối). Bản cũ giữ state riêng, mặc định 2400, nút Lưu ghi thẳng localStorage
  // → máy tự dò ra 9600 lúc kết nối thì ghi đè, mở lại thấy "không lưu được" (PĐ báo 28/12/2026).
  const cfgNow = cfgText(scale.config)
  // Thông số người dùng vừa chọn — để báo khi máy tự dò ra thông số KHÁC (rồi lưu thông số dò được).
  const userPickRef = useRef<string | null>(null)
  const [autoNote, setAutoNote] = useState<string | null>(null)
  useEffect(() => {
    if (userPickRef.current && cfgNow !== userPickRef.current) {
      setAutoNote(`Máy tự dò ra thông số ${cfgNow} (khác ${userPickRef.current} đã chọn) và đã lưu thông số dò được.`)
      userPickRef.current = null
    }
  }, [cfgNow])
  // Thông số lúc MỞ cổng — đổi thông số khi đang nối thì phải nối lại mới có tác dụng.
  const [openedWith, setOpenedWith] = useState<string | null>(null)
  useEffect(() => {
    setOpenedWith(scale.connected ? cfgNow : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale.connected])
  // Số cổng Chrome đang nhớ cho trang này — ≥ 2 cổng là dấu hiệu dễ nối nhầm cổng.
  const [grantedPorts, setGrantedPorts] = useState(0)
  useEffect(() => {
    let alive = true
    ;(navigator as any).serial?.getPorts?.()
      .then((ps: any[]) => { if (alive) setGrantedPorts(ps.length) })
      .catch(() => { /* ignore */ })
    return () => { alive = false }
  }, [scale.connected, scale.connecting])

  // ── Camera config ──
  const [cameras, setCameras] = useState(() => {
    try {
      const saved = localStorage.getItem('wb_camera_config')
      if (saved) {
        const parsed = JSON.parse(saved)
        return DEFAULT_CAMERAS.map(def => {
          const found = parsed.find((p: any) => p.key === def.key)
          const cfg = found?.config || {}
          return {
            key: def.key,
            label: def.label,
            config: {
              ip: cfg.ip || '',
              port: cfg.port || '80',
              username: cfg.username || 'admin',
              password: cfg.password || '',
              channel: cfg.channel || 1,
            }
          }
        })
      }
    } catch {}
    return DEFAULT_CAMERAS.map(c => ({
      key: c.key,
      label: c.label,
      config: { ip: c.ip, port: c.port, username: c.username, password: c.password, channel: c.channel }
    }))
  })

  // ── Print config ──
  const [paperSize, setPaperSize] = useState(() => localStorage.getItem('wb_paper_size') || 'a4')

  // ── Station config ──
  const [stationName, setStationName] = useState(() => localStorage.getItem('wb_station_name') || 'Trạm 1')

  // ── Proxy status ──
  const [proxyOnline, setProxyOnline] = useState<boolean | null>(null)
  const [testImages, setTestImages] = useState<Record<string, string>>({})

  // Check proxy
  useEffect(() => {
    checkProxy()
  }, [])

  async function checkProxy() {
    try {
      const resp = await fetch(`http://localhost:${PROXY_PORT}/health`, { signal: AbortSignal.timeout(3000) })
      setProxyOnline(resp.ok)
    } catch {
      setProxyOnline(false)
    }
  }

  // ── Đầu cân ──
  function pickScaleConfig(partial: Partial<ScaleCfg>) {
    const next = { ...scale.config, ...partial }
    userPickRef.current = cfgText(next)
    setAutoNote(null)
    scale.setConfig({ ...partial, flowControl: 'none' })
    message.success(
      scale.connected
        ? `Đã lưu thông số ${cfgText(next)} — bấm Ngắt kết nối rồi Kết nối lại để dùng thông số mới`
        : `Đã lưu thông số ${cfgText(next)}`,
    )
  }

  async function connectScale() {
    setAutoNote(null)
    const ok = await scale.connect()
    if (ok) message.success('Đã kết nối cân')
  }

  async function forgetPorts() {
    await scale.forgetSavedPort()
    setGrantedPorts(0)
    message.success('Đã quên cổng — bấm "Kết nối cổng COM" để chọn lại. Thông số đầu cân vẫn giữ.')
  }

  // ── Save handlers ──
  function saveCameraConfig() {
    const toSave = cameras.map(c => ({ key: c.key, config: c.config }))
    localStorage.setItem('wb_camera_config', JSON.stringify(toSave))
    message.success('Đã lưu cấu hình camera')
  }

  function savePrintConfig() {
    localStorage.setItem('wb_paper_size', paperSize)
    message.success('Đã lưu cấu hình in')
  }

  function saveStationConfig() {
    localStorage.setItem('wb_station_name', stationName)
    message.success('Đã lưu thông tin trạm')
  }

  function updateCamera(index: number, field: string, value: any) {
    setCameras((prev: any[]) => {
      const next = [...prev]
      next[index] = { ...next[index], config: { ...next[index].config, [field]: value } }
      return next
    })
  }

  async function testCamera(cam: any) {
    const c = cam.config || cam
    if (!c.ip) { message.warning('Chưa nhập IP'); return }
    try {
      const params = new URLSearchParams({
        ip: c.ip, port: c.port || '80', channel: String(c.channel || 1),
        user: c.username || 'admin', pass: c.password || '',
      })
      const resp = await fetch(`http://localhost:${PROXY_PORT}/snapshot?${params}`, { signal: AbortSignal.timeout(8000) })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const blob = await resp.blob()
      const url = URL.createObjectURL(blob)
      setTestImages(prev => ({ ...prev, [cam.key]: url }))
      message.success(`Camera "${cam.label}" OK`)
    } catch (err: any) {
      message.error(`Camera "${cam.label}": ${err.message}`)
    }
  }

  // ============================================================================
  // RENDER
  // ============================================================================

  return (
    <div style={{ minHeight: '100vh', background: '#f0f2f5' }}>
      {/* Header */}
      <div style={{ background: PRIMARY, padding: '12px 20px', position: 'sticky', top: 0, zIndex: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, maxWidth: 900, margin: '0 auto' }}>
          <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate('/')} style={{ color: '#fff' }} />
          <div style={{ flex: 1 }}>
            <Title level={5} style={{ color: '#fff', margin: 0 }}>Cài đặt trạm cân</Title>
            <Text style={{ color: 'rgba(255,255,255,0.7)', fontSize: 12 }}>Cân, camera, máy in</Text>
          </div>
          <SettingOutlined style={{ color: '#fff', fontSize: 20 }} />
        </div>
      </div>

      <div style={{ maxWidth: 900, margin: '0 auto', padding: 16 }}>
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>

          {/* ================================================================ */}
          {/* 1. CÂN ĐIỆN TỬ */}
          {/* ================================================================ */}
          <Card
            title={<Space><WifiOutlined style={{ color: PRIMARY }} /> <Text strong>Cân điện tử (Keli)</Text></Space>}
            style={{ borderRadius: 12 }}
          >
            {!scale.supported && (
              <Alert type="error" showIcon style={{ borderRadius: 8, marginBottom: 12 }}
                message="Trình duyệt này không đọc được cổng COM"
                description="Dùng Chrome hoặc Edge (bản 89 trở lên) trên máy trạm cân." />
            )}

            {/* Trạng thái + thông số đang lưu — đọc thẳng từ kết nối chung, không phải form riêng */}
            <div style={{
              display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 16px',
              padding: '10px 14px', borderRadius: 8,
              background: scale.connected ? '#F0FDF4' : scale.connecting ? '#EFF6FF' : '#FEF2F2',
              border: `1px solid ${scale.connected ? '#BBF7D0' : scale.connecting ? '#BFDBFE' : '#FECACA'}`,
            }}>
              <Text strong style={{ color: scale.connected ? '#15803D' : scale.connecting ? '#1D4ED8' : '#DC2626' }}>
                {scale.connected ? '● Đã kết nối' : scale.connecting ? '◌ Đang kết nối…' : '○ Chưa kết nối'}
              </Text>
              {scale.connected && (
                <Text strong style={{ fontFamily: 'monospace', fontSize: 16 }}>
                  {scale.liveWeight ? `${scale.liveWeight.weight.toLocaleString('vi-VN')} kg` : 'đang đọc…'}
                </Text>
              )}
              <Text type="secondary" style={{ fontSize: 13 }}>
                Thông số đã lưu trên máy này: <Text strong>{cfgNow}</Text>
              </Text>
            </div>

            {scale.error && (
              <Alert type={scale.connecting ? 'info' : 'warning'} showIcon style={{ marginTop: 10, borderRadius: 8 }} message={scale.error} />
            )}
            {autoNote && (
              <Alert type="info" showIcon closable onClose={() => setAutoNote(null)} style={{ marginTop: 10, borderRadius: 8 }} message={autoNote} />
            )}
            {scale.connected && openedWith && openedWith !== cfgNow && (
              <Alert type="warning" showIcon style={{ marginTop: 10, borderRadius: 8 }}
                message={`Cân đang chạy bằng ${openedWith}. Bấm Ngắt kết nối rồi Kết nối lại để dùng ${cfgNow}.`} />
            )}

            {/* Kết nối cổng COM */}
            <div style={{ marginTop: 12 }}>
              {scale.connected ? (
                <Button danger icon={<DisconnectOutlined />} onClick={() => scale.disconnect()}>Ngắt kết nối</Button>
              ) : (
                <Space direction="vertical" style={{ width: '100%' }} size={8}>
                  <Button type="primary" size="large" block
                    style={{ background: PRIMARY, height: 48, fontSize: 15, fontWeight: 600, borderRadius: 8 }}
                    icon={<WifiOutlined />}
                    // loading đã chặn bấm; KHÔNG thêm disabled kẻo chữ mờ không đọc được.
                    loading={scale.connecting}
                    disabled={!scale.supported}
                    onClick={connectScale}
                  >
                    {scale.connecting ? 'Đang kết nối / dò thông số — đợi (tối đa khoảng 1 phút)' : 'Kết nối cổng COM (chọn cổng cân)'}
                  </Button>
                  {scale.connecting ? (
                    <Button block size="small" onClick={() => scale.disconnect()}>
                      Dừng dò (để chọn lại cổng)
                    </Button>
                  ) : (
                    <Button block size="small" icon={<ReloadOutlined />} onClick={forgetPorts}>
                      Quên cổng đã lưu (khi đổi cáp / cổng USB) — vẫn giữ thông số
                    </Button>
                  )}
                </Space>
              )}
              {grantedPorts > 1 && !scale.connected && !scale.connecting && (
                <Alert type="warning" showIcon style={{ marginTop: 10, borderRadius: 8 }}
                  message={`Chrome đang nhớ ${grantedPorts} cổng COM cho trang này`}
                  description='Cân có thể nối nhầm cổng. Bấm "Quên cổng đã lưu", rồi "Kết nối cổng COM" và chọn đúng cổng của đầu cân.' />
              )}
            </div>

            {/* Thông số đầu cân — chọn là lưu ngay qua scale.setConfig */}
            <Divider style={{ margin: '16px 0 12px' }} />
            <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
              Bấm "Kết nối" là app thử thông số đã lưu trước, sai thì tự dò rồi lưu thông số đúng. Chỉ chọn tay
              khi biết chắc thông số đầu cân. <b>Chọn là lưu ngay</b>, không cần bấm Lưu.
            </Text>
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              {SCALE_PRESETS.map(p => {
                const on = sameCfg(p, scale.config)
                return (
                  <Button
                    key={cfgText(p)}
                    type={on ? 'primary' : 'default'}
                    onClick={() => pickScaleConfig({ baudRate: p.baudRate, dataBits: p.dataBits, parity: p.parity, stopBits: p.stopBits })}
                    style={{ height: 'auto', padding: '6px 12px', textAlign: 'left', ...(on ? { background: PRIMARY, borderColor: PRIMARY } : {}) }}
                  >
                    <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', lineHeight: 1.35 }}>
                      <span style={{ fontWeight: 600 }}>{cfgText(p)}</span>
                      <span style={{ fontSize: 11, opacity: 0.85 }}>{p.models}</span>
                      {p.note && <span style={{ fontSize: 11, opacity: 0.85 }}>{p.note}</span>}
                    </span>
                  </Button>
                )
              })}
            </div>

            <Row gutter={[16, 16]} style={{ marginTop: 12 }}>
              <Col xs={12} sm={6}>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Baud Rate</Text>
                <Select
                  value={scale.config.baudRate}
                  onChange={v => pickScaleConfig({ baudRate: v })}
                  options={BAUD_RATES.map(b => ({ value: b, label: `${b}` }))}
                  style={{ width: '100%' }}
                />
              </Col>
              <Col xs={12} sm={6}>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Data Bits</Text>
                <Select
                  value={scale.config.dataBits}
                  onChange={v => pickScaleConfig({ dataBits: v })}
                  options={DATA_BITS.map(b => ({ value: b, label: `${b}` }))}
                  style={{ width: '100%' }}
                />
              </Col>
              <Col xs={12} sm={6}>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Parity</Text>
                <Select
                  value={scale.config.parity}
                  onChange={v => pickScaleConfig({ parity: v as Parity })}
                  options={PARITY_OPTIONS}
                  style={{ width: '100%' }}
                />
              </Col>
              <Col xs={12} sm={6}>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Stop Bits</Text>
                <Select
                  value={scale.config.stopBits}
                  onChange={v => pickScaleConfig({ stopBits: v })}
                  options={STOP_BITS.map(b => ({ value: b, label: `${b}` }))}
                  style={{ width: '100%' }}
                />
              </Col>
            </Row>

            <Alert
              type="info"
              showIcon
              style={{ marginTop: 12, borderRadius: 8 }}
              message="Hướng dẫn"
              description={
                <div style={{ fontSize: 12 }}>
                  <div>1. Cắm cáp USB-to-RS232 từ đầu cân vào máy tính.</div>
                  <div>2. Bấm <strong>"Kết nối cổng COM"</strong> → chọn cổng của đầu cân. App thử thông số đã lưu, sai thì tự dò rồi lưu lại (cân xe Phong Điền, Tân Lâm: <strong>9600 / 8 / None / 1</strong>).</div>
                  <div>3. Thấy số cân nhảy là xong — lần sau mở app tự nối lại, không phải chọn cổng nữa.</div>
                  <div>4. Báo "Không mở được cổng COM" → tắt phần mềm cân khác đang giữ cổng (CanOto…), đóng tab app cân thứ hai nếu có, hoặc rút cáp cắm lại rồi thử lại.</div>
                  <div>5. Đổi cáp / cổng USB → bấm <strong>"Quên cổng đã lưu"</strong> rồi Kết nối chọn lại cổng (thông số vẫn giữ).</div>
                  <div>6. Dùng Chrome hoặc Edge, và chỉ mở <strong>một</strong> tab app cân — hai tab tranh nhau một cổng COM.</div>
                </div>
              }
            />
          </Card>

          {/* ================================================================ */}
          {/* 2. CAMERA IP (DAHUA) */}
          {/* ================================================================ */}
          <Card
            title={<Space><CameraOutlined style={{ color: PRIMARY }} /> <Text strong>Camera IP (Dahua)</Text></Space>}
            extra={
              <Space>
                <Tag color={proxyOnline ? 'success' : 'error'} icon={proxyOnline ? <CheckCircleOutlined /> : <CloseCircleOutlined />}>
                  Proxy {proxyOnline ? 'online' : 'offline'}
                </Tag>
                <Button size="small" icon={<ReloadOutlined />} onClick={checkProxy}>Kiểm tra</Button>
                <Button type="primary" icon={<SaveOutlined />} onClick={saveCameraConfig} style={{ background: PRIMARY, borderColor: PRIMARY }}>Lưu</Button>
              </Space>
            }
            style={{ borderRadius: 12 }}
          >
            {proxyOnline === false && (
              <Alert
                type="error"
                showIcon
                style={{ marginBottom: 16, borderRadius: 8 }}
                message="Camera Proxy chưa chạy"
                description={
                  <div style={{ fontSize: 12 }}>
                    <div>Chạy file <strong>camera-proxy.exe</strong> trên máy trạm cân.</div>
                    <div>Hoặc: <code>cd apps/weighbridge && node camera-proxy.cjs</code></div>
                    <div>Proxy cần chạy để chụp ảnh từ camera Dahua.</div>
                  </div>
                }
              />
            )}

            {cameras.map((cam: any, idx: number) => {
              const c = cam.config || cam
              return (
                <div key={cam.key} style={{ marginBottom: idx < cameras.length - 1 ? 16 : 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                    <CameraOutlined />
                    <Text strong>{cam.label}</Text>
                    {testImages[cam.key] && <Tag color="success">Đã test OK</Tag>}
                  </div>
                  <Row gutter={[8, 8]}>
                    <Col xs={10}>
                      <Input
                        value={c.ip}
                        onChange={e => updateCamera(idx, 'ip', e.target.value)}
                        placeholder="192.168.1.176"
                        addonBefore="IP"
                        size="small"
                      />
                    </Col>
                    <Col xs={4}>
                      <Input
                        value={c.port}
                        onChange={e => updateCamera(idx, 'port', e.target.value)}
                        placeholder="80"
                        addonBefore="Port"
                        size="small"
                      />
                    </Col>
                    <Col xs={5}>
                      <Input
                        value={c.username}
                        onChange={e => updateCamera(idx, 'username', e.target.value)}
                        placeholder="admin"
                        addonBefore="User"
                        size="small"
                      />
                    </Col>
                    <Col xs={5}>
                      <Input.Password
                        value={c.password}
                        onChange={e => updateCamera(idx, 'password', e.target.value)}
                        placeholder="Mật khẩu"
                        size="small"
                      />
                    </Col>
                  </Row>
                  <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center' }}>
                    <Button size="small" icon={<CameraOutlined />} onClick={() => testCamera(cam)} disabled={!c.ip || !proxyOnline}>
                      Test chụp
                    </Button>
                    {testImages[cam.key] && (
                      <Image src={testImages[cam.key]} height={60} style={{ borderRadius: 4, border: '1px solid #d9d9d9' }} />
                    )}
                  </div>
                  {idx < cameras.length - 1 && <Divider style={{ margin: '12px 0' }} />}
                </div>
              )
            })}
          </Card>

          {/* ================================================================ */}
          {/* 3. MÁY IN */}
          {/* ================================================================ */}
          <Card
            title={<Space><PrinterOutlined style={{ color: PRIMARY }} /> <Text strong>Máy in</Text></Space>}
            extra={<Button type="primary" icon={<SaveOutlined />} onClick={savePrintConfig} style={{ background: PRIMARY, borderColor: PRIMARY }}>Lưu</Button>}
            style={{ borderRadius: 12 }}
          >
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>Khổ giấy mặc định khi in phiếu cân:</Text>
            <Select
              value={paperSize}
              onChange={setPaperSize}
              options={PAPER_OPTIONS}
              style={{ width: 250 }}
            />
            <Alert
              type="info"
              showIcon
              style={{ marginTop: 16, borderRadius: 8 }}
              message="Hướng dẫn in nhiệt"
              description={
                <div style={{ fontSize: 12 }}>
                  <div>1. Trong hộp thoại In → <strong>Lề: Không</strong></div>
                  <div>2. Bỏ tick <strong>"Đầu trang và chân trang"</strong></div>
                  <div>3. Máy XP K200L: chọn driver <strong>XP-80C</strong></div>
                  <div>4. Code page: <strong>27:(Vietnam)</strong></div>
                </div>
              }
            />
          </Card>

          {/* ================================================================ */}
          {/* DRC LOOKUP ADMIN */}
          {/* ================================================================ */}
          <Card
            style={{ borderRadius: 12, cursor: 'pointer' }}
            styles={{ body: { padding: 16 } }}
            hoverable
            onClick={() => navigate('/settings/drc-lookup')}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{
                width: 44, height: 44, borderRadius: 10, background: '#F0F9F4',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <ExperimentOutlined style={{ color: PRIMARY, fontSize: 22 }} />
              </div>
              <div style={{ flex: 1 }}>
                <Text strong style={{ fontSize: 15 }}>Bảng quy đổi DRC từ Metrolac (ĐỐT)</Text>
                <div style={{ fontSize: 12, color: '#666' }}>
                  QC sửa bảng tra DRC — áp dụng ngay cho cân mới
                </div>
              </div>
              <RightOutlined style={{ color: '#999' }} />
            </div>
          </Card>

          {/* ================================================================ */}
          {/* 4. THÔNG TIN TRẠM */}
          {/* ================================================================ */}
          <Card
            title={<Space><UserOutlined style={{ color: PRIMARY }} /> <Text strong>Thông tin trạm cân</Text></Space>}
            extra={<Button type="primary" icon={<SaveOutlined />} onClick={saveStationConfig} style={{ background: PRIMARY, borderColor: PRIMARY }}>Lưu</Button>}
            style={{ borderRadius: 12 }}
          >
            <Row gutter={16}>
              <Col xs={12}>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Tên trạm</Text>
                <Input value={stationName} onChange={e => setStationName(e.target.value)} placeholder="Trạm 1" />
              </Col>
              <Col xs={12}>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Nhân viên cân hiện tại</Text>
                <Input value={operator?.name || '—'} disabled />
              </Col>
            </Row>
          </Card>

          {/* Bottom padding */}
          <div style={{ height: 24 }} />
        </Space>
      </div>
    </div>
  )
}
