/**
 * Self-running verification cho src/lib/suyCaKip.ts (suy ca của kíp theo ngày từ lượt quẹt).
 *
 * Chạy:
 *   node --experimental-strip-types src/lib/__tests__/suyCaKip.test.ts
 *
 * Ca mẫu = 6 ca của Bộ phận Sản xuất (5 ca sản xuất + HC Sản xuất) — bộ phận KHÔNG có ca HC Văn phòng.
 */

import { KIP_NGHI, capHaiCa, chuanHoaCaKip, suyCaKip, tenCaKip } from '../suyCaKip.ts';
import type { CaKipDaBiet, KetQuaSuyKip, ThanhVienKip } from '../suyCaKip.ts';
import { tuGioMay, xepCaMotNguoi } from '../xepCaMayChamCong.ts';
import type { CaMau } from '../xepCaMayChamCong.ts';

type Case = { name: string; fn: () => void };
const cases: Case[] = [];
function test(name: string, fn: () => void) {
  cases.push({ name, fn });
}
function assertEqual<T>(actual: T, expected: T, label = '') {
  if (actual !== expected) {
    throw new Error(`${label ? label + ': ' : ''}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function assert(cond: unknown, msg = 'assertion failed') {
  if (!cond) throw new Error(msg);
}

function ca(code: string, ten: string, batDau: string, ketThuc: string, quaDem: boolean, cong: number, gioChuan: number): CaMau {
  return { code, ten, batDau, ketThuc, quaDem, cong, nghiPhut: 60, gioChuan, treChoPhepPhut: 15, veSomChoPhepPhut: 15 };
}
const CA_6: CaMau[] = [
  ca('LONG_DAY', 'Ca ngày (Dài)', '06:00:00', '18:00:00', false, 1.5, 11),
  ca('SHORT_1', 'Ca 1 (Ngắn)', '06:00:00', '14:00:00', false, 1, 7),
  ca('ADMIN_PROD', 'HC Sản xuất', '07:00:00', '17:00:00', false, 1, 9),
  ca('SHORT_2', 'Ca 2 (Ngắn)', '14:00:00', '22:00:00', false, 1, 7),
  ca('LONG_NIGHT', 'Ca đêm (Dài)', '18:00:00', '06:00:00', true, 1.5, 11),
  ca('SHORT_3', 'Ca 3 (Ngắn)', '22:00:00', '06:00:00', true, 1, 7),
];

/** '25 05:50' → 2026-12-25 05:50 giờ VN. */
function t(s: string): number {
  return tuGioMay(`2026-12-${s}:00`);
}
/** n người cùng nhịp quẹt, lệch nhau vài phút (−3…+3'). */
function nhom(n: number, mau: string[], tienTo = 'nv'): ThanhVienKip[] {
  return Array.from({ length: n }, (_, i) => ({ id: `${tienTo}${i + 1}`, luot: mau.map(s => t(s) + ((i % 7) - 3) * 60_000) }));
}
const moc = (ngay: string, ma: string, daXacNhan = true): CaKipDaBiet => ({ ngay: `2026-12-${ngay}`, ca: ma, daXacNhan });
function suy(tv: ThanhVienKip[], daBiet: CaKipDaBiet[], tu: string, den: string, bayGio: string): KetQuaSuyKip[] {
  return suyCaKip(tv, CA_6, daBiet, `2026-12-${tu}`, `2026-12-${den}`, { bayGio: t(bayGio) });
}
const dsCa = (kq: KetQuaSuyKip[]) => kq.map(k => k.ca ?? 'null').join(',');

// ─── Ngày đầu & nhịp thường ──────────────────────────────────────────────────
test('Ngày đầu, mốc 24 = Ca đêm: 06:00 là ra thiếu vào, 18:00 là vào → 25 = Ca đêm, chắc', () => {
  const kq = suy(nhom(8, ['25 05:50', '25 17:52', '26 05:55']), [moc('24', 'LONG_NIGHT')], '25', '25', '26 07:00');
  assertEqual(kq[0].ca, 'LONG_NIGHT');
  assertEqual(kq[0].nguon, 'suy');
  assert(kq[0].chacChan, 'phải chắc');
  assertEqual(kq[0].soKhop, 8);
});

test('Ngày đầu, mốc 24 = Ca ngày: cùng giờ quẹt 06:00/18:00 → 25 = Ca ngày (mốc quyết định)', () => {
  const kq = suy(nhom(8, ['25 05:50', '25 18:02', '26 05:52']), [moc('24', 'LONG_DAY')], '25', '25', '26 07:00');
  assertEqual(kq[0].ca, 'LONG_DAY');
  assert(kq[0].chacChan, 'phải chắc');
});

test('Kíp ngày 2 ngày liền → Ca ngày, chắc — không nhầm HC Sản xuất dù vào sớm 70 phút', () => {
  const kq = suy(nhom(8, ['25 05:50', '25 18:02', '26 05:52', '26 18:03']), [moc('24', 'LONG_DAY')], '25', '26', '27 07:00');
  assertEqual(dsCa(kq), 'LONG_DAY,LONG_DAY');
  assert(kq.every(k => k.chacChan), 'cả 2 ngày phải chắc');
});

test('Kíp đêm 2 đêm liền → Ca đêm, chắc', () => {
  const kq = suy(nhom(8, ['24 17:55', '25 05:55', '25 17:55', '26 05:56', '26 17:54', '27 05:57']),
    [moc('24', 'LONG_NIGHT')], '25', '26', '27 07:00');
  assertEqual(dsCa(kq), 'LONG_NIGHT,LONG_NIGHT');
  assert(kq.every(k => k.chacChan));
});

// ─── Chưa có lượt ra ─────────────────────────────────────────────────────────
test('Mới có lượt vào 6h (8h sáng) → theo ca hôm trước nhưng CHƯA chắc (Ca 1 hay Ca ngày tuỳ giờ ra)', () => {
  const kq = suy(nhom(8, ['25 05:50']), [moc('24', 'LONG_DAY')], '25', '25', '25 08:00');
  assertEqual(kq[0].ca, 'LONG_DAY');
  assert(!kq[0].chacChan, 'chưa được chắc');
});

test('Vào 6h, 16h chưa ai ra → Ca ngày, chắc (nếu là Ca 1 thì đã ra lúc 14h)', () => {
  const kq = suy(nhom(8, ['25 05:50']), [moc('24', 'LONG_DAY')], '25', '25', '25 16:00');
  assertEqual(kq[0].ca, 'LONG_DAY');
  assert(kq[0].chacChan, 'phải chắc');
});

test('Vào sát 6h (6:00–6:06), 16h45 chưa ai ra → Ca ngày, chắc — HC Sản xuất bằng điểm nhưng lệch giờ vào cả tiếng', () => {
  const kq = suy(nhom(8, ['25 06:03']), [moc('24', 'LONG_DAY')], '25', '25', '25 16:45');
  assertEqual(kq[0].ca, 'LONG_DAY');
  assert(kq[0].chacChan, 'phải chắc');
});

test('Vào 6h ra 18h (kíp chưa có mốc hôm trước) → Ca ngày, chắc — HC Sản xuất ở lại 1h cũng "khớp" nhưng xa giờ hơn', () => {
  const kq = suy(nhom(8, ['25 06:02', '25 18:01']), [], '25', '25', '25 18:47');
  assertEqual(kq[0].ca, 'LONG_DAY');
  assert(kq[0].chacChan, 'phải chắc');
});

test('Vào sát 6h, 8h sáng → vẫn CHƯA chắc vì Ca 1 cùng giờ vào', () => {
  const kq = suy(nhom(8, ['25 06:03']), [moc('24', 'LONG_DAY')], '25', '25', '25 08:00');
  assertEqual(kq[0].ca, 'LONG_DAY');
  assert(!kq[0].chacChan, 'chưa được chắc');
});

test('Kíp đêm 18:30 mới có lượt vào → Ca đêm, chắc (không ca nào khác bắt đầu quanh 18h)', () => {
  const kq = suy(nhom(8, ['24 17:55', '25 05:55', '25 17:52']), [moc('24', 'LONG_NIGHT')], '25', '25', '25 18:30');
  assertEqual(kq[0].ca, 'LONG_NIGHT');
  assert(kq[0].chacChan);
});

// ─── Giờ nghỉ giữa hai ca ────────────────────────────────────────────────────
test('Máy nạp giữa Ca đêm (chỉ có lượt 6h sáng, thiếu lượt vào) → lượt 6h là RA ca đêm, KHÔNG phải vào Ca ngày', () => {
  const tv = nhom(12, ['25 05:50']);
  const chieu = suy(tv, [moc('24', 'LONG_NIGHT')], '25', '25', '25 16:23');
  assertEqual(chieu[0].ca, null, 'chiều 25: chưa có phiên nào thuộc ngày 25');
  assertEqual(chieu[0].nguon, 'chua_ro');
  const toi = suy(nhom(12, ['25 05:50', '25 17:52']), [moc('24', 'LONG_NIGHT')], '25', '25', '25 18:47');
  assertEqual(toi[0].ca, 'LONG_NIGHT', 'tối 25 vào 18h → Ca đêm');
  assert(toi[0].chacChan);
});

test('Ngày sau đã xác nhận Ca ngày → ngày trước không được suy là Ca đêm (hết 6h sáng đúng giờ vào ca ngày)', () => {
  const kq = suy(nhom(8, ['25 18:01']), [moc('24', 'LONG_DAY'), moc('26', 'LONG_DAY')], '25', '25', '26 13:00');
  assert(kq[0].ca !== 'LONG_NIGHT', `không được là Ca đêm, được ${kq[0].ca}`);
  assert(!kq[0].chacChan, 'phải chờ xác nhận');
});

// ─── Loại ca khác ────────────────────────────────────────────────────────────
test('Cả kíp ra 14h → Ca 1, chắc', () => {
  const kq = suy(nhom(8, ['25 05:50', '25 14:03']), [moc('24', 'LONG_DAY')], '25', '25', '25 15:00');
  assertEqual(kq[0].ca, 'SHORT_1');
  assert(kq[0].chacChan);
});

test('Cả kíp vào 7h ra 17h → HC Sản xuất, chắc (không xếp Ca ngày trễ + về sớm)', () => {
  const kq = suy(nhom(8, ['25 06:55', '25 17:04']), [moc('24', 'LONG_DAY')], '25', '25', '25 18:30');
  assertEqual(kq[0].ca, 'ADMIN_PROD');
  assert(kq[0].chacChan);
});

test('Cả kíp vào 14h ra 22h → Ca 2, chắc', () => {
  const kq = suy(nhom(8, ['25 13:50', '25 22:02']), [moc('24', 'SHORT_2')], '25', '25', '25 23:00');
  assertEqual(kq[0].ca, 'SHORT_2');
  assert(kq[0].chacChan);
});

// ─── Đổi ca ──────────────────────────────────────────────────────────────────
test('Đổi ca có ngày nghỉ: đêm 24–26, nghỉ 27, ngày 28 → Đêm, Đêm, Nghỉ, Ngày', () => {
  const kq = suy(nhom(8, ['24 17:55', '25 05:55', '25 17:55', '26 05:55', '26 17:55', '27 05:55', '28 05:55', '28 18:02']),
    [moc('24', 'LONG_NIGHT')], '25', '28', '29 07:00');
  assertEqual(dsCa(kq), `LONG_NIGHT,LONG_NIGHT,${KIP_NGHI},LONG_DAY`);
  assert(kq[3].chacChan, 'ngày đổi sang Ca ngày phải chắc');
});

test('Đổi ca không nghỉ trọn ngày: ngày 25–26, vào đêm 27 lúc 18h → Ngày, Ngày, Đêm', () => {
  const kq = suy(nhom(8, ['25 05:55', '25 18:01', '26 05:55', '26 18:01', '27 17:55', '28 05:58']),
    [moc('24', 'LONG_DAY')], '25', '27', '28 07:00');
  assertEqual(dsCa(kq), 'LONG_DAY,LONG_DAY,LONG_NIGHT');
  assert(kq[2].chacChan);
});

// ─── Cá nhân lệch kíp ────────────────────────────────────────────────────────
test('Một người quên quẹt vào ca đêm không kéo cả kíp — kíp vẫn Ca đêm, chắc', () => {
  const du = nhom(6, ['24 17:55', '25 05:55', '25 17:55', '26 05:55']);
  const quen = nhom(1, ['24 17:55', '25 05:55', '26 05:57'], 'quen');
  const kq = suy([...du, ...quen], [moc('24', 'LONG_NIGHT')], '25', '25', '26 07:00');
  assertEqual(kq[0].ca, 'LONG_NIGHT');
  assert(kq[0].chacChan);
});

test('Một người đi thay ca kíp kia → kíp vẫn theo đa số; người đó không tính là khớp và phải chờ xác nhận', () => {
  const ngay = nhom(6, ['25 05:50', '25 18:00']);
  const thay = nhom(1, ['25 17:55', '26 05:58'], 'thay');
  const kq = suy([...ngay, ...thay], [moc('24', 'LONG_DAY')], '25', '25', '26 07:00');
  assertEqual(kq[0].ca, 'LONG_DAY');
  assertEqual(kq[0].soKhop, 6);
  assert(kq[0].chacChan);
  // Xếp riêng người thay ca theo lịch kíp: 17:55 bị hiểu là lượt ra thiếu vào → CHỜ XÁC NHẬN, không tự cộng công
  const ps = xepCaMotNguoi(thay[0].luot, CA_6, { bayGio: t('26 07:00'), caDuKien: n => (n === '2026-12-25' ? 'LONG_DAY' : null) });
  assert(ps.some(p => p.trangThai === 'cho_xac_nhan' && p.cong === 0), 'người thay ca phải chờ xác nhận');
});

test('Kíp nghỉ mà một người lẻ đi làm → kíp NGHỈ (chưa chắc), không đổi ca cả kíp', () => {
  const nghi = nhom(7, []);
  const le = nhom(1, ['27 05:55', '27 18:00'], 'le');
  const kq = suy([...nghi, ...le], [moc('26', 'LONG_DAY')], '27', '27', '28 13:00');
  assertEqual(kq[0].ca, KIP_NGHI);
  assert(!kq[0].chacChan, 'có người lẻ → chưa chắc');
});

// ─── Chưa rõ / nghỉ / đã xác nhận ───────────────────────────────────────────
test('Kíp đêm, 10h sáng chưa có phiên của ngày → chưa rõ; qua trưa hôm sau vẫn không → Nghỉ', () => {
  const tv = nhom(6, ['24 17:55', '25 05:55']);
  const som = suy(tv, [moc('24', 'LONG_NIGHT')], '25', '25', '25 10:00');
  assertEqual(som[0].ca, null);
  assertEqual(som[0].nguon, 'chua_ro');
  const muon = suy(tv, [moc('24', 'LONG_NIGHT')], '25', '25', '26 13:00');
  assertEqual(muon[0].ca, KIP_NGHI);
  assert(muon[0].chacChan);
});

test('Ngày đã xác nhận giữ nguyên dù lượt quẹt gợi ý khác, và làm mốc cho ngày sau', () => {
  // Lượt quẹt giống kíp ngày, nhưng người có quyền xác nhận 25 = Ca 1 (vd làm Ca 1 rồi ở lại)
  const tv = nhom(8, ['25 05:50', '25 18:02', '26 05:52', '26 14:01']);
  const kq = suy(tv, [moc('24', 'LONG_DAY'), moc('25', 'SHORT_1')], '25', '26', '26 15:00');
  assertEqual(kq[0].ca, 'SHORT_1');
  assertEqual(kq[0].nguon, 'xac_nhan');
  assertEqual(kq[1].ca, 'SHORT_1');
  assertEqual(kq[1].nguon, 'suy');
});

test('Lần suy cũ trong khoảng đang suy không được giữ — luôn suy lại theo lượt mới', () => {
  const tv = nhom(8, ['25 05:50', '25 14:03']);
  const kq = suy(tv, [moc('24', 'LONG_DAY'), moc('25', 'LONG_DAY', false)], '25', '25', '25 15:00');
  assertEqual(kq[0].ca, 'SHORT_1');
});

// ─── Ngày làm 2 ca (ngày đổi kíp: Ca 1 sáng, tối quay lại Ca 3) ─────────────
// Kịch bản thật 27/12/2026: kíp đã Ca ngày 25–26, hôm 27 làm Ca 1 (06–14) rồi 22h vào Ca 3 (ra 6h sáng 28).
const NGAY_26 = ['26 05:50', '26 18:02'];
const CA1_27 = ['27 05:45', '27 14:05'];

test('Mã ghép: 4 cặp 2 ca hợp lệ (cách ≥ 4 giờ), chuẩn hoá thứ tự, tên ghép', () => {
  assertEqual(capHaiCa(CA_6).join(','), 'LONG_DAY+SHORT_3,SHORT_1+LONG_NIGHT,SHORT_1+SHORT_3,ADMIN_PROD+SHORT_3');
  assertEqual(chuanHoaCaKip('SHORT_3+SHORT_1', CA_6), 'SHORT_1+SHORT_3', 'xếp ca sớm trước');
  assertEqual(chuanHoaCaKip('SHORT_1', CA_6), 'SHORT_1');
  assertEqual(chuanHoaCaKip(KIP_NGHI, CA_6), KIP_NGHI);
  assertEqual(chuanHoaCaKip('SHORT_1+SHORT_2', CA_6), null, 'Ca 1 + Ca 2 liền nhau — không phải cặp');
  assertEqual(chuanHoaCaKip('SHORT_1+SHORT_1', CA_6), null);
  assertEqual(chuanHoaCaKip('SHORT_1+HC_VP', CA_6), null, 'mã lạ');
  assertEqual(tenCaKip('SHORT_1+SHORT_3', CA_6), 'Ca 1 (Ngắn) + Ca 3 (Ngắn)');
});

test('Ngày đổi kíp, 20h (xong Ca 1, chưa ai vào Ca 3) → vẫn Ca 1, chắc', () => {
  const kq = suy(nhom(16, [...NGAY_26, ...CA1_27]), [moc('26', 'LONG_DAY')], '27', '27', '27 20:00');
  assertEqual(kq[0].ca, 'SHORT_1');
  assert(kq[0].chacChan, 'phải chắc');
});

test('Ngày đổi kíp, 23h (cả kíp đã vào Ca 3 lúc 21:45) → Ca 1 + Ca 3, chắc', () => {
  const kq = suy(nhom(16, [...NGAY_26, ...CA1_27, '27 21:45']), [moc('26', 'LONG_DAY')], '27', '27', '27 23:00');
  assertEqual(kq[0].ca, 'SHORT_1+SHORT_3');
  assert(kq[0].chacChan, 'phải chắc');
  assert(kq[0].lyDo.startsWith('Ngày làm 2 ca'), kq[0].lyDo);
  assertEqual(kq[0].soLech, 0);
});

test('Ngày đổi kíp, 7h sáng 28 (đã ra Ca 3) → 27 = Ca 1 + Ca 3; 28 chưa rõ — lượt 6h không phải vào Ca 1 / Ca ngày', () => {
  const kq = suy(nhom(16, [...NGAY_26, ...CA1_27, '27 21:45', '28 06:05']), [moc('26', 'LONG_DAY')], '27', '28', '28 07:00');
  assertEqual(dsCa(kq), 'SHORT_1+SHORT_3,null');
  assert(kq[0].chacChan);
  assertEqual(kq[1].nguon, 'chua_ro');
});

test('Sau ngày 2 ca, tối 28 vào 18h → 28 = Ca đêm (Dài), chắc', () => {
  const tv = nhom(16, [...NGAY_26, ...CA1_27, '27 21:45', '28 06:05', '28 17:55', '29 06:00']);
  const kq = suy(tv, [moc('26', 'LONG_DAY')], '27', '28', '29 07:00');
  assertEqual(dsCa(kq), 'SHORT_1+SHORT_3,LONG_NIGHT');
  assert(kq.every(k => k.chacChan), 'cả 2 ngày phải chắc');
});

test('27 đã xác nhận Ca 1 + Ca 3 → làm mốc cho 28 (Ca 3 hết 6h nên 28 không thể vào ca 6h)', () => {
  const tv = nhom(16, [...CA1_27, '27 21:45', '28 06:05', '28 17:55', '29 06:00']);
  const kq = suy(tv, [moc('26', 'LONG_DAY'), moc('27', 'SHORT_1+SHORT_3')], '27', '28', '29 07:00');
  assertEqual(kq[0].nguon, 'xac_nhan');
  assertEqual(kq[1].ca, 'LONG_NIGHT');
  assert(kq[1].chacChan);
});

test('Chỉ 6/16 người quay lại làm Ca 3 → kíp vẫn Ca 1 (chưa quá nửa); 6 người đó lệch, xem từng người', () => {
  const chinh = nhom(10, [...NGAY_26, ...CA1_27]);
  const them = nhom(6, [...NGAY_26, ...CA1_27, '27 21:45', '28 06:05'], 'them');
  const kq = suy([...chinh, ...them], [moc('26', 'LONG_DAY')], '27', '27', '28 07:00');
  assertEqual(kq[0].ca, 'SHORT_1');
  assertEqual(kq[0].soLech, 6);
});

test('10/16 người làm đủ 2 ca (6 người chỉ Ca 1) → kíp Ca 1 + Ca 3', () => {
  const du = nhom(10, [...NGAY_26, ...CA1_27, '27 21:45', '28 06:05']);
  const mot = nhom(6, [...NGAY_26, ...CA1_27], 'mot');
  const kq = suy([...du, ...mot], [moc('26', 'LONG_DAY')], '27', '27', '28 07:00');
  assertEqual(kq[0].ca, 'SHORT_1+SHORT_3');
});

test('Ngày Ca 1 bình thường, qua trưa hôm sau → vẫn Ca 1 (không tự thành 2 ca)', () => {
  const kq = suy(nhom(8, [...NGAY_26, ...CA1_27]), [moc('26', 'LONG_DAY')], '27', '27', '28 13:00');
  assertEqual(kq[0].ca, 'SHORT_1');
  assert(kq[0].chacChan);
});

test('Kíp kia cùng ngày: 3 đêm Ca đêm rồi 27 làm Ca 2 → Ca 2, chắc (không có cặp 2 ca nào sau Ca đêm)', () => {
  const kq = suy(nhom(17, ['26 17:55', '27 05:55', '27 13:50', '27 22:05']), [moc('26', 'LONG_NIGHT')], '27', '27', '28 07:00');
  assertEqual(kq[0].ca, 'SHORT_2');
  assert(kq[0].chacChan);
});

test('Ngày 2 ca → xếp từng người theo lịch: 2 phiên đã chốt cùng ngày 27 (Ca 1 + Ca 3 = 2 công)', () => {
  const [nv] = nhom(1, [...CA1_27, '27 21:45', '28 06:05']);
  const ps = xepCaMotNguoi(nv.luot, CA_6, { bayGio: t('28 07:00'), caDuKien: n => (n === '2026-12-27' ? 'SHORT_1+SHORT_3' : null) });
  assertEqual(ps.length, 2, 'số phiên');
  assertEqual(ps.map(p => `${p.ngay}|${p.trangThai}|${p.ca?.code}`).join(','),
    '2026-12-27|da_chot|SHORT_1,2026-12-27|da_chot|SHORT_3');
  assertEqual(ps[0].cong + ps[1].cong, 2);
});

// ─── Chạy ────────────────────────────────────────────────────────────────────
let pass = 0;
let fail = 0;
for (const c of cases) {
  try {
    c.fn();
    pass++;
    console.log(`  ✓ ${c.name}`);
  } catch (e) {
    fail++;
    console.log(`  ✗ ${c.name}\n      ${(e as Error).message}`);
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
