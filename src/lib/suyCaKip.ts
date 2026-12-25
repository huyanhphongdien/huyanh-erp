// ============================================================================
// SUY CA CỦA KÍP THEO NGÀY — lớp logic thuần, dựa trên xepCaMayChamCong.ts
// File: src/lib/suyCaKip.ts
// Kiểm thử: node --experimental-strip-types src/lib/__tests__/suyCaKip.test.ts
// ============================================================================
// Bối cảnh (owner chốt 25/12/2026): cả kíp đổi ca CÙNG LÚC, đổi không theo quy luật cố định, và KHÔNG
// phân ca trước. Hệ thống SUY ca của từng kíp theo ngày từ lượt quẹt của các thành viên; người được giao
// quyền XÁC NHẬN lại trong ngày hoặc hôm sau theo thông tin của kíp. Ca đã xác nhận là mốc chắc chắn để
// suy những ngày sau (và không bao giờ bị suy đè).
//
// Cách suy một ngày D chưa xác nhận:
//  - Thử từng giả thuyết "ngày D kíp làm ca X" (mọi ca mẫu) và "ngày D kíp nghỉ". Với mỗi giả thuyết, xếp
//    ca cho từng thành viên bằng xepCaMotNguoi, lịch kíp = các ngày đã biết + (D → X).
//  - Chấm trên HAI ngày D−1 và D: phiên khớp ca của kíp ngày đó +1 (khớp mà lệch giờ đáng kể +0,5,
//    phiên thiếu lượt +0,5), phiên lệch −1. Phải xét cả D−1 vì giờ đổi ca 6h/18h đối xứng: giả thuyết sai
//    thường "ăn" mất lượt ra của ca hôm trước.
//  - Bỏ giả thuyết mà cả kíp không kịp nghỉ (< 4 tiếng) giữa ca hôm trước / hôm sau đã biết và ca đang thử:
//    vd hôm trước Ca đêm (hết 6h) thì hôm nay không thể Ca ngày / Ca 1 (vào 6h) — lượt 6h là RA ca đêm, kể cả
//    khi thiếu lượt vào (máy mới nạp giữa ca).
//  - Điểm bằng nhau → giả thuyết ít phút lệch giờ hơn → giả thuyết giống ca hôm trước.
//  - Ca của kíp cần bằng chứng của KÍP: ít hơn max(2, 20% số người có quẹt) người khớp thì coi như kíp
//    không làm ngày D — một người quên quẹt không kéo cả kíp sang ca khác. Khi đó: đã qua hẳn ngày
//    (sau 12h trưa hôm sau) → NGHỈ, còn sớm → CHƯA RÕ (không ghi vào lịch, chờ lượt quẹt).
//  - "Chắc" = ca thắng hơn ca nhì đủ xa về điểm, HOẶC bằng điểm mà giờ quẹt sát giờ ca hơn hẳn (trung bình
//    từ 30' mỗi người — vd vào 6h thì Ca ngày sát hơn HC Sản xuất 7h cả tiếng). Mới có lượt vào thì vẫn có
//    thể chưa chắc (vào 6h: Ca 1 hay Ca ngày cùng giờ vào, tuỳ giờ ra) — đúng luật "ca chốt khi có lượt ra".
// ============================================================================

import { LUAT_XEP_CA, mocVN, ngayVN, xepCaMotNguoi } from './xepCaMayChamCong.ts'
import type { CaMau, LuatXepCa, PhienCoDinh, PhienLam } from './xepCaMayChamCong.ts'

/** Mã "kíp nghỉ" (không làm ca nào ngày đó) — dùng chung với cột ca của bảng ca kíp theo ngày. */
export const KIP_NGHI = 'NGHI'

export interface ThanhVienKip {
  id: string
  luot: number[]               // epoch ms
  phienCoDinh?: PhienCoDinh[]  // phiên đã xác nhận riêng cho người này (vách ngăn khi ghép)
}

/** Ca của kíp một ngày đã có từ trước. daXacNhan = người có quyền đã xác nhận; false = lần suy trước. */
export interface CaKipDaBiet { ngay: string; ca: string; daXacNhan: boolean }

export interface GiaThuyetKip {
  ca: string        // mã ca | KIP_NGHI
  diem: number      // tổng điểm trên D−1 và D
  soKhop: number    // số người có phiên ngày D khớp ca này
  soLech: number    // số người có phiên ngày D lệch ca này
  phutLech: number  // tổng phút lệch giờ vào/ra của các phiên khớp
}

export interface KetQuaSuyKip {
  ngay: string
  ca: string | null           // mã ca | KIP_NGHI | null = chưa rõ
  nguon: 'xac_nhan' | 'suy' | 'chua_ro'
  chacChan: boolean
  soCoLuot: number            // số người có lượt quẹt quanh ngày D
  soCoPhien: number           // số người có phiên ngày D (theo ca được chọn)
  soKhop: number
  soLech: number
  giaThuyet: GiaThuyetKip[]   // tối đa 3, xếp hạng — để người xác nhận xem
  lyDo: string
}

export interface TuyChonSuyKip {
  bayGio: number
  luat?: Partial<LuatXepCa>
}

// Khớp "đẹp": vào từ 60' trước tới mốc trễ cho phép; ra từ 30' trước tới 60' sau giờ hết ca
const VAO_DEP_SOM_PHUT = 60
const RA_DEP_SOM_PHUT = 30
const RA_DEP_MUON_PHUT = 60
const NGHI_SAU_GIO = '12:00' // hôm sau quá giờ này mà kíp vẫn không có phiên → kíp nghỉ
const SAT_HON_PHUT = 30      // bằng điểm nhưng sát giờ ca hơn trung bình ngần này phút/người → vẫn chắc
const NGHI_GIUA_CA_GIO = 4   // cả kíp phải được nghỉ ít nhất ngần này giờ giữa hai ca liền nhau

const NGAY_MS = 86_400_000
const congNgay = (ngay: string, n: number) => ngayVN(mocVN(ngay, '12:00') + n * NGAY_MS)
const phut = (a: number, b: number) => Math.round((b - a) / 60_000)

function cacNgay(tu: string, den: string): string[] {
  const kq: string[] = []
  for (let d = tu; d <= den; d = congNgay(d, 1)) kq.push(d)
  return kq
}

/** Số giờ nghỉ từ lúc hết ca A (ngày A) tới lúc vào ca B (ngày B). */
function gioNghi(caA: CaMau, ngayA: string, caB: CaMau, ngayB: string): number {
  const hetA = mocVN(caA.quaDem ? congNgay(ngayA, 1) : ngayA, caA.ketThuc)
  return (mocVN(ngayB, caB.batDau) - hetA) / 3_600_000
}

export function tenCaKip(ma: string | null, caMau: CaMau[]): string {
  if (ma == null) return 'chưa rõ'
  if (ma === KIP_NGHI) return 'Nghỉ'
  return caMau.find(c => c.code === ma)?.ten ?? ma
}

type LoaiPhien = 'khop' | 'lech' | 'trung'
interface DiemPhien { diem: number; loai: LoaiPhien; phutLech: number }

/**
 * Chấm một phiên so với ca của kíp ngày đó. laNgayDangSuy: phiên thuộc chính ngày đang thử giả thuyết.
 * Phiên chỉ có lượt RA (thiếu vào) của ngày đang suy là TRUNG LẬP: nó khớp giờ hết ca của giả thuyết chỉ vì
 * lịch kíp của giả thuyết biến nó thành lượt ra — cả kíp cùng thiếu lượt vào thì khó tin hơn cách đọc khác
 * (vd lượt 6h là VÀO ca ngày hôm sau). Ở ngày hôm trước (đã có ca) thì nó là bằng chứng bình thường.
 */
function chamPhien(p: PhienLam, ma: string, caMau: CaMau[], L: LuatXepCa, laNgayDangSuy: boolean): DiemPhien {
  const lech: DiemPhien = { diem: -1, loai: 'lech', phutLech: 0 }
  const ca = ma === KIP_NGHI ? undefined : caMau.find(c => c.code === ma)
  if (!ca || p.canhBao.includes('lech_lich_kip')) return lech
  if (p.vao == null && laNgayDangSuy) return { diem: 0, loai: 'trung', phutLech: 0 }
  const S = mocVN(p.ngay, ca.batDau)
  const E = mocVN(ca.quaDem ? congNgay(p.ngay, 1) : p.ngay, ca.ketThuc)
  const lechVao = p.vao != null ? phut(S, p.vao) : null
  const lechRa = p.ra != null ? phut(E, p.ra) : null
  let khop: boolean
  if (p.vao == null) khop = p.phuongAn[0]?.ca[0]?.code === ma           // ra thiếu vào: theo phương án lịch
  else if (p.trangThai === 'da_chot') khop = p.ca?.code === ma
  else khop = lechVao! >= -L.vaoSomToiDaPhut && lechVao! <= L.vaoTreToiDaPhut
  if (!khop) return lech
  const vaoDep = lechVao == null || (lechVao >= -VAO_DEP_SOM_PHUT && lechVao <= ca.treChoPhepPhut)
  const raDep = lechRa == null || (lechRa >= -RA_DEP_SOM_PHUT && lechRa <= RA_DEP_MUON_PHUT)
  const thieu = p.vao == null || (p.ra == null && p.trangThai !== 'dang_lam')
  return {
    diem: vaoDep && raDep && !thieu ? 1 : 0.5,
    loai: 'khop',
    phutLech: Math.abs(lechVao ?? 0) + Math.abs(lechRa ?? 0),
  }
}

/**
 * Suy ca của MỘT kíp cho từng ngày tuNgay..denNgay (YYYY-MM-DD, lịch VN).
 * daBiet: ca các ngày đã có — ngày đã xác nhận luôn giữ nguyên; ngày suy trước tuNgay làm mốc.
 */
export function suyCaKip(
  thanhVien: ThanhVienKip[],
  caMau: CaMau[],
  daBiet: CaKipDaBiet[],
  tuNgay: string,
  denNgay: string,
  tc: TuyChonSuyKip,
): KetQuaSuyKip[] {
  const L: LuatXepCa = { ...LUAT_XEP_CA, ...(tc.luat || {}) }
  const lich = new Map<string, string>()
  const xacNhan = new Map<string, string>()
  for (const d of daBiet) {
    if (d.daXacNhan) { xacNhan.set(d.ngay, d.ca); lich.set(d.ngay, d.ca) }
    else if (d.ngay < tuNgay && !lich.has(d.ngay)) lich.set(d.ngay, d.ca)
  }
  const giaThuyetMa = [...caMau.map(c => c.code), KIP_NGHI]
  const kq: KetQuaSuyKip[] = []

  for (const D of cacNgay(tuNgay, denNgay)) {
    const truoc = congNgay(D, -1)
    const tuMs = mocVN(D, '00:00') - 6 * 3_600_000
    const denMs = mocVN(congNgay(D, 1), NGHI_SAU_GIO)
    const soCoLuot = thanhVien.filter(m => m.luot.some(t => t >= tuMs && t <= denMs && t <= tc.bayGio)).length

    if (xacNhan.has(D)) {
      kq.push({
        ngay: D, ca: xacNhan.get(D)!, nguon: 'xac_nhan', chacChan: true, soCoLuot,
        soCoPhien: 0, soKhop: 0, soLech: 0, giaThuyet: [], lyDo: 'Đã xác nhận.',
      })
      continue
    }

    const caTruoc = lich.get(truoc)
    const sau = congNgay(D, 1)
    const caMa = (ma: string | undefined) => (ma && ma !== KIP_NGHI ? caMau.find(c => c.code === ma) : undefined)
    const caT = caMa(caTruoc)
    const caS = caMa(lich.get(sau)) // chỉ có khi ngày sau đã xác nhận
    const cham: (GiaThuyetKip & { soCoPhien: number })[] = []
    for (const H of giaThuyetMa) {
      const caH = caMa(H)
      if (caH && caT && gioNghi(caT, truoc, caH, D) < NGHI_GIUA_CA_GIO) continue
      if (caH && caS && gioNghi(caH, D, caS, sau) < NGHI_GIUA_CA_GIO) continue
      const caDuKien = (n: string) => {
        const v = n === D ? H : lich.get(n)
        return v && v !== KIP_NGHI ? v : null
      }
      let diem = 0, soKhop = 0, soLech = 0, phutLech = 0, soCoPhien = 0
      for (const m of thanhVien) {
        const ps = xepCaMotNguoi(m.luot, caMau, { bayGio: tc.bayGio, caDuKien, phienCoDinh: m.phienCoDinh, luat: tc.luat })
        let coPhien = false, khop = false, lech = false
        for (const p of ps) {
          if (p.ngay !== D && p.ngay !== truoc) continue
          const ma = p.ngay === D ? H : caTruoc
          if (ma == null) continue // hôm trước chưa biết ca → không chấm
          const x = chamPhien(p, ma, caMau, L, p.ngay === D)
          diem += x.diem
          if (x.loai === 'khop') phutLech += x.phutLech
          if (p.ngay === D && x.loai !== 'trung') {
            coPhien = true
            if (x.loai === 'khop') khop = true
            else lech = true
          }
        }
        if (coPhien) soCoPhien++
        if (khop) soKhop++
        if (lech) soLech++
      }
      cham.push({ ca: H, diem, soKhop, soLech, phutLech, soCoPhien })
    }
    cham.sort((a, b) => b.diem - a.diem || a.phutLech - b.phutLech
      || Number(b.ca === caTruoc) - Number(a.ca === caTruoc))
    const giaThuyet = cham.slice(0, 3).map(({ soCoPhien: _bo, ...g }) => g)
    const tot = cham[0]
    const nhi = cham[1] ?? { ...tot, diem: -Infinity, soKhop: 0, phutLech: 0 } // luôn còn ≥ 2 (NGHI không bị loại)
    const nguong = Math.max(2, Math.ceil(0.2 * soCoLuot))

    if (tot.ca !== KIP_NGHI && tot.soKhop >= nguong) {
      const hon = tot.diem - nhi.diem
      const lechTB = (g: GiaThuyetKip) => (g.soKhop ? g.phutLech / g.soKhop : Infinity)
      const chacChan = hon >= Math.max(1, 0.25 * tot.soKhop)
        || (hon >= 0 && tot.soKhop >= nhi.soKhop && lechTB(nhi) - lechTB(tot) >= SAT_HON_PHUT)
      const ten = tenCaKip(tot.ca, caMau)
      let lyDo = `${tot.soKhop}/${tot.soCoPhien} người khớp ${ten}.`
      if (tot.soLech) lyDo += ` ${tot.soLech} người lệch — xem từng người.`
      if (!chacChan) lyDo += ` ${tenCaKip(nhi.ca, caMau)} cũng gần khớp — chưa chắc, chờ thêm lượt quẹt hoặc xác nhận.`
      lich.set(D, tot.ca)
      kq.push({
        ngay: D, ca: tot.ca, nguon: 'suy', chacChan, soCoLuot,
        soCoPhien: tot.soCoPhien, soKhop: tot.soKhop, soLech: tot.soLech, giaThuyet, lyDo,
      })
      continue
    }

    // Không đủ bằng chứng kíp làm ngày D
    const coPhienLe = cham.find(c => c.ca === KIP_NGHI)!.soLech // phiên ngày D dù kíp nghỉ
    if (tc.bayGio >= denMs) {
      lich.set(D, KIP_NGHI)
      kq.push({
        ngay: D, ca: KIP_NGHI, nguon: 'suy', chacChan: coPhienLe === 0, soCoLuot,
        soCoPhien: coPhienLe, soKhop: 0, soLech: coPhienLe, giaThuyet,
        lyDo: coPhienLe
          ? `Kíp không có phiên làm ngày này, riêng ${coPhienLe} người có lượt quẹt — xem từng người.`
          : 'Không ai trong kíp có phiên làm ngày này → kíp nghỉ.',
      })
    } else {
      kq.push({
        ngay: D, ca: null, nguon: 'chua_ro', chacChan: false, soCoLuot,
        soCoPhien: tot.soCoPhien, soKhop: tot.soKhop, soLech: tot.soLech, giaThuyet,
        lyDo: tot.soCoPhien ? `Mới ${tot.soCoPhien} người có phiên — chưa đủ để biết ca của kíp.` : 'Chưa có phiên làm nào thuộc ngày này.',
      })
    }
  }
  return kq
}
