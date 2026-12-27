/**
 * Self-running verification cho src/lib/xepCaMayChamCong.ts (xếp ca từ lượt quẹt máy chấm công).
 *
 * Chạy:
 *   node --experimental-strip-types src/lib/__tests__/xepCaMayChamCong.test.ts
 *
 * Ca mẫu = 5 ca sản xuất của Bộ phận Sản xuất (HAP-SX), đúng số trong bảng shifts ngày 25/12/2026
 * (nghỉ 60', trễ cho phép 15', giờ chuẩn 7h ca ngắn / 11h ca dài).
 */

import { chotTheoGioMay, gioVN, ngayVN, thoiLuong, tuGioMay, xepCaMotNguoi } from '../xepCaMayChamCong.ts';
import type { CaMau, PhienLam, TuyChonXepCa } from '../xepCaMayChamCong.ts';

type Case = { name: string; fn: () => void };
const cases: Case[] = [];
function test(name: string, fn: () => void) {
  cases.push({ name, fn });
}
function assertEqual<T>(actual: T, expected: T, label = '') {
  if (actual !== expected) {
    throw new Error(
      `${label ? label + ': ' : ''}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}
function assert(cond: unknown, msg = 'assertion failed') {
  if (!cond) throw new Error(msg);
}

function ca(code: string, ten: string, batDau: string, ketThuc: string, quaDem: boolean, cong: number, gioChuan: number): CaMau {
  return { code, ten, batDau, ketThuc, quaDem, cong, nghiPhut: 60, gioChuan, treChoPhepPhut: 15, veSomChoPhepPhut: 15 };
}
const CA_SX: CaMau[] = [
  ca('SHORT_1', 'Ca 1 (Ngắn)', '06:00:00', '14:00:00', false, 1, 7),
  ca('SHORT_2', 'Ca 2 (Ngắn)', '14:00:00', '22:00:00', false, 1, 7),
  ca('SHORT_3', 'Ca 3 (Ngắn)', '22:00:00', '06:00:00', true, 1, 7),
  ca('LONG_DAY', 'Ca ngày (Dài)', '06:00:00', '18:00:00', false, 1.5, 11),
  ca('LONG_NIGHT', 'Ca đêm (Dài)', '18:00:00', '06:00:00', true, 1.5, 11),
];

/** '25 05:50' → 2026-12-25 05:50:00 giờ VN; '2026-12-25 05:50:10' cũng được. */
function t(s: string): number {
  const full = /^\d{2} /.test(s) ? `2026-12-${s}` : s;
  return tuGioMay(full.length === 16 ? `${full}:00` : full);
}
function xep(luot: string[], bayGio: string, them: Partial<TuyChonXepCa> = {}): PhienLam[] {
  return xepCaMotNguoi(luot.map(t), CA_SX, { bayGio: t(bayGio), ...them });
}
function mot(ps: PhienLam[]): PhienLam {
  assertEqual(ps.length, 1, 'số phiên');
  return ps[0];
}

// ─── Ca thường ───────────────────────────────────────────────────────────────
test('Ca ngày: vào 05:50, ra 18:02 → Ca ngày (Dài), 1,5 công', () => {
  const p = mot(xep(['25 05:50', '25 18:02'], '26 08:00'));
  assertEqual(p.trangThai, 'da_chot');
  assertEqual(p.ca?.code, 'LONG_DAY');
  assertEqual(p.cong, 1.5);
  assertEqual(p.ngay, '2026-12-25');
  assertEqual(p.phutTre, 0);
  assertEqual(p.phutVeSom, 0);
  assertEqual(p.phutLam, 672, 'giờ làm = 732 − 60 nghỉ');
  assertEqual(p.trangThaiCong, 'present');
  assert(!p.canhBao.includes('o_lai'), 'ra 18:02 không phải ở lại');
});

test('Ca 1: vào 05:55, ra 14:05 → Ca 1 (Ngắn), 1 công', () => {
  const p = mot(xep(['25 05:55', '25 14:05'], '26 08:00'));
  assertEqual(p.ca?.code, 'SHORT_1');
  assertEqual(p.cong, 1);
  assertEqual(p.phutLam, 430);
  assertEqual(p.phutVeSom, 0);
});

test('Ca đêm qua nửa đêm: 17:52 → 06:04 hôm sau → Ca đêm, ngày công = ngày vào', () => {
  const p = mot(xep(['25 17:52', '26 06:04'], '26 08:00'));
  assertEqual(p.ca?.code, 'LONG_NIGHT');
  assertEqual(p.ngay, '2026-12-25');
  assertEqual(p.cong, 1.5);
  assertEqual(p.phutLam, 672);
});

test('Ca 3: 21:50 → 06:02 hôm sau → Ca 3, ngày công = ngày vào', () => {
  const p = mot(xep(['25 21:50', '26 06:02'], '26 08:00'));
  assertEqual(p.ca?.code, 'SHORT_3');
  assertEqual(p.ngay, '2026-12-25');
  assertEqual(p.cong, 1);
});

test('Hai ngày ca ngày liền → 2 phiên Ca ngày, không cảnh báo đổi kíp', () => {
  const ps = xep(['25 05:50', '25 18:02', '26 05:48', '26 18:05'], '27 08:00');
  assertEqual(ps.length, 2);
  assertEqual(ps[0].ca?.code, 'LONG_DAY');
  assertEqual(ps[1].ca?.code, 'LONG_DAY');
  assertEqual(ps[1].ngay, '2026-12-26');
  assert(!ps[1].canhBao.includes('doi_kip'));
});

test('Hai đêm liền → 2 phiên Ca đêm, ngày 25 và 26', () => {
  const ps = xep(['25 17:55', '26 06:03', '26 17:58', '27 06:00'], '27 08:00');
  assertEqual(ps.length, 2);
  assertEqual(ps[0].ca?.code, 'LONG_NIGHT');
  assertEqual(ps[0].ngay, '2026-12-25');
  assertEqual(ps[1].ca?.code, 'LONG_NIGHT');
  assertEqual(ps[1].ngay, '2026-12-26');
  assert(!ps[1].canhBao.includes('doi_kip'));
});

// ─── Lúc vào: chưa cần biết ca ───────────────────────────────────────────────
test('Chỉ có lượt vào, đang giữa ca → đang làm, chưa tính công', () => {
  const p = mot(xep(['25 05:50'], '25 14:30'));
  assertEqual(p.trangThai, 'dang_lam');
  assertEqual(p.ca, null);
  assertEqual(p.cong, 0);
  assertEqual(p.ngay, '2026-12-25');
});

test('Dữ liệu thật sáng 25/12: mỗi người 1 lượt 05:39–06:04 → đều đang làm lúc 14:30', () => {
  for (const g of ['05:39:53', '05:43:23', '05:47:14', '05:53:18', '05:57:11', '06:04:07']) {
    const p = mot(xep([`2026-12-25 ${g}`], '25 14:30'));
    assertEqual(p.trangThai, 'dang_lam', g);
    assertEqual(p.ngay, '2026-12-25', g);
  }
});

test('Chưa quẹt ra: 19:29 vẫn đang làm; 21:00 → thiếu lượt ra, chờ xác nhận', () => {
  assertEqual(mot(xep(['25 05:50'], '25 19:29')).trangThai, 'dang_lam');
  const p = mot(xep(['25 05:50'], '25 21:00'));
  assertEqual(p.trangThai, 'cho_xac_nhan');
  assert(p.canhBao.includes('thieu_luot_ra'));
  const ma = p.phuongAn.map(x => x.ca[0].code);
  assert(ma.includes('SHORT_1') && ma.includes('LONG_DAY'), `phương án: ${ma.join(',')}`);
});

// ─── Ra lệch giờ hết ca ──────────────────────────────────────────────────────
test('Ra 16:00 (giữa Ca 1 và Ca ngày) → chờ ca trưởng, gợi ý cả hai', () => {
  const p = mot(xep(['25 06:00', '25 16:00'], '26 08:00'));
  assertEqual(p.trangThai, 'cho_xac_nhan');
  assert(p.canhBao.includes('ra_giua_hai_ca'));
  assertEqual(p.cong, 0);
  assertEqual(p.phuongAn[0].ca[0].code, 'SHORT_1');
  assertEqual(p.phuongAn[0].moTa, 'Ca 1 (Ngắn) + ở lại 2 giờ');
  assertEqual(p.phuongAn[1].ca[0].code, 'LONG_DAY');
  assertEqual(p.phuongAn[1].moTa, 'Ca ngày (Dài), về sớm 2 giờ');
});

test('Ra 20:10 → Ca ngày + ở lại 2 giờ 10 phút (chỉ là đề xuất tăng ca)', () => {
  const p = mot(xep(['25 05:55', '25 20:10'], '26 08:00'));
  assertEqual(p.trangThai, 'da_chot');
  assertEqual(p.ca?.code, 'LONG_DAY');
  assertEqual(p.phutOLai, 130);
  assert(p.canhBao.includes('o_lai'));
  assertEqual(p.cong, 1.5);
});

test('Vào 05:55 ra 22:03 → có thể 2 ca liền (Ca 1 + Ca 2), chờ xác nhận', () => {
  const p = mot(xep(['25 05:55', '25 22:03'], '26 08:00'));
  assertEqual(p.trangThai, 'cho_xac_nhan');
  assert(p.canhBao.includes('hai_ca_lien'));
  assertEqual(p.phuongAn[0].ca.map(c => c.code).join('+'), 'SHORT_1+SHORT_2');
  assert(p.phuongAn[0].moTa.includes('2 ca liền, 2 công'), p.phuongAn[0].moTa);
  assertEqual(p.phuongAn[1].ca[0].code, 'LONG_DAY');
});

test('Ra 09:30 (sớm hơn mọi ca) → chờ xác nhận', () => {
  const p = mot(xep(['25 05:55', '25 09:30'], '26 08:00'));
  assertEqual(p.trangThai, 'cho_xac_nhan');
  assert(p.canhBao.includes('ra_qua_som'));
  assertEqual(p.phuongAn[0].moTa, 'Ca 1 (Ngắn), về sớm 4 giờ 30 phút');
});

test('Ca đêm ra 10:30 (ở lại quá 4 giờ) → chờ xác nhận', () => {
  const p = mot(xep(['25 17:55', '26 10:30'], '26 12:00'));
  assertEqual(p.trangThai, 'cho_xac_nhan');
  assert(p.canhBao.includes('o_lai_qua_lau'));
});

test('Vào trễ 06:40, ra 18:00 → Ca ngày, trễ 40 phút, KHÔNG tính thêm về sớm', () => {
  const p = mot(xep(['25 06:40', '25 18:00'], '26 08:00'));
  assertEqual(p.ca?.code, 'LONG_DAY');
  assertEqual(p.phutTre, 40);
  assertEqual(p.phutVeSom, 0);
  assertEqual(p.trangThaiCong, 'late');
});

test('Vào trễ Ca 3 sau nửa đêm (00:20) → Ca 3 của ngày hôm trước, trễ 140 phút', () => {
  const p = mot(xep(['26 00:20', '26 06:05'], '26 08:00'));
  assertEqual(p.ca?.code, 'SHORT_3');
  assertEqual(p.ngay, '2026-12-25');
  assertEqual(p.phutTre, 140);
  assertEqual(p.trangThaiCong, 'late');
});

test('Vào 11:20 (không gần giờ bắt đầu ca nào) → chờ xác nhận', () => {
  const p = mot(xep(['25 11:20', '25 15:00'], '26 08:00'));
  assertEqual(p.trangThai, 'cho_xac_nhan');
  assert(p.canhBao.includes('vao_ngoai_gio_ca'));
});

// ─── Bấm lặp / quẹt thêm ─────────────────────────────────────────────────────
test('Bấm lặp 3 lần lúc vào → 1 lượt vào, lấy lượt đầu', () => {
  const p = mot(xep(['2026-12-25 05:50:10', '2026-12-25 05:51:30', '2026-12-25 05:58:00', '2026-12-25 18:00:40'], '26 08:00'));
  assertEqual(gioVN(p.vao!), '05:50');
  assertEqual(p.luotQuet.length, 4);
  assertEqual(p.ca?.code, 'LONG_DAY');
});

test('Quẹt thêm 07:10 (chưa đủ 3 giờ sau vào) không phải lượt ra', () => {
  const p = mot(xep(['25 05:50', '25 07:10', '25 18:02'], '26 08:00'));
  assertEqual(p.ca?.code, 'LONG_DAY');
  assert(p.canhBao.includes('quet_them'));
  assert(p.lyDo.includes('07:10'), p.lyDo);
});

test('Quẹt thêm 18:40 sau lượt ra 18:02 → không mở phiên mới', () => {
  const p = mot(xep(['25 05:50', '25 18:02', '25 18:40'], '26 08:00'));
  assertEqual(p.ca?.code, 'LONG_DAY');
  assert(p.canhBao.includes('quet_them'));
  assertEqual(p.luotQuet.length, 3);
});

test('Lượt lạc 03:30 rồi vào thật 05:50 → lấy 05:50 làm giờ vào', () => {
  const p = mot(xep(['25 03:30', '25 05:50', '25 18:00'], '26 08:00'));
  assertEqual(p.ca?.code, 'LONG_DAY');
  assertEqual(gioVN(p.vao!), '05:50');
  assert(p.lyDo.includes('03:30'), p.lyDo);
});

test('Lượt cách giờ vào > 17 giờ → phiên trước thiếu ra, lượt sau là vào mới', () => {
  const ps = xep(['25 05:50', '26 05:45'], '26 07:00');
  assertEqual(ps.length, 2);
  assertEqual(ps[0].trangThai, 'cho_xac_nhan');
  assert(ps[0].canhBao.includes('thieu_luot_ra'));
  assertEqual(ps[1].trangThai, 'dang_lam');
  assertEqual(ps[1].ngay, '2026-12-26');
});

// ─── Hai ca một ngày / đổi kíp ───────────────────────────────────────────────
test('Ca 1 + Ca 3 cùng ngày → 2 phiên, đều tính cho ngày 25/12', () => {
  const ps = xep(['25 05:55', '25 14:02', '25 21:55', '26 06:01'], '26 08:00');
  assertEqual(ps.length, 2);
  assertEqual(ps[0].ca?.code, 'SHORT_1');
  assertEqual(ps[1].ca?.code, 'SHORT_3');
  assertEqual(ps[0].ngay, '2026-12-25');
  assertEqual(ps[1].ngay, '2026-12-25');
  assert(ps[1].canhBao.includes('doi_kip'), 'ca ngày → ca đêm trong 1 ngày phải được ghi để soát');
});

test('Ca ngày rồi ca đêm hôm sau → ghi cảnh báo đổi kíp', () => {
  const ps = xep(['25 05:50', '25 18:02', '26 17:55', '27 06:01'], '27 08:00');
  assertEqual(ps[0].ca?.code, 'LONG_DAY');
  assertEqual(ps[1].ca?.code, 'LONG_NIGHT');
  assert(ps[1].canhBao.includes('doi_kip'));
  assertEqual(ps[1].trangThai, 'da_chot', 'đổi kíp chỉ là cảnh báo');
});

// ─── Lịch kíp ────────────────────────────────────────────────────────────────
test('Lịch kíp Ca 1 mà ra 18:00 → Ca 1 + ở lại 4 giờ (luật 4)', () => {
  const p = mot(xep(['25 06:00', '25 18:00'], '26 08:00', { caDuKien: () => 'SHORT_1' }));
  assertEqual(p.trangThai, 'da_chot');
  assertEqual(p.ca?.code, 'SHORT_1');
  assertEqual(p.cong, 1);
  assertEqual(p.phutOLai, 240);
  assert(p.canhBao.includes('theo_lich_kip') && p.canhBao.includes('o_lai'));
});

test('Lịch kíp Ca ngày, ra 16:00 (sớm 2 giờ, quá 60\') → chờ xác nhận, phương án = Ca ngày theo lịch (luật ② 27/12)', () => {
  const p = mot(xep(['25 06:00', '25 16:00'], '26 08:00', { caDuKien: () => 'LONG_DAY' }));
  assertEqual(p.trangThai, 'cho_xac_nhan');
  assertEqual(p.ca, null);
  assertEqual(p.cong, 0);
  assertEqual(p.ngay, '2026-12-25');
  assert(p.canhBao.includes('ra_qua_som') && p.canhBao.includes('theo_lich_kip'), p.canhBao.join(','));
  assertEqual(p.phuongAn.length, 1);
  assertEqual(p.phuongAn[0].ca[0].code, 'LONG_DAY');
  assert(p.phuongAn[0].moTa.includes('về sớm 2 giờ'), p.phuongAn[0].moTa);
  assert(p.lyDo.includes('sớm hơn giờ hết Ca ngày (Dài) (18:00) 2 giờ'), p.lyDo);
});

test('Lịch kíp Ca ngày, ra 17:00 (sớm đúng 60\') / 17:10 → vẫn chốt theo lịch + phút về sớm', () => {
  const a = mot(xep(['25 06:00', '25 17:00'], '26 08:00', { caDuKien: () => 'LONG_DAY' }));
  assertEqual(a.trangThai, 'da_chot');
  assertEqual(a.phutVeSom, 60);
  const b = mot(xep(['25 06:00', '25 17:10'], '26 08:00', { caDuKien: () => 'LONG_DAY' }));
  assertEqual(b.trangThai, 'da_chot');
  assertEqual(b.ca?.code, 'LONG_DAY');
  assertEqual(b.cong, 1.5);
  assertEqual(b.phutVeSom, 50);
  assertEqual(b.trangThaiCong, 'early_leave');
});

test('Về sớm thật: chốt ca đã chọn theo giờ máy — đủ công của ca, giữ phút về sớm / trễ', () => {
  const cho = mot(xep(['25 06:40', '25 16:00'], '26 08:00', { caDuKien: () => 'LONG_DAY' }));
  assertEqual(cho.trangThai, 'cho_xac_nhan');
  const p = chotTheoGioMay(cho, CA_SX.find(c => c.code === 'LONG_DAY')!, 'HC xác nhận 26/12: về sớm thật');
  assert(typeof p !== 'string', String(p));
  if (typeof p === 'string') return;
  assertEqual(p.trangThai, 'da_chot');
  assertEqual(p.ca?.code, 'LONG_DAY');
  assertEqual(p.cong, 1.5);
  assertEqual(p.phutTre, 40);
  assertEqual(p.phutVeSom, 120);
  assertEqual(p.phutLam, 9 * 60 + 20 - 60);
  assertEqual(p.trangThaiCong, 'late_and_early');
  assertEqual(p.phuongAn.length, 0);
  assert(p.canhBao.includes('ve_som') && p.canhBao.includes('vao_tre'), p.canhBao.join(','));
  assert(p.lyDo.startsWith('Ca ngày (Dài) — HC xác nhận 26/12: về sớm thật (tính theo giờ máy). Trễ 40 phút. Về sớm 2 giờ.'), p.lyDo);
  assert(p.lyDo.includes('Máy: vào 06:40, ra 16:00.'), p.lyDo);
});

test('Lịch kíp, quẹt thêm 08:00 rồi không quẹt ra → chờ xác nhận (không tự chốt đủ ca); Về sớm thật lấy 08:00 làm giờ ra', () => {
  const lich = { caDuKien: () => 'SHORT_1' };
  assertEqual(mot(xep(['25 06:00', '25 08:00'], '25 12:00', lich)).trangThai, 'dang_lam', 'chưa hết giờ ca + 90\' vẫn đang làm');
  const p = mot(xep(['25 06:00', '25 08:00'], '25 16:00', lich));
  assertEqual(p.trangThai, 'cho_xac_nhan');
  assertEqual(p.cong, 0);
  assertEqual(p.ra, null);
  assertEqual(p.ngay, '2026-12-25');
  assert(['thieu_luot_ra', 'quet_them', 'theo_lich_kip'].every(c => p.canhBao.includes(c as never)), p.canhBao.join(','));
  assertEqual(p.phuongAn[0].ca[0].code, 'SHORT_1');
  assert(p.lyDo.includes('có thể là giờ về thật') && p.lyDo.includes('08:00'), p.lyDo);
  const v = chotTheoGioMay(p, CA_SX.find(c => c.code === 'SHORT_1')!, 'HC xác nhận 26/12: về sớm thật');
  assert(typeof v !== 'string', String(v));
  if (typeof v === 'string') return;
  assertEqual(gioVN(v.ra!), '08:00');
  assertEqual(v.cong, 1);
  assertEqual(v.phutVeSom, 360);
  assertEqual(v.phutLam, 60);
  assert(v.lyDo.includes('lấy lần quẹt thêm 08:00 làm giờ ra'), v.lyDo);
});

test('Lượt lạc TRƯỚC giờ vào (03:30) không tính là quẹt thêm sau vào → quên ra vẫn tự chốt theo lịch', () => {
  const p = mot(xep(['25 03:30', '25 05:50'], '25 16:00', { caDuKien: () => 'SHORT_1' }));
  assertEqual(gioVN(p.vao!), '05:50');
  assertEqual(p.trangThai, 'da_chot');
  assertEqual(p.ca?.code, 'SHORT_1');
  assert(p.canhBao.includes('thieu_luot_ra') && p.canhBao.includes('quet_them'), p.canhBao.join(','));
});

test('Về sớm thật không áp được: quên quẹt ra hẳn / giờ máy ngoài ca đã chọn → trả lý do', () => {
  const ps = xep(['25 05:50', '26 05:52', '27 05:48'], '28 12:00', { caDuKien: () => 'SHORT_1' });
  const lan3 = ps[2];
  assertEqual(lan3.trangThai, 'cho_xac_nhan');
  const a = chotTheoGioMay(lan3, CA_SX.find(c => c.code === 'SHORT_1')!, 'x');
  assert(typeof a === 'string' && a.includes('Hoàn thành ca'), String(a));
  const [raSang] = xep(['25 05:47', '25 17:52'], '25 20:00', LICH_DEM);
  const b = chotTheoGioMay(raSang, CA_SX.find(c => c.code === 'SHORT_1')!, 'x');
  assert(typeof b === 'string' && b.includes('không nằm trong Ca 1 (Ngắn) ngày 24/12'), String(b));
});

test('Về sớm thật cho phiên thiếu lượt vào → coi như vào đúng giờ bắt đầu ca', () => {
  const [raSang] = xep(['25 05:47', '25 17:52'], '25 20:00', LICH_DEM);
  const p = chotTheoGioMay(raSang, CA_SX.find(c => c.code === 'LONG_NIGHT')!, 'x');
  assert(typeof p !== 'string', String(p));
  if (typeof p === 'string') return;
  assertEqual(p.ngay, '2026-12-24');
  assertEqual(p.vao, null, 'không bịa giờ vào');
  assertEqual(p.cong, 1.5);
  assertEqual(p.phutTre, 0);
  assertEqual(p.phutVeSom, 0, 'ra sớm 13 phút ≤ 15 phút cho phép');
  assertEqual(p.phutLam, 11 * 60 + 47 - 60);
  assert(p.lyDo.includes('coi như vào đúng 18:00'), p.lyDo);
});

test('Lịch kíp Ca ngày, không quẹt ra → giữa ca đang làm; quá giờ thì chốt theo lịch, ghi thiếu lượt ra', () => {
  const lich = { caDuKien: () => 'LONG_DAY' };
  assertEqual(mot(xep(['25 05:50'], '25 15:00', lich)).trangThai, 'dang_lam');
  const p = mot(xep(['25 05:50'], '25 21:00', lich));
  assertEqual(p.trangThai, 'da_chot');
  assertEqual(p.ca?.code, 'LONG_DAY');
  assert(p.canhBao.includes('thieu_luot_ra') && p.canhBao.includes('theo_lich_kip'));
});

test('Lịch kíp ghi Ca 2 nhưng quẹt 05:50 → 18:02 → lệch lịch, chờ xác nhận', () => {
  const p = mot(xep(['25 05:50', '25 18:02'], '26 08:00', { caDuKien: () => 'SHORT_2' }));
  assertEqual(p.trangThai, 'cho_xac_nhan');
  assert(p.canhBao.includes('lech_lich_kip'));
  assertEqual(p.phuongAn[0].ca[0].code, 'LONG_DAY');
  assert(p.lyDo.includes('Ca 2 (Ngắn)'), p.lyDo);
});

// ─── Lịch kíp: lượt RA thiếu lượt vào (Lớp 2) ────────────────────────────────
// Kíp đêm làm đêm 24/12, sáng 25/12 ra ca; máy mới ghi từ 01:20 25/12 nên không có lượt vào 18h hôm trước.
const LICH_DEM = { caDuKien: () => 'LONG_NIGHT' };
const LICH_NGAY = { caDuKien: () => 'LONG_DAY' };

test('Kíp đêm ra ca 05:47, thiếu lượt vào → phiên ngày 24 chờ xác nhận; 17:52 là VÀO ca đêm mới', () => {
  const ps = xep(['25 05:47', '25 17:52'], '25 20:00', LICH_DEM);
  assertEqual(ps.length, 2, 'số phiên');
  const [raSang, dem] = ps;
  assertEqual(raSang.vao, null);
  assertEqual(gioVN(raSang.ra!), '05:47');
  assertEqual(raSang.ngay, '2026-12-24');
  assertEqual(raSang.trangThai, 'cho_xac_nhan');
  assertEqual(raSang.cong, 0, 'thiếu vào không tự cộng công');
  assert(raSang.canhBao.includes('thieu_luot_vao'));
  assertEqual(raSang.phuongAn[0].ca[0].code, 'LONG_NIGHT');
  assert(raSang.lyDo.includes('Ca đêm (Dài) ngày 24/12'), raSang.lyDo);
  assertEqual(gioVN(dem.vao!), '17:52');
  assertEqual(dem.ngay, '2026-12-25');
  assertEqual(dem.trangThai, 'dang_lam');
});

test('Cùng các lượt đó nhưng KHÔNG có lịch kíp → 05:47 vẫn là lượt vào (luật cũ, ghép thành ca ngày)', () => {
  const p = mot(xep(['25 05:47', '25 17:52'], '25 20:00'));
  assertEqual(gioVN(p.vao!), '05:47');
  assertEqual(p.ca?.code, 'LONG_DAY');
});

test('Kíp đêm cả đêm có lịch: 25 17:52 → 26 06:01 → Ca đêm theo lịch, 1,5 công', () => {
  const ps = xep(['25 05:47', '25 17:52', '26 06:01'], '26 08:00', LICH_DEM);
  assertEqual(ps.length, 2, 'số phiên');
  const dem = ps[1];
  assertEqual(dem.trangThai, 'da_chot');
  assertEqual(dem.ca?.code, 'LONG_NIGHT');
  assertEqual(dem.ngay, '2026-12-25');
  assertEqual(dem.cong, 1.5);
  assert(dem.canhBao.includes('theo_lich_kip'));
});

test('Kíp ngày có lịch: vào 05:45 không bị hiểu là lượt ra; ra 18:00 → Ca ngày theo lịch', () => {
  const p = mot(xep(['25 05:45', '25 18:00'], '26 08:00', LICH_NGAY));
  assertEqual(gioVN(p.vao!), '05:45');
  assertEqual(p.trangThai, 'da_chot');
  assertEqual(p.ca?.code, 'LONG_DAY');
});

test('Quên quẹt vào ca ngày: chỉ có 18:01 → thiếu vào (chờ xác nhận); 05:50 hôm sau là lượt VÀO', () => {
  const ps = xep(['25 18:01', '26 05:50'], '26 09:00', LICH_NGAY);
  assertEqual(ps.length, 2, 'số phiên');
  assertEqual(ps[0].vao, null);
  assertEqual(ps[0].ngay, '2026-12-25');
  assertEqual(ps[0].trangThai, 'cho_xac_nhan');
  assertEqual(ps[0].phuongAn[0].ca[0].code, 'LONG_DAY');
  assertEqual(gioVN(ps[1].vao!), '05:50');
  assertEqual(ps[1].ngay, '2026-12-26');
  assertEqual(ps[1].trangThai, 'dang_lam');
});

test('Ngày đổi kíp: lượt khớp cả giờ ra ca đêm hôm trước lẫn giờ vào ca ngày theo lịch → là lượt VÀO', () => {
  const lich = { caDuKien: (n: string) => (n === '2026-12-24' ? 'LONG_NIGHT' : 'LONG_DAY') };
  const p = mot(xep(['25 05:55', '25 18:03'], '26 08:00', lich));
  assertEqual(gioVN(p.vao!), '05:55');
  assertEqual(p.ca?.code, 'LONG_DAY');
  assertEqual(p.trangThai, 'da_chot');
});

// ─── Lịch kíp ngày 2 ca (mã ghép 'SHORT_1+SHORT_3') ─────────────────────────
// Ngày đổi kíp 27/12/2026: kíp làm Ca 1 (06–14) rồi tối quay lại Ca 3 (22–06 sáng 28).
const LICH_2CA = { caDuKien: (n: string) => (n === '2026-12-27' ? 'SHORT_1+SHORT_3' : null) };
const LICH_CHI_CA1 = { caDuKien: (n: string) => (n === '2026-12-27' ? 'SHORT_1' : null) };

test('Lịch 2 ca: 05:45–14:05 và 21:45–06:05 → 2 phiên đã chốt theo lịch, cùng ngày 27, mỗi phiên 1 công', () => {
  const ps = xep(['27 05:45', '27 14:05', '27 21:45', '28 06:05'], '28 07:00', LICH_2CA);
  assertEqual(ps.length, 2, 'số phiên');
  assertEqual(ps.map(p => `${p.ngay}|${p.trangThai}|${p.ca?.code}|${p.cong}`).join(','),
    '2026-12-27|da_chot|SHORT_1|1,2026-12-27|da_chot|SHORT_3|1');
  assert(ps.every(p => p.canhBao.includes('theo_lich_kip')), 'cả hai theo lịch kíp');
  assert(!ps[1].canhBao.includes('doi_kip'), 'theo lịch thì không cần cảnh báo đổi kíp');
});

test('Lịch 2 ca, 23h đang làm Ca 3 → phiên tối đang làm, không lệch lịch', () => {
  const ps = xep(['27 05:45', '27 14:05', '27 21:45'], '27 23:00', LICH_2CA);
  assertEqual(ps.length, 2, 'số phiên');
  assertEqual(ps[1].trangThai, 'dang_lam');
  assert(!ps[1].canhBao.includes('lech_lich_kip'), ps[1].lyDo);
});

test('Lịch chỉ ghi Ca 1 mà tối quay lại 21:45–06:05 → phiên tối lệch lịch kíp, chờ xác nhận (0 công)', () => {
  const ps = xep(['27 05:45', '27 14:05', '27 21:45', '28 06:05'], '28 07:00', LICH_CHI_CA1);
  assertEqual(ps.length, 2, 'số phiên');
  assertEqual(ps[0].ca?.code, 'SHORT_1');
  assertEqual(ps[1].trangThai, 'cho_xac_nhan');
  assertEqual(ps[1].cong, 0);
  assert(ps[1].canhBao.includes('lech_lich_kip'));
});

test('Lịch 2 ca, quên quẹt vào Ca 3: 06:05 sáng 28 là RA thiếu vào của Ca 3 ngày 27 (chờ xác nhận)', () => {
  const ps = xep(['27 05:45', '27 14:05', '28 06:05'], '28 07:00', LICH_2CA);
  assertEqual(ps.length, 2, 'số phiên');
  assertEqual(ps[0].ca?.code, 'SHORT_1');
  assertEqual(ps[1].vao, null);
  assertEqual(ps[1].ngay, '2026-12-27');
  assertEqual(ps[1].trangThai, 'cho_xac_nhan');
  assertEqual(ps[1].phuongAn[0].ca[0].code, 'SHORT_3');
});

test('Lịch 2 ca mà người này chỉ làm Ca 1 → 1 phiên Ca 1, không phát sinh phiên/cảnh báo Ca 3', () => {
  const p = mot(xep(['27 05:45', '27 14:05'], '28 09:00', LICH_2CA));
  assertEqual(p.trangThai, 'da_chot');
  assertEqual(p.ca?.code, 'SHORT_1');
});

// ─── Quên quẹt ra nhiều lần trong tháng (luật 6, owner chốt 27/12/2026) ─────
test('Quên ra lần 1–2 trong tháng → tự chốt theo lịch; lần 3 → chờ xác nhận, phương án = ca theo lịch', () => {
  const ps = xep(['25 05:50', '26 05:52', '27 05:48'], '28 12:00', { caDuKien: () => 'SHORT_1' });
  assertEqual(ps.length, 3, 'số phiên');
  assertEqual(ps.map(p => p.trangThai).join(','), 'da_chot,da_chot,cho_xac_nhan');
  assert(ps[0].canhBao.includes('thieu_luot_ra') && !ps[0].canhBao.includes('quen_ra_nhieu_lan'));
  const p = ps[2];
  assert(p.canhBao.includes('quen_ra_nhieu_lan') && p.canhBao.includes('thieu_luot_ra'));
  assertEqual(p.ca, null);
  assertEqual(p.cong, 0);
  assertEqual(p.phuongAn[0].ca[0].code, 'SHORT_1');
  assertEqual(p.phuongAn[0].ngay, '2026-12-27');
  assert(p.lyDo.includes('lần thứ 3 trong tháng 12/2026'), p.lyDo);
  // Ngưỡng đổi được qua luat: 0 lần → quên ra lần đầu đã chờ xác nhận
  assertEqual(mot(xep(['25 05:50'], '26 12:00', { caDuKien: () => 'SHORT_1', luat: { quenRaToiDaThang: 0 } })).trangThai, 'cho_xac_nhan');
});

test('Quên ra: phiên quẹt thêm mà thiếu ra (đang chờ) cũng là một lần quên ra trong tháng', () => {
  const ps = xep(['25 05:50', '25 07:00', '26 05:50', '27 05:50'], '28 12:00', { caDuKien: () => 'SHORT_1' });
  assertEqual(ps.length, 3, 'số phiên');
  assertEqual(ps.map(p => p.trangThai).join(','), 'cho_xac_nhan,da_chot,cho_xac_nhan');
  assert(!ps[0].canhBao.includes('quen_ra_nhieu_lan'), 'lần 1 chờ vì quẹt thêm');
  assert(ps[2].canhBao.includes('quen_ra_nhieu_lan'), 'lần 3 → quá lần');
});

test('Quên ra: đếm theo tháng của ngày công — sang tháng mới đếm lại', () => {
  const ps = xep(['2026-12-29 05:50', '2026-12-30 05:50', '2026-12-31 05:50', '2027-01-02 05:50'], '2027-01-03 12:00',
    { caDuKien: () => 'SHORT_1' });
  assertEqual(ps.map(p => `${p.ngay}|${p.trangThai}`).join(','),
    '2026-12-29|da_chot,2026-12-30|da_chot,2026-12-31|cho_xac_nhan,2027-01-02|da_chot');
});

test('Quên ra: phiên có lượt ra không bị đếm; phiên quên ra không có lịch (đã chờ sẵn) vẫn được đếm', () => {
  const lich = { caDuKien: (d: string) => (d >= '2026-12-27' ? 'SHORT_1' : null) };
  const ps = xep(['25 05:50', '26 05:50', '26 14:05', '27 05:50', '28 05:50'], '29 12:00', lich);
  assertEqual(ps.map(p => `${p.ngay.slice(8)}|${p.trangThai}`).join(','), '25|cho_xac_nhan,26|da_chot,27|da_chot,28|cho_xac_nhan');
  assert(!ps[0].canhBao.includes('quen_ra_nhieu_lan'), 'lần 1 (không lịch) chờ vì không có lịch, không phải vì quá lần');
  assert(ps[3].canhBao.includes('quen_ra_nhieu_lan'), 'lần 3 → quá lần');
});

test('Quên ra: phiên đang làm (chưa quá giờ hết ca + 90\') không bị đếm', () => {
  const ps = xep(['25 05:50', '26 05:50', '27 05:50'], '27 10:00', { caDuKien: () => 'SHORT_1' });
  assertEqual(ps.map(p => p.trangThai).join(','), 'da_chot,da_chot,dang_lam');
});

// ─── Phiên ca trưởng đã xác nhận ─────────────────────────────────────────────
test('Phiên đã xác nhận là vách ngăn: 18:00 không bị ghép nhầm làm lượt ra', () => {
  const luot = ['25 05:50', '25 07:30', '25 18:00', '26 06:00'];
  // Không có xác nhận: 07:30 bị coi là quẹt thêm, 18:00 thành lượt ra của ca ngày
  const truoc = xep(luot, '26 08:00');
  assertEqual(truoc[0].ca?.code, 'LONG_DAY');
  // Ca trưởng xác nhận 05:50–07:30 là một phiên (về sớm) → 18:00–06:00 là ca đêm
  const sau = xep(luot, '26 08:00', { phienCoDinh: [{ vao: t('25 05:50'), ra: t('25 07:30') }] });
  const p = mot(sau);
  assertEqual(p.ca?.code, 'LONG_NIGHT');
  assertEqual(p.ngay, '2026-12-25');
});

// ─── Hàm phụ / tính tất định ─────────────────────────────────────────────────
test('Giờ VN: tách giờ / ngày đúng lịch Việt Nam', () => {
  assertEqual(gioVN(tuGioMay('2026-12-25 05:39:53')), '05:39');
  assertEqual(ngayVN(tuGioMay('2026-12-26 00:30:00')), '2026-12-26');
  assertEqual(ngayVN(tuGioMay('2026-12-25 23:59:59')), '2026-12-25');
  assertEqual(thoiLuong(130), '2 giờ 10 phút');
  assertEqual(thoiLuong(240), '4 giờ');
  assertEqual(thoiLuong(45), '45 phút');
});

test('Chạy lại cùng dữ liệu → cùng kết quả', () => {
  const luot = ['25 05:55', '25 14:02', '25 21:55', '26 06:01', '26 17:50'];
  const a = JSON.stringify(xep(luot, '26 20:00'));
  const b = JSON.stringify(xep([...luot].reverse(), '26 20:00'));
  assertEqual(a, b);
});

// ─── Runner ──────────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
const failures: { name: string; error: string }[] = [];

for (const c of cases) {
  try {
    c.fn();
    passed++;
    console.log(`  ok  ${c.name}`);
  } catch (e) {
    failed++;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push({ name: c.name, error: msg });
    console.log(`  FAIL ${c.name}\n       ${msg}`);
  }
}

console.log(`\n${passed} passed, ${failed} failed, ${cases.length} total`);
if (failed > 0) {
  console.log('\nFailures:');
  for (const f of failures) console.log(`  - ${f.name}\n      ${f.error}`);
  process.exit(1);
}
