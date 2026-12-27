// ============================================================================
// CA KÍP THEO NGÀY — hệ thống SUY ca của kíp, người được cấp quyền XÁC NHẬN (owner chốt 25/12/2026)
// File: src/services/caKipService.ts · DB: docs/migrations/hr_ca_kip_p1_xac_nhan_ca.sql + hr_ca_kip_p2_hai_ca_mot_ngay.sql
// ============================================================================
// Bộ phận chấm bằng máy chấm công khuôn mặt KHÔNG phân ca trước: cả kíp đổi ca cùng lúc, không theo quy luật cố
// định. Bộ nạp máy chấm công (máy tính nhà máy, src/lib/suyCaKip.ts) ghi GỢI Ý ca của từng kíp mỗi ngày; người được
// cấp quyền XÁC NHẬN lại trong ngày hoặc hôm sau theo ca kíp báo. Ca đã xác nhận là mốc cho lần suy sau và được bộ nạp
// áp vào bảng công ở lần nạp kế tiếp (DB không tự sửa dòng công — một nguồn luật xếp ca là lớp xepCaMayChamCong).
// Quyền (xem + xác nhận) do DB quyết: fn_ca_kip_duoc_xac_nhan (minhld + bảng shift_confirmers). Không chép luật ở client.
// Ngày làm 2 ca (p2, owner báo 27/12/2026 — ngày đổi kíp: Ca 1 sáng, tối quay lại Ca 3): ca sớm ở *_shift_id, ca sau ở
// *_shift2_id. Luật cặp đọc từ src/lib/suyCaKip.ts (chuanHoaCaKip) — cùng luật với bộ suy và fn_ca_kip_xac_nhan.
// ============================================================================

import { supabase } from '../lib/supabase'
import { NOI_CA, tachCaKip } from '../lib/xepCaMayChamCong'
import type { CaMau } from '../lib/xepCaMayChamCong'
import { capHaiCa, chuanHoaCaKip } from '../lib/suyCaKip'
import { dichLoiHeThong } from '../utils/dichLoiHeThong'

export interface CaCuaBoPhan {
  id: string
  code: string
  name: string
  start_time: string
  end_time: string
  crosses_midnight: boolean
  work_units: number | null
}

export interface KipCa {
  id: string
  code: string
  name: string
  sort_order: number | null
}

export interface ThanhVienKipCa {
  team_id: string
  employee_id: string
  full_name: string
  code: string | null
  tu: string
  den: string | null
}

/** Chi tiết gợi ý (bộ nạp ghi): số người, xếp hạng các ca đã thử */
export interface ChiTietGoiY {
  so_co_luot?: number
  so_co_phien?: number
  so_khop?: number
  so_lech?: number
  xep_hang?: { ca: string; ten: string; diem: number; so_khop: number; so_lech: number }[]
}

export interface NgayKip {
  team_id: string
  work_date: string
  suggested_shift_id: string | null
  /** ca thứ 2 của ngày làm 2 ca (vắng khi DB chưa áp p2) */
  suggested_shift2_id?: string | null
  suggested_off: boolean
  /** true = chắc · false = chưa chắc · null = chưa rõ / chưa có */
  suggested_sure: boolean | null
  suggested_reason: string | null
  suggested_detail: ChiTietGoiY | null
  suggested_at: string | null
  confirmed_shift_id: string | null
  confirmed_shift2_id?: string | null
  confirmed_off: boolean
  confirmed_by_name: string | null
  confirmed_at: string | null
  confirm_note: string | null
}

/** Một dòng công (attendance) của thành viên kíp */
export interface PhienCong {
  employee_id: string
  date: string
  check_in_time: string | null
  check_out_time: string | null
  shift_id: string | null
  status: string | null
  work_units: number | null
  late_minutes: number | null
  early_leave_minutes: number | null
  /** true = dòng do máy chấm công nạp; false = chấm app / nhập tay */
  may: boolean
  ghi_chu: string | null
}

export interface BangCaKip {
  ca: CaCuaBoPhan[]
  kip: KipCa[]
  thanh_vien: ThanhVienKipCa[]
  ngay: NgayKip[]
  phien: PhienCong[]
  nguoi_xac_nhan: string[]
}

export interface NhatKyCaKip {
  action: 'xac_nhan' | 'bo_xac_nhan'
  shift_id: string | null
  is_off: boolean | null
  note: string | null
  suggested_shift_id: string | null
  suggested_off: boolean | null
  by_name: string | null
  at: string
  shift2_id?: string | null
  suggested_shift2_id?: string | null
}

// ── Trạng thái một ô kíp × ngày (nhãn + màu một nguồn, render qua EnumTag) ─────
export type TrangThaiNgayKip = 'da_xac_nhan' | 'cho_xac_nhan' | 'chua_co' | 'truoc_bat_dau'

export const CA_KIP_TRANG_THAI_LABELS: Record<TrangThaiNgayKip, string> = {
  da_xac_nhan: 'Đã xác nhận',
  cho_xac_nhan: 'Chờ xác nhận',
  chua_co: 'Chưa có dữ liệu',
  truoc_bat_dau: 'Trước ngày chấm máy',
}

export const CA_KIP_TRANG_THAI_COLORS: Record<TrangThaiNgayKip, string> = {
  da_xac_nhan: 'green',
  cho_xac_nhan: 'gold',
  chua_co: 'default',
  truoc_bat_dau: 'default',
}

/** Có gợi ý dùng được không (một ca, hoặc "nghỉ") */
export function coGoiY(n: NgayKip | undefined | null): boolean {
  return !!n && (!!n.suggested_shift_id || n.suggested_off)
}

export function daXacNhan(n: NgayKip | undefined | null): boolean {
  return !!n?.confirmed_at
}

/**
 * Trạng thái của ô kíp × ngày. Đã xác nhận luôn thắng (kể cả mốc trước ngày chấm máy).
 * Chờ xác nhận = hệ thống đã có gợi ý HOẶC kíp đã có dòng công ngày đó.
 */
export function trangThaiNgayKip(n: NgayKip | undefined | null, soNguoiCoPhien: number, truocBatDau: boolean): TrangThaiNgayKip {
  if (daXacNhan(n)) return 'da_xac_nhan'
  if (truocBatDau) return 'truoc_bat_dau'
  if (coGoiY(n) || soNguoiCoPhien > 0) return 'cho_xac_nhan'
  return 'chua_co'
}

/** Nhãn ca: tên ca · "Nghỉ" · '—' */
export function tenCa(shiftId: string | null | undefined, nghi: boolean | null | undefined, ca: CaCuaBoPhan[]): string {
  if (nghi) return 'Nghỉ'
  if (!shiftId) return '—'
  return ca.find(c => c.id === shiftId)?.name ?? 'Ca không còn trong danh sách'
}

/** Nhãn ca của kíp một ngày: một ca · hai ca ("Ca 1 (Ngắn) + Ca 3 (Ngắn)") · "Nghỉ" · '—' */
export function tenCaNgay(
  shiftId: string | null | undefined, shift2Id: string | null | undefined, nghi: boolean | null | undefined, ca: CaCuaBoPhan[],
): string {
  if (nghi || !shiftId || !shift2Id) return tenCa(shiftId, nghi, ca)
  return `${tenCa(shiftId, false, ca)} + ${tenCa(shift2Id, false, ca)}`
}

const caMauCua = (c: CaCuaBoPhan): CaMau => ({
  code: c.code, ten: c.name, batDau: c.start_time, ketThuc: c.end_time, quaDem: !!c.crosses_midnight,
  cong: Number(c.work_units ?? 1), nghiPhut: 60, gioChuan: 8, treChoPhepPhut: 15, veSomChoPhepPhut: 15,
})

/**
 * Hai ca có làm được trong CÙNG MỘT NGÀY của kíp không (thứ tự chọn tuỳ ý): ca sớm không qua đêm, ca sau vào sau giờ hết
 * ca sớm ít nhất 4 giờ — vd Ca 1 + Ca 3. Ca 1 + Ca 2 liền nhau không phải ngày 2 ca (đó là phiên dài, xem từng người).
 */
export function haiCaHopLe(id1: string, id2: string, ca: CaCuaBoPhan[]): boolean {
  const a = ca.find(c => c.id === id1)
  const b = ca.find(c => c.id === id2)
  if (!a || !b || a.id === b.id) return false
  return chuanHoaCaKip(`${a.code}${NOI_CA}${b.code}`, ca.map(caMauCua)) != null
}

/** Mọi cặp "hai ca trong một ngày" làm được của bộ phận (ca sớm trước) — cùng luật với haiCaHopLe, để màn liệt kê đúng luật */
export function cacCapHaiCa(ca: CaCuaBoPhan[]): [CaCuaBoPhan, CaCuaBoPhan][] {
  const theoMa = new Map(ca.map(c => [c.code, c]))
  const kq: [CaCuaBoPhan, CaCuaBoPhan][] = []
  for (const ma of capHaiCa(ca.map(caMauCua))) {
    const [a, b] = tachCaKip(ma).map(m => theoMa.get(m))
    if (a && b) kq.push([a, b])
  }
  return kq
}

/** Thành viên của kíp vào một ngày (theo hiệu lực) */
export function thanhVienNgay(tv: ThanhVienKipCa[], teamId: string, ngay: string): ThanhVienKipCa[] {
  return tv.filter(t => t.team_id === teamId && t.tu <= ngay && (!t.den || t.den >= ngay))
}

// ── Lỗi nghiệp vụ (mã từ hàm DB) → câu tiếng Việt ─────────────────────────────
const LOI_CA_KIP: Record<string, string> = {
  CA_KIP_KHONG_CO_QUYEN: 'Bạn chưa được cấp quyền xác nhận ca kíp.',
  CA_KIP_KHONG_CO_KIP: 'Không tìm thấy kíp này (kíp có thể đã ngừng).',
  CA_KIP_NGAY_TUONG_LAI: 'Chưa xác nhận được ngày chưa tới — ca chỉ chốt sau khi kíp đã làm.',
  CA_KIP_THIEU_CA: 'Chọn ca của kíp, hoặc chọn "Nghỉ".',
  CA_KIP_CA_KHONG_THUOC_BO_PHAN: 'Ca này không có trong danh sách ca của bộ phận.',
  CA_KIP_KHOANG_NGAY: 'Khoảng ngày không hợp lệ (tối đa 2 tháng).',
  CA_KIP_KHONG_CO_BO_PHAN: 'Không tìm thấy bộ phận.',
  CA_KIP_HAI_CA_TRUNG: 'Ca thứ 2 phải khác ca thứ nhất.',
  CA_KIP_HAI_CA_CHONG_GIO: 'Hai ca này không làm được trong cùng một ngày: ca sau phải vào sau khi ca trước hết ít nhất 4 giờ (vd Ca 1 + Ca 3).',
}

export function dichLoiCaKip(e: unknown, fallback = 'Thao tác thất bại'): string {
  const msg = String((e as { message?: string } | null)?.message ?? e ?? '')
  const ma = Object.keys(LOI_CA_KIP).find(k => msg.includes(k))
  return ma ? LOI_CA_KIP[ma] : dichLoiHeThong(e, fallback)
}

// ── Gọi DB ──────────────────────────────────────────────────────────────────
export const caKipService = {
  /** xac_nhan = được xem + xác nhận; admin = minhld */
  async me(): Promise<{ xac_nhan: boolean; admin: boolean }> {
    const { data, error } = await supabase.rpc('fn_ca_kip_me')
    if (error) throw error
    const d = (data ?? {}) as { xac_nhan?: boolean; admin?: boolean }
    return { xac_nhan: !!d.xac_nhan, admin: !!d.admin }
  },

  /** Bảng xem từ p_tu − 1 tới p_den (ngày trước để so với ca đêm hôm trước) */
  async bang(boPhan: string, tu: string, den: string): Promise<BangCaKip> {
    const { data, error } = await supabase.rpc('fn_ca_kip_bang', { p_bo_phan: boPhan, p_tu: tu, p_den: den })
    if (error) throw error
    const d = (data ?? {}) as Partial<BangCaKip>
    return {
      ca: d.ca ?? [],
      kip: d.kip ?? [],
      thanh_vien: d.thanh_vien ?? [],
      ngay: d.ngay ?? [],
      phien: d.phien ?? [],
      nguoi_xac_nhan: d.nguoi_xac_nhan ?? [],
    }
  },

  /** shift2Id = ca thứ 2 của ngày làm 2 ca (tuỳ chọn) — chỉ gửi khi có, để xác nhận một ca vẫn chạy trên DB chưa áp p2 */
  async xacNhan(p: {
    teamId: string; ngay: string; shiftId: string | null; shift2Id?: string | null; nghi: boolean; ghiChu?: string
  }): Promise<void> {
    const { error } = await supabase.rpc('fn_ca_kip_xac_nhan', {
      p_team_id: p.teamId,
      p_ngay: p.ngay,
      p_shift_id: p.nghi ? null : p.shiftId,
      p_nghi: p.nghi,
      p_ghi_chu: p.ghiChu?.trim() || null,
      ...(!p.nghi && p.shift2Id ? { p_shift2_id: p.shift2Id } : {}),
    })
    if (error) throw error
  },

  async boXacNhan(teamId: string, ngay: string): Promise<void> {
    const { error } = await supabase.rpc('fn_ca_kip_bo_xac_nhan', { p_team_id: teamId, p_ngay: ngay })
    if (error) throw error
  },

  async nhatKy(teamId: string, ngay: string): Promise<NhatKyCaKip[]> {
    const { data, error } = await supabase.rpc('fn_ca_kip_nhat_ky', { p_team_id: teamId, p_ngay: ngay })
    if (error) throw error
    return (data ?? []) as NhatKyCaKip[]
  },
}
