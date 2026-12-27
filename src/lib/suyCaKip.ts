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
//  - NGÀY LÀM 2 CA (owner báo 27/12/2026 — ngày đổi kíp: kíp làm Ca 1 06–14 rồi tối quay lại Ca 3 22–06): giả thuyết
//    thêm các cặp ca cách nhau ≥ 4 giờ (capHaiCa), mã ghép 'SHORT_1+SHORT_3'. MỖI ca của cặp phải được ÍT NHẤT MỘT
//    NỬA số người có phiên ngày D làm (và ≥ ngưỡng một ca) — cả kíp đổi cùng lúc thì gần như ai cũng làm đủ 2 ca, còn
//    vài người tăng ca / làm thay thì kíp vẫn một ca, phiên thêm của họ chờ xác nhận. Trước khi có lượt vào ca sau
//    thì cặp chưa đủ bằng chứng → vẫn suy một ca; có lượt vào ca sau là suy ra 2 ca.
//    Hai ca LIỀN nhau (Ca 1 + Ca 2) không phải cặp ở đây: đó là một phiên dài, xếp riêng từng người ("2 ca liền").
// ============================================================================

import { LUAT_XEP_CA, NOI_CA, mocVN, ngayVN, tachCaKip, xepCaMotNguoi } from './xepCaMayChamCong.ts'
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

const batDauCa = (ca: CaMau, ngay: string) => mocVN(ngay, ca.batDau)
const hetCa = (ca: CaMau, ngay: string) => mocVN(ca.quaDem ? congNgay(ngay, 1) : ngay, ca.ketThuc)

/** Các ca của một mã ca kíp (một ca, hai ca ghép, hay 'NGHI' / null → rỗng). Mã lạ bị bỏ. */
function cacCaCua(ma: string | null | undefined, caMau: CaMau[]): CaMau[] {
  if (!ma || ma === KIP_NGHI) return []
  return tachCaKip(ma).map(m => caMau.find(c => c.code === m)).filter((c): c is CaMau => !!c)
}
/** Ca vào sớm nhất / hết muộn nhất của một ngày (để xét giờ nghỉ với ngày trước / sau). */
const caDau = (ds: CaMau[], ngay: string) => (ds.length ? ds.reduce((a, b) => (batDauCa(b, ngay) < batDauCa(a, ngay) ? b : a)) : undefined)
const caCuoi = (ds: CaMau[], ngay: string) => (ds.length ? ds.reduce((a, b) => (hetCa(b, ngay) > hetCa(a, ngay) ? b : a)) : undefined)

/**
 * Các cặp "hai ca trong một ngày" hợp lệ: ca đầu không qua đêm, ca sau vào khi ca đầu đã hết ít nhất NGHI_GIUA_CA_GIO
 * giờ (vd 'SHORT_1+SHORT_3': Ca 1 hết 14h, Ca 3 vào 22h). Mã ghép theo thứ tự ca sớm trước.
 */
export function capHaiCa(caMau: CaMau[]): string[] {
  const N = '2026-01-01'
  const kq: string[] = []
  for (const a of caMau) {
    if (a.quaDem) continue
    for (const b of caMau) {
      if (b === a) continue
      if ((batDauCa(b, N) - hetCa(a, N)) / 3_600_000 >= NGHI_GIUA_CA_GIO) kq.push(`${a.code}${NOI_CA}${b.code}`)
    }
  }
  return kq
}

/**
 * Chuẩn hoá mã ca kíp đọc từ nơi khác (vd ca đã xác nhận trên ERP): xếp ca sớm trước. null = có mã lạ, hoặc hai ca
 * không phải một cặp hợp lệ (trùng giờ / nghỉ giữa chưa đủ).
 */
export function chuanHoaCaKip(ma: string, caMau: CaMau[]): string | null {
  if (ma === KIP_NGHI) return ma
  const ma1 = tachCaKip(ma)
  const ds = cacCaCua(ma, caMau)
  if (!ds.length || ds.length !== ma1.length || ds.length > 2) return null
  if (ds.length === 1) return ds[0].code
  const N = '2026-01-01'
  const xep = [...ds].sort((a, b) => batDauCa(a, N) - batDauCa(b, N))
  const ghep = xep.map(c => c.code).join(NOI_CA)
  return capHaiCa(caMau).includes(ghep) ? ghep : null
}

export function tenCaKip(ma: string | null, caMau: CaMau[]): string {
  if (ma == null) return 'chưa rõ'
  if (ma === KIP_NGHI) return 'Nghỉ'
  return tachCaKip(ma).map(m => caMau.find(c => c.code === m)?.ten ?? m).join(' + ')
}

type LoaiPhien = 'khop' | 'lech' | 'trung'
/** maCa = ca (trong các ca của ngày) mà phiên khớp — để đếm bằng chứng cho TỪNG ca của ngày 2 ca. */
interface DiemPhien { diem: number; loai: LoaiPhien; phutLech: number; maCa?: string }

/**
 * Chấm một phiên so với ca của kíp ngày đó (một ca, hoặc hai ca ghép). laNgayDangSuy: phiên thuộc chính ngày đang
 * thử giả thuyết. Phiên chỉ có lượt RA (thiếu vào) của ngày đang suy là TRUNG LẬP: nó khớp giờ hết ca của giả
 * thuyết chỉ vì lịch kíp của giả thuyết biến nó thành lượt ra — cả kíp cùng thiếu lượt vào thì khó tin hơn cách
 * đọc khác (vd lượt 6h là VÀO ca ngày hôm sau). Ở ngày hôm trước (đã có ca) thì nó là bằng chứng bình thường.
 */
function chamPhien(p: PhienLam, ma: string, caMau: CaMau[], L: LuatXepCa, laNgayDangSuy: boolean): DiemPhien {
  const lech: DiemPhien = { diem: -1, loai: 'lech', phutLech: 0 }
  const ds = cacCaCua(ma, caMau)
  if (!ds.length || p.canhBao.includes('lech_lich_kip')) return lech
  if (p.vao == null && laNgayDangSuy) return { diem: 0, loai: 'trung', phutLech: 0 }
  // Ca của ngày mà phiên này thuộc về: ra thiếu vào → theo phương án lịch; đã chốt → ca đã chốt;
  // đang làm / chờ xác nhận → ca có giờ vào gần lượt vào nhất (hai ca của một ngày cách nhau ≥ 4 giờ)
  let ca: CaMau | undefined
  if (p.vao == null) ca = ds.find(c => c.code === p.phuongAn[0]?.ca[0]?.code)
  else if (p.trangThai === 'da_chot') ca = ds.find(c => c.code === p.ca?.code)
  else ca = [...ds].sort((a, b) => Math.abs(p.vao! - batDauCa(a, p.ngay)) - Math.abs(p.vao! - batDauCa(b, p.ngay)))[0]
  if (!ca) return lech
  const lechVao = p.vao != null ? phut(batDauCa(ca, p.ngay), p.vao) : null
  const lechRa = p.ra != null ? phut(hetCa(ca, p.ngay), p.ra) : null
  const khop = p.vao == null || p.trangThai === 'da_chot'
    || (lechVao! >= -L.vaoSomToiDaPhut && lechVao! <= L.vaoTreToiDaPhut)
  if (!khop) return lech
  const vaoDep = lechVao == null || (lechVao >= -VAO_DEP_SOM_PHUT && lechVao <= ca.treChoPhepPhut)
  const raDep = lechRa == null || (lechRa >= -RA_DEP_SOM_PHUT && lechRa <= RA_DEP_MUON_PHUT)
  const thieu = p.vao == null || (p.ra == null && p.trangThai !== 'dang_lam')
  return {
    diem: vaoDep && raDep && !thieu ? 1 : 0.5,
    loai: 'khop',
    phutLech: Math.abs(lechVao ?? 0) + Math.abs(lechRa ?? 0),
    maCa: ca.code,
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
  const giaThuyetMa = [...caMau.map(c => c.code), ...capHaiCa(caMau), KIP_NGHI]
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
    // Giờ nghỉ của cả kíp: ca HẾT MUỘN NHẤT của hôm trước → ca vào SỚM NHẤT hôm nay; ca hết muộn nhất hôm nay → ca vào
    // sớm nhất ngày sau (ngày sau chỉ có khi đã xác nhận). Ngày 2 ca thì xét đúng mép đó.
    const cuoiT = caCuoi(cacCaCua(caTruoc, caMau), truoc)
    const dauS = caDau(cacCaCua(lich.get(sau), caMau), sau)
    // Ca của kíp cần bằng chứng của KÍP (xem dưới) — tính trước để loại cặp 2 ca thiếu bằng chứng
    const nguong = Math.max(2, Math.ceil(0.2 * soCoLuot))
    const cham: (GiaThuyetKip & { soCoPhien: number; khopTheoCa: Map<string, number> })[] = []
    for (const H of giaThuyetMa) {
      const dsH = cacCaCua(H, caMau)
      const dauH = caDau(dsH, D)
      const cuoiH = caCuoi(dsH, D)
      if (dauH && cuoiT && gioNghi(cuoiT, truoc, dauH, D) < NGHI_GIUA_CA_GIO) continue
      if (cuoiH && dauS && gioNghi(cuoiH, D, dauS, sau) < NGHI_GIUA_CA_GIO) continue
      const caDuKien = (n: string) => {
        const v = n === D ? H : lich.get(n)
        return v && v !== KIP_NGHI ? v : null
      }
      let diem = 0, soKhop = 0, soLech = 0, phutLech = 0, soCoPhien = 0
      const khopTheoCa = new Map<string, number>() // ca của ngày D → số người có phiên khớp ca đó
      for (const m of thanhVien) {
        const ps = xepCaMotNguoi(m.luot, caMau, { bayGio: tc.bayGio, caDuKien, phienCoDinh: m.phienCoDinh, luat: tc.luat })
        let coPhien = false, khop = false, lech = false
        const caDaKhop = new Set<string>()
        for (const p of ps) {
          if (p.ngay !== D && p.ngay !== truoc) continue
          const ma = p.ngay === D ? H : caTruoc
          if (ma == null) continue // hôm trước chưa biết ca → không chấm
          const x = chamPhien(p, ma, caMau, L, p.ngay === D)
          diem += x.diem
          if (x.loai === 'khop') phutLech += x.phutLech
          if (p.ngay === D && x.loai !== 'trung') {
            coPhien = true
            if (x.loai === 'khop') { khop = true; if (x.maCa) caDaKhop.add(x.maCa) }
            else lech = true
          }
        }
        if (coPhien) soCoPhien++
        if (khop) soKhop++
        if (lech) soLech++
        for (const c of caDaKhop) khopTheoCa.set(c, (khopTheoCa.get(c) ?? 0) + 1)
      }
      // Ngày 2 ca: MỖI ca phải được ít nhất nửa số người có phiên làm — thiếu thì bỏ giả thuyết (vài người tăng ca /
      // thay ca ≠ cả kíp làm 2 ca)
      if (dsH.length > 1) {
        const canCap = Math.max(nguong, Math.ceil(0.5 * soCoPhien))
        if (dsH.some(c => (khopTheoCa.get(c.code) ?? 0) < canCap)) continue
      }
      cham.push({ ca: H, diem, soKhop, soLech, phutLech, soCoPhien, khopTheoCa })
    }
    cham.sort((a, b) => b.diem - a.diem || a.phutLech - b.phutLech
      || Number(b.ca === caTruoc) - Number(a.ca === caTruoc)
      || tachCaKip(a.ca).length - tachCaKip(b.ca).length)
    const giaThuyet = cham.slice(0, 3).map(({ soCoPhien: _bo, khopTheoCa: _bo2, ...g }) => g)
    const tot = cham[0]
    const nhi = cham[1] ?? { ...tot, diem: -Infinity, soKhop: 0, phutLech: 0 } // luôn còn ≥ 2 (NGHI không bị loại)

    if (tot.ca !== KIP_NGHI && tot.soKhop >= nguong) {
      const hon = tot.diem - nhi.diem
      const lechTB = (g: GiaThuyetKip) => (g.soKhop ? g.phutLech / g.soKhop : Infinity)
      const chacChan = hon >= Math.max(1, 0.25 * tot.soKhop)
        || (hon >= 0 && tot.soKhop >= nhi.soKhop && lechTB(nhi) - lechTB(tot) >= SAT_HON_PHUT)
      const ten = tenCaKip(tot.ca, caMau)
      const dsTot = cacCaCua(tot.ca, caMau)
      let lyDo = dsTot.length > 1
        ? `Ngày làm 2 ca: ${dsTot.map(c => `${c.ten} ${tot.khopTheoCa.get(c.code) ?? 0}/${tot.soCoPhien} người`).join(' · ')}.`
        : `${tot.soKhop}/${tot.soCoPhien} người khớp ${ten}.`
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
