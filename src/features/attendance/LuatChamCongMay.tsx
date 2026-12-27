// ============================================================================
// LUẬT CHẤM CÔNG MÁY KHUÔN MẶT — khung luật trên màn Xác nhận ca kíp, cho người xác nhận (Hành chính)
// File: src/features/attendance/LuatChamCongMay.tsx · dùng ở CrewShiftConfirmPage
// ============================================================================
// Luật chốt 27/12/2026, ban hành 01/2027 (CLAUDE.md › "Luật công máy ban hành 01/2027"). Dòng IN ĐẬM = trường hợp Hành
// chính phải xác nhận (yêu cầu "tô đen những dòng cần xác nhận"); bảng thành viên của màn dùng cùng quy ước, thêm màu
// (yêu cầu 27/12 "những người cần chú ý thì cho màu vào"): đỏ = phải xác nhận, vàng = cần soát lại.
// Mọi ngưỡng đọc từ LUAT_XEP_CA, cặp hai ca đọc từ capHaiCa (qua cacCapHaiCa) — đổi luật ở lib thì chữ ở đây đổi theo.
// Viết theo ĐÚNG bộ xếp ca đang chạy: kíp đã có ca ngày đó → ra muộn tới 4 giờ, ra sớm không quá 1 giờ vẫn chốt theo ca kíp
// (ghi giờ ở lại / phút về sớm); ra sớm hơn 1 giờ, hoặc quẹt thêm mà thiếu lượt ra → chờ xác nhận kể cả khi kíp đã có ca
// (owner chốt 27/12/2026; xác nhận "Về sớm thật" giữ phút về sớm, "Hoàn thành ca" cho đủ công).
// Mục 1 = luật 7 THIẾU LƯỢT QUẸT (owner chốt 27/12/2026, ngày công từ L.thieuLuotTuNgay): quên vào · quên ra · không quẹt lượt
// nào, đếm chung theo tháng; 0 công tới khi Hành chính nhắc + xác nhận ca (lần 1–2) / ảnh phiếu Giám đốc ký (từ lần 3).
// ============================================================================

import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { App } from 'antd'
import { BookOpen, ChevronDown, ChevronUp, Copy } from 'lucide-react'
import { LUAT_XEP_CA, thoiLuong, TRANG_THAI_PHIEN_LABEL } from '../../lib/xepCaMayChamCong'
import { cacCapHaiCa } from '../../services/caKipService'
import type { CaCuaBoPhan } from '../../services/caKipService'

const L = LUAT_XEP_CA
// Mức cho phép trễ / về sớm: bộ nạp đọc từng ca ở bảng shifts (late_threshold_minutes / early_leave_threshold_minutes) —
// cả 6 ca của Bộ phận Sản xuất đang là 15 phút (kiểm 27/12/2026). Đổi ở bảng shifts thì sửa số này cho khớp.
const TRE_VE_SOM_PHUT = 15
const KHOA_THU_GON = 'ca_kip_luat_thu_gon'
const CHO_XN = TRANG_THAI_PHIEN_LABEL.cho_xac_nhan
const TOI_DA = L.thieuLuotToiDaThang
const NGAY_LUAT7 = L.thieuLuotTuNgay.split('-').reverse().join('/')
const NHAN = 'text-xs font-medium uppercase tracking-wide text-gray-500'
const LINK = 'text-emerald-800 underline underline-offset-2 hover:text-emerald-900'

/** Lời nhắc người lao động — cùng một danh sách cho phần hiện trên màn và phần chép dán vào nhóm Zalo */
const NHAC_NLD: { text: string; xn?: boolean }[] = [
  { text: 'Mỗi ca quẹt mặt 2 lần: lúc vào và lúc ra.' },
  {
    text: 'Quên quẹt vào, quên quẹt ra, hoặc đi làm mà không quẹt lượt nào: ngày đó CHƯA có công. Mỗi lần quên Hành chính '
      + 'sẽ nhắc nhở và xác nhận ca thì mới có công.',
    xn: true,
  },
  {
    text: `Quên từ lần thứ ${TOI_DA + 1} trong tháng (cộng chung cả ba kiểu): phải có quyết định của GIÁM ĐỐC trên phiếu ký tay `
      + 'mới có công ngày đó.',
    xn: true,
  },
  {
    text: `Về trước giờ hết ca hơn ${thoiLuong(L.raTruocHetCaPhut)}: vẫn quẹt mặt lúc về, rồi chờ ca trưởng xác nhận mới có công.`,
    xn: true,
  },
  { text: 'Ngày làm 2 ca: quẹt vào và quẹt ra cho từng ca.' },
  { text: `Vào trễ hoặc về sớm quá ${TRE_VE_SOM_PHUT} phút đều được ghi lại.` },
]

/** Một dòng luật; xn = trường hợp phải xác nhận → in đậm */
function Dong({ xn, children }: { xn?: boolean; children: ReactNode }) {
  return <li className={xn ? 'font-bold text-gray-900' : 'text-gray-600'}>{children}</li>
}

/** Một luật trong 5 luật đã chốt (đánh số theo đúng bản chốt) */
function Muc({ so, ten, children }: { so: number; ten: string; children: ReactNode }) {
  return (
    <li className="grid gap-x-4 gap-y-1 sm:grid-cols-[10.5rem_1fr]">
      <div className="flex items-start gap-2 font-medium text-gray-800">
        <span className="mt-px inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-gray-100 text-xs font-semibold text-gray-600 tabular-nums">
          {so}
        </span>
        {ten}
      </div>
      <ul className="list-disc space-y-1 pl-4 marker:text-gray-300">{children}</ul>
    </li>
  )
}

export default function LuatChamCongMay({ ca, tenBoPhan }: { ca: CaCuaBoPhan[]; tenBoPhan: string }) {
  const { message } = App.useApp()
  const [mo, setMo] = useState(() => {
    try { return localStorage.getItem(KHOA_THU_GON) !== '1' } catch { return true }
  })
  const doiMo = () => {
    const moi = !mo
    setMo(moi)
    try {
      if (moi) localStorage.removeItem(KHOA_THU_GON)
      else localStorage.setItem(KHOA_THU_GON, '1')
    } catch { /* trình duyệt chặn lưu — chỉ mất phần nhớ thu gọn */ }
  }
  // Cặp ít công trước (Ca 1 + Ca 3 hay gặp nhất), cùng công thì ca sớm vào trước
  const cap = useMemo(() => {
    const cong = ([a, b]: [CaCuaBoPhan, CaCuaBoPhan]) => Number(a.work_units ?? 1) + Number(b.work_units ?? 1)
    return cacCapHaiCa(ca).sort((x, y) => cong(x) - cong(y) || x[0].start_time.localeCompare(y[0].start_time))
  }, [ca])

  const chepLoiNhac = async () => {
    const text = [
      `Nhắc anh chị em ${tenBoPhan} về chấm công máy khuôn mặt (áp dụng từ 01/2027):`,
      ...NHAC_NLD.map(d => `- ${d.text}`),
    ].join('\n')
    try {
      await navigator.clipboard.writeText(text)
      message.success('Đã chép lời nhắc, dán vào nhóm Zalo của kíp được rồi')
    } catch {
      message.error('Trình duyệt không cho chép. Bôi đen đoạn nhắc rồi chép tay.')
    }
  }

  const trangMay = <Link to="/attendance/mcc" className={LINK}>trang Máy chấm công</Link>

  return (
    <section className="bg-white rounded-xl border border-gray-200" aria-labelledby="luat-ccm-tieu-de">
      <div className="px-4 py-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="luat-ccm-tieu-de" className="font-semibold text-gray-900 flex items-center gap-2">
            <BookOpen size={17} className="text-emerald-700 shrink-0" />
            Luật chấm công máy khuôn mặt · áp dụng từ 01/2027
          </h2>
          {mo && (
            <p className="text-sm text-gray-600 mt-1">
              <b className="font-bold text-gray-900">Dòng in đậm</b> là trường hợp Hành chính phải xác nhận, trong ngày hoặc
              hôm sau. Phiên đang chờ xác nhận và lần thiếu lượt quẹt chưa xử lý đều chưa được tính công. Trong bảng thành viên
              của từng kíp: <b className="font-bold text-red-700">tô đỏ</b> = phải xác nhận,{' '}
              <span className="text-amber-800">tô vàng</span> = cần soát lại với ca trưởng.
            </p>
          )}
        </div>
        <button
          onClick={doiMo}
          aria-expanded={mo}
          aria-controls="luat-ccm-noi-dung"
          className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-sm border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 min-h-[36px] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
        >
          {mo ? <>Thu gọn <ChevronUp size={15} /></> : <>Xem luật <ChevronDown size={15} /></>}
        </button>
      </div>

      {mo && (
        <div id="luat-ccm-noi-dung" className="border-t border-gray-200 p-4 grid gap-6 lg:grid-cols-5">
          <div className="lg:col-span-3 space-y-5">
            <div>
              <h3 className={NHAN}>Máy tính công thế nào</h3>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-gray-600 marker:text-gray-300">
                <li>
                  Máy không phân biệt lượt vào hay ra. Mỗi ca quẹt mặt 2 lần, lúc vào và lúc ra. Quẹt lặp trong{' '}
                  {thoiLuong(L.gomTrongPhut)} chỉ tính một lần.
                </li>
                <li>Có lượt vào thì người đó đang làm, chưa có công. Có lượt ra mới chốt ca.</li>
                <li>
                  Ca được chốt theo ca của kíp ngày đó: ca đã xác nhận ở trang này, chưa xác nhận thì theo ca hệ thống suy.
                  Xác nhận ca kíp đúng và sớm thì hầu hết phiên tự chốt, ít người phải xác nhận riêng.
                </li>
              </ul>
            </div>

            <div>
              <h3 className={NHAN}>Các trường hợp</h3>
              <ol className="mt-2 space-y-4 text-sm">
                <Muc so={1} ten="Thiếu lượt quẹt">
                  <Dong>
                    Một lần thiếu lượt: quên quẹt vào (chỉ có lượt ra), quên quẹt ra (quá giờ hết ca {thoiLuong(L.raSauHetCaPhut)}
                    chưa có lượt ra), hoặc kíp đi làm mà người đó không quẹt lượt nào. Đếm chung cả ba kiểu, theo tháng của ngày công.
                  </Dong>
                  <Dong xn>
                    Lần thiếu lượt KHÔNG tính công theo ca kíp (0 công) cho tới khi Hành chính xử lý ở {trangMay}, tab “Thiếu
                    lượt quẹt”. Lần 1–{TOI_DA} trong tháng: đánh dấu đã nhắc nhở người đó + xác nhận ca (“Hoàn thành ca” hoặc
                    “Về sớm thật”).
                  </Dong>
                  <Dong xn>
                    Từ lần thứ {TOI_DA + 1}: đánh dấu đã nhắc + quyết định của Giám đốc. Cuối tháng in “Phiếu trình Giám đốc”,
                    Giám đốc đánh dấu duyệt / không duyệt từng dòng và ký, Hành chính chụp ảnh phiếu đã ký tải lên. Không duyệt
                    = 0 công.
                  </Dong>
                  <Dong>
                    Ngày không quẹt mà người đó không đi làm: chọn “không đi làm” kèm lý do → không tính lần. Ngày có đơn nghỉ
                    hoặc công tác đã duyệt không tính. Dưới nửa kíp quẹt thì coi như kíp nghỉ, không xét ai.
                  </Dong>
                  <Dong>
                    Có quẹt thêm trong {thoiLuong(L.phienNganNhatPhut)} sau lượt vào mà không có lượt ra: nếu lần quẹt đó là
                    giờ về thật thì chọn “Về sớm thật” → không tính là thiếu lượt.
                  </Dong>
                  <Dong>
                    Ngày công trước {NGAY_LUAT7} (chạy thử) theo luật cũ: quên quẹt ra tự chốt theo ca kíp tối đa{' '}
                    {L.quenRaToiDaThang} lần một tháng, quên quẹt vào chờ xác nhận ở tab “Xác nhận từng người”.
                  </Dong>
                </Muc>

                <Muc so={2} ten="Không rõ ca">
                  <Dong xn>
                    Giờ vào không gần giờ vào ca nào (sớm hơn {thoiLuong(L.vaoSomToiDaPhut)} hoặc trễ hơn{' '}
                    {thoiLuong(L.vaoTreToiDaPhut)}) → chờ xác nhận.
                  </Dong>
                  <Dong xn>
                    Giờ quẹt không khớp ca của kíp ngày đó (vd kíp làm Ca 1 mà người đó vào lúc 14 giờ) → chờ xác nhận.
                  </Dong>
                  <Dong xn>
                    Ra sau giờ hết ca hơn {thoiLuong(L.oLaiToiDaPhut)}, thường là làm liền 2 ca (vd vào 6 giờ, ra 22 giờ) → chờ
                    xác nhận.
                  </Dong>
                  <Dong xn>
                    Kíp chưa có ca ngày đó: quên ra, ra giữa hai ca, hoặc giờ quẹt khớp cả hai ca → chờ xác nhận.
                  </Dong>
                </Muc>

                <Muc so={3} ten="Vào trễ, về sớm, ở lại">
                  <Dong>
                    Kíp đã có ca ngày đó: vào trễ, hoặc ra sớm không quá {thoiLuong(L.raTruocHetCaPhut)}, vẫn chốt ca của kíp.
                    Trễ hoặc về sớm quá {TRE_VE_SOM_PHUT} phút thì ghi số phút. Trừ hay không do HCNS quyết ở bảng công.
                  </Dong>
                  <Dong xn>
                    Ra trước giờ hết ca hơn {thoiLuong(L.raTruocHetCaPhut)} → chờ xác nhận, kể cả khi kíp đã có ca. Ca trưởng
                    cho về mà vẫn tính đủ công thì chọn “Hoàn thành ca”; về sớm thật thì chọn “Về sớm thật” để ghi phút về sớm.
                  </Dong>
                  <Dong>
                    Ra sau giờ hết ca từ {thoiLuong(L.baoOLaiTuPhut)} tới {thoiLuong(L.oLaiToiDaPhut)}: chốt ca của kíp, ghi giờ
                    ở lại. Giờ ở lại chỉ thành tăng ca khi có phiếu duyệt.
                  </Dong>
                </Muc>

                <Muc so={4} ten="Ngày kíp làm 2 ca">
                  <Dong>
                    Vd sáng Ca 1, tối quay lại Ca 3 (ngày đổi kíp): mỗi ca chốt một dòng công riêng, bảng công hiện “2ca”.
                    {cap.length > 0 && <> Cặp làm được trong một ngày: {cap.map(([a, b]) => `${a.name} + ${b.name}`).join(' · ')}.</>}
                    {' '}Ca 1 + Ca 2 liền nhau không phải ngày 2 ca (xem mục 2).
                  </Dong>
                  <Dong>Hệ thống tự nhận ngày 2 ca khi mỗi ca có từ nửa số người đi làm của kíp trở lên.</Dong>
                  <Dong xn>
                    Xác nhận ngày đó phải chọn thêm ô “Ca thứ 2 trong ngày”. Chỉ chọn một ca thì các phiên của ca kia → chờ xác
                    nhận.
                  </Dong>
                </Muc>

                <Muc so={5} ten="Làm trên ERP">
                  <Dong>
                    Sổ ghép mã máy và lời xác nhận từng người nằm ở {trangMay}, không còn sửa file trên máy tính trạm. Thay
                    đổi có hiệu lực ở lần tính công kế tiếp, 5 phút một lần.
                  </Dong>
                </Muc>
              </ol>
            </div>
          </div>

          <div className="lg:col-span-2 space-y-4">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3">
              <h3 className={`${NHAN} !text-emerald-800`}>Việc của Hành chính mỗi ngày</h3>
              <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm text-gray-700 marker:text-emerald-700 marker:font-semibold">
                <li>
                  <b className="font-bold text-gray-900">Xác nhận ca của từng kíp</b> ở lưới bên dưới, trong ngày hoặc hôm sau
                  (ô vàng là chưa xác nhận). Khoảng 5 phút sau, hệ thống tự tính lại công cả kíp theo ca vừa xác nhận.
                </li>
                <li>
                  Bấm vào ô kíp, xem bảng thành viên.{' '}
                  <b className="font-bold text-gray-900">
                    Ai tô đỏ, tình trạng “{CHO_XN}”: hỏi ca trưởng, rồi xác nhận ở {trangMay}, tab “Xác nhận từng người”
                  </b>
                  . Chọn “Hoàn thành ca” (tính đủ công của ca), “Về sớm thật” (chốt ca, ghi phút về sớm) hoặc “Giờ vào thật”
                  (người đăng ký khuôn mặt giữa ca). Ai tô vàng (máy đã chốt mà thiếu lượt ra, hoặc kíp đi làm mà người đó
                  không quẹt): hỏi lại ca trưởng cho chắc.
                </li>
                <li>
                  <b className="font-bold text-gray-900">Thiếu lượt quẹt</b>: người quên quẹt hiện ở khung vàng “Thiếu lượt
                  quẹt” trong ô kíp và ở tab cùng tên của {trangMay}. Nhắc nhở người đó, bấm “Xử lý”: đánh dấu đã nhắc + chọn ca
                  (lần 1–{TOI_DA}). Từ lần {TOI_DA + 1}: cuối tháng in phiếu trình Giám đốc, tải ảnh phiếu đã ký lên.
                </li>
                <li>
                  Người mới đăng ký khuôn mặt: ghép mã máy với nhân viên ở tab “Mã trên máy” của {trangMay}. Chưa ghép thì
                  lượt quẹt của người đó chưa thành công.
                </li>
              </ol>
            </div>

            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className={NHAN}>Nhắc người lao động</h3>
                <button
                  onClick={chepLoiNhac}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs border border-gray-300 bg-white text-gray-700 hover:bg-gray-100 min-h-[32px] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                >
                  <Copy size={13} /> Chép lời nhắc
                </button>
              </div>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-sm marker:text-gray-300">
                {NHAC_NLD.map(d => (
                  <Dong key={d.text} xn={d.xn}>{d.text}</Dong>
                ))}
              </ul>
              <p className="text-xs text-gray-500 mt-2">Đọc cho kíp nghe đầu ca, hoặc bấm “Chép lời nhắc” rồi dán vào nhóm Zalo.</p>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
