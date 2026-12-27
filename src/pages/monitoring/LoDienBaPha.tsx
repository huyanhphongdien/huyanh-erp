// ============================================================================
// Khối "Điện 3 pha" của màn Giám sát lò — số của đồng hồ điện tủ lò do máy đọc tại nhà máy (apps/lo-monitor) gửi lên.
// Máy đọc đã tính sẵn mọi số, kể cả phần TÍNH BÙ khi hai cặp dây biến dòng pha B/C đấu chéo (cờ dienTinhBu): ERP KHÔNG
// tính lại công suất / cos φ ở đây — chỉ xếp chỗ, tô màu theo ngưỡng và giải thích cho người xem.
// Thông báo "đang tính bù dây chéo" cố ý KHÔNG hiện (chủ nhà máy bảo ẩn 27/12/2026, sẽ nhắc lại khi cần) — cờ vẫn được gửi lên.
// Cố ý KHÔNG in số hiệu thanh ghi, địa chỉ mạng hay đời máy: trang nằm trên Internet.
// File: src/pages/monitoring/LoDienBaPha.tsx
// ============================================================================
import type { ReactNode } from 'react'
import { loiThietBi, type LoLive } from '../../services/loMonitorService'
import { fmtDateTime, fmtNumFixed } from '../../utils/format'

type TT = 'ok' | 'warn' | 'bad'
type Nguong = { ok: readonly [number, number]; warn: readonly [number, number] }
const BAC: Record<TT, number> = { ok: 0, warn: 1, bad: 2 }

/** Ngưỡng tô màu — số tham khảo thông dụng, KHÔNG phải cài đặt bảo vệ của tủ. */
const NGUONG: Record<'apDay' | 'apPha' | 'lechAp' | 'lechDong' | 'hz' | 'thdU' | 'cosPhi', Nguong> = {
  apDay: { ok: [380, 420], warn: [360, 440] }, // lưới hạ áp 400 V ± 5% / ± 10%
  apPha: { ok: [218.5, 241.5], warn: [207, 253] }, // 230 V ± 5% / ± 10%
  lechAp: { ok: [0, 1], warn: [0, 2] }, // %; động cơ nóng thêm ≈ 2 × lệch² % → lệch 2% ≈ nóng thêm 8%
  lechDong: { ok: [0, 10], warn: [0, 20] }, // %
  hz: { ok: [49.8, 50.2], warn: [49.5, 50.5] }, // lưới quốc gia giữ 50 Hz ± 0,2 khi vận hành bình thường
  thdU: { ok: [0, 5], warn: [0, 8] }, // %; IEEE 519: lưới ≤ 1 kV giới hạn méo áp tổng 8%
  cosPhi: { ok: [0.9, 1.001], warn: [0.85, 1.001] }, // EVN tính thêm tiền khi cos φ ở công tơ tổng < 0,9
}

function xep(v: number | null, g: Nguong): TT | null {
  if (v === null) return null
  if (v >= g.ok[0] && v <= g.ok[1]) return 'ok'
  if (v >= g.warn[0] && v <= g.warn[1]) return 'warn'
  return 'bad'
}
function teNhat(...ds: (TT | null)[]): TT | null {
  let r: TT | null = null
  for (const d of ds) if (d !== null && (r === null || BAC[d] > BAC[r])) r = d
  return r
}
const mauSo = (tt: TT | null | undefined) => (tt === 'warn' ? 'lom-c-warn' : tt === 'bad' ? 'lom-c-bad' : undefined)

/** cos φ trễ (tải cảm: P và Q cùng chiều) / sớm (tải dung) — null khi P hoặc Q gần 0 (không đủ để phân biệt). */
function chieu(p: number | null, q: number | null): 'tre' | 'som' | null {
  if (p === null || q === null || Math.abs(p) < 0.5 || Math.abs(q) < 0.5) return null
  return (p >= 0) === (q >= 0) ? 'tre' : 'som'
}

const PHA = ['A', 'B', 'C'] as const

export default function DienBaPha({ live }: { live: LoLive }) {
  const v = live.vals
  const n = (k: string): number | null => {
    const x = v[k]
    return typeof x === 'number' && Number.isFinite(x) ? x : null
  }
  const f = (k: string, d = 1) => fmtNumFixed(n(k), d)
  const dh = live.devices.dien
  const coSo = ['ia', 'van', 'ptot', 'hz'].some((k) => n(k) !== null)

  // số giờ đã trôi qua kể từ 0 giờ (giờ Việt Nam: UTC+7, không đổi giờ) tại lúc đọc
  const moc = new Date(live.read_at ?? live.received_at).getTime()
  const gioTrongNgay = (((moc / 3_600_000 + 7) % 24) + 24) % 24
  const kwh = n('kwhHomNay')
  const gioDem = n('kwhGioHomNay')
  const kwhQua = n('kwhHomQua')
  const gioQua = n('kwhGioHomQua')
  const tbKw = kwh !== null && gioDem !== null && gioDem >= 0.05 ? kwh / gioDem : null

  const ttCos = xep(n('cosphi'), NGUONG.cosPhi)
  const ttHz = xep(n('hz'), NGUONG.hz)
  const chieuTong = chieu(n('ptot'), n('qtot'))
  const ttLechDong = xep(n('iLech'), NGUONG.lechDong)
  const ttApPha = ['van', 'vbn', 'vcn'].map((k) => xep(n(k), NGUONG.apPha))
  const ttApDay = ['vab', 'vbc', 'vca'].map((k) => xep(n(k), NGUONG.apDay))
  const ttLechAp = xep(n('vLech'), NGUONG.lechAp)
  const ttThdU = ['thdVa', 'thdVb', 'thdVc'].map((k) => xep(n(k), NGUONG.thdU))

  // chiều công suất từng pha — sau khi đổi lại dây, đây là chỗ kiểm "3 pha đều dương, đều trễ"
  const pP = ['pa', 'pb', 'pc'].map(n)
  const chieuP = ['qa', 'qb', 'qc'].map((k, i) => chieu(pP[i], n(k)))
  const phaAm = PHA.filter((_, i) => (pP[i] ?? 0) <= -1)
  const phaSom = PHA.filter((_, i) => chieuP[i] === 'som')
  const ghiChuChieu: { tt: TT; text: string } | null = phaAm.length
    ? { tt: 'bad', text: `Pha ${phaAm.join(', ')} có công suất âm — dây biến dòng đấu ngược chiều hoặc đấu chéo.` }
    : chieuP.every((c) => c === 'tre')
      ? { tt: 'ok', text: 'Cả 3 pha là tải cảm (cos φ trễ) — bình thường với xưởng nhiều động cơ.' }
      : phaSom.length === 3
        ? { tt: 'warn', text: 'Cả 3 pha cos φ sớm — đang dư tụ bù.' }
        : phaSom.length
          ? { tt: 'warn', text: `Pha ${phaSom.join(', ')} cos φ sớm, khác các pha còn lại — nếu tủ không có tụ bù riêng pha đó thì kiểm lại dây biến dòng.` }
          : null

  return (
    <section className="lom-panel c12 lom-live" aria-label="Điện 3 pha">
      <h2>
        Điện 3 pha · đồng hồ tủ lò
        {dh?.lastOk && <span className="r">đọc lúc {new Date(dh.lastOk).toLocaleTimeString('vi-VN', { hour12: false })}</span>}
      </h2>

      {dh && !dh.ok && (
        <div className="lom-banner warn" role="alert">
          <b>Không đọc được đồng hồ điện{dh.lastOk ? ` từ ${fmtDateTime(dh.lastOk)}` : ''}</b> — {loiThietBi(dh.error)}. Số bên dưới là số cũ.
        </div>
      )}

      {!coSo ? (
        <div className="lom-note">Chưa có số từ đồng hồ điện.</div>
      ) : (
        <>
          <div className="lom-dk">
            <OSo nhan="Công suất đang dùng" so={f('ptot')} dv="kW"
              phu={<>Biểu kiến <b>{f('stot')}</b> kVA · phản kháng <b>{f('qtot')}</b> kVAR</>}
              giai="Tổng 3 pha — phần điện sinh công thật (quay máy, sinh nhiệt), cũng là phần tính tiền điện." />
            <OSo nhan="cos φ tổng" chip={<Chip tt={ttCos} nhan={{ ok: 'Đạt', warn: 'Hơi thấp', bad: 'Thấp' }} />} so={f('cosphi', 2)}
              phu={chieuTong === 'tre' ? 'Tải cảm (trễ) — do động cơ' : chieuTong === 'som' ? 'Tải dung (sớm) — dư tụ bù' : undefined}
              giai="cos φ = kW ÷ kVA; càng gần 1 càng ít điện vô ích chạy trên dây. EVN tính thêm tiền khi cos φ ở công tơ tổng dưới 0,9 — số ở đây là của riêng tủ này." />
            <OSo nhan="Điện năng hôm nay" so={fmtNumFixed(kwh, kwh !== null && kwh >= 1000 ? 0 : 1)} dv="kWh"
              phu={<>
                {tbKw !== null && <>Trung bình <b>{fmtNumFixed(tbKw, 1)}</b> kW · </>}
                đếm được <b>{fmtNumFixed(gioDem, 1)}</b> / {fmtNumFixed(gioTrongNgay, 1)} giờ
                <br />
                Hôm qua{' '}
                {kwhQua === null ? 'chưa đếm' : <>
                  <b>{fmtNumFixed(kwhQua, 0)}</b> kWh{gioQua !== null && gioQua < 23.5 ? ` (đếm được ${fmtNumFixed(gioQua, 1)} / 24 giờ)` : ''}
                </>}
              </>}
              giai="Máy đọc tự cộng công suất theo thời gian, tính từ 0 giờ. Lúc mất tín hiệu không cộng được, nên đếm thiếu giờ thì số thấp hơn thực." />
            <OSo nhan="Tần số" chip={<Chip tt={ttHz} nhan={{ ok: 'Bình thường', warn: 'Lệch', bad: 'Bất thường' }} />} so={f('hz', 2)} dv="Hz"
              giai="Lưới điện quốc gia giữ 50 Hz ± 0,2. Lệch xa hơn thường là đang chạy máy phát hoặc lưới có sự cố." />
          </div>

          <div className="lom-dsec">
            <Muc ten="Dòng điện" chip={<Chip tt={ttLechDong} nhan={{ ok: 'Cân pha', warn: 'Hơi lệch', bad: 'Lệch nhiều' }} />}
              giai="Ba pha nên gánh tải gần bằng nhau; lệch trên 10% là tải chia không đều giữa các pha. Dây trung tính bình thường chỉ có dòng nhỏ.">
              <Bang cot={['Pha A', 'Pha B', 'Pha C']}>
                <Hang nhan="Dòng" dv="(ampe)" o={[{ so: f('ia') }, { so: f('ib') }, { so: f('ic') }]} />
              </Bang>
              <div className="lom-them">
                <span>Trung tính <b>{f('iN')} A</b></span>
                <span>Lệch giữa các pha <b className={mauSo(ttLechDong)}>{f('iLech')} %</b></span>
              </div>
            </Muc>

            <Muc ten="Điện áp" chip={<Chip tt={teNhat(...ttApPha, ...ttApDay, ttLechAp)} nhan={{ ok: 'Đạt', warn: 'Chú ý', bad: 'Bất thường' }} />}
              giai="Lưới hạ áp 3 pha: áp dây nên trong 380–420 V, áp pha 220–240 V. Lệch áp giữa các pha nên dưới 1% — lệch 2% đã làm động cơ nóng thêm khoảng 8%.">
              <Bang cot={['Pha A', 'Pha B', 'Pha C']}>
                <Hang nhan="Áp pha" dv="(V)" o={[
                  { so: f('van'), tt: ttApPha[0] }, { so: f('vbn'), tt: ttApPha[1] }, { so: f('vcn'), tt: ttApPha[2] },
                ]} />
                <Hang nhan="Áp dây" dv="(V)" o={[
                  { so: f('vab'), tt: ttApDay[0], nho: 'AB' }, { so: f('vbc'), tt: ttApDay[1], nho: 'BC' }, { so: f('vca'), tt: ttApDay[2], nho: 'CA' },
                ]} />
              </Bang>
              <div className="lom-them">
                <span>Lệch áp giữa các pha <b className={mauSo(ttLechAp)}>{f('vLech', 2)} %</b></span>
              </div>
            </Muc>

            <Muc ten="Công suất từng pha"
              chip={ghiChuChieu && ghiChuChieu.tt !== 'ok' ? <Chip tt={ghiChuChieu.tt} nhan={{ ok: '', warn: 'Kiểm dây', bad: 'Sai chiều' }} /> : undefined}
              giai="P (kW) là phần sinh công và tính tiền. Q (kVAR) là phần điện chạy qua lại để từ hoá động cơ — không sinh công nhưng làm dây và máy biến áp nóng thêm. cos φ thấp thường do động cơ chạy non tải hoặc thiếu tụ bù.">
              <Bang cot={['Pha A', 'Pha B', 'Pha C', 'Tổng']} tong>
                <Hang nhan="P" dv="(kW)" o={[{ so: f('pa') }, { so: f('pb') }, { so: f('pc') }]} tong={{ so: f('ptot') }} />
                <Hang nhan="Q" dv="(kVAR)" o={[{ so: f('qa') }, { so: f('qb') }, { so: f('qc') }]} tong={{ so: f('qtot') }} />
                <Hang nhan="cos φ" o={[{ so: f('pfa', 2) }, { so: f('pfb', 2) }, { so: f('pfc', 2) }]} tong={{ so: f('cosphi', 2), tt: ttCos }} />
              </Bang>
              {ghiChuChieu && (
                <div className="lom-them"><span className={mauSo(ghiChuChieu.tt)}>{ghiChuChieu.text}</span></div>
              )}
            </Muc>

            <Muc ten="Sóng hài (độ méo THD)" chip={<Chip tt={teNhat(...ttThdU)} nhan={{ ok: 'Tốt', warn: 'Chú ý', bad: 'Vượt chuẩn' }} />}
              giai="Biến tần làm sóng điện méo khỏi hình sin. Méo áp dưới 5% là tốt, 5–8% cần để ý, trên 8% là vượt giới hạn khuyến nghị (IEEE 519): thiết bị điện tử dễ lỗi, tụ bù dễ hỏng. Méo dòng tính theo % của dòng đang chạy nên lúc tải nhẹ trông cao — xem kèm số ampe.">
              <Bang cot={['Pha A', 'Pha B', 'Pha C']}>
                <Hang nhan="Méo áp" dv="(%)" o={[
                  { so: f('thdVa'), tt: ttThdU[0] }, { so: f('thdVb'), tt: ttThdU[1] }, { so: f('thdVc'), tt: ttThdU[2] },
                ]} />
                <Hang nhan="Méo dòng" dv="(%)" o={[{ so: f('thdIa') }, { so: f('thdIb') }, { so: f('thdIc') }]} />
              </Bang>
            </Muc>
          </div>
        </>
      )}
    </section>
  )
}

function Chip({ tt, nhan }: { tt: TT | null; nhan: Record<TT, string> }) {
  if (tt === null) return null
  return <span className={`lom-tt ${tt}`}>{nhan[tt]}</span>
}

/** Ô số chính ở hàng trên: nhãn (+ đèn trạng thái) · số to · dòng phụ · một câu giải thích. */
function OSo({ nhan, chip, so, dv, phu, giai }: { nhan: string; chip?: ReactNode; so: string; dv?: string; phu?: ReactNode; giai: string }) {
  return (
    <div className="lom-dk-o">
      <div className="nh"><span>{nhan}</span>{chip}</div>
      <div className="v">{so}{dv && <small>{dv}</small>}</div>
      {phu && <div className="phu">{phu}</div>}
      <p className="lom-giai">{giai}</p>
    </div>
  )
}

/** Một nhóm số: tiêu đề (+ đèn) · bảng · giải thích. */
function Muc({ ten, chip, giai, children }: { ten: string; chip?: ReactNode; giai: string; children: ReactNode }) {
  return (
    <div className="lom-muc">
      <h3>{ten}{chip}</h3>
      {children}
      <p className="lom-giai">{giai}</p>
    </div>
  )
}

function Bang({ cot, tong = false, children }: { cot: string[]; tong?: boolean; children: ReactNode }) {
  return (
    <div className="lom-bang-wrap">
      <table className="lom-bang">
        <thead>
          <tr>
            <td />
            {cot.map((c, i) => <th key={c} scope="col" className={tong && i === cot.length - 1 ? 'tong' : undefined}>{c}</th>)}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

type OBang = { so: string; tt?: TT | null; nho?: string }
function Hang({ nhan, dv, o, tong }: { nhan: string; dv?: string; o: OBang[]; tong?: OBang }) {
  return (
    <tr>
      <th scope="row">{nhan}{dv && <small> {dv}</small>}</th>
      {o.map((x, i) => <td key={i} className={mauSo(x.tt)}>{x.nho && <small>{x.nho} </small>}{x.so}</td>)}
      {tong && <td className={['tong', mauSo(tong.tt)].filter(Boolean).join(' ')}>{tong.so}</td>}
    </tr>
  )
}
