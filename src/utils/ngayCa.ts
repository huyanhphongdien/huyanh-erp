// ============================================================================
// ngayCa — "NGÀY CA" = ngày ca BẮT ĐẦU (ca đêm 22h–06h lấy lúc 2h sáng vẫn thuộc hôm trước),
// và cách đoán ca đang làm. Một quy tắc cho mọi ca: từ (giờ vào ca − 2 tiếng) trở đi là ca của
// hôm nay, sớm hơn nữa là ca của hôm qua.
// Dùng ở MỌI chỗ ghi shift_date / report_date (phiếu chèn, sổ ca, lô thành phẩm): DB nối phiếu
// chèn với sổ ca theo (nhà máy, ngày, ca) nên các chỗ phải cùng một quy tắc.
// Hàm thuần, không gọi mạng. Giờ theo máy (giờ VN).
// File: src/utils/ngayCa.ts
// ============================================================================
import { addDaysStr, toDateStrVN } from './dateVN'

export interface CaGio { start_time?: string | null; end_time?: string | null; crosses_midnight?: boolean | null }

/** Đến trước giờ vào ca tối đa bao nhiêu phút vẫn tính là ca của hôm nay. */
const DEN_SOM = 120
/** Còn chừng này phút nữa tới giờ đổi ca thì đoán theo ca sắp vào. */
const SAP_VAO = 30

const phut = (t: string | null | undefined): number | null => {
  if (!t) return null
  const [h, m] = t.split(':').map(Number)
  return Number.isFinite(h) ? h * 60 + (m || 0) : null
}

/** Ngày ca ('YYYY-MM-DD') của ca `ca` tại thời điểm `luc`. Không biết ca / giờ ca → ngày lịch. */
export function ngayCa(ca: CaGio | null | undefined, luc: Date = new Date()): string {
  const homNay = toDateStrVN(luc)
  const vao = phut(ca?.start_time)
  if (vao === null) return homNay
  return luc.getHours() * 60 + luc.getMinutes() >= vao - DEN_SOM ? homNay : addDaysStr(homNay, -1)
}

/** Khung giờ thật (mốc ms) của ca ngày `ngay`; null nếu ca không khai giờ. */
export function khungCa(ca: CaGio, ngay: string): { tu: number; den: number } | null {
  const vao = phut(ca.start_time), tan = phut(ca.end_time)
  if (vao === null || tan === null) return null
  const [y, m, d] = ngay.split('-').map(Number)
  const quaDem = !!ca.crosses_midnight || tan <= vao
  return { tu: new Date(y, m - 1, d, 0, vao).getTime(), den: new Date(y, m - 1, d, 0, quaDem ? tan + 1440 : tan).getTime() }
}

/** Ca `ca` của ngày `ngay` đang trong giờ lúc `luc` (nới `som` phút trước giờ vào, `tre` phút sau giờ tan). */
export function caDangChay(ca: CaGio | null | undefined, ngay: string, luc: Date = new Date(), som = 0, tre = 0): boolean {
  const k = ca ? khungCa(ca, ngay) : null
  if (!k) return false
  const t = luc.getTime()
  return t >= k.tu - som * 60000 && t < k.den + tre * 60000
}

export type NguonCa = 'cham_cong' | 'phieu' | 'gio'
export interface CaTuChon extends CaGio { id: string; shift_category?: string | null }
export interface ChamCongMo { shift_id: string | null; check_in_time: string | null }
export interface PhieuGanDay { shift_id: string | null; out_at: string; out_by: string | null }
export interface TuyChonDoan { doanCaSapVao?: boolean }

// Lượt chấm công thuộc ca ngày nào: khung ca gần giờ vào nhất (vào trễ = ca đang chạy, vào sớm = ca sắp tới).
function ngayTheoGioVao(ca: CaGio, vao: Date): string | null {
  const d = toDateStrVN(vao), t = vao.getTime()
  let chon: { ngay: string; cach: number } | null = null
  for (const ngay of [addDaysStr(d, -1), d, addDaysStr(d, 1)]) {
    const k = khungCa(ca, ngay)
    if (!k) return null
    const cach = t < k.tu ? k.tu - t : t > k.den ? t - k.den : 0
    if (!chon || cach < chon.cach) chon = { ngay, cach }
  }
  return chon?.ngay ?? null
}

/**
 * Đoán ca đang làm, theo thứ tự:
 *  1) ca đang chấm công (chưa ra ca) còn trong giờ ca ± 2 tiếng — bản ghi quên ra ca từ hôm trước bị bỏ;
 *  2) ca trên phiếu chèn mới nhất của CHÍNH người này, nếu ca đó đang chạy. Không nới sau giờ tan: máy dùng
 *     chung / người làm tiếp ca sau sẽ bị ghi ngầm vào ca cũ (làm lố giờ thì có chấm công, hoặc chọn tay);
 *  3) theo giờ: ca đang chạy. Nhiều ca trùng giờ → cùng kiểu (dài 12h / ngắn 8h) với đa số 3 ca gần nhất
 *     (của mình, không có thì của nhà máy);
 *  4) không có lịch sử: ca ngắn nhất.
 * `doanCaSapVao` (màn LẤY hàng và danh sách phiếu): tính cả ca sắp vào — ở bước 2 từ 2 tiếng trước giờ vào,
 * ở bước 3 khi còn ≤ 30 phút đổi ca (ca sắp vào thay ca cùng kiểu sắp tan). Màn ghi thứ vừa làm xong
 * (thành phẩm, trả) thì không.
 * `ds` chỉ gồm ca sản xuất (đã bỏ ca hành chính).
 */
export function chonCaTuDong<T extends CaTuChon>(
  ds: T[],
  dl: { chamCong: ChamCongMo[]; phieu: PhieuGanDay[]; toi: string | null },
  luc: Date = new Date(),
  { doanCaSapVao = false }: TuyChonDoan = {},
): { ca: T; nguon: NguonCa } | null {
  const theoId = (id: string | null | undefined) => ds.find((x) => x.id === id)

  const chamCong = [...dl.chamCong].sort((a, b) => Date.parse(b.check_in_time || '') - Date.parse(a.check_in_time || ''))
  for (const r of chamCong) {
    const ca = theoId(r.shift_id)
    if (!ca || !r.check_in_time) continue
    const ngay = ngayTheoGioVao(ca, new Date(r.check_in_time))
    if (ngay && caDangChay(ca, ngay, luc, DEN_SOM, DEN_SOM)) return { ca, nguon: 'cham_cong' }
  }

  const phieu = dl.phieu.filter((p) => theoId(p.shift_id)).sort((a, b) => Date.parse(b.out_at) - Date.parse(a.out_at))
  const cuaToi = dl.toi ? phieu.filter((p) => p.out_by === dl.toi) : []
  // ngày ca tính từ giờ lấy thật (không tin shift_date: dữ liệu cũ sau 0 giờ ghi lệch 1 ngày)
  const ngayPhieu = (p: PhieuGanDay) => ngayCa(theoId(p.shift_id)!, new Date(p.out_at))
  if (cuaToi.length) {
    const ca = theoId(cuaToi[0].shift_id)!
    // ca trên phiếu chưa tới giờ chỉ theo ở chế độ `doanCaSapVao`: ghi thành phẩm lúc 13:55 là của ca đang chạy
    if (caDangChay(ca, ngayPhieu(cuaToi[0]), luc, doanCaSapVao ? DEN_SOM : 0)) return { ca, nguon: 'phieu' }
  }

  const homNay = toDateStrVN(luc)
  const chay = (c: T, som = 0) => caDangChay(c, homNay, luc, som) || caDangChay(c, addDaysStr(homNay, -1), luc, som)
  const sapVao = doanCaSapVao ? ds.filter((c) => !chay(c) && chay(c, SAP_VAO)) : []
  const ungVien = [...sapVao, ...ds.filter((c) => chay(c) && !(c.shift_category && sapVao.some((s) => s.shift_category === c.shift_category)))]
  // Kiểu ca: đa số trong 3 ca gần nhất — bấm nhầm một lần không kéo theo mãi.
  const baCa = [...new Map((cuaToi.length ? cuaToi : phieu).map((p) => [`${p.shift_id}|${ngayPhieu(p)}`, theoId(p.shift_id)!.shift_category])).values()].slice(0, 3)
  const dem = (k: string | null | undefined) => baCa.filter((x) => x === k).length
  const kieu = baCa.reduce((a, b) => (dem(b) > dem(a) ? b : a), baCa[0])
  const cungKieu = kieu ? ungVien.filter((c) => c.shift_category === kieu) : []
  const dai = (c: T) => { const k = khungCa(c, homNay)!; return k.den - k.tu }
  const chon = [...(cungKieu.length ? cungKieu : ungVien)].sort((a, b) => dai(a) - dai(b))[0]
  return chon ? { ca: chon, nguon: 'gio' } : null
}

/** Ca chọn TAY được giữ tới hết giờ ca đó (chọn sau giờ tan thì tính từ lúc chọn) thêm 1 tiếng. */
export function hetHanChonTay(ca: CaGio, luc: Date = new Date()): number {
  const k = khungCa(ca, ngayCa(ca, luc))
  return Math.max(k?.den ?? 0, luc.getTime()) + 3600000
}

/** Ca đang hiện trên màn còn dùng được lúc `luc` không (máy mở sẵn qua giờ đổi ca thì không). */
export function caConHieuLuc(ca: CaGio & { nguon: NguonCa | 'tay'; hetHan?: number }, luc: Date = new Date()): boolean {
  return ca.nguon === 'tay' ? luc.getTime() < (ca.hetHan ?? 0) : caDangChay(ca, ngayCa(ca, luc), luc)
}
