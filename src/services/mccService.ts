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
import { compressImage } from '../lib/imageCompress'
import type { LoaiThieuLuot, VuongThieuLuot } from '../lib/xepCaMayChamCong'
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
  /** Mọi bản ghi của mã đang bị khoá trên máy (trạm báo; cột có từ migration hr_mcc_p4 — trước đó undefined) */
  khoa?: boolean | null
}

// ── Lệnh gửi máy (hr_mcc_p4_lenh_may.sql): ERP xếp lệnh, trạm làm trong lượt đọc 5 phút ──────────────
export type MccLoaiLenh = 'them' | 'doi_ten' | 'khoa' | 'mo' | 'xoa'
/** cho = chờ trạm · dang_lam = trạm đã cầm · cho_may = (thêm) chờ đăng ký khuôn mặt tại máy · xong · loi · huy */
export type MccTrangThaiLenh = 'cho' | 'dang_lam' | 'cho_may' | 'xong' | 'loi' | 'huy'
export interface MccLenh {
  id: number
  device_code: string
  ma: string
  loai: MccLoaiLenh
  ten: string | null
  ten_truoc: string | null
  employee_id: string | null
  ly_do: string | null
  trang_thai: MccTrangThaiLenh
  ket_qua: string | null
  chi_tiet: Record<string, unknown> | null
  so_lan: number
  tao_boi_ten: string | null
  tao_luc: string
  lam_luc: string | null
  xong_luc: string | null
  huy_boi_ten: string | null
  huy_luc: string | null
  nhan_vien: { full_name: string; code: string } | null
}
export const MCC_LENH_LABELS: Record<MccLoaiLenh, string> = {
  them: 'Thêm lên máy', doi_ten: 'Đổi tên trên máy', khoa: 'Khoá trên máy', mo: 'Mở khoá', xoa: 'Xoá khỏi máy',
}
export const MCC_LENH_TRANG_THAI_LABELS: Record<MccTrangThaiLenh, string> = {
  cho: 'Chờ trạm', dang_lam: 'Trạm đang làm', cho_may: 'Chờ đăng ký mặt tại máy', xong: 'Xong', loi: 'Không làm được', huy: 'Đã huỷ',
}
export const MCC_LENH_TRANG_THAI_COLORS: Record<MccTrangThaiLenh, string> = {
  cho: 'gold', dang_lam: 'blue', cho_may: 'gold', xong: 'green', loi: 'red', huy: 'red',
}
export const laLenhDangCho = (t: MccTrangThaiLenh) => t === 'cho' || t === 'dang_lam' || t === 'cho_may'

/** Tên gõ trên máy theo kiểu đang dùng: TÊN + chữ đầu họ đệm, không dấu, viết hoa ("Nguyễn Văn An" → "ANNV"; 11/12 mã khớp kiểu này 28/12) */
export function tenMayGoiY(hoTen: string): string {
  const w = hoTen.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (!w.length) return ''
  return (w[w.length - 1] + w.slice(0, -1).map(x => x[0]).join('')).toUpperCase().slice(0, 15)
}
/** Tên hợp lệ để đẩy lên máy (khớp ràng buộc DB mcc_lenh.ten) */
export const tenMayHopLe = (s: string) => /^[A-Za-z0-9][A-Za-z0-9 .-]{0,14}$/.test(s.trim())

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

// ── Luật 7: thiếu lượt quẹt (hr_mcc_p3_thieu_luot.sql — owner chốt 27/12/2026, áp ngày công từ 01/01/2027) ─────────────
/** Một lần thiếu lượt — BỘ NẠP ghi (mcc_thieu_luot), trang chỉ đọc. Luật đếm lần / còn thiếu bước nào ở xepCaMayChamCong. */
export interface MccThieuLuot {
  device_code: string
  employee_id: string
  moc: string
  ngay: string
  loai: LoaiThieuLuot
  lan: number | null
  can_giam_doc: boolean
  ca_goi_y: string | null
  gio_may: string
  da_tinh_cong: boolean
  ca_tinh: string | null
  cong: number
  vuong: VuongThieuLuot[]
  ly_do: string
  cap_nhat: string
  nhan_vien: { full_name: string; code: string } | null
}
/** da_nhac = Hành chính đã nhắc người lao động · nghi = ngày không quẹt đó người này KHÔNG đi làm (không tính lần) */
export type MccKieuNhacNho = 'da_nhac' | 'nghi'
export interface MccNhacNho {
  id: number
  device_code: string
  employee_id: string
  ngay: string
  kieu: MccKieuNhacNho
  ghi_chu: string | null
  loi: string
  tao_boi_ten: string | null
  tao_luc: string
  huy_luc: string | null
  huy_boi_ten: string | null
}
export type MccKetQuaGiamDoc = 'duyet' | 'khong_duyet'
/** Quyết định Giám đốc trên phiếu in cuối tháng — Hành chính tải ảnh phiếu đã ký lên (mỗi lô ảnh dùng chung nhiều dòng) */
export interface MccGiamDoc {
  id: number
  device_code: string
  lo: string
  employee_id: string
  ngay: string
  ket_qua: MccKetQuaGiamDoc
  ca_code: string | null
  anh: string[]
  ghi_chu: string | null
  loi: string
  tao_boi_ten: string | null
  tao_luc: string
  huy_luc: string | null
  huy_boi_ten: string | null
}
export const MCC_NHAC_NHO_LABELS: Record<MccKieuNhacNho, string> = { da_nhac: 'Đã nhắc nhở', nghi: 'Không đi làm' }
export const MCC_NHAC_NHO_COLORS: Record<MccKieuNhacNho, string> = { da_nhac: 'blue', nghi: 'default' }
export const MCC_GIAM_DOC_LABELS: Record<MccKetQuaGiamDoc, string> = { duyet: 'Giám đốc duyệt', khong_duyet: 'Giám đốc không duyệt' }
export const MCC_GIAM_DOC_COLORS: Record<MccKetQuaGiamDoc, string> = { duyet: 'green', khong_duyet: 'red' }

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
/** Nhãn cột "Kết quả" của nhật ký cho các việc Hành chính sửa (loai 'sua') — trigger DB ghi các mã này */
export const MCC_NHAT_KY_SUA_LABELS: Record<string, string> = {
  ghep_ma: 'Ghép mã', bo_luot: 'Bỏ lượt', tinh_lai_luot: 'Tính lại lượt', xac_nhan: 'Xác nhận', huy_xac_nhan: 'Huỷ xác nhận',
  nhac_nho: 'Đã nhắc nhở', ghi_nghi: 'Ghi không đi làm', huy_nhac_nho: 'Huỷ nhắc / không đi làm',
  giam_doc: 'Ảnh phiếu Giám đốc', huy_giam_doc: 'Huỷ quyết định Giám đốc',
  lenh_them: 'Thêm lên máy', lenh_doi_ten: 'Đổi tên trên máy', lenh_khoa: 'Khoá trên máy', lenh_mo: 'Mở khoá trên máy',
  lenh_xoa: 'Xoá khỏi máy', lenh_loi: 'Lệnh máy không làm được',
}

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
  MCC_NGHI_THIEU_LY_DO: 'Ghi "không đi làm" phải kèm lý do (nghỉ phép, ốm, việc riêng…).',
  MCC_NGHI_DA_NHAC: 'Ngày này đã đánh dấu "đã nhắc" — huỷ nhắc nhở trước khi ghi không đi làm.',
  MCC_NHAC_DA_GHI_NGHI: 'Ngày này đã ghi "không đi làm" — huỷ dòng đó trước khi đánh dấu đã nhắc.',
  MCC_ANH_SAI_CHO: 'Ảnh không nằm đúng thư mục của máy chấm công — tải lại ảnh.',
  MCC_ANH_SAI_KIEU: 'Chỉ nhận ảnh JPG, PNG hoặc WEBP.',
  MCC_ANH_CHI_NGUOI: 'Trạm không được tải ảnh.',
  MCC_MAY_KHONG_CO: 'Không có máy chấm công này.',
  // lệnh gửi máy (hr_mcc_p4)
  MCC_LENH_SAI: 'Lệnh không hợp lệ.',
  MCC_MA_SAI: 'Mã trên máy phải là số (1–8 chữ số, không bắt đầu bằng 0).',
  MCC_TEN_SAI: 'Tên trên máy chỉ gồm chữ không dấu, số, dấu cách — tối đa 15 ký tự.',
  MCC_MA_DANG_CO_LENH: 'Mã này đang có một lệnh chờ trạm làm — đợi xong hoặc huỷ lệnh đó trước.',
  MCC_MA_DA_DUNG: 'Mã này đã từng có trên máy — dùng mã mới để lượt cũ không về nhầm người.',
  MCC_MA_THU: 'Dải mã 9000 trở lên để thử — chọn mã nhỏ hơn.',
  MCC_HET_MA: 'Đã hết mã dưới 9000 — báo quản trị.',
  MCC_THIEU_NHAN_VIEN: 'Chọn một nhân viên đang làm để ghép với mã mới.',
  MCC_NHAN_VIEN_DANG_CHO_MA: 'Nhân viên này đang có một mã mới chờ đăng ký mặt — dùng mã đó hoặc huỷ lệnh cũ.',
  MCC_MA_KHONG_TREN_MAY: 'Mã không còn trên máy.',
  MCC_MA_QUAN_TRI: 'Không gửi lệnh cho mã quản trị máy.',
  MCC_DA_KHOA: 'Mã đã khoá rồi.',
  MCC_CHUA_KHOA: 'Mã đang mở, không cần mở khoá.',
  MCC_XOA_PHAI_KHOA: 'Phải KHOÁ mã trước rồi mới xoá khỏi máy.',
  MCC_TEN_KHONG_DOI: 'Tên mới giống tên đang có trên máy.',
  MCC_LENH_KHONG_HUY_DUOC: 'Lệnh này trạm đang làm hoặc đã xong — không huỷ được.',
}
export function dichLoiMcc(e: unknown, fallback = 'Thao tác thất bại'): string {
  const s = e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e ?? '')
  const ma = Object.keys(LOI_MCC).find(k => s.includes(k))
  if (ma) return LOI_MCC[ma]
  if (s.includes('ux_mcc_xac_nhan_dang_dung')) return 'Người này ngày đó đã có xác nhận cùng loại — huỷ cái cũ trước khi thêm.'
  if (s.includes('ux_mcc_xac_nhan_chot_ca')) return 'Người này ngày đó đã có lời chốt ca (Hoàn thành ca hoặc Về sớm thật) — huỷ lời cũ trước khi thêm.'
  if (s.includes('ux_mcc_nhac_nho_dang_dung')) return 'Người này ngày đó đã được đánh dấu rồi — tải lại trang để xem.'
  if (s.includes('ux_mcc_giam_doc_dang_dung')) return 'Người này ngày đó đã có quyết định Giám đốc — huỷ quyết định cũ trước khi tải lại.'
  if (s.includes('ux_mcc_lenh_mot_ma_dang_cho')) return LOI_MCC.MCC_MA_DANG_CO_LENH
  return dichLoiHeThong(e, fallback)
}

/** Gọi hàm máy chủ mcc-nap; lỗi 4xx/5xx → đọc thông điệp thật trong thân trả về */
async function goiMccNap<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('mcc-nap', { body })
  if (error) {
    const ctx = (error as { context?: Response }).context
    if (ctx && typeof ctx.json === 'function') {
      const j = await ctx.json().catch(() => null) as { loi?: string } | null
      if (j?.loi) throw new Error(j.loi)
    }
    throw error
  }
  if ((data as { loi?: string })?.loi) throw new Error((data as { loi: string }).loi)
  return data as T
}
const KHO_ANH_MCC = 'mcc-giay-to'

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

  /** Xác nhận từng người theo khoảng ngày công (gồm cả lời đã huỷ) — màn Thiếu lượt quẹt đọc lời chốt ca của từng lần */
  async xacNhanKhoang(may: string, tu: string, den: string): Promise<MccXacNhan[]> {
    const { data, error } = await supabase.from('mcc_xac_nhan')
      .select('*, nhan_vien:employees!mcc_xac_nhan_employee_id_fkey(full_name, code)')
      .eq('device_code', may).gte('ngay', tu).lte('ngay', den).order('tao_luc', { ascending: false }).limit(3000)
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
    return goiMccNap<MccKetQuaTinh>({ may, chay_kho: opt.chayKho, cho_xoa: !!opt.choXoa })
  },

  // ── Luật 7: thiếu lượt quẹt ────────────────────────────────────────────────
  /** Đã có bảng luật 7 chưa (migration hr_mcc_p3_thieu_luot.sql) — chưa có thì trang báo, không hiện lỗi đỏ. */
  async coLuat7(): Promise<boolean> {
    const { error } = await supabase.from('mcc_thieu_luot').select('ngay').limit(1)
    if (!error) return true
    if (/mcc_thieu_luot|PGRST205|42P01/.test(`${error.code ?? ''} ${error.message ?? ''}`)) return false
    throw error
  },

  /** Các lần thiếu lượt trong khoảng ngày công (bộ nạp ghi, cập nhật mỗi lần tính công) */
  async thieuLuot(may: string, tu: string, den: string): Promise<MccThieuLuot[]> {
    const { data, error } = await supabase.from('mcc_thieu_luot')
      .select('*, nhan_vien:employees!mcc_thieu_luot_employee_id_fkey(full_name, code)')
      .eq('device_code', may).gte('ngay', tu).lte('ngay', den)
      .order('ngay').order('moc').limit(3000)
    if (error) throw error
    return (data ?? []) as unknown as MccThieuLuot[]
  },

  /** Đánh dấu đã nhắc / không đi làm trong khoảng ngày (gồm cả dòng đã huỷ — để xem lịch sử) */
  async nhacNho(may: string, tu: string, den: string): Promise<MccNhacNho[]> {
    const { data, error } = await supabase.from('mcc_nhac_nho').select('*')
      .eq('device_code', may).gte('ngay', tu).lte('ngay', den).order('tao_luc', { ascending: false }).limit(3000)
    if (error) throw error
    return (data ?? []) as MccNhacNho[]
  },

  /** Thêm một hoặc nhiều dòng (một câu lệnh — lỗi một dòng thì không dòng nào vào). kieu 'nghi' bắt buộc ghi_chu (lý do). */
  async themNhacNho(may: string, ds: { employee_id: string; ngay: string; kieu: MccKieuNhacNho; ghi_chu?: string | null }[]) {
    if (!ds.length) return
    const { error } = await supabase.from('mcc_nhac_nho').insert(ds.map(x => ({
      device_code: may, employee_id: x.employee_id, ngay: x.ngay, kieu: x.kieu, ghi_chu: x.ghi_chu?.trim() || null,
    })))
    if (error) throw error
  },

  async huyNhacNho(id: number) {
    const { error } = await supabase.from('mcc_nhac_nho').update({ huy_luc: new Date().toISOString() }).eq('id', id)
    if (error) throw error
  },

  async giamDoc(may: string, tu: string, den: string): Promise<MccGiamDoc[]> {
    const { data, error } = await supabase.from('mcc_giam_doc').select('*')
      .eq('device_code', may).gte('ngay', tu).lte('ngay', den).order('tao_luc', { ascending: false }).limit(3000)
    if (error) throw error
    return (data ?? []) as MccGiamDoc[]
  },

  /** Tải MỘT ảnh phiếu đã ký vào kho riêng tư (qua đường dẫn ký sẵn của mcc-nap) → trả đường dẫn để ghi vào quyết định */
  async taiAnhGiamDoc(may: string, file: File): Promise<string> {
    const nen = await compressImage(file, { maxDim: 2200, quality: 0.82 })
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(nen.type)) throw new Error('MCC_ANH_SAI_KIEU')
    const { duong_dan, token } = await goiMccNap<{ duong_dan: string; token: string }>({ may, anh: { viec: 'tai_len', kieu: nen.type } })
    const { error } = await supabase.storage.from(KHO_ANH_MCC).uploadToSignedUrl(duong_dan, token, nen, { contentType: nen.type })
    if (error) throw error
    return duong_dan
  },

  /** Ghi quyết định Giám đốc cho nhiều lần thiếu lượt cùng MỘT lô ảnh. ca_code chỉ giữ khi duyệt (NULL = ca gợi ý). */
  async themGiamDoc(may: string, anh: string[], ds: { employee_id: string; ngay: string; ket_qua: MccKetQuaGiamDoc; ca_code: string | null; ghi_chu?: string | null }[]) {
    if (!ds.length) return
    const lo = crypto.randomUUID()
    const { error } = await supabase.from('mcc_giam_doc').insert(ds.map(x => ({
      device_code: may, lo, employee_id: x.employee_id, ngay: x.ngay, ket_qua: x.ket_qua,
      ca_code: x.ket_qua === 'duyet' ? x.ca_code : null, anh, ghi_chu: x.ghi_chu?.trim() || null,
    })))
    if (error) throw error
  },

  async huyGiamDoc(id: number) {
    const { error } = await supabase.from('mcc_giam_doc').update({ huy_luc: new Date().toISOString() }).eq('id', id)
    if (error) throw error
  },

  // ── Lệnh gửi máy (thêm / đổi tên / khoá / mở / xoá mã trên máy) ────────────
  /** Đã có hàng lệnh chưa (migration hr_mcc_p4_lenh_may.sql) — chưa có thì trang ẩn các nút gửi máy, không báo lỗi đỏ. */
  async coHangLenh(): Promise<boolean> {
    const { error } = await supabase.from('mcc_lenh').select('id').limit(1)
    if (!error) return true
    if (/mcc_lenh|PGRST205|42P01/.test(`${error.code ?? ''} ${error.message ?? ''}`)) return false
    throw error
  },

  async lenh(may: string, gioiHan = 300): Promise<MccLenh[]> {
    const { data, error } = await supabase.from('mcc_lenh')
      .select('*, nhan_vien:employees!mcc_lenh_employee_id_fkey(full_name, code)')
      .eq('device_code', may).order('id', { ascending: false }).limit(gioiHan)
    if (error) throw error
    return (data ?? []) as unknown as MccLenh[]
  },

  /** Mã mới gợi ý: số kế tiếp sau mã lớn nhất TỪNG có trên máy (dưới 9000) */
  async maGoiY(may: string): Promise<string> {
    const { data, error } = await supabase.rpc('fn_mcc_ma_goi_y', { p_device: may })
    if (error) throw error
    return String(data)
  },

  /** Xếp một lệnh cho trạm. Luật chặn (mã quản trị, xoá phải khoá trước, mã thêm chưa từng dùng…) nằm ở DB. */
  async taoLenh(p: { may: string; loai: MccLoaiLenh; ma: string; ten?: string | null; employeeId?: string | null; lyDo?: string | null }): Promise<number> {
    const { data, error } = await supabase.rpc('fn_mcc_lenh_tao', {
      p_device: p.may, p_loai: p.loai, p_ma: p.ma.trim(), p_ten: p.ten?.trim() || null,
      p_employee: p.employeeId ?? null, p_ly_do: p.lyDo?.trim() || null,
    })
    if (error) throw error
    return Number(data)
  },

  async huyLenh(id: number) {
    const { error } = await supabase.rpc('fn_mcc_lenh_huy', { p_id: id })
    if (error) throw error
  },

  /** Link xem ảnh phiếu (hết hạn sau 1 giờ) */
  async xemAnh(may: string, duongDan: string[]): Promise<{ duong_dan: string; url: string | null }[]> {
    if (!duongDan.length) return []
    const kq = await goiMccNap<{ anh: { duong_dan: string; url: string | null }[] }>({ may, anh: { viec: 'xem', duong_dan: duongDan } })
    return kq.anh ?? []
  },
}
