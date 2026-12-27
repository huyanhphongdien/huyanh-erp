// ============================================================================
// Ô chọn LỆNH ĐIỀU ĐỘNG ở app cân — MỘT nguồn danh sách, nhãn và luật lọc cho
// mọi loại phiếu (XUẤT · Nhận mủ NM khác / Cân mủ đi lấy · CỔNG · NHẬP).
//
// 27/12/2026: bảo vệ Phong Điền cân xe công ty bằng đủ 4 loại phiếu ("Đi nhận
// hàng 3L" cân NHẬP thành phẩm, "chở viên nén" cân CỔNG, "Chở mủ" cân Nhận mủ…)
// nhưng chỉ XUẤT có ô chọn đủ lệnh: Nhận mủ chỉ hiện lệnh "Đi lấy mủ", CỔNG và
// NHẬP không có ô nào → 21 ngày chỉ 4 phiếu gắn được lệnh. Luật từ nay:
//   • XUẤT: mọi lệnh còn mở.
//   • Loại phiếu khác: mọi lệnh TRỪ chuyến container (đi cảng / hàng thương mại).
//     Chuyến container chỉ cân XUẤT — phiếu XUẤT chia KL về từng container
//     (dispatchService.syncWeighing); gắn nhầm sang Nhận mủ là lệnh bị ẩn khỏi
//     danh sách trong khi container không có số cân.
// Danh sách = dispatchService.listForWeighing() (chưa hoàn tất/huỷ, chưa gắn
// phiếu chốt), xếp nhóm theo NGÀY ĐIỀU ĐỘNG (cột DATE, so chuỗi giờ VN).
// ============================================================================
import type { ReactNode } from 'react'
import { Button } from 'antd'
import {
  DISPATCH_STATUS_LABELS, dispatchCategoryLabel, isContainerTrip,
  type DispatchOrder,
} from '@erp/services/logistics/dispatchService'
import { todayVN, addDaysStr } from '@erp/utils/dateVN'

export type PickDirection = 'in' | 'out' | 'gate' | 'fetch'

/** Lệnh `d` có được chọn ở loại phiếu `dir` không (luật ở đầu file). */
export function dispatchAllowedFor(dir: PickDirection, d: Pick<DispatchOrder, 'trip_type'>): boolean {
  return dir === 'out' || !isContainerTrip(d.trip_type)
}

export const normPlate = (s?: string | null): string => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/** Bỏ dấu + chữ thường — gõ "vien nen" vẫn ra "viên nén", "75h04285" ra "75H-042.85". */
export function boDau(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
}

const ddmm = (date?: string | null): string => {
  const [, m, d] = (date || '').split('-')
  return d && m ? `${d}/${m}` : '—'
}

/** Dòng chính: NGÀY · Mã lệnh · Loại chuyến · Biển số · Tài xế (cũng là chữ hiện trong ô khi đã chọn). */
export function dispatchMainLabel(d: DispatchOrder): string {
  const parts = [ddmm(d.dispatch_date), d.code, dispatchCategoryLabel(d.trip_type, d.cargo_kind), d.tractor_plate || 'chưa gán xe']
  if (d.driver_name) parts.push(d.driver_name)
  return parts.join(' · ')
}

/** Dòng phụ: chuyến đi làm gì (khách → nơi đến | lý do) + trạng thái lệnh — để bảo vệ đối chiếu với xe. */
export function dispatchSubLabel(d: DispatchOrder): string {
  const viec = isContainerTrip(d.trip_type)
    ? [d.customer_name, d.destination].filter(Boolean).join(' → ')
    : (d.reason || d.note || d.destination || '').trim()
  const parts: string[] = []
  if (viec) parts.push(viec)
  if (!isContainerTrip(d.trip_type) && d.pickup_location) parts.push(`bốc tại ${d.pickup_location}`)
  if (isContainerTrip(d.trip_type) && d.total_lines > 0) parts.push(`${d.total_lines} cont`)
  parts.push(DISPATCH_STATUS_LABELS[d.status] || d.status)
  return parts.join(' · ')
}

export interface DispatchPickOption {
  value: string
  label: string
  sub: string
  search: string
}

function toOption(d: DispatchOrder): DispatchPickOption {
  const label = dispatchMainLabel(d)
  const sub = dispatchSubLabel(d)
  const search = boDau([label, sub, normPlate(d.tractor_plate), d.trailer_plate, d.note].filter(Boolean).join(' '))
  return { value: d.id, label, sub, search }
}

/**
 * Lệnh chọn được ở loại phiếu `dir`, gom nhóm Hôm nay → Hôm qua → Ngày tới (lệnh đặt trước) → Cũ hơn.
 * Trong nhóm: ngày mới trước, mã lớn trước. Nhóm rỗng bị bỏ.
 */
export function dispatchOptionGroups(
  orders: DispatchOrder[],
  dir: PickDirection,
  today: string = todayVN(),
): { label: string; options: DispatchPickOption[] }[] {
  const yday = addDaysStr(today, -1)
  const nhom = { today: [] as DispatchOrder[], yday: [] as DispatchOrder[], toi: [] as DispatchOrder[], cu: [] as DispatchOrder[] }
  for (const d of orders) {
    if (!dispatchAllowedFor(dir, d)) continue
    const day = d.dispatch_date || ''
    if (day === today) nhom.today.push(d)
    else if (day === yday) nhom.yday.push(d)
    else if (day > today) nhom.toi.push(d)
    else nhom.cu.push(d)
  }
  const xep = (a: DispatchOrder, b: DispatchOrder) =>
    (b.dispatch_date || '').localeCompare(a.dispatch_date || '') || b.code.localeCompare(a.code)
  return [
    { label: `Hôm nay · ${ddmm(today)}`, options: nhom.today },
    { label: `Hôm qua · ${ddmm(yday)}`, options: nhom.yday },
    { label: 'Lệnh ngày tới', options: nhom.toi },
    { label: 'Cũ hơn — chưa hoàn tất', options: nhom.cu },
  ]
    .filter(g => g.options.length > 0)
    .map(g => ({ label: g.label, options: [...g.options].sort(xep).map(toOption) }))
}

/** filterOption cho antd Select: mọi từ gõ (không dấu) phải có trong lệnh. Nhóm (không có `search`) → để antd lọc con. */
export function filterDispatchOption(input: string, option?: unknown): boolean {
  const search = (option as { search?: string } | undefined)?.search
  if (!search) return false
  const words = boDau(input).trim().split(/\s+/).filter(Boolean)
  return words.every(w => search.includes(w))
}

/** optionRender: 2 dòng — chính (đậm) + việc/trạng thái (xám). */
export function renderDispatchOption(option: { data?: unknown; label?: ReactNode }): ReactNode {
  const o = option.data as Partial<DispatchPickOption> | undefined
  if (!o?.sub) return option.label
  return (
    <div style={{ lineHeight: 1.35, whiteSpace: 'normal', padding: '2px 0' }}>
      <div style={{ fontWeight: 600 }}>{o.label}</div>
      <div style={{ fontSize: 12, color: '#64748b' }}>{o.sub}</div>
    </div>
  )
}

/** Dưới ô chọn: việc của lệnh đang chọn (hoặc lời nhắc) + nút tải lại — lệnh tạo SAU khi mở trang cân chưa có trong danh sách. */
export function DispatchPickHint({ sub, note, onReload, loading }: {
  sub?: string | null
  note?: ReactNode
  onReload: () => void
  loading?: boolean
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 4 }}>
      <div style={{ flex: 1, minWidth: 0, fontSize: 12, color: '#475569' }}>{sub ? `📋 ${sub}` : note}</div>
      <Button type="link" size="small" onClick={onReload} disabled={loading} style={{ padding: 0, height: 'auto', flexShrink: 0 }}>
        ↻ Tải lại danh sách lệnh
      </Button>
    </div>
  )
}

/**
 * Tự khớp lệnh theo BIỂN SỐ khi operator quên chọn. Chỉ xét lệnh MỚI (từ hôm kia tới ngày mai) và chỉ khi
 * đúng 1 lệnh khớp — lệnh cũ cả tháng thường là nháp bỏ quên (xe công ty nào cũng có vài lệnh như vậy),
 * khớp vào là gắn phiếu sai chuyến. Nhiều lệnh khớp → không đoán, để bảo vệ chọn.
 */
export function autoMatchDispatch(
  orders: DispatchOrder[],
  dir: PickDirection,
  plate: string,
  today: string = todayVN(),
): DispatchOrder | null {
  const p = normPlate(plate)
  if (!p) return null
  const tu = addDaysStr(today, -2)
  const den = addDaysStr(today, 1)
  const khop = orders.filter(d =>
    dispatchAllowedFor(dir, d) &&
    normPlate(d.tractor_plate) === p &&
    (d.dispatch_date || '') >= tu && (d.dispatch_date || '') <= den)
  return khop.length === 1 ? khop[0] : null
}
