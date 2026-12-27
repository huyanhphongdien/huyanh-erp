// ============================================================================
// MÁY CHẤM CÔNG KHUÔN MẶT → ERP — trạm ở nhà máy đọc máy, hàm máy chủ mcc-nap tính công (owner duyệt 26/12/2026)
// File: src/services/mccService.ts · DB: docs/migrations/hr_mcc_p1_tram_cham_cong.sql · hàm: supabase/functions/mcc-nap
// ============================================================================
// Trạm (máy tính cùng mạng với máy chấm công) đọc máy 5 phút/lần, đẩy mã + lượt quẹt lên (fn_mcc_push) rồi gọi mcc-nap
// tính công vào bảng attendance. Những gì trước đây gõ cứng trong bộ nạp nay là DỮ LIỆU, Hành chính sửa ở trang
// /attendance/mcc: ghép mã ↔ nhân viên, bỏ qua mã, mã cũ của cùng người, bỏ lượt quẹt thử, xác nhận từng người.
// Quyền xem + sửa = người xác nhận ca kíp (DB: fn_mcc_quyen → fn_ca_kip_duoc_xac_nhan). Luật tính công KHÔNG chép ở đây —
// một nguồn: src/lib/xepCaMayChamCong.ts + suyCaKip.ts, chạy trong mcc-nap.
// ============================================================================

import { supabase } from '../lib/supabase'
import { dichLoiHeThong } from '../utils/dichLoiHeThong'
import { vnDayEndTs, vnDayStartTs } from '../utils/dateVN'

export interface MccThietBi {
  code: string
  ten: string
  department_code: string
  ngay_bat_dau: string
  active: boolean
  doc_luc: string | null
  doc_thu_luc: string | null
  doc_ket_qua: 'ok' | 'loi' | null
  doc_thong_diep: string | null
  so_ma_tren_may: number | null
  so_luot_tren_may: number | null
  gio_may: string | null
  tram_phien_ban: string | null
  tram_may_tinh: string | null
  nap_luc: string | null
  nap_ket_qua: MccKetQuaNap | null
  nap_thong_diep: string | null
  nap_chi_tiet: { ma_chua_ghep?: string[]; xoa_khong_thay?: string[]; [k: string]: unknown } | null
  may_cham: boolean
  bay_gio_ghi: string | null
  so_luot_kho: number | null
}
// Cột client được đọc (token / khoá chạy KHÔNG cấp quyền đọc)
const COT_THIET_BI = 'code, ten, department_code, ngay_bat_dau, active, doc_luc, doc_thu_luc, doc_ket_qua, doc_thong_diep, '
  + 'so_ma_tren_may, so_luot_tren_may, gio_may, tram_phien_ban, tram_may_tinh, nap_luc, nap_ket_qua, nap_thong_diep, '
  + 'nap_chi_tiet, may_cham, bay_gio_ghi, so_luot_kho'

/** Một mã trên máy (view v_mcc_ma) */
export interface MccMa {
  device_code: string
  ma: string
  ten_may: string | null
  quan_tri: boolean | null
  khuon_mat: boolean | null
  the_tu: boolean | null
  mat_ma: boolean | null
  van_tay: number | null
  tren_may: boolean
  thay_luc: string
  mat_luc: string | null
  xuat_hien_lai_luc: string | null
  employee_id: string | null
  bo_qua: boolean
  ma_cu: boolean
  ghi_chu: string | null
  sua_boi_ten: string | null
  sua_luc: string | null
  nv_ten: string | null
  nv_ma: string | null
  nv_trang_thai: string | null
  nv_bo_phan: string | null
  nv_ten_bo_phan: string | null
  luot_cuoi: string | null
  so_luot_30n: number
}

export interface MccLuot {
  device_code: string
  ma: string
  punch_at: string
  verify_mode: number | null
  received_at: string
  bo_qua: boolean
  bo_qua_ly_do: string | null
  bo_qua_boi_ten: string | null
  bo_qua_luc: string | null
}

/** du_ca = Hoàn thành ca (đủ công) · ve_som = Về sớm thật (chốt ca theo giờ máy, giữ phút về sớm) · gio_vao = Giờ vào thật */
export type MccKieuXacNhan = 'du_ca' | 've_som' | 'gio_vao'
/** Hai kiểu CHỐT CA (cần chọn ca) — mỗi người mỗi ngày chỉ một lời đang dùng (index ux_mcc_xac_nhan_chot_ca) */
export const laXacNhanChotCa = (k: MccKieuXacNhan): k is 'du_ca' | 've_som' => k === 'du_ca' || k === 've_som'
export interface MccXacNhan {
  id: number
  device_code: string
  employee_id: string
  ngay: string
  kieu: MccKieuXacNhan
  ca_code: string | null
  gio: string | null
  ghi_chu: string | null
  loi: string
  tao_boi_ten: string | null
  tao_luc: string
  huy_luc: string | null
  huy_boi_ten: string | null
  nhan_vien: { full_name: string; code: string } | null
}

export interface MccNhatKy {
  id: number
  device_code: string
  luc: string
  loai: 'doc' | 'nap' | 'sua'
  ket_qua: string
  thong_diep: string
  chi_tiet: Record<string, unknown> | null
}

export interface MccNhanVienChon {
  id: string
  code: string
  full_name: string
  status: string | null
  bo_phan: string | null
  ten_bo_phan: string | null
}

export interface MccCa { id: string; code: string; name: string; start_time: string; end_time: string }

export type MccKetQuaNap = 'da_ghi' | 'khong_doi' | 'dung' | 'bo_luot' | 'loi'
export interface MccKetQuaTinh {
  ket_qua: MccKetQuaNap
  thong_diep: string
  chi_tiet: Record<string, unknown>
  /** từng dòng kế hoạch / kết quả như bộ nạp in ra */
  dong: string[]
}

// ── Nhãn + màu (một nguồn cho trang) ─────────────────────────────────────────
export type MccTrangThaiDoc = 'dang_doc' | 'cham' | 'mat_ket_noi' | 'chua_doc'
export const MCC_DOC_LABELS: Record<MccTrangThaiDoc, string> = {
  dang_doc: 'Đang đọc đều',
  cham: 'Đọc chậm',
  mat_ket_noi: 'Mất kết nối',
  chua_doc: 'Chưa đọc lần nào',
}
export const MCC_DOC_COLORS: Record<MccTrangThaiDoc, string> = {
  dang_doc: 'green', cham: 'gold', mat_ket_noi: 'red', chua_doc: 'default',
}
export const MCC_NAP_LABELS: Record<MccKetQuaNap, string> = {
  da_ghi: 'Đã ghi công',
  khong_doi: 'Không có gì đổi',
  dung: 'DỪNG — cần người xem',
  bo_luot: 'Bỏ lượt (đang có lần tính khác)',
  loi: 'Lỗi',
}
export const MCC_NAP_COLORS: Record<MccKetQuaNap, string> = {
  da_ghi: 'green', khong_doi: 'default', dung: 'red', bo_luot: 'default', loi: 'red',
}
export const MCC_NHAT_KY_LOAI_LABELS: Record<MccNhatKy['loai'], string> = { doc: 'Đọc máy', nap: 'Tính công', sua: 'Hành chính sửa' }
export const MCC_NHAT_KY_LOAI_COLORS: Record<MccNhatKy['loai'], string> = { doc: 'blue', nap: 'green', sua: 'gold' }
export const MCC_XAC_NHAN_LABELS: Record<MccKieuXacNhan, string> = { du_ca: 'Hoàn thành ca', ve_som: 'Về sớm thật', gio_vao: 'Giờ vào thật' }
export const MCC_XAC_NHAN_COLORS: Record<MccKieuXacNhan, string> = { du_ca: 'green', ve_som: 'orange', gio_vao: 'blue' }

/** Trạng thái đọc máy: lần đọc thành công gần nhất cách bao lâu (trạm chạy 5 phút/lần) */
export function trangThaiDocMay(d: Pick<MccThietBi, 'doc_luc'> | null | undefined, bayGio = Date.now()): MccTrangThaiDoc {
  if (!d?.doc_luc) return 'chua_doc'
  const phut = (bayGio - Date.parse(d.doc_luc)) / 60_000
  return phut <= 15 ? 'dang_doc' : phut <= 60 ? 'cham' : 'mat_ket_noi'
}

/** Mã có lượt quẹt / đang dùng mà cần Hành chính xem (chưa ghép, xoá rồi có lại, ghép người nghỉ việc / khác bộ phận) */
export function maCanXem(m: MccMa, boPhan: string): string | null {
  if (m.bo_qua) return null
  if (!m.employee_id) return m.so_luot_30n > 0 ? 'Có lượt quẹt nhưng chưa ghép nhân viên' : null
  if (m.xuat_hien_lai_luc) return 'Mã đã xoá khỏi máy rồi lại có — kiểm tra người ghép'
  if (m.nv_trang_thai && m.nv_trang_thai !== 'active') return 'Đang ghép người không còn đi làm — không tính công'
  if (m.nv_bo_phan !== boPhan) return `Đang ghép người không thuộc ${boPhan} — không tính công`
  return null
}

/**
 * Đang CHẠY THỬ song song: bộ mới chưa ghi công thật lần nào (nap_luc trống) — bộ nạp cũ vẫn là người ghi, dữ liệu của nó được
 * chép đè lên bảng mcc_* mỗi 5 phút. Lúc này trang CHỈ ĐỂ XEM: sửa ở đây sẽ bị ghi đè, "Tính công ngay" sẽ thành người ghi thứ
 * hai (hàm mcc-nap cũng từ chối: MCC_CHUA_CHINH_THUC). Lần ghi đầu tiên của trạm = chuyển chính thức → trang tự mở sửa.
 */
export const mccDangChayThu = (d: Pick<MccThietBi, 'nap_luc'> | null | undefined) => !d?.nap_luc

const LOI_MCC: Record<string, string> = {
  MCC_KHONG_MO_LAI_XAC_NHAN: 'Xác nhận đã huỷ thì không mở lại được — thêm xác nhận mới.',
  MCC_KHONG_CO_QUYEN: 'Bạn chưa được cấp quyền thao tác máy chấm công.',
  MCC_TOKEN_SAI: 'Trạm gửi sai mã khoá.',
  MCC_CHUA_CHINH_THUC: 'Máy đang chạy thử song song với bộ nạp cũ — chưa tính công từ ERP được, chỉ xem trước.',
}
export function dichLoiMcc(e: unknown, fallback = 'Thao tác thất bại'): string {
  const s = e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e ?? '')
  const ma = Object.keys(LOI_MCC).find(k => s.includes(k))
  if (ma) return LOI_MCC[ma]
  if (s.includes('ux_mcc_xac_nhan_dang_dung')) return 'Người này ngày đó đã có xác nhận cùng loại — huỷ cái cũ trước khi thêm.'
  if (s.includes('ux_mcc_xac_nhan_chot_ca')) return 'Người này ngày đó đã có lời chốt ca (Hoàn thành ca hoặc Về sớm thật) — huỷ lời cũ trước khi thêm.'
  return dichLoiHeThong(e, fallback)
}

export const mccService = {
  async thietBi(): Promise<MccThietBi[]> {
    const { data, error } = await supabase.from('mcc_devices').select(COT_THIET_BI).order('code')
    if (error) throw error
    return (data ?? []) as unknown as MccThietBi[]
  },

  async ma(may: string): Promise<MccMa[]> {
    const { data, error } = await supabase.from('v_mcc_ma').select('*').eq('device_code', may).limit(3000)
    if (error) throw error
    return ((data ?? []) as MccMa[]).sort((a, b) => (Number(a.ma) || 1e9) - (Number(b.ma) || 1e9) || a.ma.localeCompare(b.ma))
  },

  /** Lượt quẹt trong khoảng ngày (lịch VN), mới nhất trước */
  async luot(may: string, tu: string, den: string, gioiHan = 3000): Promise<MccLuot[]> {
    const { data, error } = await supabase.from('mcc_punches').select('*').eq('device_code', may)
      .gte('punch_at', vnDayStartTs(tu)).lte('punch_at', vnDayEndTs(den))
      .order('punch_at', { ascending: false }).limit(gioiHan)
    if (error) throw error
    return (data ?? []) as MccLuot[]
  },

  async xacNhan(may: string, gioiHan = 300): Promise<MccXacNhan[]> {
    const { data, error } = await supabase.from('mcc_xac_nhan')
      .select('*, nhan_vien:employees!mcc_xac_nhan_employee_id_fkey(full_name, code)')
      .eq('device_code', may).order('ngay', { ascending: false }).order('tao_luc', { ascending: false }).limit(gioiHan)
    if (error) throw error
    return (data ?? []) as unknown as MccXacNhan[]
  },

  async nhatKy(may: string, gioiHan = 300): Promise<MccNhatKy[]> {
    const { data, error } = await supabase.from('mcc_nap_nhat_ky').select('*').eq('device_code', may)
      .order('luc', { ascending: false }).limit(gioiHan)
    if (error) throw error
    return (data ?? []) as MccNhatKy[]
  },

  /** Ghép / bỏ ghép / bỏ qua / đánh dấu mã cũ — trigger DB ghi người sửa + nhật ký */
  async suaMa(may: string, ma: string, p: { employee_id: string | null; bo_qua: boolean; ma_cu: boolean; ghi_chu: string | null }) {
    const { error } = await supabase.from('mcc_people')
      .update({ employee_id: p.employee_id, bo_qua: p.bo_qua, ma_cu: p.ma_cu, ghi_chu: p.ghi_chu?.trim() || null })
      .eq('device_code', may).eq('ma', ma)
    if (error) throw error
  },

  /** Bỏ lượt (quẹt thử) / tính lại lượt */
  async boLuot(may: string, ma: string, punchAt: string, boQua: boolean, lyDo: string | null) {
    const { error } = await supabase.from('mcc_punches')
      .update({ bo_qua: boQua, bo_qua_ly_do: boQua ? (lyDo?.trim() || null) : null })
      .eq('device_code', may).eq('ma', ma).eq('punch_at', punchAt)
    if (error) throw error
  },

  async themXacNhan(p: { device_code: string; employee_id: string; ngay: string; kieu: MccKieuXacNhan; ca_code: string | null; gio: string | null; ghi_chu: string | null }) {
    const { error } = await supabase.from('mcc_xac_nhan').insert({
      device_code: p.device_code, employee_id: p.employee_id, ngay: p.ngay, kieu: p.kieu,
      ca_code: laXacNhanChotCa(p.kieu) ? p.ca_code : null, gio: p.kieu === 'gio_vao' ? p.gio : null, ghi_chu: p.ghi_chu?.trim() || null,
    })
    if (error) throw error
  },

  async huyXacNhan(id: number) {
    const { error } = await supabase.from('mcc_xac_nhan').update({ huy_luc: new Date().toISOString() }).eq('id', id)
    if (error) throw error
  },

  /** Tìm nhân viên để ghép mã. Ô tìm trống + có boPhan → mọi người đang làm của bộ phận đó (ứng viên hay gặp nhất). */
  async timNhanVien(tuKhoa: string, boPhan?: string): Promise<MccNhanVienChon[]> {
    const t = tuKhoa.trim().replace(/[,%()]/g, ' ')
    const macDinh = !t && !!boPhan
    let q = supabase.from('employees')
      .select(macDinh
        ? 'id, code, full_name, status, department:departments!employees_department_id_fkey!inner(code, name)'
        : 'id, code, full_name, status, department:departments!employees_department_id_fkey(code, name)')
      .order('full_name').limit(macDinh ? 300 : 30)
    if (t) q = q.or(`full_name.ilike.%${t}%,code.ilike.%${t}%`)
    if (macDinh) q = q.eq('department.code', boPhan!).eq('status', 'active')
    const { data, error } = await q
    if (error) throw error
    return ((data ?? []) as unknown as { id: string; code: string; full_name: string; status: string | null; department: { code: string; name: string } | null }[])
      .map(e => ({ id: e.id, code: e.code, full_name: e.full_name, status: e.status, bo_phan: e.department?.code ?? null, ten_bo_phan: e.department?.name ?? null }))
  },

  async caSanXuat(): Promise<MccCa[]> {
    const { data, error } = await supabase.from('shifts').select('id, code, name, start_time, end_time')
      .in('code', ['SHORT_1', 'SHORT_2', 'SHORT_3', 'LONG_DAY', 'LONG_NIGHT', 'ADMIN_PROD'])
    if (error) throw error
    const thuTu = ['SHORT_1', 'SHORT_2', 'SHORT_3', 'LONG_DAY', 'LONG_NIGHT', 'ADMIN_PROD']
    return ((data ?? []) as MccCa[]).sort((a, b) => thuTu.indexOf(a.code) - thuTu.indexOf(b.code))
  },

  /** Gọi hàm máy chủ tính công ngay (không đọc máy — dùng lượt đã về ERP). chayKho = chỉ xem kế hoạch, không ghi. */
  async tinhCong(may: string, opt: { chayKho: boolean; choXoa?: boolean }): Promise<MccKetQuaTinh> {
    const { data, error } = await supabase.functions.invoke('mcc-nap', { body: { may, chay_kho: opt.chayKho, cho_xoa: !!opt.choXoa } })
    if (error) {
      // lỗi từ hàm (403/500) — đọc thông điệp thật trong thân trả về
      const ctx = (error as { context?: Response }).context
      if (ctx && typeof ctx.json === 'function') {
        const j = await ctx.json().catch(() => null) as { loi?: string } | null
        if (j?.loi) throw new Error(j.loi)
      }
      throw error
    }
    if ((data as { loi?: string })?.loi) throw new Error((data as { loi: string }).loi)
    return data as MccKetQuaTinh
  },
}
