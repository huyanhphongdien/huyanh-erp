// ============================================================================
// XẾP CA TỪ LƯỢT QUẸT MÁY CHẤM CÔNG — lớp logic thuần (không gọi DB, không phụ thuộc múi giờ của máy chạy)
// File: src/lib/xepCaMayChamCong.ts
// Kiểm thử: node --experimental-strip-types src/lib/__tests__/xepCaMayChamCong.test.ts
// ============================================================================
// Máy chấm công khuôn mặt KHÔNG biết lượt nào là vào hay ra — chỉ ghi "người X quẹt lúc T".
// Lớp này đọc chuỗi lượt quẹt của MỘT người, ghép thành PHIÊN LÀM (vào → ra), rồi xếp mỗi phiên vào
// một ca chuẩn của bộ phận, kèm công, giờ làm, phút trễ / về sớm và giờ ở lại sau ca.
//
// Luật owner duyệt 25/12/2026:
//  1. Lúc VÀO chưa cần biết ca — phiên chỉ là "đang làm" (ô V trên bảng công, chưa tính công).
//  2. Chốt ca khi có lượt RA: ra khoảng giờ hết ca nào thì là ca đó
//     (vào 6h: ra ≈ 14h → Ca 1 = 1 công; ra ≈ 18h → Ca ngày = 1,5 công).
//  3. Ra ở giữa hai ca (vd 16h) hoặc không quẹt ra → xem lịch kíp; vẫn không rõ → CHỜ CA TRƯỞNG XÁC NHẬN.
//  4. Có lịch kíp thì theo lịch: lịch Ca 1 mà ra 18h = Ca 1 + 4 giờ ở lại (tăng ca, cần phiếu duyệt). Ra sớm không quá
//     60' vẫn chốt theo lịch + phút về sớm. Ra TRƯỚC giờ hết ca hơn 60' (owner chốt 27/12/2026, ban hành 01/2027) thì không tự
//     chốt kể cả khi kíp đã có ca → chờ xác nhận: "Hoàn thành ca" (đủ công) hoặc "Về sớm thật" (chotTheoGioMay — chốt ca đó,
//     giữ giờ máy, ghi phút về sớm để HCNS quyết ở bảng công).
//  5. Giờ ở lại sau ca chỉ là ĐỀ XUẤT — thành tăng ca khi có phiếu duyệt (giống app chấm công).
//  6. Quên quẹt ra (owner chốt 27/12/2026, ban hành 01/2027): quá giờ hết ca 90' không có lượt ra → tự chốt theo lịch
//     kíp + cờ "thiếu lượt ra"; mỗi người tối đa 2 lần / tháng (theo ngày công) — từ lần quên ra thứ 3 → chờ xác nhận.
//     Phiên thiếu ra mà CÓ quẹt thêm sau giờ vào (chưa đủ 3 giờ nên không phải lượt ra) thì không tự chốt: lượt đó có thể
//     là giờ về thật (về sớm) → chờ xác nhận (cùng ngày 27/12/2026).
//
// Ghép vào/ra (đi lần lượt theo thời gian, từng người):
//  - Các lượt cách nhau ≤ 30 phút là MỘT lần quẹt (bấm lặp): giờ vào lấy lượt đầu, giờ ra lấy lượt cuối.
//  - Chưa có phiên mở → lượt là VÀO. Đang có phiên mở: lượt cách giờ vào < 3 giờ = quẹt thêm (ghi chú,
//    không phải ra); 3–17 giờ = RA; > 17 giờ = phiên trước THIẾU RA, lượt này là VÀO của phiên mới.
//  - Lượt ≤ 60 phút sau RA = quẹt thêm của phiên vừa đóng (không mở phiên mới).
//
// Giới hạn đã biết: chưa có lịch kíp thì quên quẹt VÀO một lần có thể làm các lượt sau bị hiểu đảo
// (vào ↔ ra), vì giờ đổi ca 6h/18h đối xứng. Chỗ chặn: lịch kíp (caDuKien) và phiên ca trưởng đã xác nhận
// (phienCoDinh — lượt trong phiên đó không ghép lại, và phiên đó là vách ngăn cho việc ghép).
//
// Lịch kíp (Lớp 2 — 2 kíp ngày/đêm, mỗi người thuộc một kíp, kíp nào làm ca nào theo từng ngày):
//  - Không có phiên mở mà lượt quẹt khớp GIỜ HẾT CA theo lịch (hôm trước hoặc hôm nay) và KHÔNG khớp giờ
//    vào ca nào theo lịch → đó là lượt RA thiếu lượt vào (vd kíp đêm ra ca 6h sáng mà lượt vào 18h hôm trước
//    không có — máy mới bắt đầu ghi, hoặc người đó quên quẹt). Phiên thiếu vào luôn CHỜ CA TRƯỞNG XÁC NHẬN
//    (kèm phương án theo lịch), không tự cộng công.
//  - Dãy "05:50 rồi 18:02" của người làm ca ngày giống hệt "ra ca đêm 05:50, vào ca đêm 18:02" — chỉ lịch kíp
//    phân biệt được. Vì vậy lịch kíp là NGUỒN SỰ THẬT về vào/ra: hai kíp đổi ca thì phải sửa lịch ngay hôm đó,
//    lịch sai thì giờ bị đọc đảo.
//  - Một ngày kíp có thể làm HAI ca cách nhau ≥ 4 giờ (ngày đổi kíp, owner báo 27/12/2026: kíp làm Ca 1 rồi tối quay
//    lại Ca 3). Lịch ghi mã ghép 'SHORT_1+SHORT_3' (tachCaKip) — mỗi phiên khớp ca nào trong ngày thì theo ca đó,
//    mỗi ca thành một dòng công riêng cùng ngày → bảng công hiện "2ca".
//
// Khác app một chỗ (cố ý): "về sớm" = ra trước giờ hết ca. App tính theo "thiếu giờ làm" nên người vào trễ
// mà ra đúng giờ bị tính cả trễ lẫn về sớm.
// ============================================================================

/** Một ca chuẩn của bộ phận (bảng shifts). Giờ theo lịch Việt Nam. */
export interface CaMau {
  id?: string
  code: string            // 'SHORT_1', 'LONG_DAY'…
  ten: string             // 'Ca 1 (Ngắn)'
  batDau: string          // 'HH:MM' hoặc 'HH:MM:SS'
  ketThuc: string
  quaDem: boolean         // giờ hết ca thuộc ngày hôm sau
  cong: number            // 1 | 1.5
  nghiPhut: number        // nghỉ giữa ca, trừ khỏi giờ làm
  gioChuan: number        // standard_hours — giờ làm chuẩn (đã trừ nghỉ)
  treChoPhepPhut: number  // vào sau giờ bắt đầu quá mốc này mới là trễ
  veSomChoPhepPhut: number
}

/** Ngưỡng của luật ghép / xếp ca (phút). Đổi ở đây = đổi cho mọi nơi dùng. */
export const LUAT_XEP_CA = {
  gomTrongPhut: 30,             // các lượt cách nhau ≤ 30' = một lần quẹt
  phienNganNhatPhut: 180,       // lượt sau giờ vào < 3h = quẹt thêm, không phải ra
  phienDaiNhatPhut: 17 * 60,    // lượt sau giờ vào > 17h = phiên trước thiếu ra
  quetThemSauRaPhut: 60,        // lượt ≤ 60' sau giờ ra = quẹt thêm của phiên vừa đóng
  vaoSomToiDaPhut: 120,         // vào sớm tối đa 2h trước giờ bắt đầu ca vẫn tính là ca đó
  vaoTreToiDaPhut: 180,         // vào trễ tối đa 3h vẫn tính là ca đó
  raTruocHetCaPhut: 60,         // "ra khoảng giờ hết ca" = từ 60' trước…
  raSauHetCaPhut: 90,           // …đến 90' sau giờ hết ca
  oLaiToiDaPhut: 240,           // ra muộn hơn nữa, tối đa 4h sau giờ hết ca → vẫn ca đó + giờ ở lại
  haiCaLienToiDaPhut: 16 * 60,  // 2 ca nối nhau (vd Ca 1 + Ca 2) tối đa 16h
  baoOLaiTuPhut: 30,            // ở lại sau giờ hết ca từ 30' mới ghi "ở lại"
  cachBietDiem: 20,             // hai ca cùng khớp mà điểm lệch chênh < 20 → không tự chọn
  quenRaToiDaThang: 2,          // quên quẹt ra quá số lần này / tháng → lần sau không tự chốt theo lịch kíp, chờ xác nhận
}
export type LuatXepCa = typeof LUAT_XEP_CA

export type TrangThaiPhien =
  | 'dang_lam'      // đã vào, chưa có lượt ra — chưa tính công
  | 'da_chot'       // đã xếp được ca
  | 'cho_xac_nhan'  // ca trưởng phải xác nhận (ra giữa hai ca, thiếu ra, 2 ca liền, lệch lịch kíp…)

export type CanhBao =
  | 'vao_tre' | 've_som' | 'o_lai' | 'thieu_luot_ra' | 'thieu_luot_vao' | 'quet_them'
  | 'ra_giua_hai_ca' | 'hai_ca_lien' | 'theo_lich_kip' | 'lech_lich_kip'
  | 'vao_ngoai_gio_ca' | 'ra_qua_som' | 'o_lai_qua_lau' | 'khop_nhieu_ca'
  | 'doi_kip'  // đổi ca ngày ↔ ca đêm so với phiên ngay trước — nếu không đổi kíp thì có thể đã quên quẹt
  | 'quen_ra_nhieu_lan'  // quên quẹt ra quá quenRaToiDaThang lần trong tháng → không tự chốt nữa, chờ xác nhận

/** Một phương án xếp ca để ca trưởng chọn (tốt nhất trước). */
export interface PhuongAnCa {
  ca: CaMau[]   // 1 ca, hoặc 2 ca nối nhau
  ngay: string  // ngày công của phương án (ngày bắt đầu ca)
  moTa: string  // 'Ca 1 (Ngắn) + ở lại 2 giờ'
  lech: number  // điểm lệch — nhỏ là khớp hơn
}

export interface PhienLam {
  ngay: string              // ngày công (lịch VN) = ngày BẮT ĐẦU ca (ca đêm 18h→6h tính cho ngày vào)
  vao: number | null        // epoch ms; null = thiếu lượt vào (lượt đầu là lượt RA của ca theo lịch kíp)
  ra: number | null
  moc: number               // mốc sắp xếp: giờ vào, hoặc giờ ra khi thiếu lượt vào
  luotQuet: number[]        // mọi lượt thuộc phiên (kể cả bấm lặp / quẹt thêm)
  quetThem: number[]        // các lần quẹt thêm (không phải vào / ra), mỗi lần lấy lượt cuối — "Về sớm thật" dùng làm giờ ra khi thiếu ra
  trangThai: TrangThaiPhien
  ca: CaMau | null          // ca đã chốt (null khi chưa chốt)
  phuongAn: PhuongAnCa[]
  lyDo: string              // giải thích tiếng Việt — ghi vào attendance.notes
  canhBao: CanhBao[]
  // Số theo ca đã chốt (0 khi chưa chốt)
  cong: number
  phutLam: number           // ra − vào − nghỉ giữa ca
  phutTre: number
  phutVeSom: number
  phutOLai: number          // ra sau giờ hết ca — chỉ thành tăng ca khi có phiếu duyệt
  trangThaiCong: 'present' | 'late' | 'early_leave' | 'late_and_early'
}

/** Phiên ca trưởng / HCNS đã xác nhận (hoặc sửa tay): giữ nguyên, không ghép lại. */
export interface PhienCoDinh { vao: number; ra: number | null }

/** Nối mã các ca của MỘT ngày trong lịch kíp: 'SHORT_1+SHORT_3' = ngày làm 2 ca (ca sớm trước). */
export const NOI_CA = '+'

/** Mã ca của kíp một ngày → danh sách mã ca ('SHORT_1+SHORT_3' → ['SHORT_1', 'SHORT_3']; null → []). */
export function tachCaKip(ma: string | null | undefined): string[] {
  return ma ? ma.split(NOI_CA).filter(Boolean) : []
}

export interface TuyChonXepCa {
  bayGio: number                                          // epoch ms — để biết phiên mở còn "đang làm" không
  caDuKien?: (ngay: string) => string | null | undefined  // lịch kíp: mã ca dự kiến của người này ngày đó (có thể ghép 2 ca)
  phienCoDinh?: PhienCoDinh[]
  luat?: Partial<LuatXepCa>
}

// ── Thời gian (giờ VN = UTC+7, không đổi giờ mùa hè) ─────────────────────────

const PHUT = 60_000
const NGAY_MS = 86_400_000
const LECH_VN = 7 * 3_600_000
const p2 = (n: number) => String(n).padStart(2, '0')

/** epoch ms → 'YYYY-MM-DD' theo lịch VN. */
export function ngayVN(ms: number): string {
  const d = new Date(ms + LECH_VN)
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`
}

/** epoch ms → 'HH:MM' giờ VN. */
export function gioVN(ms: number): string {
  const d = new Date(ms + LECH_VN)
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
}

/** 'YYYY-MM-DD' + 'HH:MM[:SS]' giờ VN → epoch ms. */
export function mocVN(ngay: string, gio: string): number {
  const g = gio.length === 5 ? `${gio}:00` : gio.slice(0, 8)
  return Date.parse(`${ngay}T${g}+07:00`)
}

/** Giờ trên máy chấm công 'YYYY-MM-DD HH:MM:SS' (giờ VN) → epoch ms. */
export function tuGioMay(s: string): number {
  const [ngay, gio] = s.trim().split(/[ T]/)
  return mocVN(ngay, gio)
}

function congNgay(ngay: string, n: number): string {
  return ngayVN(mocVN(ngay, '12:00') + n * NGAY_MS)
}

/** '2026-12-24' → '24/12'. */
const ngayNgan = (ngay: string) => `${ngay.slice(8, 10)}/${ngay.slice(5, 7)}`

/** Số phút trọn từ a tới b (âm nếu b trước a) — làm tròn xuống như app chấm công. */
function phutGiua(a: number, b: number): number {
  return Math.floor((b - a) / PHUT)
}

/** 130 → '2 giờ 10 phút'. */
export function thoiLuong(phut: number): string {
  const p = Math.abs(Math.round(phut))
  const h = Math.floor(p / 60)
  const m = p % 60
  if (h && m) return `${h} giờ ${m} phút`
  if (h) return `${h} giờ`
  return `${m} phút`
}

// ── Gom lượt bấm lặp, ghép vào/ra ────────────────────────────────────────────

interface Cum { dau: number; cuoi: number; luot: number[] }
/** Một lần làm ca theo lịch kíp (giờ thật của ngày đó). */
interface CaLich { ca: CaMau; ngay: string; batDau: number; ketThuc: number }
/** vao = null: lượt RA thiếu lượt vào — kèm ca theo lịch kíp mà lượt đó khớp giờ hết ca. */
type PhienTho =
  | { vao: Cum; ra: Cum | null; them: Cum[] }
  | { vao: null; ra: Cum; them: Cum[]; lich: CaLich }

function gomCum(luot: number[], gomPhut: number): Cum[] {
  const ds = [...new Set(luot)].sort((a, b) => a - b)
  const kq: Cum[] = []
  for (const t of ds) {
    const c = kq[kq.length - 1]
    if (c && t - c.cuoi <= gomPhut * PHUT) {
      c.cuoi = t
      c.luot.push(t)
    } else {
      kq.push({ dau: t, cuoi: t, luot: [t] })
    }
  }
  return kq
}

function ghepPhien(cum: Cum[], L: LuatXepCa, raThieuVao: (c: Cum) => CaLich | null): PhienTho[] {
  const kq: PhienTho[] = []
  let mo: { vao: Cum; ra: Cum | null; them: Cum[] } | null = null
  let vuaDong: PhienTho | null = null
  for (const c of cum) {
    if (mo) {
      if (phutGiua(mo.vao.dau, c.dau) < L.phienNganNhatPhut) {
        mo.them.push(c) // quẹt thêm: chưa đủ dài để là lượt ra
        continue
      }
      if (phutGiua(mo.vao.dau, c.cuoi) <= L.phienDaiNhatPhut) {
        mo.ra = c
        kq.push(mo)
        vuaDong = mo
        mo = null
        continue
      }
      kq.push(mo) // quá dài: phiên trước thiếu lượt ra, lượt này mở phiên mới
      mo = null
    } else if (vuaDong?.ra && phutGiua(vuaDong.ra.cuoi, c.dau) <= L.quetThemSauRaPhut) {
      vuaDong.them.push(c)
      continue
    }
    const lich = raThieuVao(c)
    if (lich) {
      // Lượt RA của ca theo lịch kíp mà không có lượt vào → phiên riêng, đóng luôn
      const p: PhienTho = { vao: null, ra: c, them: [], lich }
      kq.push(p)
      vuaDong = p
      continue
    }
    mo = { vao: c, ra: null, them: [] }
    vuaDong = null
  }
  if (mo) kq.push(mo)
  return kq
}

// ── Lịch kíp ─────────────────────────────────────────────────────────────────

/** Các ca theo lịch kíp của một ngày (0, 1 hoặc 2 ca). */
function cacCaTheoLich(ngay: string, caMau: CaMau[], tc: TuyChonXepCa): CaLich[] {
  const kq: CaLich[] = []
  for (const ma of tachCaKip(tc.caDuKien?.(ngay))) {
    const ca = caMau.find(c => c.code === ma)
    if (!ca) continue
    kq.push({ ca, ngay, batDau: mocVN(ngay, ca.batDau), ketThuc: mocVN(ca.quaDem ? congNgay(ngay, 1) : ngay, ca.ketThuc) })
  }
  return kq
}

/**
 * Lượt quẹt (lúc không có phiên mở) có phải lượt RA thiếu lượt vào không: khớp giờ hết ca theo lịch kíp
 * (hôm trước / hôm nay) và không khớp giờ vào ca nào theo lịch. Không có lịch → không bao giờ (giữ luật cũ).
 */
function timRaThieuVao(c: Cum, caMau: CaMau[], L: LuatXepCa, tc: TuyChonXepCa): CaLich | null {
  if (!tc.caDuKien) return null
  const n0 = ngayVN(c.dau)
  let khop: CaLich | null = null
  for (const d of [-1, 0]) {
    for (const x of cacCaTheoLich(congNgay(n0, d), caMau, tc)) {
      const lechRa = phutGiua(x.ketThuc, c.cuoi)
      if (lechRa >= -L.raTruocHetCaPhut && lechRa <= L.raSauHetCaPhut) { khop = x; break }
    }
    if (khop) break
  }
  if (!khop) return null
  for (const d of [-1, 0, 1]) {
    for (const x of cacCaTheoLich(congNgay(n0, d), caMau, tc)) {
      const lechVao = phutGiua(x.batDau, c.dau)
      if (lechVao >= -L.vaoSomToiDaPhut && lechVao <= L.vaoTreToiDaPhut) return null // khớp giờ vào ca → là lượt vào
    }
  }
  return khop
}

/** Phiên chỉ có lượt RA (thiếu vào): luôn chờ ca trưởng xác nhận, phương án = ca theo lịch kíp. */
function xepRaThieuVao(pt: { ra: Cum; them: Cum[]; lich: CaLich }, L: LuatXepCa): PhienLam {
  const { ca, ngay, ketThuc } = pt.lich
  const ra = pt.ra.cuoi
  const lechRa = phutGiua(ketThuc, ra)
  const canhBao: CanhBao[] = ['thieu_luot_vao', 'theo_lich_kip']
  let ghi = ''
  if (-lechRa > ca.veSomChoPhepPhut) { canhBao.push('ve_som'); ghi += ` Ra sớm ${thoiLuong(-lechRa)} so với giờ hết ca.` }
  if (lechRa >= L.baoOLaiTuPhut) { canhBao.push('o_lai'); ghi += ` Ra sau giờ hết ca ${thoiLuong(lechRa)}.` }
  if (pt.them.length) canhBao.push('quet_them')
  const ghiQuetThem = pt.them.length ? ` Có quẹt thêm lúc ${pt.them.map(c => gioVN(c.dau)).join(', ')}.` : ''
  return {
    ngay, vao: null, ra, moc: ra,
    luotQuet: [...pt.ra.luot, ...pt.them.flatMap(c => c.luot)].sort((a, b) => a - b),
    quetThem: pt.them.map(c => c.cuoi),
    trangThai: 'cho_xac_nhan', ca: null,
    phuongAn: [{ ca: [ca], ngay, moTa: `${ca.ten} ngày ${ngayNgan(ngay)} (thiếu lượt vào)`, lech: 0 }],
    lyDo: `Ra ${gioVN(ra)} ngày ${ngayNgan(ngayVN(ra))}, không có lượt vào → theo lịch kíp là ${ca.ten} ngày `
      + `${ngayNgan(ngay)} (hết ca ${gioVN(ketThuc)}).${ghi} Chờ ca trưởng xác nhận.${ghiQuetThem}`,
    canhBao,
    cong: 0, phutLam: 0, phutTre: 0, phutVeSom: 0, phutOLai: 0, trangThaiCong: 'present',
  }
}

// ── Ca ứng viên theo giờ vào ─────────────────────────────────────────────────

interface UngVien {
  ca: CaMau[]      // 1 ca, hoặc 2 ca nối nhau
  ngay: string     // ngày bắt đầu ca đầu
  batDau: number   // ms
  ketThuc: number  // ms — giờ hết ca cuối
  lechVao: number  // phút, âm = vào sớm
}

const hhmm = (s: string) => s.slice(0, 5)

function ungVienTheoGioVao(vao: number, caMau: CaMau[], L: LuatXepCa): UngVien[] {
  const don: UngVien[] = []
  const n0 = ngayVN(vao)
  for (const ca of caMau) {
    for (const d of [-1, 0, 1]) {
      const ngay = congNgay(n0, d)
      const batDau = mocVN(ngay, ca.batDau)
      const lechVao = phutGiua(batDau, vao)
      if (lechVao < -L.vaoSomToiDaPhut || lechVao > L.vaoTreToiDaPhut) continue
      const ketThuc = mocVN(ca.quaDem ? congNgay(ngay, 1) : ngay, ca.ketThuc)
      don.push({ ca: [ca], ngay, batDau, ketThuc, lechVao })
    }
  }
  // 2 ca nối nhau: ca sau bắt đầu đúng giờ ca trước hết (Ca 1 + Ca 2, Ca 2 + Ca 3, Ca 3 + Ca 1)
  const kep: UngVien[] = []
  for (const u of don) {
    for (const sau of caMau) {
      if (hhmm(sau.batDau) !== hhmm(u.ca[0].ketThuc)) continue
      const ngaySau = ngayVN(u.ketThuc)
      const ketThuc = mocVN(sau.quaDem ? congNgay(ngaySau, 1) : ngaySau, sau.ketThuc)
      if (phutGiua(u.batDau, ketThuc) > L.haiCaLienToiDaPhut) continue
      kep.push({ ca: [u.ca[0], sau], ngay: u.ngay, batDau: u.batDau, ketThuc, lechVao: u.lechVao })
    }
  }
  return [...don, ...kep]
}

/** Vào sớm / ra muộn là chuyện thường (lệch nhẹ); vào trễ / ra sớm lệch nặng hơn. */
function diemLech(lechVao: number, lechRa: number): number {
  const v = lechVao < 0 ? -lechVao * 0.5 : lechVao * 1.5
  const r = lechRa >= 0 ? lechRa * 0.5 : -lechRa * 1.5
  return Math.round(v + r)
}

interface ChamDiem { u: UngVien; lechRa: number; trongKhoang: boolean; lech: number }

function moTaPhuongAn(x: ChamDiem, L: LuatXepCa): string {
  if (x.u.ca.length === 2) {
    const cong = x.u.ca[0].cong + x.u.ca[1].cong
    return `${x.u.ca[0].ten} + ${x.u.ca[1].ten} (2 ca liền, ${String(cong).replace('.', ',')} công)`
  }
  const ten = x.u.ca[0].ten
  if (x.lechRa >= L.baoOLaiTuPhut) return `${ten} + ở lại ${thoiLuong(x.lechRa)}`
  if (x.lechRa < -x.u.ca[0].veSomChoPhepPhut) return `${ten}, về sớm ${thoiLuong(-x.lechRa)}`
  return ten
}

// ── Tính số theo ca đã chốt ──────────────────────────────────────────────────

function tinhSo(ca: CaMau, u: UngVien, vao: number, ra: number | null) {
  const lechVao = phutGiua(u.batDau, vao)
  const phutTre = lechVao > ca.treChoPhepPhut ? Math.min(lechVao, 480) : 0
  let phutLam = 0
  let phutVeSom = 0
  let phutOLai = 0
  if (ra != null) {
    phutLam = Math.max(0, phutGiua(vao, ra) - ca.nghiPhut)
    const truocHetCa = phutGiua(ra, u.ketThuc)
    phutVeSom = truocHetCa > ca.veSomChoPhepPhut ? truocHetCa : 0
    phutOLai = Math.max(0, phutGiua(u.ketThuc, ra))
  }
  const trangThaiCong: PhienLam['trangThaiCong'] =
    phutVeSom ? (phutTre ? 'late_and_early' : 'early_leave') : (phutTre ? 'late' : 'present')
  return { phutLam, phutTre, phutVeSom, phutOLai, trangThaiCong }
}

// ── Xếp một phiên ────────────────────────────────────────────────────────────

function xepMotPhien(pt0: PhienTho, caMau: CaMau[], L: LuatXepCa, tc: TuyChonXepCa): PhienLam {
  if (pt0.vao === null) return xepRaThieuVao(pt0, L)
  // Lượt vào lạc giờ (vd 03:30, không gần ca nào) mà ngay sau có lượt khớp giờ bắt đầu ca → lấy lượt đó làm giờ vào
  let pt = pt0
  if (ungVienTheoGioVao(pt.vao.dau, caMau, L).length === 0) {
    const i = pt.them.findIndex(c => c.dau < (pt.ra?.dau ?? Infinity) && ungVienTheoGioVao(c.dau, caMau, L).length > 0)
    if (i >= 0) {
      const them = [pt.vao, ...pt.them.filter((_, j) => j !== i)].sort((a, b) => a.dau - b.dau)
      pt = { vao: pt.them[i], ra: pt.ra, them }
    }
  }
  const vao = pt.vao.dau
  const ra = pt.ra ? pt.ra.cuoi : null
  const luotQuet = [...pt.vao.luot, ...pt.them.flatMap(c => c.luot), ...(pt.ra ? pt.ra.luot : [])].sort((a, b) => a - b)
  const canhBao: CanhBao[] = []
  if (pt.them.length) canhBao.push('quet_them')
  const ghiQuetThem = pt.them.length ? ` Có quẹt thêm lúc ${pt.them.map(c => gioVN(c.dau)).join(', ')}.` : ''
  const vaoRa = `Vào ${gioVN(vao)}${ra != null ? `, ra ${gioVN(ra)}` : ''}`

  const uv = ungVienTheoGioVao(vao, caMau, L)
  const don = uv.filter(u => u.ca.length === 1)
  const ganNhat = [...don].sort((a, b) => Math.abs(a.lechVao) - Math.abs(b.lechVao))[0]

  const khung = {
    ngay: ganNhat?.ngay ?? ngayVN(vao), vao, ra, moc: vao, luotQuet, quetThem: pt.them.map(c => c.cuoi),
    ca: null as CaMau | null, phuongAn: [] as PhuongAnCa[],
    cong: 0, phutLam: ra != null ? Math.max(0, phutGiua(vao, ra) - 60) : 0,
    phutTre: 0, phutVeSom: 0, phutOLai: 0, trangThaiCong: 'present' as PhienLam['trangThaiCong'],
  }
  const choXacNhan = (lyDo: string, them: CanhBao[], phuongAn: PhuongAnCa[] = []): PhienLam => ({
    ...khung, trangThai: 'cho_xac_nhan', phuongAn, canhBao: [...canhBao, ...them],
    lyDo: `${lyDo} Chờ ca trưởng xác nhận.${ghiQuetThem}`,
  })

  if (don.length === 0) {
    return choXacNhan(`${vaoRa} — giờ vào không gần giờ bắt đầu ca nào.`, ['vao_ngoai_gio_ca'])
  }

  // Lịch kíp (nếu có): ca dự kiến trùng một ca ứng viên → theo lịch; có lịch mà không khớp → lệch lịch.
  // Ngày 2 ca: phiên khớp ca nào trong hai ca của ngày thì theo ca đó (hai ca cách nhau ≥ 4 giờ nên không lẫn).
  let uvLich: UngVien | null = null
  let maLichLech: string | null = null
  if (tc.caDuKien) {
    for (const u of don) {
      const ds = tachCaKip(tc.caDuKien(u.ngay))
      if (!ds.length) continue
      if (ds.includes(u.ca[0].code)) { uvLich = u; break }
      maLichLech = maLichLech ?? ds.join(NOI_CA)
    }
  }
  const tenLichLech = maLichLech
    ? tachCaKip(maLichLech).map(m => caMau.find(c => c.code === m)?.ten ?? m).join(' + ')
    : ''
  const ghiLech = maLichLech && !uvLich ? ` Lịch kíp ghi ${tenLichLech} — không khớp giờ quẹt.` : ''
  const canhBaoLech: CanhBao[] = maLichLech && !uvLich ? ['lech_lich_kip'] : []

  const chot = (u: UngVien, lyDo: string, them: CanhBao[]): PhienLam => {
    const ca = u.ca[0]
    const so = tinhSo(ca, u, vao, ra)
    const cb: CanhBao[] = [...canhBao, ...them]
    let ghi = ''
    if (so.phutTre) { cb.push('vao_tre'); ghi += ` Trễ ${thoiLuong(so.phutTre)}.` }
    if (so.phutVeSom) { cb.push('ve_som'); ghi += ` Về sớm ${thoiLuong(so.phutVeSom)}.` }
    if (so.phutOLai >= L.baoOLaiTuPhut) {
      cb.push('o_lai')
      ghi += ` Ở lại ${thoiLuong(so.phutOLai)} sau giờ hết ca — chỉ tính tăng ca khi có phiếu duyệt.`
    }
    if (ra == null) { cb.push('thieu_luot_ra'); ghi += ' Thiếu lượt ra — ca trưởng kiểm tra lại nếu cần.' }
    return {
      ...khung, ngay: u.ngay, ca, cong: ca.cong, ...so, trangThai: 'da_chot', canhBao: cb,
      phuongAn: [{ ca: [ca], ngay: u.ngay, moTa: ca.ten, lech: 0 }],
      lyDo: `${lyDo}${ghi}${ghiQuetThem}`,
    }
  }

  // ── Chưa có lượt ra
  if (ra == null) {
    if (uvLich && tc.bayGio > uvLich.ketThuc + L.raSauHetCaPhut * PHUT) {
      // Có quẹt thêm SAU giờ vào (chưa đủ 3 giờ nên không thành lượt ra): lượt đó có thể là giờ về thật → không tự chốt
      // đủ ca theo lịch (owner chốt 27/12/2026). Phương án = ca theo lịch: "Hoàn thành ca" nếu làm đủ, "Về sớm thật" nếu
      // về lúc quẹt thêm (chotTheoGioMay lấy lượt đó làm giờ ra).
      if (pt.them.some(c => c.dau > vao)) {
        const ca = uvLich.ca[0]
        return {
          ...choXacNhan(
            `${vaoRa}, không có lượt ra — có quẹt thêm chưa tới ${thoiLuong(L.phienNganNhatPhut)} sau giờ vào, có thể là giờ về thật`
            + ` → theo lịch kíp là ${ca.ten}.`,
            ['thieu_luot_ra', 'theo_lich_kip'], [{ ca: [ca], ngay: uvLich.ngay, moTa: ca.ten, lech: 0 }],
          ),
          ngay: uvLich.ngay,
        }
      }
      return chot(uvLich, `${vaoRa}, không có lượt ra → ${uvLich.ca[0].ten} theo lịch kíp.`, ['theo_lich_kip'])
    }
    const hetCuaSo = Math.max(...don.map(u => u.ketThuc)) + L.raSauHetCaPhut * PHUT
    if (tc.bayGio <= hetCuaSo) {
      return {
        ...khung, trangThai: 'dang_lam', canhBao: [...canhBao, ...canhBaoLech],
        lyDo: `Đã vào ${gioVN(vao)} — chờ lượt ra để chốt ca.${ghiLech}${ghiQuetThem}`,
      }
    }
    const phuongAn = [...don].sort((a, b) => Math.abs(a.lechVao) - Math.abs(b.lechVao))
      .map(u => ({ ca: u.ca, ngay: u.ngay, moTa: u.ca[0].ten, lech: Math.abs(u.lechVao) }))
    return choXacNhan(`${vaoRa}, không có lượt ra.${ghiLech}`, ['thieu_luot_ra', ...canhBaoLech], phuongAn)
  }

  // ── Có lượt ra
  const cham = (u: UngVien): ChamDiem => {
    const lechRa = phutGiua(u.ketThuc, ra)
    return {
      u, lechRa,
      trongKhoang: lechRa >= -L.raTruocHetCaPhut && lechRa <= L.raSauHetCaPhut,
      lech: diemLech(u.lechVao, lechRa),
    }
  }
  const tatCa = uv.map(cham).sort((a, b) => a.lech - b.lech)
  const toPhuongAn = (ds: ChamDiem[]): PhuongAnCa[] =>
    ds.slice(0, 3).map(x => ({ ca: x.u.ca, ngay: x.u.ngay, moTa: moTaPhuongAn(x, L), lech: x.lech }))

  // Luật 4: có lịch kíp → theo lịch (ra muộn ≤ 4 giờ thì ghi ở lại; ra sớm ≤ 60' thì ghi về sớm)
  if (uvLich) {
    const x = cham(uvLich)
    if (x.lechRa > L.oLaiToiDaPhut) {
      return choXacNhan(
        `${vaoRa} — quá ${thoiLuong(x.lechRa)} sau giờ hết ${uvLich.ca[0].ten} (ca theo lịch kíp); có thể làm 2 ca liền.`,
        ['o_lai_qua_lau', 'theo_lich_kip'], toPhuongAn(tatCa),
      )
    }
    // Ra trước giờ hết ca hơn 60' → không tự chốt dù kíp đã có ca (owner chốt 27/12/2026): ca trưởng xác nhận
    // "Hoàn thành ca" (đủ công) hoặc "Về sớm thật" (chốt ca này, giữ phút về sớm). Phương án = ca theo lịch.
    if (x.lechRa < -L.raTruocHetCaPhut) {
      const ca = uvLich.ca[0]
      return {
        ...choXacNhan(
          `${vaoRa} — sớm hơn giờ hết ${ca.ten} (${gioVN(uvLich.ketThuc)}) ${thoiLuong(-x.lechRa)} (ca theo lịch kíp).`,
          ['ra_qua_som', 'theo_lich_kip'], [{ ca: [ca], ngay: uvLich.ngay, moTa: moTaPhuongAn(x, L), lech: 0 }],
        ),
        ngay: uvLich.ngay,
      }
    }
    return chot(uvLich, `${vaoRa} → ${uvLich.ca[0].ten} theo lịch kíp.`, ['theo_lich_kip'])
  }

  const ketQuaChon = (x: ChamDiem, lyDo: string): PhienLam => {
    if (maLichLech) {
      return choXacNhan(`${vaoRa} — khớp ${x.u.ca[0].ten}.${ghiLech}`, canhBaoLech, toPhuongAn(tatCa))
    }
    return chot(x.u, lyDo, [])
  }

  const trong = tatCa.filter(x => x.trongKhoang)
  if (trong.length) {
    const tot = trong[0]
    if (trong.length > 1 && trong[1].lech - tot.lech < L.cachBietDiem) {
      return choXacNhan(
        `${vaoRa} — khớp cả ${trong[0].u.ca.map(c => c.ten).join(' + ')} lẫn ${trong[1].u.ca.map(c => c.ten).join(' + ')}.${ghiLech}`,
        ['khop_nhieu_ca', ...canhBaoLech], toPhuongAn(trong),
      )
    }
    if (tot.u.ca.length === 2) {
      return choXacNhan(
        `${vaoRa} — có thể là 2 ca liền (${tot.u.ca[0].ten} + ${tot.u.ca[1].ten}).${ghiLech}`,
        ['hai_ca_lien', ...canhBaoLech], toPhuongAn(tatCa),
      )
    }
    return ketQuaChon(tot, `${vaoRa} → ${tot.u.ca[0].ten}: ra khớp giờ hết ca ${gioVN(tot.u.ketThuc)}.`)
  }

  // Không ca nào "ra khoảng giờ hết ca"
  const donCham = tatCa.filter(x => x.u.ca.length === 1)
  const raSau = donCham.filter(x => x.lechRa > L.raSauHetCaPhut)    // ra muộn hơn khoảng của ca này
  const raTruoc = donCham.filter(x => x.lechRa < -L.raTruocHetCaPhut) // ra sớm hơn khoảng của ca này
  if (raSau.length && raTruoc.length) {
    const a = [...raSau].sort((p, q) => q.u.ketThuc - p.u.ketThuc)[0]
    const b = [...raTruoc].sort((p, q) => p.u.ketThuc - q.u.ketThuc)[0]
    return choXacNhan(
      `${vaoRa} — nằm giữa giờ hết ${a.u.ca[0].ten} (${gioVN(a.u.ketThuc)}) và ${b.u.ca[0].ten} (${gioVN(b.u.ketThuc)}).${ghiLech}`,
      ['ra_giua_hai_ca', ...canhBaoLech], toPhuongAn([a, b].sort((p, q) => p.lech - q.lech)),
    )
  }
  if (raSau.length) {
    const x = [...raSau].sort((p, q) => q.u.ketThuc - p.u.ketThuc)[0]
    if (x.lechRa <= L.oLaiToiDaPhut) {
      return ketQuaChon(x, `${vaoRa} → ${x.u.ca[0].ten}, hết ca ${gioVN(x.u.ketThuc)}.`)
    }
    return choXacNhan(
      `${vaoRa} — quá ${thoiLuong(x.lechRa)} sau giờ hết ${x.u.ca[0].ten} (${gioVN(x.u.ketThuc)}).${ghiLech}`,
      ['o_lai_qua_lau', ...canhBaoLech], toPhuongAn(tatCa),
    )
  }
  const x = [...raTruoc].sort((p, q) => p.u.ketThuc - q.u.ketThuc)[0]
  return choXacNhan(
    `${vaoRa} — sớm hơn giờ hết ${x.u.ca[0].ten} (${gioVN(x.u.ketThuc)}) ${thoiLuong(-x.lechRa)}.${ghiLech}`,
    ['ra_qua_som', ...canhBaoLech], toPhuongAn([x]),
  )
}

// ── Hàm chính ────────────────────────────────────────────────────────────────

/**
 * Xếp ca cho MỘT người từ các lượt quẹt (epoch ms, thứ tự tuỳ ý, được trùng).
 * caMau: chỉ đưa các ca bộ phận thật sự làm (vd Bộ phận Sản xuất: 3 ca ngắn + 2 ca dài, KHÔNG đưa ca hành
 * chính — người vào trễ ca ngày mà ra sớm sẽ bị khớp nhầm "HC Sản xuất").
 * Kết quả xếp theo mốc (giờ vào, hoặc giờ ra khi thiếu vào). Hàm tất định: cùng lượt quẹt + cùng bayGio → cùng kết quả (chạy lại không đổi phiên cũ).
 */
export function xepCaMotNguoi(luot: number[], caMau: CaMau[], tc: TuyChonXepCa): PhienLam[] {
  const L: LuatXepCa = { ...LUAT_XEP_CA, ...(tc.luat || {}) }
  const vach = (tc.phienCoDinh || [])
    .map(p => ({ tu: p.vao - L.gomTrongPhut * PHUT, den: (p.ra ?? p.vao) + L.gomTrongPhut * PHUT }))
    .sort((a, b) => a.tu - b.tu)
  const conLai = [...new Set(luot)]
    .filter(t => !vach.some(k => t >= k.tu && t <= k.den))
    .sort((a, b) => a - b)

  // Phiên đã xác nhận là vách ngăn: lượt hai bên vách ghép riêng
  const doan: number[][] = [[]]
  for (const t of conLai) {
    const cur = doan[doan.length - 1]
    const truoc = cur[cur.length - 1]
    if (truoc != null && vach.some(k => k.tu > truoc && k.tu < t)) doan.push([t])
    else cur.push(t)
  }

  const kq: PhienLam[] = []
  const raThieuVao = (c: Cum) => timRaThieuVao(c, caMau, L, tc)
  for (const d of doan) {
    if (!d.length) continue
    for (const pt of ghepPhien(gomCum(d, L.gomTrongPhut), L, raThieuVao)) kq.push(xepMotPhien(pt, caMau, L, tc))
  }
  kq.sort((a, b) => a.moc - b.moc)

  // Đổi ca ngày ↔ ca đêm so với phiên đã chốt ngay trước (≤ 36h): đổi kíp thật, hoặc quên quẹt làm lượt bị hiểu đảo.
  // Không đổi trạng thái — chỉ ghi để ca trưởng soát. Phiên theo lịch kíp thì không cần.
  let truoc: PhienLam | null = null
  for (const p of kq) {
    if (p.trangThai !== 'da_chot' || !p.ca) continue
    if (truoc?.ca && !p.canhBao.includes('theo_lich_kip') && truoc.ca.quaDem !== p.ca.quaDem
      && p.moc - (truoc.ra ?? truoc.moc) <= 36 * 3_600_000) {
      p.canhBao.push('doi_kip')
      p.lyDo += ` Phiên trước là ${truoc.ca.ten} — nếu không đổi kíp thì có thể đã quên quẹt một lượt.`
    }
    truoc = p
  }

  // Quên quẹt ra (luật 6): đếm MỌI phiên đã hết giờ mà không có lượt ra (tự chốt theo lịch hay đang chờ) theo tháng của
  // ngày công, theo thứ tự thời gian — chạy lại cùng dữ liệu cùng kết quả. Quá L.quenRaToiDaThang lần thì phiên tự chốt
  // chuyển sang chờ xác nhận; phương án giữ đúng ca theo lịch để "hoàn thành ca" một chạm. Làm SAU vòng đổi kíp để
  // không đổi cách soát đổi kíp; suyCaKip chấm phiên thiếu ra như nhau dù đã chốt hay chờ (0,5 điểm) nên suy ca kíp không đổi.
  const quenRa = new Map<string, number>()
  for (let i = 0; i < kq.length; i++) {
    const p = kq[i]
    if (p.vao == null || !p.canhBao.includes('thieu_luot_ra')) continue
    const thang = p.ngay.slice(0, 7)
    const lan = (quenRa.get(thang) ?? 0) + 1
    quenRa.set(thang, lan)
    if (lan <= L.quenRaToiDaThang || p.trangThai !== 'da_chot' || !p.ca) continue
    const ca = p.ca
    kq[i] = {
      ...p, trangThai: 'cho_xac_nhan', ca: null, phuongAn: [{ ca: [ca], ngay: p.ngay, moTa: ca.ten, lech: 0 }],
      cong: 0, phutLam: 0, phutTre: 0, phutVeSom: 0, phutOLai: 0, trangThaiCong: 'present',
      canhBao: [...p.canhBao, 'quen_ra_nhieu_lan'],
      lyDo: `Vào ${gioVN(p.vao)}, không có lượt ra — quên quẹt ra lần thứ ${lan} trong tháng ${p.ngay.slice(5, 7)}/${p.ngay.slice(0, 4)}`
        + ` (tự chốt tối đa ${L.quenRaToiDaThang} lần/tháng). Theo lịch kíp là ${ca.ten}. Chờ ca trưởng xác nhận.`,
    }
  }
  return kq
}

/**
 * "Về sớm thật" — ca trưởng / HC xác nhận ở trang Máy chấm công (owner chốt 27/12/2026): người đó làm ĐÚNG ca `ca` của ngày
 * công p.ngay nhưng về sớm thật → chốt ca đó, GIỮ giờ máy, tính trễ / về sớm / giờ làm như phiên tự chốt (khác "Hoàn thành
 * ca" = đủ công, không trễ / về sớm). Thiếu lượt ra → lấy lần quẹt thêm cuối sau giờ vào làm giờ ra (và ghi vào `ra`); thiếu
 * lượt vào → coi như vào đúng giờ bắt đầu ca. Trả CHUỖI = lý do không áp được (vd quên quẹt ra hẳn: máy không có giờ ra để
 * tính → phải dùng "Hoàn thành ca"; giờ máy không nằm trong ca đã chọn).
 */
export function chotTheoGioMay(p: PhienLam, ca: CaMau, loi: string, luat: Partial<LuatXepCa> = {}): PhienLam | string {
  const L: LuatXepCa = { ...LUAT_XEP_CA, ...luat }
  const batDau = mocVN(p.ngay, ca.batDau)
  const ketThuc = mocVN(ca.quaDem ? congNgay(p.ngay, 1) : p.ngay, ca.ketThuc)
  const vao = p.vao ?? batDau
  const sauVao = p.vao != null && p.ra == null ? p.quetThem.filter(t => t > vao) : []
  const raQuetThem = sauVao.length ? sauVao[sauVao.length - 1] : null
  const ra = p.ra ?? raQuetThem
  if (ra == null) return 'máy không có giờ ra (quên quẹt ra) — dùng "Hoàn thành ca"'
  if (!(vao < ketThuc && ra > batDau && ra > vao && ra <= ketThuc + L.oLaiToiDaPhut * PHUT)) {
    return `giờ máy (${p.vao != null ? `vào ${gioVN(p.vao)}, ` : ''}ra ${gioVN(ra)}) không nằm trong ${ca.ten} ngày ${ngayNgan(p.ngay)}`
  }
  const so = tinhSo(ca, { ca: [ca], ngay: p.ngay, batDau, ketThuc, lechVao: phutGiua(batDau, vao) }, vao, ra)
  const cb: CanhBao[] = p.canhBao.filter(c => c !== 'vao_tre' && c !== 've_som' && c !== 'o_lai')
  let ghi = ''
  if (so.phutTre) { cb.push('vao_tre'); ghi += ` Trễ ${thoiLuong(so.phutTre)}.` }
  if (so.phutVeSom) { cb.push('ve_som'); ghi += ` Về sớm ${thoiLuong(so.phutVeSom)}.` }
  if (so.phutOLai >= L.baoOLaiTuPhut) {
    cb.push('o_lai')
    ghi += ` Ở lại ${thoiLuong(so.phutOLai)} sau giờ hết ca — chỉ tính tăng ca khi có phiếu duyệt.`
  }
  const may = p.vao == null ? `ra ${gioVN(ra)}, không có lượt vào (coi như vào đúng ${gioVN(batDau)})`
    : raQuetThem != null ? `vào ${gioVN(vao)}, không có lượt ra (lấy lần quẹt thêm ${gioVN(ra)} làm giờ ra)`
    : `vào ${gioVN(vao)}, ra ${gioVN(ra)}`
  return {
    ...p, ra, trangThai: 'da_chot', ca, phuongAn: [], canhBao: cb, cong: ca.cong, ...so,
    lyDo: `${ca.ten} — ${loi} (tính theo giờ máy).${ghi} Máy: ${may}.`,
  }
}

/** Nhãn trạng thái phiên (một chỗ, mọi màn đọc từ đây). */
export const TRANG_THAI_PHIEN_LABEL: Record<TrangThaiPhien, string> = {
  dang_lam: 'Đang làm (chưa chốt ca)',
  da_chot: 'Đã chốt ca',
  cho_xac_nhan: 'Chờ ca trưởng xác nhận',
}
