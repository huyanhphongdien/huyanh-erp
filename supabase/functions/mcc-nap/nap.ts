// ============================================================================
// TÍNH CÔNG TỪ MÁY CHẤM CÔNG → bảng attendance — lõi dùng chung
// File: supabase/functions/mcc-nap/nap.ts · DB: docs/migrations/hr_mcc_p1_tram_cham_cong.sql
// ============================================================================
// Chạy ở hàm máy chủ mcc-nap (Deno, trạm gọi sau mỗi lần đọc máy) và ở bản chạy thử trên máy tính (Node,
// --experimental-strip-types). Viết lại từ bộ nạp máy tính dùng 25–26/12/2026 — CÙNG LUẬT, chỉ đổi nơi đọc / ghi:
//   lượt quẹt   ← mcc_punches (trạm đẩy lên qua fn_mcc_push; bo_qua = quẹt thử)
//   sổ ghép     ← mcc_people (mã ↔ nhân viên · bỏ qua · mã cũ của cùng người — Hành chính sửa ở trang Máy chấm công)
//   xác nhận    ← mcc_xac_nhan (hoàn thành ca / giờ vào thật của TỪNG NGƯỜI)
//   luật 7      ← mcc_nhac_nho (đã nhắc / không đi làm) + mcc_giam_doc (ảnh phiếu Giám đốc) + leave_requests đã duyệt
//               → mcc_thieu_luot (các lần thiếu lượt quẹt — màn Hành chính đọc). Chưa có bảng (hr_mcc_p3) → giữ luật quên ra cũ
//   sổ dòng máy ← mcc_so_dong + mcc_khoa_tay
//   giờ tính    ← mcc_devices.doc_luc (giờ bắt đầu lần đọc máy thành công gần nhất)
//   khoá chạy   ← fn_mcc_giu_khoa / fn_mcc_nha_khoa
//   trạng thái  → mcc_devices.nap_* + mcc_nap_nhat_ky
// Luật an toàn (giữ nguyên):
//  - Chỉ đụng dòng attendance mang dấu máy (mcc_devices.marker). Dòng app / sửa tay không bao giờ bị sửa / xoá.
//  - Ngày người đó đã có dòng KHÔNG phải của máy (app, Hành chính nhập tay, phép, công tác) → máy bỏ qua ngày đó (tay thắng
//    máy); giờ các dòng đó làm vách ngăn khi ghép vào / ra; dòng máy chưa ai đụng của ngày đó được rút đi (khỏi trùng công).
//  - Dòng MÁY bị người khác sửa / xoá trên ERP (nhật ký sửa, X vắng, gán phép / công tác, Xoá ca…) → khoá người × ngày
//    VĨNH VIỄN: máy không thêm / sửa / xoá nữa. Riêng app tự đóng ca (auto_checkout) → máy lấy lại bằng lượt quẹt thật.
//  - Chỉ nhân viên đã ghép, đang làm, thuộc bộ phận của máy. Tăng ca (overtime_minutes) luôn 0 — chỉ ghi chú.
//  - Giờ tính = lần đọc máy thành công gần nhất, không phải giờ hiện tại, và không lùi về trước lần ghi trước: máy tính
//    trạm tắt / mất kết nối thì ca chưa thấy lượt ra KHÔNG bị tự chốt "quá giờ"; đọc lại được thì nạp bù đủ.
//  - Chốt an toàn trước khi ghi: lượt quẹt trên ERP ít hơn lần ghi trước, hoặc có dòng phải xoá mà không có dòng thay
//    → KHÔNG ghi gì, báo "dừng" để người xem.
// Luật xếp ca từng người: src/lib/xepCaMayChamCong.ts · suy ca của kíp: src/lib/suyCaKip.ts (một nguồn luật).
// ============================================================================

import {
  LOAI_THIEU_LUOT_LABEL, LUAT_XEP_CA, NOI_CA, TRANG_THAI_PHIEN_LABEL, VUONG_THIEU_LUOT_LABEL, apLuatThieuLuot, chotTheoGioMay, gioVN,
  hoanThanhCa, mocVN, ngayVN, tachCaKip, thoiLuong, tuGioMay, xepCaMotNguoi,
} from '../../../src/lib/xepCaMayChamCong.ts'
import type { CaMau, LanThieuLuot, LuatXepCa, NgayPhaiQuet, PhienLam, XuLyThieuLuot } from '../../../src/lib/xepCaMayChamCong.ts'
import { KIP_NGHI, chuanHoaCaKip, suyCaKip, tenCaKip } from '../../../src/lib/suyCaKip.ts'
import type { KetQuaSuyKip, ThanhVienKip } from '../../../src/lib/suyCaKip.ts'

/** 6 ca của Bộ phận Sản xuất — KHÔNG có HC Văn phòng (owner 25/12/2026). */
export const CA_SAN_XUAT = ['SHORT_1', 'SHORT_2', 'SHORT_3', 'LONG_DAY', 'LONG_NIGHT', 'ADMIN_PROD']
const NGAY_MS = 86_400_000
const MAY_CHAM_PHUT = 20 // quá ngần này phút chưa đọc được máy → "máy chậm", không tự chốt ca quá giờ
const GHI_CHU_CUA_MAY = 'Máy chấm công · mã máy '
const TRANG_THAI_CUA_MAY = new Set(['present', 'late', 'early_leave', 'late_and_early'])

export interface KetNoi {
  url: string
  /** khoá service_role — KHÔNG bao giờ in ra */
  khoa: string
}
export type KetQuaNap = 'da_ghi' | 'khong_doi' | 'dung' | 'bo_luot' | 'loi'
export interface TuyChonNap {
  /** mcc_devices.code */
  may: string
  /** false = chạy khô: tính + in kế hoạch, không ghi gì (kể cả trạng thái) */
  thucHien: boolean
  /** giả lập giờ tính (ms) — chỉ chạy khô; chỉ thấy lượt quẹt tới giờ đó */
  bayGio?: number
  /** giả lập lượt quẹt thêm (mã máy + "YYYY-MM-DD HH:mm:ss" giờ VN) — chỉ chạy khô */
  luotGia?: { ma: string; raw: string }[]
  /** chỉ xét phiên từ ngày này (mặc định = ngày bắt đầu của máy) */
  tu?: string
  /** NGƯỜI có quyền đã xem và đồng ý: dòng máy phải xoá mà không có dòng thay (ghép lại mã, bỏ lượt quẹt thử, người
   *  nghỉ việc / chuyển bộ phận…) được xoá luôn thay vì dừng. Không bao giờ bỏ chốt "lượt quẹt ít đi". Trạm không gửi cờ này. */
  choXoa?: boolean
  /** giả lập ngưỡng luật (vd thieuLuotTuNgay sớm hơn để xem trước luật 7 trên dữ liệu thật) — chỉ chạy khô */
  luat?: Partial<LuatXepCa>
}
export interface BaoCaoNap {
  ketQua: KetQuaNap
  thongDiep: string
  /** bản in kế hoạch / kết quả từng dòng (như bộ nạp máy tính in ra màn hình) */
  dong: string[]
  chiTiet: Record<string, unknown>
}

interface ThietBi {
  code: string; ten: string; marker: string; department_code: string; ngay_bat_dau: string
  diem_lat: number; diem_lng: number; active: boolean
  doc_luc: string | null; bay_gio_ghi: string | null; so_luot_kho: number | null; may_cham: boolean
}
interface MaMay {
  ma: string; ten_may: string | null; tren_may: boolean; mat_luc: string | null; xuat_hien_lai_luc: string | null
  employee_id: string | null; bo_qua: boolean; ma_cu: boolean
}
interface DongCong {
  id: string; employee_id: string; date: string; check_in_time: string | null; check_out_time: string | null
  shift_id: string | null; check_in_device: string | null; notes: string | null; status: string
  working_minutes: number | null; late_minutes: number | null; early_leave_minutes: number | null
  work_units: number | null; break_minutes: number | null; shift_date: string | null
  check_in_lat: number | null; check_in_lng: number | null; check_out_lat: number | null; check_out_lng: number | null
  is_gps_verified: boolean | null; overtime_minutes: number | null
  auto_checkout?: boolean | null
}
const COT_DOC = `id, employee_id, date::text as date, check_in_time, check_out_time, shift_id, check_in_device, notes, status,
  working_minutes, late_minutes, early_leave_minutes, work_units, break_minutes, shift_date::text as shift_date,
  check_in_lat, check_in_lng, check_out_lat, check_out_lng, is_gps_verified, overtime_minutes, auto_checkout`

// Các cột bộ nạp ghi — dùng cả để so (sửa hay giữ nguyên) lẫn làm dấu kiểm của sổ dòng máy
const COT_SO = ['date', 'shift_date', 'check_in_time', 'check_out_time', 'shift_id', 'status', 'working_minutes',
  'overtime_minutes', 'late_minutes', 'early_leave_minutes', 'work_units', 'break_minutes', 'check_in_lat', 'check_in_lng',
  'check_out_lat', 'check_out_lng', 'is_gps_verified', 'notes'] as const
const COT_SO_NUM = new Set(['working_minutes', 'overtime_minutes', 'late_minutes', 'early_leave_minutes', 'work_units', 'break_minutes',
  'check_in_lat', 'check_in_lng', 'check_out_lat', 'check_out_lng'])

const q = (s: string) => `'${s.replace(/'/g, "''")}'`
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : null)
const iso = (t: number | null) => (t == null ? null : new Date(t).toISOString())
const giaTriChuan = (v: unknown, k: string): unknown =>
  v == null ? null : k.endsWith('_time') ? ms(String(v)) : COT_SO_NUM.has(k) ? Number(v) : v
const dauKiem = (d: DongCong) => JSON.stringify(COT_SO.map(k => giaTriChuan(d[k], k)))
const cotKhacDau = (dauCu: string, d: DongCong) => {
  const cu = JSON.parse(dauCu) as unknown[]
  return COT_SO.filter((k, i) => JSON.stringify(cu[i]) !== JSON.stringify(giaTriChuan(d[k], k)))
}
/** "YYYY-MM-DD HH:mm:ss" giờ VN */
const vnChuoi = (t: number) => new Date(t).toLocaleString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
/** "HH:mm DD/MM" giờ VN */
const gioNgayVN = (t: number) => {
  const s = vnChuoi(t)
  return `${s.slice(11, 16)} ${s.slice(8, 10)}/${s.slice(5, 7)}`
}
const soMa = (ma: string) => (/^\d+$/.test(ma) ? Number(ma) : Number.MAX_SAFE_INTEGER)

interface SoDaGhi {
  dong: Record<string, { nv: string; ngay: string; dau: string }>   // attendance.id → dòng máy đã ghi + dấu kiểm
  khoa_tay: Record<string, { luc: string; ly_do: string }>          // `${employee_id}|${ngày}` → máy không đụng nữa
}

function taoDb(kn: KetNoi) {
  const HDR = { apikey: kn.khoa, Authorization: `Bearer ${kn.khoa}`, 'Content-Type': 'application/json; charset=utf-8' }
  // Mỗi lệnh gọi ERP tối đa 60 giây — mạng treo thì báo lỗi, không treo cả lượt
  const HET_GIO = () => AbortSignal.timeout(60_000)
  async function sql<T = Record<string, unknown>>(cau: string): Promise<T[]> {
    const r = await fetch(`${kn.url}/rest/v1/rpc/agent_sql`, { method: 'POST', headers: HDR, body: JSON.stringify({ q: cau }), signal: HET_GIO() })
    const t = await r.text()
    if (!r.ok) throw new Error(`agent_sql → ${r.status}: ${t.slice(0, 300)}`)
    const j = t ? JSON.parse(t) : []
    return (Array.isArray(j) ? j : [j]) as T[]
  }
  async function rest(method: string, duongDan: string, body?: unknown, prefer = 'return=representation'): Promise<unknown> {
    const r = await fetch(`${kn.url}/rest/v1/${duongDan}`, {
      method, headers: { ...HDR, Prefer: prefer }, body: body === undefined ? undefined : JSON.stringify(body), signal: HET_GIO(),
    })
    const t = await r.text()
    if (!r.ok) throw new Error(`${method} ${duongDan.split('?')[0]} → ${r.status}: ${t.slice(0, 300)}`)
    return t ? JSON.parse(t) : null
  }
  async function rpc(ten: string, thamSo: Record<string, unknown>): Promise<unknown> {
    return rest('POST', `rpc/${ten}`, thamSo)
  }
  return { sql, rest, rpc }
}

export async function napMayChamCong(kn: KetNoi, tc: TuyChonNap): Promise<BaoCaoNap> {
  if ((tc.bayGio != null || (tc.luotGia && tc.luotGia.length) || (tc.luat && Object.keys(tc.luat).length)) && tc.thucHien) {
    throw new Error('Giả lập (giờ tính / lượt quẹt giả / ngưỡng luật) chỉ chạy khô, không ghi')
  }
  const db = taoDb(kn)
  const dong: string[] = []
  const log = (s = '') => { dong.push(s) }
  const dev = (await db.sql<ThietBi>(
    `select code, ten, marker, department_code, ngay_bat_dau::text as ngay_bat_dau, diem_lat, diem_lng, active, doc_luc,
            bay_gio_ghi, so_luot_kho, may_cham
     from mcc_devices where code = ${q(tc.may)}`))[0]
  if (!dev) throw new Error(`Không thấy máy chấm công "${tc.may}" trên ERP (mcc_devices)`)
  if (!dev.active) return { ketQua: 'dung', thongDiep: 'máy chấm công đang tắt trên ERP (active = false)', dong, chiTiet: {} }

  // Trạng thái + nhật ký — chỉ lần GHI THẬT. "không đổi" chạy 5 phút/lần → chỉ ghi nhật ký khi máy vừa chậm / vừa đọc lại được
  const bao = async (ketQua: KetQuaNap, thongDiep: string, them: Record<string, unknown> = {}, cotThem: Record<string, unknown> = {}) => {
    if (!tc.thucHien) return
    const mayCham = them.may_cham === true
    const ghiDong = (ketQua !== 'khong_doi' && ketQua !== 'bo_luot') || mayCham !== !!dev.may_cham
    await db.rest('PATCH', `mcc_devices?code=eq.${encodeURIComponent(tc.may)}`, {
      nap_luc: new Date().toISOString(), nap_ket_qua: ketQua, nap_thong_diep: thongDiep.slice(0, 4000), nap_chi_tiet: them,
      may_cham: mayCham, ...cotThem,
    }, 'return=minimal')
    if (ghiDong) {
      await db.rest('POST', 'mcc_nap_nhat_ky', {
        device_code: tc.may, loai: 'nap', ket_qua: ketQua, thong_diep: thongDiep.slice(0, 4000), chi_tiet: them,
      }, 'return=minimal')
    }
  }

  const chay = async (): Promise<BaoCaoNap> => {
    const TU = tc.tu ?? dev.ngay_bat_dau
    const MARKER = dev.marker
    const BO_PHAN = dev.department_code
    const docLuc = ms(dev.doc_luc)
    const bayGioGhiTruoc = ms(dev.bay_gio_ghi)
    const BAY_GIO = tc.bayGio != null ? tc.bayGio
      : docLuc != null ? Math.min(Date.now(), Math.max(docLuc, bayGioGhiTruoc ?? -Infinity)) : Date.now()
    log(`${tc.thucHien ? 'GHI THẬT' : 'CHẠY KHÔ (không ghi gì)'} · giờ tính ${new Date(BAY_GIO).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} · từ ngày ${TU}`)
    // máy chấm công "chậm" = giờ tính (lượt quẹt đã chắc về ERP) cách giờ thật quá MAY_CHAM_PHUT phút — giả lập thì không xét
    const mayCham = docLuc != null && tc.bayGio == null && Date.now() - BAY_GIO > MAY_CHAM_PHUT * 60_000
    if (docLuc == null) {
      const ly = 'chưa có lần đọc máy chấm công thành công nào — không biết lượt quẹt đã về tới đâu'
      if (tc.thucHien) {
        log(`TỰ ĐỘNG: DỪNG — ${ly}`)
        await bao('dung', ly)
        return { ketQua: 'dung', thongDiep: ly, dong, chiTiet: {} }
      }
      log('  ⚠ chưa có lần đọc máy chấm công thành công nào — giờ tính = giờ hiện tại')
    } else {
      log(`  TỰ ĐỘNG · lượt quẹt chắc chắn đã về ERP tới ${gioNgayVN(docLuc)} (lần đọc máy thành công gần nhất)${tc.bayGio != null ? ' — đang giả lập giờ tính'
        : BAY_GIO > docLuc ? ` · giờ tính giữ ${gioNgayVN(BAY_GIO)} của lần ghi trước (không lùi)` : ' → tính công theo giờ đó'}`)
      if (mayCham) log(`  ⚠ máy chấm công chưa đọc được ${Math.round((Date.now() - BAY_GIO) / 60_000)} phút — ca nào chưa thấy lượt ra thì CHƯA tự chốt; đọc lại được sẽ nạp bù`)
    }

    // ── Lượt quẹt + sổ ghép
    const soLuotKho = Number((await db.sql<{ n: number }>(
      `select count(*)::int as n from mcc_punches where device_code = ${q(tc.may)}`))[0]?.n ?? 0)
    const luotDb = await db.sql<{ ma: string; punch_at: string; bo_qua: boolean }>(
      `select ma, punch_at, bo_qua from mcc_punches
       where device_code = ${q(tc.may)} and punch_at >= ((${q(TU)}::date - 2)::timestamp at time zone 'Asia/Ho_Chi_Minh')
       order by punch_at, ma`)
    if (tc.luotGia?.length) log(`GIẢ LẬP: trộn thêm ${tc.luotGia.length} lượt quẹt giả`)
    const luot = [
      ...luotDb.map(r => { const t = ms(r.punch_at)!; return { maGoc: r.ma, raw: vnChuoi(t), t, boQua: !!r.bo_qua } }),
      ...(tc.luotGia ?? []).map(r => ({ maGoc: r.ma, raw: r.raw, t: tuGioMay(r.raw), boQua: false })),
    ].filter(r => r.maGoc && !Number.isNaN(r.t) && (tc.bayGio == null || r.t <= BAY_GIO))

    const maMay = await db.sql<MaMay>(
      `select ma, ten_may, tren_may, mat_luc, xuat_hien_lai_luc, employee_id, bo_qua, ma_cu
       from mcc_people where device_code = ${q(tc.may)}`)
    const maTheoSo = new Map(maMay.map(m => [m.ma, m]))
    const daGhep = maMay.filter(m => m.employee_id && !m.bo_qua)
    const chuaGhep = [...new Set(luot.map(l => l.maGoc))]
      .filter(m => { const x = maTheoSo.get(m); return !x || (!x.employee_id && !x.bo_qua) })
      .sort((a, b) => soMa(a) - soMa(b))

    // ── Hồ sơ ERP, ca, toạ độ, dòng công đã có
    const empIdsGhep = [...new Set(daGhep.map(m => m.employee_id!))]
    const nv = (empIdsGhep.length ? await db.sql<{ id: string; code: string; full_name: string; bp: string | null; status: string }>(
      `select e.id, e.code, e.full_name, d.code as bp, e.status from employees e left join departments d on d.id = e.department_id
       where e.id in (${empIdsGhep.map(q).join(',')})`) : []).sort((a, b) => a.code.localeCompare(b.code))

    const caDb = await db.sql<Record<string, string | number | boolean | null>>(
      `select s.id, s.code, s.name, s.start_time::text as start_time, s.end_time::text as end_time, s.crosses_midnight,
              s.work_units, s.break_minutes, s.standard_hours, s.late_threshold_minutes, s.early_leave_threshold_minutes
       from department_shift_config c join shifts s on s.id = c.shift_id join departments d on d.id = c.department_id
       where d.code = ${q(BO_PHAN)} and s.code in (${CA_SAN_XUAT.map(q).join(',')})`)
    const caMau: CaMau[] = caDb.map(s => ({
      id: String(s.id), code: String(s.code), ten: String(s.name),
      batDau: String(s.start_time), ketThuc: String(s.end_time), quaDem: !!s.crosses_midnight,
      cong: Number(s.work_units ?? 1), nghiPhut: Number(s.break_minutes ?? 60), gioChuan: Number(s.standard_hours ?? 8),
      treChoPhepPhut: Number(s.late_threshold_minutes || 15), veSomChoPhepPhut: Number(s.early_leave_threshold_minutes || 15),
    }))
    if (caMau.length !== CA_SAN_XUAT.length) throw new Error(`Chỉ đọc được ${caMau.length}/${CA_SAN_XUAT.length} ca của ${BO_PHAN}`)
    const caId = new Map(caMau.map(c => [c.code, c.id!]))

    const gps = await db.sql<{ setting_value: { locations?: { name: string; latitude: number; longitude: number }[] } }>(
      `select setting_value from attendance_settings where setting_key = 'gps_config'`)
    const diem = gps[0]?.setting_value?.locations?.find(l =>
      Math.abs(Number(l.latitude) - Number(dev.diem_lat)) < 0.01 && Math.abs(Number(l.longitude) - Number(dev.diem_lng)) < 0.01)
    if (!diem) throw new Error('Không thấy điểm nhà máy của máy chấm công trong gps_config (cài đặt GPS chấm công)')

    const empIds = nv.map(x => x.id)
    const kipRows = empIds.length ? await db.sql<{ employee_id: string; team_id: string; code: string; name: string; tu: string; den: string | null }>(
      `select m.employee_id, t.id as team_id, t.code, t.name, m.effective_from::text as tu, m.effective_to::text as den
       from shift_team_members m join shift_teams t on t.id = m.team_id
       where t.is_active and m.employee_id in (${empIds.map(q).join(',')})`) : []
    const kipCua = (empId: string, ngay: string) => kipRows
      .filter(k => k.employee_id === empId && k.tu <= ngay && (!k.den || k.den >= ngay))
      .sort((a, b) => b.tu.localeCompare(a.tu))[0] ?? null
    const daCo = empIds.length ? await db.sql<DongCong>(
      `select ${COT_DOC} from attendance where employee_id in (${empIds.map(q).join(',')}) and date >= (${q(TU)}::date - 1)`) : []
    const tenTheoId = new Map(nv.map(x => [x.id, x.full_name]))
    const empSet = new Set(empIds)

    // ── Sổ dòng máy đã ghi (trên ERP). Dòng máy bị NGƯỜI khác sửa / xoá → khoá người × ngày vĩnh viễn
    const soDongDb = await db.sql<{ attendance_id: string; employee_id: string; ngay: string; dau: string }>(
      `select attendance_id, employee_id, ngay::text as ngay, dau from mcc_so_dong where device_code = ${q(tc.may)}`)
    const khoaDb = await db.sql<{ employee_id: string; ngay: string; luc: string; ly_do: string }>(
      `select employee_id, ngay::text as ngay, luc, ly_do from mcc_khoa_tay where device_code = ${q(tc.may)}`)
    const soDau = new Map(soDongDb.map(x => [x.attendance_id, x]))
    const soCo = soDongDb.length > 0 || dev.bay_gio_ghi != null
    const so: SoDaGhi = {
      dong: Object.fromEntries(soDongDb.map(x => [x.attendance_id, { nv: x.employee_id, ngay: x.ngay, dau: x.dau }])),
      khoa_tay: Object.fromEntries(khoaDb.map(k => [`${k.employee_id}|${k.ngay}`, { luc: k.luc, ly_do: k.ly_do }])),
    }
    const coNhatKy = new Set<string>()
    const idsMay = daCo.filter(d => d.check_in_device === MARKER).map(d => d.id)
    for (let i = 0; i < idsMay.length; i += 200) {
      for (const x of await db.sql<{ attendance_id: string }>(
        `select distinct attendance_id from attendance_edit_logs where attendance_id in (${idsMay.slice(i, i + 200).map(q).join(',')})`)) {
        coNhatKy.add(x.attendance_id)
      }
    }
    /** Dòng máy này đã bị NGƯỜI khác đụng chưa → lý do (null = vẫn là dòng của máy, máy được sửa / xoá). */
    const nguoiDaDung = (d: DongCong): string | null => {
      if (coNhatKy.has(d.id)) return 'Hành chính đã sửa (có nhật ký sửa công)'
      if (!TRANG_THAI_CUA_MAY.has(d.status)) return `trạng thái do người khác đặt (${d.status})`
      if (!(d.notes ?? '').startsWith(GHI_CHU_CUA_MAY)) return 'ghi chú đã bị sửa ngoài bộ nạp'
      const x = so.dong[d.id]
      if (x && d.auto_checkout !== true && x.dau !== dauKiem(d)) return `đã bị sửa ngoài bộ nạp (${cotKhacDau(x.dau, d).join(', ')})`
      return null
    }
    const khoaMoi: string[] = []
    const khoaNgay = (nvId: string, ngay: string, lyDo: string) => {
      const k = `${nvId}|${ngay}`
      if (so.khoa_tay[k]) return
      so.khoa_tay[k] = { luc: new Date().toISOString(), ly_do: lyDo }
      khoaMoi.push(k)
    }
    const laKhoaTay = (nvId: string, ngay: string) => !!so.khoa_tay[`${nvId}|${ngay}`]
    const dongMayHienCo = new Map(daCo.filter(d => d.check_in_device === MARKER && d.date >= TU).map(d => [d.id, d]))
    // (1) dòng máy đã ghi mà nay không còn trên ERP → có người đã xoá (đánh X vắng / Xoá ca / thay bằng ký hiệu khác)
    for (const [id, x] of Object.entries(so.dong)) {
      if (x.ngay < TU || !empSet.has(x.nv) || dongMayHienCo.has(id)) continue
      khoaNgay(x.nv, x.ngay, 'dòng máy đã bị xoá trên ERP (đánh vắng / xoá ca / thay bằng dòng khác)')
      delete so.dong[id]
    }
    // (2) dòng máy còn đó nhưng đã bị sửa
    let chuaCoTrongSo = 0
    for (const d of dongMayHienCo.values()) {
      if (laKhoaTay(d.employee_id, d.date)) { delete so.dong[d.id]; continue }
      const lyDo = nguoiDaDung(d)
      if (lyDo) { khoaNgay(d.employee_id, d.date, lyDo); delete so.dong[d.id]; continue }
      if (!so.dong[d.id]) chuaCoTrongSo++ // chưa có trong sổ (lần ghi trước bị ngắt giữa chừng) → nhận là dòng của máy
    }

    // ── Mã chính của từng người (ghi chú dòng công "mã máy …"): mã KHÔNG đánh dấu mã cũ; còn trên máy; quẹt gần nhất; số nhỏ
    const luotCuoiMa = new Map<string, number>()
    for (const l of luot) luotCuoiMa.set(l.maGoc, Math.max(luotCuoiMa.get(l.maGoc) ?? 0, l.t))
    const maCua = new Map<string, MaMay[]>()
    for (const m of daGhep) maCua.set(m.employee_id!, [...(maCua.get(m.employee_id!) ?? []), m])
    const maChinhCua = new Map<string, string>()
    for (const [empId, ds] of maCua) {
      const xep = [...ds].sort((a, b) => Number(a.ma_cu) - Number(b.ma_cu) || Number(b.tren_may) - Number(a.tren_may)
        || (luotCuoiMa.get(b.ma) ?? 0) - (luotCuoiMa.get(a.ma) ?? 0) || soMa(a.ma) - soMa(b.ma))
      maChinhCua.set(empId, xep[0].ma)
    }

    // ── Người được nạp (đã ghép, hồ sơ ở bộ phận của máy, đang làm, có lượt quẹt)
    const inRa: string[] = []
    for (const m of daGhep.filter(x => x.ma_cu).sort((a, b) => soMa(a.ma) - soMa(b.ma))) {
      const chinh = maChinhCua.get(m.employee_id!)
      const matLuc = ms(m.mat_luc)
      if (!m.tren_may && matLuc != null) {
        const sau = luot.filter(l => l.maGoc === m.ma && l.t > matLuc).length
        if (sau) inRa.push(`  ⚠ Mã CŨ ${m.ma} đã xoá trên máy (${vnChuoi(matLuc)}) mà vẫn có ${sau} lượt sau đó — kiểm tra lại máy (vẫn tính cho mã ${chinh})`)
      } else {
        const n = luot.filter(l => l.maGoc === m.ma).length
        if (n) inRa.push(`  ⚠ ${n} lượt quẹt bằng mã CŨ ${m.ma} → tính cho mã ${chinh} (cùng người) — nên xoá mã ${m.ma} trên máy`)
      }
    }
    for (const m of daGhep.filter(x => x.xuat_hien_lai_luc)) {
      inRa.push(`  ⚠ Mã ${m.ma} đã xoá trên máy rồi lại có (${vnChuoi(ms(m.xuat_hien_lai_luc)!)}) — kiểm tra lại người ghép (đang tính cho ${tenTheoId.get(m.employee_id!) ?? '?'})`)
    }
    for (const [empId, ds] of maCua) {
      const dangDung = ds.filter(m => !m.ma_cu)
      if (dangDung.length > 1) inRa.push(`  ⚠ ${tenTheoId.get(empId) ?? '?'} có ${dangDung.length} mã đang dùng (${dangDung.map(m => m.ma).join(', ')}) — đánh dấu mã cũ ở trang Máy chấm công`)
    }
    const nguoi: { e: (typeof nv)[number]; ma: string; t: number[]; ngayKhoa: Set<string>; phienCoDinh: { vao: number; ra: number | null }[] }[] = []
    for (const e of nv) {
      if (e.bp !== BO_PHAN) { inRa.push(`  ⚠ ${e.full_name}: hồ sơ không ở ${BO_PHAN} (${e.bp ?? 'không bộ phận'}) — bỏ qua`); continue }
      if (e.status !== 'active') { inRa.push(`  ⚠ ${e.full_name}: hồ sơ không còn đang làm (${e.status}) — bỏ qua`); continue }
      const maCuaNguoi = new Set((maCua.get(e.id) ?? []).map(m => m.ma))
      const t = luot.filter(l => maCuaNguoi.has(l.maGoc) && !l.boQua).map(l => l.t)
      if (!t.length) continue
      const khongPhaiMay = daCo.filter(d => d.employee_id === e.id && d.check_in_device !== MARKER)
      nguoi.push({
        e, ma: maChinhCua.get(e.id)!, t,
        ngayKhoa: new Set(khongPhaiMay.map(d => d.date)),
        phienCoDinh: khongPhaiMay.filter(d => d.check_in_time).map(d => ({ vao: ms(d.check_in_time)!, ra: ms(d.check_out_time) })),
      })
    }

    // ── Suy ca của từng kíp theo ngày (TU … hôm nay). Ngày ĐÃ XÁC NHẬN (màn Xác nhận ca kíp) giữ nguyên + làm mốc
    const HOM_NAY = ngayVN(BAY_GIO)
    // Ngày làm 2 ca (hr_ca_kip_p2): ca thứ 2 ở confirmed_shift2_id / suggested_shift2_id. Đọc qua to_jsonb để chạy được cả khi
    // migration chưa áp (cột chưa có → NULL); GHI cột mới chỉ khi cột đã có (PostgREST báo lỗi nếu gửi cột lạ).
    const coCa2 = (await db.sql<{ n: number }>(
      `select count(*)::int as n from information_schema.columns
       where table_schema = 'public' and table_name = 'shift_team_days' and column_name in ('suggested_shift2_id', 'confirmed_shift2_id')`))[0]?.n === 2
    // Luật 7 (thiếu lượt quẹt, hr_mcc_p3): chưa có bảng thì GIỮ y luật quên ra cũ cho mọi ngày — không bao giờ áp nửa vời
    // (áp luật 7 mà không có chỗ ghi "đã nhắc" thì không ai tính công được cho người thiếu lượt)
    const coLuat7 = (await db.sql<{ n: number }>(
      `select count(*)::int as n from information_schema.tables
       where table_schema = 'public' and table_name in ('mcc_thieu_luot', 'mcc_nhac_nho', 'mcc_giam_doc')`))[0]?.n === 3
    const LUAT_NAP: Partial<LuatXepCa> = { ...(tc.luat ?? {}), ...(coLuat7 ? {} : { thieuLuotTuNgay: '9999-12-31' }) }
    const LUAT_DUNG: LuatXepCa = { ...LUAT_XEP_CA, ...LUAT_NAP }
    const TU_LUAT = TU > LUAT_DUNG.thieuLuotTuNgay ? TU : LUAT_DUNG.thieuLuotTuNgay
    const xacNhanErp = await db.sql<{ code: string; ngay: string; ca: string | null; ca2: string | null; nghi: boolean; boi: string | null }>(
      `select t.code, d.work_date::text as ngay, s.code as ca, s2.code as ca2, d.confirmed_off as nghi, d.confirmed_by_name as boi
       from shift_team_days d
       join shift_teams t on t.id = d.team_id
       join departments dp on dp.id = t.department_id
       left join shifts s on s.id = d.confirmed_shift_id
       left join shifts s2 on s2.id = (to_jsonb(d) ->> 'confirmed_shift2_id')::uuid
       where dp.code = ${q(BO_PHAN)} and d.confirmed_at is not null and d.work_date >= (${q(TU)}::date - 7)`)
    const caKip = new Map<string, string>() // `${mã kíp}|${ngày}` → mã ca | NGHI
    type MocKip = { ngay: string; ca: string; nguon: string }
    const ketQuaKip: { code: string; teamId: string; ten: string; soTV: number; moc: MocKip[]; kq: KetQuaSuyKip[] }[] = []
    const kipTrongKhoang = kipRows.filter(k => k.tu <= HOM_NAY && (!k.den || k.den >= TU))
    for (const code of [...new Set(kipTrongKhoang.map(k => k.code))].sort()) {
      const tv: ThanhVienKip[] = []
      for (const n of nguoi) {
        const dot = kipTrongKhoang.filter(k => k.employee_id === n.e.id && k.code === code)
        if (!dot.length) continue
        // chỉ lấy lượt trong thời gian là thành viên kíp (từ 18h hôm trước ngày vào tới trưa hôm sau ngày rời)
        const trongKip = (x: number) => dot.some(k => x >= mocVN(k.tu, '00:00') - 6 * 3_600_000
          && (!k.den || x <= mocVN(k.den, '12:00') + NGAY_MS))
        const luotKip = n.t.filter(trongKip)
        if (luotKip.length) tv.push({ id: n.e.id, luot: luotKip, phienCoDinh: n.phienCoDinh })
      }
      if (!tv.length) continue
      const moc: MocKip[] = []
      for (const x of xacNhanErp.filter(y => y.code === code)) {
        const ma = x.nghi ? KIP_NGHI : x.ca ? (x.ca2 ? `${x.ca}${NOI_CA}${x.ca2}` : x.ca) : null
        const ca = ma ? chuanHoaCaKip(ma, caMau) : null // ngày 2 ca → mã ghép, ca sớm trước
        if (!ca) {
          inRa.push(`  ⚠ ${code} ${x.ngay}: ca đã xác nhận (${ma ? tenCaKip(ma, caMau) : '—'}) không thuộc ${CA_SAN_XUAT.length} ca sản xuất `
            + `hoặc không phải cặp 2 ca hợp lệ — bỏ mốc này`)
          continue
        }
        moc.push({ ngay: x.ngay, ca, nguon: `ERP · ${x.boi ?? '—'}` })
      }
      const daBiet = moc.map(m => ({ ngay: m.ngay, ca: m.ca, daXacNhan: true }))
      for (const d of daBiet) caKip.set(`${code}|${d.ngay}`, d.ca)
      const kq = suyCaKip(tv, caMau, daBiet, TU, HOM_NAY, { bayGio: BAY_GIO })
      for (const k of kq) if (k.ca) caKip.set(`${code}|${k.ngay}`, k.ca)
      const k0 = kipTrongKhoang.find(k => k.code === code)!
      ketQuaKip.push({ code, teamId: k0.team_id, ten: k0.name, soTV: tv.length, moc, kq })
    }

    // Gợi ý ca kíp ghi lên ERP (màn Xác nhận ca kíp) — chỉ ngày hệ thống TỰ SUY; ngày đã xác nhận giữ nguyên gợi ý cũ.
    // Ngày 2 ca: ca sớm → suggested_shift_id, ca sau → suggested_shift2_id (chưa có cột thì chỉ ghi ca sớm, lý do vẫn nói 2 ca)
    const idCaGoiY = (ma: string | null) => (ma && ma !== KIP_NGHI ? tachCaKip(ma).map(m => caId.get(m) ?? null) : [])
    const goiYKip = ketQuaKip.flatMap(({ teamId, kq }) => kq.filter(k => k.nguon !== 'xac_nhan').map(k => ({
      team_id: teamId,
      work_date: k.ngay,
      suggested_shift_id: idCaGoiY(k.ca)[0] ?? null,
      ...(coCa2 ? { suggested_shift2_id: idCaGoiY(k.ca)[1] ?? null } : {}),
      suggested_off: k.ca === KIP_NGHI,
      suggested_sure: k.nguon === 'chua_ro' ? null : k.chacChan,
      suggested_reason: k.lyDo,
      suggested_detail: {
        so_co_luot: k.soCoLuot, so_co_phien: k.soCoPhien, so_khop: k.soKhop, so_lech: k.soLech,
        xep_hang: k.giaThuyet.map(g => ({
          ca: g.ca, ten: tenCaKip(g.ca, caMau), diem: Math.round(g.diem * 10) / 10, so_khop: g.soKhop, so_lech: g.soLech,
        })),
      },
      suggested_at: new Date(BAY_GIO).toISOString(),
      updated_at: new Date().toISOString(),
    })))
    // JSON so sánh được: khoá object xếp theo tên (jsonb trên ERP trả khoá theo thứ tự riêng của nó)
    const jsonChuan = (v: unknown) => JSON.stringify(v, (_k, x) => x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x)
    /** ngày-kíp mà gợi ý ĐỔI so với ERP — chạy 5 phút/lần, đừng ghi lại y nguyên */
    const goiYDoi = async () => {
      if (!goiYKip.length) return []
      const cu = await db.sql<{ team_id: string; work_date: string; suggested_shift_id: string | null; suggested_shift2_id: string | null
        suggested_off: boolean | null; suggested_sure: boolean | null; suggested_reason: string | null; suggested_detail: unknown }>(
        `select d.team_id, d.work_date::text as work_date, d.suggested_shift_id, (to_jsonb(d) ->> 'suggested_shift2_id') as suggested_shift2_id,
                d.suggested_off, d.suggested_sure, d.suggested_reason, d.suggested_detail
         from shift_team_days d where d.team_id in (${[...new Set(goiYKip.map(g => g.team_id))].map(q).join(',')})
           and d.work_date in (${[...new Set(goiYKip.map(g => g.work_date))].map(q).join(',')})`)
      const cuTheoKhoa = new Map(cu.map(x => [`${x.team_id}|${x.work_date}`, x]))
      return goiYKip.filter(g => {
        const x = cuTheoKhoa.get(`${g.team_id}|${g.work_date}`)
        return !x || x.suggested_shift_id !== g.suggested_shift_id || !!x.suggested_off !== g.suggested_off
          || (coCa2 && (x.suggested_shift2_id ?? null) !== (g.suggested_shift2_id ?? null))
          || x.suggested_sure !== g.suggested_sure || x.suggested_reason !== g.suggested_reason
          || jsonChuan(x.suggested_detail) !== jsonChuan(g.suggested_detail)
      })
    }

    // ── Xác nhận từng người (trang Máy chấm công)
    const xnDb = await db.sql<{ employee_id: string; ngay: string; kieu: string; ca_code: string | null; gio: string | null; loi: string }>(
      `select employee_id, ngay::text as ngay, kieu, ca_code, gio, loi from mcc_xac_nhan
       where device_code = ${q(tc.may)} and huy_luc is null and ngay >= ${q(TU)}::date order by tao_luc, id`)
    // Lời CHỐT CA của một người một ngày: "Hoàn thành ca" (du_ca, đủ công) hoặc "Về sớm thật" (ve_som, giữ giờ máy) — DB cho
    // đúng một lời đang dùng mỗi người mỗi ngày (ux_mcc_xac_nhan_chot_ca); lỡ có hai thì lời mới hơn thắng (order by tao_luc)
    type KieuChotCa = 'du_ca' | 've_som'
    const TEN_KIEU_CHOT: Record<KieuChotCa, string> = { du_ca: 'hoàn thành ca', ve_som: 'về sớm thật' }
    const PHIEN_XAC_NHAN = new Map(xnDb.filter(x => (x.kieu === 'du_ca' || x.kieu === 've_som') && x.ca_code)
      .map(x => [`${x.employee_id}|${x.ngay}`, { kieu: x.kieu as KieuChotCa, ca: x.ca_code!, loi: x.loi }]))
    const GIO_VAO_XAC_NHAN = new Map(xnDb.filter(x => x.kieu === 'gio_vao' && x.gio).map(x => [`${x.employee_id}|${x.ngay}`, { gio: x.gio!, loi: x.loi }]))
    const tenXn = (k: string) => `${tenTheoId.get(k.split('|')[0]) ?? k.slice(0, 8)} ${k.split('|')[1]}`

    // ── Luật 7: đã nhắc nhở / không đi làm / quyết định Giám đốc (ảnh phiếu) + đơn nghỉ đã duyệt + lượt quẹt đầu tiên của từng mã
    const nhacDb = coLuat7 ? await db.sql<{ employee_id: string; ngay: string; kieu: string; loi: string }>(
      `select employee_id, ngay::text as ngay, kieu, loi from mcc_nhac_nho
       where device_code = ${q(tc.may)} and huy_luc is null and ngay >= ${q(TU_LUAT)}::date order by tao_luc, id`) : []
    const gdDb = coLuat7 ? await db.sql<{ employee_id: string; ngay: string; ket_qua: string; ca_code: string | null; loi: string }>(
      `select employee_id, ngay::text as ngay, ket_qua, ca_code, loi from mcc_giam_doc
       where device_code = ${q(tc.may)} and huy_luc is null and ngay >= ${q(TU_LUAT)}::date order by tao_luc, id`) : []
    const NHAC = new Map(nhacDb.filter(x => x.kieu === 'da_nhac').map(x => [`${x.employee_id}|${x.ngay}`, x.loi]))
    const NGHI = new Map(nhacDb.filter(x => x.kieu === 'nghi').map(x => [`${x.employee_id}|${x.ngay}`, x.loi]))
    const GIAM_DOC = new Map(gdDb.map(x => [`${x.employee_id}|${x.ngay}`,
      { ketQua: x.ket_qua === 'duyet' ? 'duyet' as const : 'khong_duyet' as const, ca: x.ca_code, loi: x.loi }]))
    const xuLyCua = (empId: string, ngay: string): XuLyThieuLuot => {
      const k = `${empId}|${ngay}`
      const xn = PHIEN_XAC_NHAN.get(k)
      return { daNhac: NHAC.get(k) ?? null, nghi: NGHI.get(k) ?? null, chotCa: xn ? { kieu: xn.kieu, ca: xn.ca, loi: xn.loi } : null,
        giamDoc: GIAM_DOC.get(k) ?? null }
    }
    const phep = coLuat7 && empIds.length ? await db.sql<{ employee_id: string; tu: string; den: string }>(
      `select employee_id, start_date::text as tu, end_date::text as den from leave_requests
       where status = 'approved' and employee_id in (${empIds.map(q).join(',')}) and end_date >= ${q(TU_LUAT)}::date`) : []
    const nghiPhep = (empId: string, ngay: string) => phep.some(l => l.employee_id === empId && l.tu <= ngay && l.den >= ngay)
    // "Đã đăng ký mặt" = có lượt quẹt thật đầu tiên (mọi thời gian, bỏ quẹt thử) — ngày trước đó không thể quẹt, không xét
    const dauMa = new Map<string, number>()
    if (coLuat7) {
      for (const r of await db.sql<{ ma: string; dau: string }>(
        `select ma, min(punch_at) as dau from mcc_punches where device_code = ${q(tc.may)} and not bo_qua group by ma`)) {
        const t = ms(r.dau)
        if (t != null) dauMa.set(r.ma, t)
      }
      for (const l of luot) if (!l.boQua) dauMa.set(l.maGoc, Math.min(dauMa.get(l.maGoc) ?? Infinity, l.t))
    }
    const dangKyCua = (empId: string) => Math.min(...(maCua.get(empId) ?? []).map(m => dauMa.get(m.ma) ?? Infinity), Infinity)

    // ── Xếp ca từng người theo ca của kíp → dòng mong muốn
    type DongMoi = Omit<DongCong, 'id'>
    const muon = new Map<string, { dong: DongMoi; ten: string; ma: string; kip: string; phien: PhienLam }>()
    const boQuaNgay: string[] = []
    const boQuaKhoaTay: string[] = []
    const truocNgayBatDau: string[] = []
    // Khoá so dòng cũ ↔ phiên mới: giờ vào; phiên thiếu vào thì giờ ra; dòng KHÔNG giờ (ngày không quẹt đã xác nhận — luật 7) thì
    // ngày công (mỗi người mỗi ngày tối đa một dòng như vậy)
    const khoaPhien = (empId: string, vao: number | null, ra: number | null, ngay: string) =>
      `${empId}|${vao != null ? vao : ra != null ? `r${ra}` : `d${ngay}`}`
    // "Hoàn thành ca": chốt đúng ca đó + ĐỦ CÔNG (giờ chuẩn, không trễ / về sớm), GIỮ giờ máy. "Về sớm thật": chốt đúng ca đó
    // theo GIỜ MÁY (chotTheoGioMay — trễ / về sớm / giờ làm như phiên tự chốt; thiếu ra thì lấy lần quẹt thêm cuối làm giờ ra).
    // Người đó có 1 phiên trong ngày → áp cho phiên đó; ngày nhiều phiên (vd ngày làm 2 ca) → áp cho ĐÚNG MỘT phiên đang nói tới
    // ca đó (ca đã chốt, hoặc phương án đầu khi chờ xác nhận), không rõ phiên nào thì để người xem
    const daApXacNhan = new Set<string>()
    const caCuaPhien = (x: PhienLam) => x.ca?.code ?? (x.phuongAn[0]?.ca.length === 1 ? x.phuongAn[0].ca[0].code : undefined)
    const apXacNhan = (p: PhienLam, empId: string, cungNgay: PhienLam[], ten: string): PhienLam => {
      const khoa = `${empId}|${p.ngay}`
      const xn = PHIEN_XAC_NHAN.get(khoa)
      if (!xn) return p
      const ca = caMau.find(c => c.code === xn.ca)
      if (!ca) {
        if (p === cungNgay[0]) inRa.push(`  ⚠ ${ten} ${p.ngay}: ca xác nhận ${xn.ca} không thuộc ${CA_SAN_XUAT.length} ca sản xuất — chưa áp lời "${TEN_KIEU_CHOT[xn.kieu]}"`)
        return p
      }
      if (cungNgay.length !== 1) {
        const hop = cungNgay.filter(x => caCuaPhien(x) === ca.code)
        if (hop.length !== 1) {
          if (p === cungNgay[0]) {
            inRa.push(`  ⚠ ${ten} ${p.ngay}: có ${cungNgay.length} phiên trong ngày, ${hop.length ? `${hop.length} phiên cùng là ${ca.ten}` : `không phiên nào là ${ca.ten}`}`
              + ` — chưa áp lời "${TEN_KIEU_CHOT[xn.kieu]}", cần xem tay`)
          }
          return p
        }
        if (hop[0] !== p) return p
      }
      // cờ hcChot: luật 7 cần biết phiên này do HÀNH CHÍNH chốt (phiên thiếu lượt máy tự chốt theo lịch thì không được tính)
      if (xn.kieu === 've_som') {
        const kq = chotTheoGioMay(p, ca, xn.loi)
        if (typeof kq === 'string') { inRa.push(`  ⚠ ${ten} ${p.ngay}: chưa áp lời "về sớm thật" (${ca.ten}) — ${kq}`); return p }
        daApXacNhan.add(khoa)
        return { ...kq, hcChot: 've_som_that' }
      }
      daApXacNhan.add(khoa)
      return { ...hoanThanhCa(p, ca, xn.loi), hcChot: 'hoan_thanh_ca' }
    }
    // "Giờ vào thật" (đăng ký mặt giữa ca): KHÔNG chốt ca, phiên vẫn chờ RA; khi chốt thì trễ + phút làm tính từ giờ vào thật.
    // Đi kèm "Về sớm thật" được (trễ tính lại từ giờ vào thật, giữ phút về sớm); kèm "Hoàn thành ca" thì bỏ (đủ công, không trễ)
    const daApGioVao = new Set<string>()
    const apGioVao = (p: PhienLam, empId: string, soPhienTrongNgay: number, ten: string): PhienLam => {
      const khoa = `${empId}|${p.ngay}`
      const xn = GIO_VAO_XAC_NHAN.get(khoa)
      if (!xn) return p
      if (PHIEN_XAC_NHAN.get(khoa)?.kieu === 'du_ca') { inRa.push(`  ⚠ ${ten} ${p.ngay}: có cả lời "hoàn thành ca" lẫn "giờ vào thật" — dùng lời hoàn thành ca`); return p }
      if (soPhienTrongNgay !== 1 || p.vao == null) {
        inRa.push(`  ⚠ ${ten} ${p.ngay}: ${p.vao == null ? 'phiên không có lượt vào' : `có ${soPhienTrongNgay} phiên trong ngày`} — chưa áp giờ vào thật, cần xem tay`)
        return p
      }
      const vaoThat = mocVN(p.ngay, xn.gio)
      if (!(vaoThat <= p.vao && p.vao - vaoThat <= 12 * 3_600_000)) {
        inRa.push(`  ⚠ ${ten} ${p.ngay}: giờ vào thật ${xn.gio} không nằm trong 12 giờ trước lượt vào ${gioVN(p.vao)} — chưa áp`)
        return p
      }
      daApGioVao.add(khoa)
      const ghiXn = ` Giờ vào thật ${xn.gio} — ${xn.loi} (máy ghi lượt vào ${gioVN(p.vao)}).`
      if (p.trangThai !== 'da_chot' || !p.ca) return { ...p, lyDo: `${p.lyDo}${ghiXn} Khi chốt ca sẽ tính từ ${xn.gio}.` }
      const ca = p.ca
      const lechVao = Math.floor((vaoThat - mocVN(p.ngay, ca.batDau)) / 60_000)
      const phutTre = lechVao > ca.treChoPhepPhut ? Math.min(lechVao, 480) : 0
      const phutLam = p.ra != null ? Math.max(0, Math.floor((p.ra - vaoThat) / 60_000) - ca.nghiPhut) : p.phutLam
      const trangThaiCong: PhienLam['trangThaiCong'] =
        p.phutVeSom ? (phutTre ? 'late_and_early' : 'early_leave') : (phutTre ? 'late' : 'present')
      return {
        ...p, phutTre, phutLam, trangThaiCong,
        canhBao: phutTre ? p.canhBao : p.canhBao.filter(c => c !== 'vao_tre'),
        lyDo: `${p.lyDo.replace(/ Trễ [^.]*\./, '')}${ghiXn}${phutTre ? ` Trễ ${thoiLuong(phutTre)} (tính từ giờ vào thật).` : ' Không tính trễ.'}`,
      }
    }
    // Lượt 1 — xếp ca từng người theo ca của kíp + áp lời xác nhận của Hành chính
    type NguoiNap = { e: (typeof nv)[number]; ma: string; ngayKhoa: Set<string>; phien: PhienLam[] }
    const dsNap: NguoiNap[] = []
    for (const { e, ma, t, ngayKhoa, phienCoDinh } of nguoi) {
      // Ca dự kiến = ca của kíp ngày đó (đã xác nhận hoặc đang suy); kíp nghỉ / chưa rõ → không có lịch, xếp theo giờ quẹt
      const caDuKien = (ngay: string) => {
        const k = kipCua(e.id, ngay)
        const v = k ? caKip.get(`${k.code}|${ngay}`) : undefined
        return v && v !== KIP_NGHI ? v : null
      }
      const dsPhien = xepCaMotNguoi(t, caMau, { bayGio: BAY_GIO, phienCoDinh, caDuKien, luat: LUAT_NAP })
      const phienNgay = new Map<string, PhienLam[]>()
      for (const x of dsPhien) phienNgay.set(x.ngay, [...(phienNgay.get(x.ngay) ?? []), x])
      dsNap.push({
        e, ma, ngayKhoa,
        phien: dsPhien.map(p0 => {
          const cungNgay = phienNgay.get(p0.ngay) ?? [p0]
          return apGioVao(apXacNhan(p0, e.id, cungNgay, e.full_name), e.id, cungNgay.length, e.full_name)
        }),
      })
    }

    // Luật 7 — ngày PHẢI quẹt của từng người: kíp có ca (đã xác nhận hoặc đang suy) và ca cuối đã hết + 90', người thuộc kíp
    // hôm đó, đã có lượt quẹt thật từ trước ngày đó (đã đăng ký mặt), không có đơn nghỉ / công tác duyệt, ngày chưa khoá tay /
    // không có dòng app. Kíp hôm đó phải có ÍT NHẤT MỘT NỬA số người như vậy có phiên — ít hơn thì có thể máy không ghi được
    // (mất điện, hỏng) → không xét "không quẹt" ngày đó. Người chưa có lượt nào trong khoảng nạp vẫn được xét (cả ngày vắng mặt).
    const ngayPhaiQuetCua = new Map<string, NgayPhaiQuet[]>()
    const ngaySau = (d: string) => ngayVN(mocVN(d, '12:00') + NGAY_MS)
    if (coLuat7 && TU_LUAT <= HOM_NAY) {
      for (const e of nv) {
        if (e.bp !== BO_PHAN || e.status !== 'active' || dsNap.some(x => x.e.id === e.id) || !maChinhCua.has(e.id)) continue
        const khongPhaiMay = daCo.filter(d => d.employee_id === e.id && d.check_in_device !== MARKER)
        dsNap.push({ e, ma: maChinhCua.get(e.id)!, ngayKhoa: new Set(khongPhaiMay.map(d => d.date)), phien: [] })
      }
      const coPhienNgay = new Map(dsNap.map(x => [x.e.id, new Set(x.phien.map(p => p.ngay))]))
      for (const code of [...new Set(kipTrongKhoang.map(k => k.code))].sort()) {
        const tenKipNay = kipTrongKhoang.find(k => k.code === code)?.name ?? code
        for (let d = TU_LUAT; d <= HOM_NAY; d = ngaySau(d)) {
          const maCa = caKip.get(`${code}|${d}`)
          if (!maCa || maCa === KIP_NGHI) continue
          const caDs = tachCaKip(maCa).map(c => caMau.find(x => x.code === c)).filter((c): c is CaMau => !!c)
          if (!caDs.length) continue
          const caCuoi = caDs[caDs.length - 1]
          const hetCa = mocVN(caCuoi.quaDem ? ngaySau(d) : d, caCuoi.ketThuc) + LUAT_DUNG.raSauHetCaPhut * 60_000
          if (hetCa > BAY_GIO) continue
          const tv = dsNap.filter(x => kipCua(x.e.id, d)?.code === code && dangKyCua(x.e.id) < mocVN(d, '00:00')
            && !nghiPhep(x.e.id, d) && !x.ngayKhoa.has(d) && !laKhoaTay(x.e.id, d))
          if (!tv.length) continue
          const coMat = tv.filter(x => coPhienNgay.get(x.e.id)?.has(d)).length
          if (coMat * 2 < tv.length) {
            inRa.push(`  ⚠ ${tenKipNay} ${d}: chỉ ${coMat}/${tv.length} người có lượt quẹt — không xét "không quẹt lượt nào" ngày này (máy có thể không ghi được)`)
            continue
          }
          for (const x of tv) {
            if (coPhienNgay.get(x.e.id)?.has(d)) continue
            ngayPhaiQuetCua.set(x.e.id, [...(ngayPhaiQuetCua.get(x.e.id) ?? []), { ngay: d, ca: caDs }])
          }
        }
      }
    }

    // Lượt 2 — luật 7 (thiếu lượt quẹt) rồi dòng công mong muốn
    const lanThieuLuot: { e: (typeof nv)[number]; l: LanThieuLuot }[] = []
    const xnLuat7 = new Set<string>() // lời "Hoàn thành ca" cho ngày không quẹt — luật 7 đã nhận, không báo "chưa áp được"
    for (const { e, ma, ngayKhoa, phien } of dsNap) {
      const tenKip = kipCua(e.id, HOM_NAY)?.name ?? 'chưa xếp kíp'
      let dsPhien = phien
      if (coLuat7) {
        // phiên trước ngày bắt đầu / ngày khoá tay / ngày có dòng app: máy không ghi → cũng không thành lần thiếu lượt
        const ngoai = (p: PhienLam) => p.ngay < TU || laKhoaTay(e.id, p.ngay) || ngayKhoa.has(p.ngay)
        const r = apLuatThieuLuot(phien.filter(p => !ngoai(p)), caMau, {
          ngayPhaiQuet: ngayPhaiQuetCua.get(e.id) ?? [], xuLy: ngay => xuLyCua(e.id, ngay), luat: LUAT_NAP,
        })
        dsPhien = [...phien.filter(ngoai), ...r.phien].sort((a, b) => a.moc - b.moc)
        for (const l of r.lan) {
          lanThieuLuot.push({ e, l })
          const k = `${e.id}|${l.ngay}`
          if (l.loai === 'khong_quet' && PHIEN_XAC_NHAN.has(k)) {
            xnLuat7.add(k)
            if (l.daTinhCong) daApXacNhan.add(k)
          }
        }
      }
      for (const p of dsPhien) {
        if (p.ngay < TU) {
          truocNgayBatDau.push(`${e.full_name} (${tenKip}) ${p.ngay}: ${p.lyDo}`)
          continue
        }
        if (laKhoaTay(e.id, p.ngay)) { boQuaKhoaTay.push(`${e.full_name} ${p.ngay}`); continue }
        if (ngayKhoa.has(p.ngay)) { boQuaNgay.push(`${e.full_name} ${p.ngay} (đã có dòng app/sửa tay)`); continue }
        const chot = p.trangThai === 'da_chot' && p.ca
        const phuongAn = (p.trangThai === 'cho_xac_nhan' || p.trangThai === 'thieu_luot') && p.phuongAn.length
          ? `\nPhương án: ${p.phuongAn.map(x => x.moTa).join(' / ')}` : ''
        const dongMoi: DongMoi = {
          employee_id: e.id, date: p.ngay, shift_date: p.ngay,
          check_in_time: iso(p.vao), check_out_time: iso(p.ra),
          shift_id: chot ? caId.get(p.ca!.code)! : null,
          status: chot ? p.trangThaiCong : 'present',
          working_minutes: chot ? p.phutLam : 0, overtime_minutes: 0,
          late_minutes: chot ? p.phutTre : 0, early_leave_minutes: chot ? p.phutVeSom : 0,
          work_units: chot ? p.cong : 0, break_minutes: chot ? p.ca!.nghiPhut : 0,
          check_in_lat: p.vao != null ? diem.latitude : null, check_in_lng: p.vao != null ? diem.longitude : null,
          check_out_lat: p.ra != null ? diem.latitude : null, check_out_lng: p.ra != null ? diem.longitude : null,
          is_gps_verified: true, check_in_device: MARKER,
          notes: `${GHI_CHU_CUA_MAY}${ma} · ${tenKip} · ${TRANG_THAI_PHIEN_LABEL[p.trangThai]}\n${p.lyDo}${phuongAn}`,
        }
        muon.set(khoaPhien(e.id, p.vao, p.ra, p.ngay), { dong: dongMoi, ten: e.full_name, ma, kip: tenKip, phien: p })
      }
    }
    for (const [k, xn] of PHIEN_XAC_NHAN) {
      if (xnLuat7.has(k) && !daApXacNhan.has(k)) continue // ngày không quẹt: lý do chưa tính nằm ở bảng thiếu lượt
      if (!daApXacNhan.has(k) && k.split('|')[1] >= TU) inRa.push(`  ⚠ Lời xác nhận "${TEN_KIEU_CHOT[xn.kieu]}" ${tenXn(k)} chưa áp được (không thấy phiên phù hợp của người đó ngày đó)`)
    }
    if (daApXacNhan.size) inRa.push(`  ✔ Đã áp lời xác nhận từng người: ${[...daApXacNhan].map(tenXn).join(', ')}`)
    for (const k of GIO_VAO_XAC_NHAN.keys()) {
      if (!daApGioVao.has(k) && k.split('|')[1] >= TU) inRa.push(`  ⚠ Giờ vào thật ${tenXn(k)} chưa áp được (không thấy đúng một phiên có lượt vào của người đó ngày đó)`)
    }
    if (daApGioVao.size) inRa.push(`  ✔ Đã áp giờ vào thật: ${[...daApGioVao].map(tenXn).join(', ')}`)

    // ── So với dòng máy đã có (dòng máy của ngày đã khoá tay KHÔNG vào phép so → không bao giờ bị sửa / xoá)
    const dongMay = daCo.filter(d => d.check_in_device === MARKER && d.date >= TU && !laKhoaTay(d.employee_id, d.date))
    const daCoTheoKhoa = new Map(dongMay.map(d => [khoaPhien(d.employee_id, ms(d.check_in_time), ms(d.check_out_time), d.date), d]))
    const them: DongMoi[] = []
    const sua: { id: string; dong: DongMoi; khac: string[] }[] = []
    const xoa: DongCong[] = []
    let giuNguyen = 0
    const COT = [...COT_SO] as (keyof DongMoi)[]
    const bang = (a: unknown, b: unknown, k: string) => {
      if (k.endsWith('_time')) return ms(a as string) === ms(b as string)
      if (a == null || b == null) return a == null && b == null
      if (typeof b === 'number') return Number(a) === b
      return a === b
    }
    for (const [khoa, m] of muon) {
      const cu = daCoTheoKhoa.get(khoa)
      if (!cu) { them.push(m.dong); continue }
      const khac = COT.filter(k => !bang(cu[k], m.dong[k], k)) as string[]
      // app tự đóng ca (auto_checkout) trên dòng máy → máy lấy lại bằng lượt quẹt thật + gỡ cờ tự đóng
      if (cu.auto_checkout === true) sua.push({ id: cu.id, dong: { ...m.dong, auto_checkout: false }, khac: [...khac, 'auto_checkout'] })
      else if (khac.length) sua.push({ id: cu.id, dong: m.dong, khac })
      else giuNguyen++
    }
    for (const [khoa, d] of daCoTheoKhoa) if (!muon.has(khoa)) xoa.push(d)

    // ── Luật 7: bảng các lần thiếu lượt (mcc_thieu_luot) — chỉ ghi dòng đổi, xoá dòng không còn (từ ngày luật áp)
    type DongThieuLuot = {
      employee_id: string; moc: string; ngay: string; loai: string; lan: number | null; can_giam_doc: boolean; ca_goi_y: string | null
      gio_may: string; da_tinh_cong: boolean; ca_tinh: string | null; cong: number; vuong: string[]; ly_do: string
    }
    const tlMuon = new Map<string, DongThieuLuot>()
    for (const { e, l } of lanThieuLuot) {
      if (l.ngay < TU_LUAT) continue
      tlMuon.set(`${e.id}|${l.moc}`, {
        employee_id: e.id, moc: new Date(l.moc).toISOString(), ngay: l.ngay, loai: l.loai, lan: l.lan, can_giam_doc: l.canGiamDoc,
        ca_goi_y: l.caGoiY, gio_may: l.gioMay, da_tinh_cong: l.daTinhCong, ca_tinh: l.caTinh, cong: l.cong, vuong: [...l.vuong],
        ly_do: l.lyDo,
      })
    }
    const tlCu = coLuat7 ? await db.sql<Omit<DongThieuLuot, 'moc'> & { moc_ms: number }>(
      `select employee_id, (extract(epoch from moc) * 1000)::bigint as moc_ms, ngay::text as ngay, loai, lan, can_giam_doc, ca_goi_y,
              gio_may, da_tinh_cong, ca_tinh, cong, vuong, ly_do
       from mcc_thieu_luot where device_code = ${q(tc.may)} and ngay >= ${q(TU_LUAT)}::date`) : []
    const tlCuTheoKhoa = new Map(tlCu.map(c => [`${c.employee_id}|${Number(c.moc_ms)}`, c]))
    const giongTL = (c: Omit<DongThieuLuot, 'moc'>, m: DongThieuLuot) => c.ngay === m.ngay && c.loai === m.loai
      && (c.lan ?? null) === m.lan && !!c.can_giam_doc === m.can_giam_doc && (c.ca_goi_y ?? null) === m.ca_goi_y
      && c.gio_may === m.gio_may && !!c.da_tinh_cong === m.da_tinh_cong && (c.ca_tinh ?? null) === m.ca_tinh
      && Number(c.cong) === m.cong && (c.vuong ?? []).join(',') === m.vuong.join(',') && c.ly_do === m.ly_do
    const tlGhi = [...tlMuon.entries()].filter(([k, m]) => { const c = tlCuTheoKhoa.get(k); return !c || !giongTL(c, m) }).map(([, m]) => m)
    const tlXoa = tlCu.filter(c => !tlMuon.has(`${c.employee_id}|${Number(c.moc_ms)}`))
    const tlChuaXong = lanThieuLuot.filter(x => x.l.lan != null && !x.l.daTinhCong).length

    // ── In ca của kíp
    log('')
    log('CA CỦA KÍP (hệ thống suy — chờ người có quyền xác nhận):')
    const diemVN = (x: number) => String(Math.round(x * 10) / 10).replace('.', ',')
    for (const { ten, soTV, moc, kq } of ketQuaKip) {
      log(`  ${ten} — ${soTV} người có lượt quẹt`)
      for (const m of moc.filter(y => y.ngay < TU).sort((a, b) => a.ngay.localeCompare(b.ngay))) {
        log(`    ${m.ngay}: ${tenCaKip(m.ca, caMau)} — đã xác nhận (mốc · ${m.nguon})`)
      }
      for (const k of kq) {
        const nguonMoc = moc.find(m => m.ngay === k.ngay)?.nguon
        const nhan = k.nguon === 'xac_nhan' ? `đã xác nhận · ${nguonMoc ?? '—'}` : k.nguon === 'chua_ro' ? 'chưa rõ' : k.chacChan ? 'suy · chắc' : 'suy · CHƯA chắc'
        const xh = k.nguon !== 'xac_nhan' && k.giaThuyet.some(g => g.soKhop)
          ? `\n        xếp hạng: ${k.giaThuyet.map(g => `${tenCaKip(g.ca, caMau)} ${diemVN(g.diem)} điểm, ${g.soKhop} khớp/${g.soLech} lệch`).join(' · ')}`
          : ''
        log(`    ${k.ngay}: ${k.ca ? tenCaKip(k.ca, caMau) : '—'} (${nhan}) · ${k.lyDo}${xh}`)
      }
    }
    log('')

    // ── In kế hoạch
    const demTT: Record<string, number> = {}
    const theoNguoi = new Map<string, { ten: string; ma: string; kip: string; phien: PhienLam[] }>()
    for (const m of muon.values()) {
      demTT[m.phien.trangThai] = (demTT[m.phien.trangThai] || 0) + 1
      const g = theoNguoi.get(m.dong.employee_id) || { ten: m.ten, ma: m.ma, kip: m.kip, phien: [] }
      g.phien.push(m.phien)
      theoNguoi.set(m.dong.employee_id, g)
    }
    for (const g of [...theoNguoi.values()].sort((a, b) => a.kip.localeCompare(b.kip, 'vi') || a.phien[0].moc - b.phien[0].moc)) {
      for (const p of g.phien) {
        log(`  ${g.ten} (máy ${g.ma}, ${g.kip}) ${p.ngay}: [${TRANG_THAI_PHIEN_LABEL[p.trangThai]}${p.ca ? ` · ${p.ca.ten} · ${String(p.cong).replace('.', ',')} công` : ''}] ${p.lyDo}`)
      }
    }
    if (truocNgayBatDau.length) {
      log(`Phiên thuộc ngày trước ${TU} (không ghi — bảng công để trống trước ngày bắt đầu):`)
      truocNgayBatDau.forEach(s => log(`  ${s}`))
    }
    inRa.forEach(s => log(s))
    if (boQuaNgay.length) log(`Bỏ qua (tay thắng máy): ${boQuaNgay.join('; ')}`)
    const tenKhoa = (k: string) => `${tenTheoId.get(k.split('|')[0]) ?? k.slice(0, 8)} ${k.split('|')[1]}`
    if (khoaMoi.length) log(`KHOÁ TAY MỚI — có người đã sửa / xoá dòng máy, từ nay máy KHÔNG đụng: ${khoaMoi.map(k => `${tenKhoa(k)} (${so.khoa_tay[k].ly_do})`).join('; ')}`)
    const dangKhoa = Object.keys(so.khoa_tay).filter(k => empSet.has(k.split('|')[0]) && k.split('|')[1] >= TU)
    if (dangKhoa.length) log(`Ngày đang khoá tay (${dangKhoa.length}, máy bỏ qua ${boQuaKhoaTay.length} phiên có lượt quẹt): ${dangKhoa.map(tenKhoa).join('; ')}`)
    if (!soCo) log(`Sổ dòng máy (ERP) chưa có — lần GHI THẬT tới sẽ lập sổ từ ${chuaCoTrongSo} dòng máy đang có.`)
    else if (chuaCoTrongSo) log(`⚠ ${chuaCoTrongSo} dòng máy chưa có trong sổ (lần ghi trước có thể bị ngắt giữa chừng) — nhận là dòng của máy.`)
    if (chuaGhep.length) log(`Mã máy có quẹt nhưng chưa ghép nhân viên: ${chuaGhep.join(', ')}`)
    if (!coLuat7) {
      log('⚠ Chưa có bảng luật 7 (hr_mcc_p3_thieu_luot.sql) — vẫn dùng luật quên quẹt ra cũ (tự chốt tối đa 2 lần/tháng) cho mọi ngày')
    } else if (TU_LUAT <= HOM_NAY || lanThieuLuot.length) {
      log('')
      log(`THIẾU LƯỢT QUẸT (luật 7, ngày công từ ${TU_LUAT}): ${lanThieuLuot.length} lần · chưa tính công ${tlChuaXong}`)
      for (const { e, l } of [...lanThieuLuot].sort((a, b) => a.l.moc - b.l.moc || a.e.full_name.localeCompare(b.e.full_name, 'vi'))) {
        const kq = l.lan == null ? 'không đi làm — không tính lần'
          : l.daTinhCong ? `ĐÃ tính công ${tenCaKip(l.caTinh ?? '', caMau)} · ${String(l.cong).replace('.', ',')} công`
          : `chưa tính công — thiếu: ${l.vuong.map(v => VUONG_THIEU_LUOT_LABEL[v]).join(', ')}`
        log(`  ${e.full_name} ${l.ngay} · ${LOAI_THIEU_LUOT_LABEL[l.loai]} (${l.gioMay})${l.lan != null ? ` · lần ${l.lan}` : ''}`
          + `${l.canGiamDoc ? ' · cần ảnh phiếu Giám đốc' : ''} · ${kq}`)
      }
      log(`  Bảng thiếu lượt trên ERP: ghi ${tlGhi.length} · xoá ${tlXoa.length}`)
    }
    log('')
    log(`Phiên: ${Object.entries(demTT).map(([k, v]) => `${TRANG_THAI_PHIEN_LABEL[k as PhienLam['trangThai']]} ${v}`).join(' · ') || 'không có'}`)
    log(`Kế hoạch: thêm ${them.length} · sửa ${sua.length} · xoá ${xoa.length} · giữ nguyên ${giuNguyen}`)
    if (sua.length) log(`  (cột đổi khi sửa: ${[...new Set(sua.flatMap(s => s.khac))].join(', ')})`)
    const tenNV = new Map(nv.map(x => [x.id, x.full_name]))
    const gioDong = (d: { check_in_time: string | null; check_out_time: string | null }) =>
      d.check_in_time || d.check_out_time
        ? `${d.check_in_time ? `vào ${gioVN(ms(d.check_in_time)!)}` : ''}${d.check_out_time ? ` ra ${gioVN(ms(d.check_out_time)!)}` : ''}`.trim()
        : 'không giờ (ngày không quẹt — đã xác nhận theo luật 7)'
    for (const d of them) log(`  thêm: ${tenNV.get(d.employee_id) ?? d.employee_id.slice(0, 8)} ${d.date} ${gioDong(d)}`)
    for (const s of sua) log(`  sửa: ${tenNV.get(s.dong.employee_id) ?? s.dong.employee_id.slice(0, 8)} ${s.dong.date} (${s.khac.join(', ')})`)
    const ngayKhoaCua = new Map(dsNap.map(n => [n.e.id, n.ngayKhoa]))
    const xoaLa: string[] = [] // dòng xoá KHÔNG có dòng thay → dừng, không ghi
    for (const d of xoa) {
      const ten = `${tenNV.get(d.employee_id) ?? d.employee_id.slice(0, 8)} ${d.date} ${gioDong(d)}`
      // Dòng KHÔNG giờ chỉ có vì Hành chính đã xác nhận ngày không quẹt (luật 7) — lời đó huỷ / không còn đủ bước thì bỏ là đúng
      const vi = ngayKhoaCua.get(d.employee_id)?.has(d.date) ? 'RÚT — ngày đã có dòng app/sửa tay, máy nhường để khỏi trùng công'
        : them.some(x => x.employee_id === d.employee_id && x.date === d.date) ? 'GHÉP LẠI — có dòng mới cùng người cùng ngày thay vào'
        : !d.check_in_time && !d.check_out_time ? 'BỎ — ngày không quẹt: lời xác nhận đã huỷ hoặc chưa đủ bước (luật 7)'
        : '⚠ KHÔNG có dòng thay — xem tay trước khi ghi'
      if (vi.startsWith('⚠')) xoaLa.push(ten)
      log(`  xoá: ${ten} (${vi})`)
    }

    // ── Chốt an toàn — gặp điều lạ thì KHÔNG ghi gì, để người xem
    const chan = dev.so_luot_kho != null && soLuotKho < dev.so_luot_kho
      ? `lượt quẹt trên ERP ÍT hơn lần ghi trước (${soLuotKho} < ${dev.so_luot_kho}) — lượt quẹt chỉ thêm không bớt, có thể dữ liệu đã bị xoá`
      : xoaLa.length && !tc.choXoa ? `${xoaLa.length} dòng xoá không có dòng thay: ${xoaLa.join('; ')}` : null
    if (xoaLa.length && tc.choXoa) log(`  ✔ Người có quyền đã đồng ý xoá ${xoaLa.length} dòng không có dòng thay: ${xoaLa.join('; ')}`)
    const tomTat = () => [`lượt quẹt đã về tới ${gioNgayVN(BAY_GIO)}${mayCham ? ' (⚠ máy chấm công chưa đọc được)' : ''}`,
      tlChuaXong ? `thiếu lượt quẹt chưa tính công: ${tlChuaXong}` : '',
      chuaGhep.length ? `mã chưa ghép: ${chuaGhep.join(', ')}` : '',
      khoaMoi.length ? `khoá tay mới: ${khoaMoi.map(k => `${tenKhoa(k)} (${so.khoa_tay[k].ly_do})`).join('; ')}` : '']
      .filter(Boolean).join(' · ')
    const chiTietChung = {
      gio_tinh: new Date(BAY_GIO).toISOString(), doc_may_luc: docLuc != null ? new Date(docLuc).toISOString() : null, may_cham: mayCham,
      ma_chua_ghep: chuaGhep, so_luot_kho: soLuotKho,
      ...(xoaLa.length ? { xoa_khong_thay: xoaLa, da_dong_y_xoa: !!tc.choXoa } : {}),
      ...(coLuat7 ? { thieu_luot: lanThieuLuot.length, thieu_luot_chua_tinh: tlChuaXong } : {}),
    }

    if (!tc.thucHien) {
      const doi = await goiYDoi()
      log('')
      log(`TỰ ĐỘNG (chạy khô): ${chan ? `SẼ DỪNG, không ghi gì — ${chan}` : them.length + sua.length + xoa.length ? 'sẽ ghi' : 'dòng công không có gì đổi'}`)
      log(`Gợi ý ca kíp sẽ đổi: ${doi.length} ngày-kíp${doi.length ? ` (${doi.map(g => `${g.work_date}`).join(', ')})` : ''}`)
      const coDoi = them.length + sua.length + xoa.length + doi.length + khoaMoi.length + tlGhi.length + tlXoa.length > 0
      return {
        ketQua: chan ? 'dung' : coDoi ? 'da_ghi' : 'khong_doi',
        thongDiep: `CHẠY KHÔ · ${chan ? `sẽ dừng — ${chan}` : `sẽ thêm ${them.length} · sửa ${sua.length} · xoá ${xoa.length} · gợi ý ca kíp ${doi.length}`
          + `${tlGhi.length + tlXoa.length ? ` · bảng thiếu lượt ghi ${tlGhi.length} / xoá ${tlXoa.length}` : ''}`} · ${tomTat()}`,
        dong, chiTiet: { ...chiTietChung, them: them.length, sua: sua.length, xoa: xoa.length, goi_y: doi.length, khoa_tay_moi: khoaMoi.length,
          thieu_luot_ghi: tlGhi.length, thieu_luot_xoa: tlXoa.length },
      }
    }
    if (chan) {
      log('')
      log(`TỰ ĐỘNG: DỪNG, KHÔNG ghi gì — ${chan}`)
      const td = `${chan} · ${tomTat()}`
      await bao('dung', td, chiTietChung)
      return { ketQua: 'dung', thongDiep: td, dong, chiTiet: chiTietChung }
    }

    // ── Ghi
    const encMarker = encodeURIComponent(MARKER)
    if (them.length) await db.rest('POST', 'attendance', them, 'return=minimal')
    for (const s of sua) await db.rest('PATCH', `attendance?id=eq.${s.id}&check_in_device=eq.${encMarker}`, s.dong, 'return=minimal')
    if (xoa.length) await db.rest('DELETE', `attendance?id=in.(${xoa.map(d => d.id).join(',')})&check_in_device=eq.${encMarker}`, undefined, 'return=minimal')
    log(`ĐÃ GHI: thêm ${them.length} · sửa ${sua.length} · xoá ${xoa.length}.`)

    // ── Cập nhật sổ dòng máy: đọc lại từ ERP để dấu kiểm đúng giá trị ERP đã lưu
    const sauGhi = empIds.length ? await db.sql<DongCong>(
      `select ${COT_DOC} from attendance where check_in_device = ${q(MARKER)} and date >= ${q(TU)} and employee_id in (${empIds.map(q).join(',')})`) : []
    const conTren = new Set(sauGhi.map(d => d.id))
    for (const [id, x] of Object.entries(so.dong)) if (x.ngay >= TU && empSet.has(x.nv) && !conTren.has(id)) delete so.dong[id] // máy vừa xoá
    for (const d of sauGhi) {
      if (laKhoaTay(d.employee_id, d.date)) delete so.dong[d.id]
      else so.dong[d.id] = { nv: d.employee_id, ngay: d.date, dau: dauKiem(d) }
    }
    if (khoaMoi.length) {
      await db.rest('POST', 'mcc_khoa_tay?on_conflict=device_code,employee_id,ngay', khoaMoi.map(k => ({
        device_code: tc.may, employee_id: k.split('|')[0], ngay: k.split('|')[1], luc: so.khoa_tay[k].luc, ly_do: so.khoa_tay[k].ly_do,
      })), 'resolution=ignore-duplicates,return=minimal')
    }
    const soGhi = Object.entries(so.dong)
      .filter(([id, x]) => { const c = soDau.get(id); return !c || c.dau !== x.dau || c.employee_id !== x.nv || c.ngay !== x.ngay })
      .map(([id, x]) => ({ attendance_id: id, device_code: tc.may, employee_id: x.nv, ngay: x.ngay, dau: x.dau, cap_nhat: new Date().toISOString() }))
    if (soGhi.length) await db.rest('POST', 'mcc_so_dong?on_conflict=attendance_id', soGhi, 'resolution=merge-duplicates,return=minimal')
    const soXoa = [...soDau.keys()].filter(id => !so.dong[id])
    for (let i = 0; i < soXoa.length; i += 100) {
      await db.rest('DELETE', `mcc_so_dong?device_code=eq.${encodeURIComponent(tc.may)}&attendance_id=in.(${soXoa.slice(i, i + 100).join(',')})`, undefined, 'return=minimal')
    }
    log(`SỔ DÒNG MÁY: ${Object.keys(so.dong).length} dòng · ${Object.keys(so.khoa_tay).length} ngày khoá tay (ERP).`)

    // Gợi ý ca kíp — chỉ ngày-kíp có gợi ý đổi; không bao giờ ghi đè phần đã xác nhận
    const doi = await goiYDoi()
    if (doi.length) await db.rest('POST', 'shift_team_days?on_conflict=team_id,work_date', doi, 'resolution=merge-duplicates,return=minimal')
    log(`ĐÃ GHI GỢI Ý CA KÍP: ${doi.length} ngày-kíp (chỉ ngày-kíp có gợi ý đổi).`)

    // Luật 7 — bảng các lần thiếu lượt (màn Hành chính đọc): chỉ dòng đổi + xoá dòng không còn
    if (tlGhi.length) {
      const luc = new Date().toISOString()
      await db.rest('POST', 'mcc_thieu_luot?on_conflict=device_code,employee_id,moc',
        tlGhi.map(r => ({ device_code: tc.may, ...r, cap_nhat: luc })), 'resolution=merge-duplicates,return=minimal')
    }
    for (const c of tlXoa) {
      await db.rest('DELETE', `mcc_thieu_luot?device_code=eq.${encodeURIComponent(tc.may)}&employee_id=eq.${c.employee_id}`
        + `&moc=eq.${encodeURIComponent(new Date(Number(c.moc_ms)).toISOString())}`, undefined, 'return=minimal')
    }
    if (coLuat7) log(`ĐÃ GHI BẢNG THIẾU LƯỢT: ghi ${tlGhi.length} · xoá ${tlXoa.length}.`)

    const coDoi = them.length + sua.length + xoa.length + doi.length + khoaMoi.length + tlGhi.length + tlXoa.length > 0
    const chiTiet = [...them.map(d => `+${tenNV.get(d.employee_id) ?? '?'} ${d.date}`), ...sua.map(s => `~${tenNV.get(s.dong.employee_id) ?? '?'} ${s.dong.date}`),
      ...xoa.map(d => `−${tenNV.get(d.employee_id) ?? '?'} ${d.date}`)]
    const td = `thêm ${them.length} · sửa ${sua.length} · xoá ${xoa.length} · gợi ý ca kíp ${doi.length}`
      + `${tlGhi.length + tlXoa.length ? ` · bảng thiếu lượt ghi ${tlGhi.length} / xoá ${tlXoa.length}` : ''} · ${tomTat()}`
      + `${chiTiet.length ? ` · ${chiTiet.slice(0, 40).join(', ')}${chiTiet.length > 40 ? '…' : ''}` : ''}`
    const ct = { ...chiTietChung, them: them.length, sua: sua.length, xoa: xoa.length, goi_y: doi.length, khoa_tay_moi: khoaMoi.length,
      so_dong_may: Object.keys(so.dong).length, thieu_luot_ghi: tlGhi.length, thieu_luot_xoa: tlXoa.length }
    await bao(coDoi ? 'da_ghi' : 'khong_doi', td, ct, {
      bay_gio_ghi: new Date(Math.max(BAY_GIO, bayGioGhiTruoc ?? 0)).toISOString(),
      so_luot_kho: Math.max(soLuotKho, dev.so_luot_kho ?? 0),
    })
    return { ketQua: coDoi ? 'da_ghi' : 'khong_doi', thongDiep: td, dong, chiTiet: ct }
  }

  if (!tc.thucHien) return chay()
  // Chỉ MỘT lần ghi tại một lúc (trạm 5 phút/lần + nút "Tính công ngay" trên ERP) — hai lần ghi chồng nhau là thêm trùng dòng
  const giu = await db.rpc('fn_mcc_giu_khoa', { p_device: tc.may, p_giay: 180 })
  if (giu !== true) {
    return { ketQua: 'bo_luot', thongDiep: 'Bỏ lượt — đang có lần tính công khác ghi, lượt sau làm tiếp', dong, chiTiet: {} }
  }
  try {
    return await chay()
  } catch (e) {
    const loi = e instanceof Error ? e.message : String(e)
    log(`LỖI: ${loi}`)
    try { await bao('loi', loi) } catch { /* ghi trạng thái cũng hỏng — vẫn trả lỗi cho trạm */ }
    return { ketQua: 'loi', thongDiep: loi, dong, chiTiet: {} }
  } finally {
    try { await db.rpc('fn_mcc_nha_khoa', { p_device: tc.may }) } catch { /* khoá tự hết hạn sau 3 phút */ }
  }
}
