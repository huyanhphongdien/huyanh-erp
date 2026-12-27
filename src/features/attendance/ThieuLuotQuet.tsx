// ============================================================================
// THIẾU LƯỢT QUẸT — luật 7 chấm công máy (owner chốt 27/12/2026, áp cho ngày công từ 01/01/2027)
// File: src/features/attendance/ThieuLuotQuet.tsx
// Dùng ở: tab "Thiếu lượt quẹt" của /attendance/mcc (ThieuLuotQuetPanel) + khối trong Xác nhận ca kíp (KhoiThieuLuotNgay)
// ============================================================================
// Bộ nạp mcc-nap đếm các lần thiếu lượt (quên quẹt vào · quên quẹt ra · kíp đi làm mà không quẹt lượt nào) của từng
// người theo tháng và ghi bảng mcc_thieu_luot. Lần thiếu lượt KHÔNG tự tính công theo ca kíp:
//   lần 1–2 trong tháng: Hành chính đánh dấu ĐÃ NHẮC + xác nhận ca ("Hoàn thành ca" / "Về sớm thật");
//   từ lần 3: ĐÃ NHẮC + quyết định của Giám đốc trên phiếu in cuối tháng, Hành chính tải ẢNH phiếu đã ký lên.
// Ngày không quẹt mà người đó không đi làm → "Ghi không đi làm" (kèm lý do) → không tính lần.
// Còn thiếu bước nào được tính NGAY trên màn bằng buocThieuLuot (một luật với bộ nạp); số lần + công chỉ đổi ở lần tính
// công kế tiếp (≤ 5 phút) hoặc khi bấm "Tính công ngay". Quy ước màn: IN ĐẬM = phải làm.
// ============================================================================

import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { App, Checkbox, Image, Input, Modal, Popconfirm, Radio, Select, Table } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { BellRing, Camera, FileSignature, Info, Loader2, Printer, Search, X } from 'lucide-react'
import PageState from '../../components/common/PageState'
import EnumTag from '../../components/common/EnumTag'
import { stdPagination } from '../../components/common/tableDefaults'
import PhieuKhoPrintPortal from '../../pages/wms/PhieuKhoPrintPortal'
import { LOAI_THIEU_LUOT_LABEL, LUAT_XEP_CA, VUONG_THIEU_LUOT_LABEL, buocThieuLuot } from '../../lib/xepCaMayChamCong'
import type { VuongThieuLuot } from '../../lib/xepCaMayChamCong'
import {
  dichLoiMcc, mccService, MCC_GIAM_DOC_COLORS, MCC_GIAM_DOC_LABELS, MCC_XAC_NHAN_LABELS,
} from '../../services/mccService'
import type { MccCa, MccGiamDoc, MccKetQuaGiamDoc, MccNhacNho, MccThieuLuot, MccXacNhan } from '../../services/mccService'
import { addDaysStr, todayVN } from '../../utils/dateVN'
import { fmtDate, fmtDateTime, fmtNum } from '../../utils/format'

const TOI_DA = LUAT_XEP_CA.thieuLuotToiDaThang
const TU_NGAY = LUAT_XEP_CA.thieuLuotTuNgay
const BO_PHAN_MAY = 'HAP-SX'
const THU = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']
const thuCua = (d: string) => THU[new Date(`${d}T00:00:00Z`).getUTCDay()]
const cuoiThang = (thang: string) => {
  const [y, m] = thang.split('-').map(Number)
  return addDaysStr(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, -1)
}
const thangVN = (thang: string) => `${thang.slice(5, 7)}/${thang.slice(0, 4)}`

// ============================================================================
// Ghép dữ liệu: một lần thiếu lượt + việc Hành chính / Giám đốc đã làm → còn thiếu bước nào (tính ngay)
// ============================================================================

export interface DongThieuLuot {
  key: string
  tl: MccThieuLuot
  nhac?: MccNhacNho           // đã nhắc (đang dùng)
  nghi?: MccNhacNho           // không đi làm (đang dùng) — chỉ ngày không quẹt
  chot?: MccXacNhan           // lời chốt ca đang dùng (Hoàn thành ca / Về sớm thật)
  chotApDuoc: boolean         // lời chốt áp được cho kiểu thiếu này
  gd?: MccGiamDoc             // quyết định Giám đốc đang dùng
  lan: number | null          // lần thứ mấy — null = không đi làm
  chuaDem: boolean            // vừa huỷ "không đi làm" — bộ nạp chưa đếm lại số lần
  vuong: VuongThieuLuot[]     // còn thiếu (tính ngay)
  xong: boolean               // đủ bước (hoặc không đi làm)
  choTinhLai: boolean         // màn đã đủ bước / đã đổi mà bộ nạp chưa tính lại
  canLam: boolean             // phải làm → in đậm
}

const coQuetThem = (tl: MccThieuLuot) => tl.ly_do.includes('quẹt thêm')
/** "Về sớm thật" chỉ áp được khi có giờ ra (quên vào), hoặc quên ra mà có lần quẹt thêm (lần đó = giờ về) */
const choVeSom = (tl: MccThieuLuot) => tl.loai === 'quen_vao' || (tl.loai === 'quen_ra' && coQuetThem(tl))

function ghepDong(tl: MccThieuLuot[], nn: MccNhacNho[], xn: MccXacNhan[], gd: MccGiamDoc[]): DongThieuLuot[] {
  const k = (e: string, n: string) => `${e}|${n}`
  const nhac = new Map<string, MccNhacNho>()
  const nghi = new Map<string, MccNhacNho>()
  for (const x of nn) if (!x.huy_luc) (x.kieu === 'da_nhac' ? nhac : nghi).set(k(x.employee_id, x.ngay), x)
  const chot = new Map<string, MccXacNhan>()
  for (const x of xn) if (!x.huy_luc && (x.kieu === 'du_ca' || x.kieu === 've_som')) chot.set(k(x.employee_id, x.ngay), x)
  const gdm = new Map<string, MccGiamDoc>()
  for (const x of gd) if (!x.huy_luc) gdm.set(k(x.employee_id, x.ngay), x)

  return tl.map(t => {
    const kk = k(t.employee_id, t.ngay)
    const c = chot.get(kk)
    const g = gdm.get(kk)
    const ng = t.loai === 'khong_quet' ? nghi.get(kk) : undefined
    const chotApDuoc = !!c && (c.kieu === 'du_ca' || choVeSom(t))
    // Không đi làm → không tính lần. Huỷ "không đi làm" mà bộ nạp chưa đếm lại → tạm coi như lần cũ chưa có số
    const lan = ng ? null : t.lan
    const caGd = g?.ket_qua === 'duyet' ? g.ca_code ?? (chotApDuoc ? c!.ca_code : null) ?? t.ca_goi_y : null
    const vuong = lan == null ? [] : buocThieuLuot({
      lan, daNhac: !!nhac.get(kk), chotCa: chotApDuoc, giamDoc: g?.ket_qua ?? null, coCa: !!caGd,
    })
    const chuaDem = !ng && t.lan == null     // vừa huỷ "không đi làm"
    const nghiMoi = !!ng && t.lan != null    // vừa ghi "không đi làm"
    const xong = !chuaDem && !vuong.length
    // Màn đã khác bảng của bộ nạp: số lần sẽ đếm lại, hoặc đủ bước mà chưa có công, hoặc huỷ bước sau khi đã có công
    const choTinhLai = chuaDem || nghiMoi || (xong && lan != null && !t.da_tinh_cong) || (!xong && t.da_tinh_cong)
    return {
      key: `${t.employee_id}|${t.moc}`, tl: t, nhac: nhac.get(kk), nghi: ng, chot: c, chotApDuoc, gd: g, lan, chuaDem, vuong, xong,
      choTinhLai, canLam: vuong.length > 0 && !vuong.includes('giam_doc_khong_duyet'),
    }
  })
}

/** Bốn bảng của một khoảng ngày công + ghép. bat = false → không hỏi gì (chưa có migration / ngày trước luật 7). */
function useDuLieuThieuLuot(may: string, tu: string, den: string, bat: boolean) {
  const opt = { enabled: bat && !!may, staleTime: 30_000, refetchInterval: 60_000 }
  const tlQ = useQuery({ queryKey: ['mcc-thieu-luot', may, tu, den], queryFn: () => mccService.thieuLuot(may, tu, den), ...opt })
  const nnQ = useQuery({ queryKey: ['mcc-nhac-nho', may, tu, den], queryFn: () => mccService.nhacNho(may, tu, den), ...opt })
  const xnQ = useQuery({ queryKey: ['mcc-xac-nhan-khoang', may, tu, den], queryFn: () => mccService.xacNhanKhoang(may, tu, den), ...opt })
  const gdQ = useQuery({ queryKey: ['mcc-giam-doc', may, tu, den], queryFn: () => mccService.giamDoc(may, tu, den), ...opt })
  const qs = [tlQ, nnQ, xnQ, gdQ]
  const dong = useMemo(
    () => (tlQ.data && nnQ.data && xnQ.data && gdQ.data ? ghepDong(tlQ.data, nnQ.data, xnQ.data, gdQ.data) : []),
    [tlQ.data, nnQ.data, xnQ.data, gdQ.data],
  )
  return {
    dong,
    loading: qs.some(q => q.isLoading),
    error: qs.find(q => q.error)?.error ?? null,
    refetch: () => qs.forEach(q => q.refetch()),
  }
}

function useLamMoi() {
  const qc = useQueryClient()
  return () => {
    for (const k of ['mcc-thieu-luot', 'mcc-nhac-nho', 'mcc-xac-nhan-khoang', 'mcc-giam-doc', 'mcc-xac-nhan', 'mcc-nhat-ky']) {
      qc.invalidateQueries({ queryKey: [k] })
    }
  }
}

const useCa = () => useQuery({ queryKey: ['mcc-ca-san-xuat'], queryFn: mccService.caSanXuat, staleTime: 5 * 60_000 })
const tenCaCua = (ca: MccCa[] | undefined, code: string | null | undefined) =>
  code ? ca?.find(c => c.code === code)?.name ?? code : '—'
const luaChonCa = (ca: MccCa[] | undefined) =>
  (ca ?? []).map(c => ({ value: c.code, label: `${c.name} (${c.start_time.slice(0, 5)}–${c.end_time.slice(0, 5)})` }))

// ============================================================================
// Ô trạng thái (dùng chung cho bảng tháng + khối ngày kíp)
// ============================================================================

function OCong({ d, ca }: { d: DongThieuLuot; ca: MccCa[] | undefined }) {
  if (d.chuaDem) return <span className="text-xs text-blue-700">Đang đếm lại số lần — chờ lần tính kế tiếp (≤ 5 phút)</span>
  if (d.lan == null && d.nghi) return <span className="text-xs text-gray-500">Không đi làm — không tính lần</span>
  if (d.gd?.ket_qua === 'khong_duyet') return <span className="text-xs font-semibold text-red-700">Giám đốc không duyệt — 0 công</span>
  if (d.xong && d.tl.da_tinh_cong) {
    return <span className="text-xs text-emerald-700">Đã tính công · {tenCaCua(ca, d.tl.ca_tinh)} · {fmtNum(d.tl.cong, 2)} công</span>
  }
  if (d.xong) return <span className="text-xs text-blue-700">Đủ bước — công vào ở lần tính kế tiếp (≤ 5 phút)</span>
  return (
    <span className="text-xs font-bold text-gray-900">
      0 công · còn thiếu: {d.vuong.map(v => VUONG_THIEU_LUOT_LABEL[v].toLowerCase()).join(', ')}
    </span>
  )
}

function ONhac({ d }: { d: DongThieuLuot }) {
  if (d.nghi) return <span className="text-xs text-gray-600">Không đi làm: {d.nghi.ghi_chu}</span>
  if (d.nhac) {
    return (
      <span className="text-xs text-gray-700">
        Đã nhắc{d.nhac.tao_boi_ten ? ` · ${d.nhac.tao_boi_ten}` : ''} {fmtDateTime(d.nhac.tao_luc)}
        {d.nhac.ghi_chu ? <span className="text-gray-500"> — {d.nhac.ghi_chu}</span> : null}
      </span>
    )
  }
  return <span className="text-xs font-bold text-gray-900">Chưa nhắc</span>
}

function OXacNhan({ d, ca, onXemAnh }: { d: DongThieuLuot; ca: MccCa[] | undefined; onXemAnh?: (anh: string[]) => void }) {
  if (d.lan == null) return <span className="text-xs text-gray-400">—</span>
  if (d.gd) {
    return (
      <span className="text-xs inline-flex flex-wrap items-center gap-1">
        <EnumTag value={d.gd.ket_qua} labels={MCC_GIAM_DOC_LABELS} colors={MCC_GIAM_DOC_COLORS} />
        {d.gd.ket_qua === 'duyet' && <span>{tenCaCua(ca, d.gd.ca_code ?? (d.chotApDuoc ? d.chot!.ca_code : null) ?? d.tl.ca_goi_y)}</span>}
        {onXemAnh && <button className="text-blue-700 hover:underline" onClick={() => onXemAnh(d.gd!.anh)}>Xem ảnh ({d.gd.anh.length})</button>}
      </span>
    )
  }
  if (d.lan > TOI_DA) return <span className="text-xs font-bold text-gray-900">Chờ ảnh phiếu Giám đốc ký</span>
  if (d.chot && d.chotApDuoc) {
    return <span className="text-xs text-gray-700">{MCC_XAC_NHAN_LABELS[d.chot.kieu]} · {tenCaCua(ca, d.chot.ca_code)}</span>
  }
  if (d.chot) return <span className="text-xs font-bold text-amber-800">“Về sớm thật” không áp được (không có giờ ra) — chọn Hoàn thành ca</span>
  return <span className="text-xs font-bold text-gray-900">Chưa xác nhận ca</span>
}

// ============================================================================
// Hộp xử lý MỘT lần thiếu lượt: nhắc nhở / không đi làm / xác nhận ca + huỷ từng bước
// ============================================================================

function XuLyModal({ d, may, ca, onClose }: { d: DongThieuLuot; may: string; ca: MccCa[] | undefined; onClose: () => void }) {
  const { message } = App.useApp()
  const lamMoi = useLamMoi()
  const t = d.tl
  const khongQuet = t.loai === 'khong_quet'
  const lan = d.lan ?? t.lan
  const canGd = lan != null && lan > TOI_DA
  const [viec, setViec] = useState<'lam' | 'nghi'>('lam')
  const [nhac, setNhac] = useState(!d.nhac && !d.nghi)
  const [ghiChuNhac, setGhiChuNhac] = useState('')
  const [lyDoNghi, setLyDoNghi] = useState('')
  const [caChon, setCaChon] = useState<string | undefined>(t.ca_goi_y ?? undefined)
  const [kieu, setKieu] = useState<'du_ca' | 've_som'>('du_ca')
  const chonCa = !d.chot && !canGd && !d.nghi && viec === 'lam'

  const luuM = useMutation({
    mutationFn: async () => {
      if (khongQuet && viec === 'nghi' && !d.nhac && !d.nghi) {
        await mccService.themNhacNho(may, [{ employee_id: t.employee_id, ngay: t.ngay, kieu: 'nghi', ghi_chu: lyDoNghi }])
        return
      }
      if (!d.nhac && !d.nghi && nhac) {
        await mccService.themNhacNho(may, [{ employee_id: t.employee_id, ngay: t.ngay, kieu: 'da_nhac', ghi_chu: ghiChuNhac }])
      }
      if (chonCa && caChon) {
        await mccService.themXacNhan({
          device_code: may, employee_id: t.employee_id, ngay: t.ngay, kieu: khongQuet ? 'du_ca' : kieu, ca_code: caChon,
          gio: null, ghi_chu: 'Thiếu lượt quẹt',
        })
      }
    },
    onSuccess: () => { message.success('Đã ghi — công vào ở lần tính kế tiếp (≤ 5 phút)'); lamMoi(); onClose() },
    onError: (e) => { message.error(dichLoiMcc(e, 'Không ghi được')); lamMoi() },
  })
  const huyM = useMutation({
    mutationFn: (x: { loai: 'nhac' | 'chot' | 'gd'; id: number }) =>
      x.loai === 'nhac' ? mccService.huyNhacNho(x.id) : x.loai === 'chot' ? mccService.huyXacNhan(x.id) : mccService.huyGiamDoc(x.id),
    onSuccess: () => { message.success('Đã huỷ'); lamMoi(); onClose() },
    onError: (e) => message.error(dichLoiMcc(e, 'Không huỷ được')),
  })

  const coGiDeLuu = khongQuet && viec === 'nghi' && !d.nhac && !d.nghi
    ? lyDoNghi.trim().length > 0
    : (!d.nhac && !d.nghi && nhac) || (chonCa && !!caChon)
  const dangGui = luuM.isPending || huyM.isPending

  const nutHuy = (x: { loai: 'nhac' | 'chot' | 'gd'; id: number }, nhan: string) => (
    <Popconfirm title={`${nhan}?`} okText="Huỷ" cancelText="Thôi" onConfirm={() => huyM.mutate(x)}>
      <button disabled={dangGui} className="text-xs text-gray-500 hover:text-red-700 hover:underline disabled:opacity-50">Huỷ</button>
    </Popconfirm>
  )

  return (
    <Modal
      open onCancel={onClose} width={640} title={`${t.nhan_vien?.full_name ?? '?'} · ${thuCua(t.ngay)} ${fmtDate(t.ngay)}`}
      okText="Lưu" cancelText="Đóng" onOk={() => luuM.mutate()}
      okButtonProps={{ disabled: !coGiDeLuu || dangGui, loading: luuM.isPending }}
    >
      <div className="space-y-4">
        <div className="rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-sm">
          <div className="font-semibold text-gray-900">
            {LOAI_THIEU_LUOT_LABEL[t.loai]} · {t.gio_may}
            {lan != null && <span className={canGd ? 'text-red-700' : ''}> · Lần {lan} trong tháng {thangVN(t.ngay.slice(0, 7))}</span>}
          </div>
          <div className="text-xs text-gray-600 mt-1">{t.ly_do}</div>
        </div>

        {/* 1. Nhắc nhở / không đi làm */}
        <section className="space-y-2">
          <div className="text-sm font-semibold text-gray-900">1. Nhắc nhở người lao động</div>
          {d.nghi ? (
            <div className="text-sm text-gray-700 flex items-center gap-2 flex-wrap">
              Đã ghi <b>không đi làm</b>: {d.nghi.ghi_chu} <span className="text-xs text-gray-500">({d.nghi.loi})</span>
              {nutHuy({ loai: 'nhac', id: d.nghi.id }, 'Huỷ ghi không đi làm')}
            </div>
          ) : d.nhac ? (
            <div className="text-sm text-gray-700 flex items-center gap-2 flex-wrap">
              Đã nhắc — <span className="text-xs text-gray-500">{d.nhac.loi}</span>
              {nutHuy({ loai: 'nhac', id: d.nhac.id }, 'Huỷ đánh dấu đã nhắc')}
            </div>
          ) : (
            <>
              {khongQuet && (
                <Radio.Group value={viec} onChange={e => setViec(e.target.value)} className="flex flex-col gap-1">
                  <Radio value="lam">Có đi làm, quên quẹt — đã nhắc nhở</Radio>
                  <Radio value="nghi">Ngày này người đó KHÔNG đi làm (nghỉ) — không tính lần</Radio>
                </Radio.Group>
              )}
              {khongQuet && viec === 'nghi' ? (
                <Input value={lyDoNghi} onChange={e => setLyDoNghi(e.target.value)} maxLength={200}
                  placeholder="Lý do (bắt buộc): nghỉ phép, ốm, việc riêng, kíp trưởng cho nghỉ…" />
              ) : (
                <div className="space-y-1.5">
                  <Checkbox checked={nhac} onChange={e => setNhac(e.target.checked)}>Đã nhắc nhở người lao động về lần quên này</Checkbox>
                  {nhac && (
                    <Input value={ghiChuNhac} onChange={e => setGhiChuNhac(e.target.value)} maxLength={200}
                      placeholder="Nhắc thế nào (tuỳ chọn): gặp trực tiếp, qua ca trưởng, gọi điện…" />
                  )}
                </div>
              )}
            </>
          )}
        </section>

        {/* 2. Xác nhận ca / quyết định Giám đốc */}
        {!(khongQuet && (viec === 'nghi' || d.nghi)) && (
          <section className="space-y-2">
            <div className="text-sm font-semibold text-gray-900">2. {canGd ? 'Quyết định của Giám đốc' : 'Xác nhận ca'}</div>
            {d.gd && (
              <div className="text-sm text-gray-700 flex items-center gap-2 flex-wrap">
                <EnumTag value={d.gd.ket_qua} labels={MCC_GIAM_DOC_LABELS} colors={MCC_GIAM_DOC_COLORS} />
                {d.gd.ket_qua === 'duyet' && tenCaCua(ca, d.gd.ca_code ?? t.ca_goi_y)}
                <span className="text-xs text-gray-500">{d.gd.loi}</span>
                {nutHuy({ loai: 'gd', id: d.gd.id }, 'Huỷ quyết định Giám đốc của dòng này')}
              </div>
            )}
            {canGd && !d.gd && (
              <div className="text-sm text-gray-700 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                Lần thứ {lan} trong tháng (quá {TOI_DA} lần) — chỉ tính công khi có <b>quyết định của Giám đốc</b>: in “Phiếu trình
                Giám đốc” cuối tháng, Giám đốc ký, Hành chính tải ảnh phiếu đã ký lên (nút ở đầu tab Thiếu lượt quẹt).
              </div>
            )}
            {d.chot && (
              <div className="text-sm text-gray-700 flex items-center gap-2 flex-wrap">
                {MCC_XAC_NHAN_LABELS[d.chot.kieu]} · <b>{tenCaCua(ca, d.chot.ca_code)}</b>
                <span className="text-xs text-gray-500">{d.chot.loi}</span>
                {!d.chotApDuoc && <span className="text-xs font-semibold text-amber-800">— không áp được, huỷ rồi chọn Hoàn thành ca</span>}
                {nutHuy({ loai: 'chot', id: d.chot.id }, 'Huỷ lời xác nhận ca')}
              </div>
            )}
            {chonCa && (
              <div className="flex flex-wrap items-center gap-2">
                <Select placeholder="Ca người đó đã làm" value={caChon} onChange={setCaChon} style={{ width: 260 }} options={luaChonCa(ca)} />
                {choVeSom(t) && (
                  <Radio.Group value={kieu} onChange={e => setKieu(e.target.value)} optionType="button"
                    options={[{ value: 'du_ca', label: 'Hoàn thành ca' }, { value: 've_som', label: 'Về sớm thật' }]} />
                )}
                <div className="text-xs text-gray-500 w-full">
                  {kieu === 've_som' && choVeSom(t)
                    ? 'Về sớm thật: chốt ca theo giờ máy, giữ phút về sớm / trễ để HCNS quyết ở bảng công.'
                    : 'Hoàn thành ca: đủ công ca đã chọn, không trừ trễ / về sớm.'}
                  {t.ca_goi_y && ` Ca gợi ý theo lịch kíp: ${tenCaCua(ca, t.ca_goi_y)}.`}
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    </Modal>
  )
}

// ============================================================================
// Xem ảnh phiếu Giám đốc ký (link ký sẵn 1 giờ)
// ============================================================================

function XemAnhModal({ may, anh, onClose }: { may: string; anh: string[]; onClose: () => void }) {
  const q = useQuery({ queryKey: ['mcc-anh', may, anh], queryFn: () => mccService.xemAnh(may, anh), staleTime: 30 * 60_000 })
  return (
    <Modal open onCancel={onClose} footer={null} width={760} title="Ảnh phiếu Giám đốc ký">
      <PageState loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} empty={!q.isLoading && !(q.data ?? []).length} emptyText="Không có ảnh">
        <Image.PreviewGroup>
          <div className="flex flex-wrap gap-3">
            {(q.data ?? []).map(a => a.url
              ? <Image key={a.duong_dan} src={a.url} width={220} className="rounded border border-gray-200" />
              : <div key={a.duong_dan} className="text-xs text-red-700">Không mở được một ảnh</div>)}
          </div>
        </Image.PreviewGroup>
      </PageState>
    </Modal>
  )
}

// ============================================================================
// Tải ảnh phiếu Giám đốc đã ký + ghi quyết định từng dòng theo phiếu
// ============================================================================

interface DongQuyet { chon: boolean; ketQua?: MccKetQuaGiamDoc; ca?: string }

function TaiAnhGiamDocModal({ may, cho, ca, onClose }: { may: string; cho: DongThieuLuot[]; ca: MccCa[] | undefined; onClose: () => void }) {
  const { message } = App.useApp()
  const lamMoi = useLamMoi()
  const [anh, setAnh] = useState<{ duongDan: string; xem: string; ten: string }[]>([])
  const [dangTai, setDangTai] = useState(0)
  const [ghiChu, setGhiChu] = useState('')
  const [quyet, setQuyet] = useState<Record<string, DongQuyet>>(() =>
    Object.fromEntries(cho.map(d => [d.key, { chon: true, ca: (d.chotApDuoc ? d.chot?.ca_code : null) ?? d.tl.ca_goi_y ?? undefined }])))
  const fileRef = useRef<HTMLInputElement>(null)
  // Ảnh xem trước (object URL) chỉ giải phóng khi đóng hộp — giải phóng theo từng lần đổi là mất ảnh đang hiện
  const xemRef = useRef<string[]>([])
  useEffect(() => () => xemRef.current.forEach(u => URL.revokeObjectURL(u)), [])

  const chonAnh = async (files: FileList | null) => {
    const ds = [...(files ?? [])]
    if (!ds.length) return
    if (anh.length + ds.length > 10) { message.warning('Tối đa 10 ảnh một lần tải'); return }
    for (const f of ds) {
      setDangTai(n => n + 1)
      try {
        const duongDan = await mccService.taiAnhGiamDoc(may, f)
        const xem = URL.createObjectURL(f)
        xemRef.current.push(xem)
        setAnh(a => [...a, { duongDan, xem, ten: f.name }])
      } catch (e) {
        message.error(dichLoiMcc(e, `Không tải được ảnh ${f.name}`))
      } finally {
        setDangTai(n => n - 1)
      }
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  const dongChon = cho.filter(d => quyet[d.key]?.chon)
  const thieuQuyet = dongChon.filter(d => !quyet[d.key]?.ketQua || (quyet[d.key].ketQua === 'duyet' && !quyet[d.key].ca))
  const duocLuu = anh.length > 0 && dangTai === 0 && dongChon.length > 0 && thieuQuyet.length === 0

  const luuM = useMutation({
    mutationFn: () => mccService.themGiamDoc(may, anh.map(a => a.duongDan), dongChon.map(d => ({
      employee_id: d.tl.employee_id, ngay: d.tl.ngay, ket_qua: quyet[d.key].ketQua!, ca_code: quyet[d.key].ca ?? null, ghi_chu: ghiChu,
    }))),
    onSuccess: () => { message.success(`Đã ghi quyết định Giám đốc cho ${dongChon.length} dòng`); lamMoi(); onClose() },
    onError: (e) => message.error(dichLoiMcc(e, 'Không ghi được')),
  })
  const sua = (k: string, p: Partial<DongQuyet>) => setQuyet(q => ({ ...q, [k]: { ...q[k], ...p } }))

  return (
    <Modal
      open onCancel={onClose} width={980} title="Tải ảnh phiếu Giám đốc đã ký"
      okText={`Ghi quyết định (${dongChon.length})`} cancelText="Đóng" onOk={() => luuM.mutate()}
      okButtonProps={{ disabled: !duocLuu || luuM.isPending, loading: luuM.isPending }}
    >
      <div className="space-y-4">
        <section className="space-y-2">
          <div className="text-sm font-semibold text-gray-900">1. Ảnh phiếu đã ký (chụp rõ chữ ký + từng dòng đánh dấu)</div>
          <div className="flex flex-wrap items-center gap-3">
            {anh.map(a => (
              <div key={a.duongDan} className="relative">
                <img src={a.xem} alt={a.ten} className="h-24 w-24 object-cover rounded border border-gray-200" />
                <button onClick={() => setAnh(x => x.filter(y => y.duongDan !== a.duongDan))} aria-label="Bỏ ảnh"
                  className="absolute -top-2 -right-2 bg-white border border-gray-300 rounded-full p-0.5 hover:bg-red-50"><X size={12} /></button>
              </div>
            ))}
            <label className="h-24 w-24 rounded border-2 border-dashed border-gray-300 flex flex-col items-center justify-center text-xs text-gray-600 cursor-pointer hover:border-emerald-600 hover:text-emerald-700">
              {dangTai > 0 ? <Loader2 size={18} className="animate-spin" /> : <Camera size={18} />}
              <span className="mt-1">{dangTai > 0 ? 'Đang tải…' : 'Chọn / chụp ảnh'}</span>
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden"
                onChange={e => chonAnh(e.target.files)} />
            </label>
          </div>
        </section>

        <section className="space-y-2">
          <div className="text-sm font-semibold text-gray-900">2. Ghi theo phiếu — từng dòng Giám đốc đã đánh dấu</div>
          <div className="text-xs text-gray-500">Bỏ chọn dòng Giám đốc chưa đánh dấu (để lần sau). Duyệt → chọn ca được tính (mặc định ca đã xác nhận / ca gợi ý theo lịch kíp).</div>
          <div className="overflow-x-auto rounded-lg border border-gray-200">
            <table className="w-full text-sm min-w-[820px]">
              <thead>
                <tr className="bg-gray-50 text-gray-600 text-left">
                  <th className="px-2 py-2 w-8" />
                  <th className="px-2 py-2 font-medium">Người · ngày</th>
                  <th className="px-2 py-2 font-medium">Thiếu</th>
                  <th className="px-2 py-2 font-medium">Giám đốc quyết</th>
                  <th className="px-2 py-2 font-medium">Ca được tính</th>
                </tr>
              </thead>
              <tbody>
                {cho.map(d => {
                  const q = quyet[d.key] ?? { chon: false }
                  const thieu = q.chon && (!q.ketQua || (q.ketQua === 'duyet' && !q.ca))
                  return (
                    <tr key={d.key} className={`border-t border-gray-100 ${q.chon ? '' : 'opacity-50'}`}>
                      <td className="px-2 py-2"><Checkbox checked={q.chon} onChange={e => sua(d.key, { chon: e.target.checked })} /></td>
                      <td className={`px-2 py-2 ${thieu ? 'font-bold text-gray-900' : ''}`}>
                        {d.tl.nhan_vien?.full_name ?? '?'} · {fmtDate(d.tl.ngay)} <span className="text-xs text-gray-500">· lần {d.lan}</span>
                      </td>
                      <td className="px-2 py-2 text-xs text-gray-700">{LOAI_THIEU_LUOT_LABEL[d.tl.loai]} · {d.tl.gio_may}</td>
                      <td className="px-2 py-2">
                        <Radio.Group disabled={!q.chon} value={q.ketQua} onChange={e => sua(d.key, { ketQua: e.target.value })} optionType="button" size="small"
                          options={[{ value: 'duyet', label: 'Duyệt' }, { value: 'khong_duyet', label: 'Không duyệt' }]} />
                      </td>
                      <td className="px-2 py-2">
                        {q.ketQua === 'khong_duyet' ? <span className="text-xs text-red-700">0 công</span> : (
                          <Select size="small" disabled={!q.chon} value={q.ca} onChange={v => sua(d.key, { ca: v })} style={{ width: 210 }}
                            placeholder="Ca" options={luaChonCa(ca)} />
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <Input value={ghiChu} onChange={e => setGhiChu(e.target.value)} maxLength={200} placeholder="Ghi chú cho lô ảnh này (tuỳ chọn), vd: phiếu tháng 01/2027" />
          {thieuQuyet.length > 0 && anh.length > 0 && (
            <div className="text-xs font-bold text-gray-900">Còn {thieuQuyet.length} dòng đã chọn chưa ghi quyết định / ca.</div>
          )}
          {!anh.length && <div className="text-xs font-bold text-gray-900">Chưa có ảnh phiếu — không ghi được quyết định khi thiếu ảnh.</div>}
        </section>
      </div>
    </Modal>
  )
}

// ============================================================================
// Bản in: Phiếu trình Giám đốc (các lần từ lần 3 trong tháng chưa có quyết định)
// ============================================================================

function PhieuTrinhGiamDoc({ thang, ds, ca, lucIn }: { thang: string; ds: DongThieuLuot[]; ca: MccCa[] | undefined; lucIn: string }) {
  const o = 'border border-black px-1.5 py-1 align-top'
  return (
    <div style={{ fontFamily: '"Times New Roman", serif', color: '#000', fontSize: 12.5 }}>
      <div className="flex justify-between">
        <div className="text-center">
          <div className="font-bold">CÔNG TY TNHH MỘT THÀNH VIÊN</div>
          <div className="font-bold">CAO SU HUY ANH PHONG ĐIỀN</div>
          <div>Bộ phận Sản xuất — chấm công máy khuôn mặt</div>
        </div>
        <div className="text-center">
          <div className="font-bold">CỘNG HOÀ XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
          <div className="font-bold">Độc lập – Tự do – Hạnh phúc</div>
        </div>
      </div>
      <div className="text-center mt-5">
        <div className="font-bold" style={{ fontSize: 16 }}>PHIẾU TRÌNH GIÁM ĐỐC</div>
        <div className="font-bold">DUYỆT CÔNG NGÀY THIẾU LƯỢT QUẸT — THÁNG {thangVN(thang)}</div>
        <div className="italic mt-1">
          Các lần thiếu lượt quẹt từ lần thứ {TOI_DA + 1} trở đi trong tháng của từng người. Hành chính đã nhắc nhở từng lần.
          Ngày công chỉ được tính khi Giám đốc duyệt.
        </div>
      </div>
      <table className="w-full mt-4" style={{ borderCollapse: 'collapse' }}>
        <thead>
          <tr className="text-center font-bold">
            <td className={o} style={{ width: 28 }}>STT</td>
            <td className={o}>Họ và tên</td>
            <td className={o} style={{ width: 70 }}>Ngày công</td>
            <td className={o}>Thiếu lượt (máy ghi)</td>
            <td className={o} style={{ width: 36 }}>Lần</td>
            <td className={o}>Đã nhắc nhở</td>
            <td className={o} style={{ width: 90 }}>Ca đề nghị</td>
            <td className={o} style={{ width: 150 }}>Giám đốc quyết</td>
          </tr>
        </thead>
        <tbody>
          {ds.map((d, i) => (
            <tr key={d.key}>
              <td className={`${o} text-center`}>{i + 1}</td>
              <td className={o}>{d.tl.nhan_vien?.full_name ?? '?'}{d.tl.nhan_vien?.code ? ` (${d.tl.nhan_vien.code})` : ''}</td>
              <td className={`${o} text-center`}>{fmtDate(d.tl.ngay)}</td>
              <td className={o}>{LOAI_THIEU_LUOT_LABEL[d.tl.loai]} — {d.tl.gio_may}</td>
              <td className={`${o} text-center`}>{d.lan}</td>
              <td className={o}>{d.nhac ? `Đã nhắc ${fmtDate(d.nhac.tao_luc)}` : 'CHƯA NHẮC'}</td>
              <td className={o}>{tenCaCua(ca, (d.chotApDuoc ? d.chot?.ca_code : null) ?? d.tl.ca_goi_y)}</td>
              <td className={o}>☐ Duyệt&nbsp;&nbsp;&nbsp;☐ Không duyệt<div className="mt-1">Ca khác: ............</div></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 italic">
        Giám đốc đánh dấu từng dòng và ký cuối phiếu. Dòng không đánh dấu = chưa quyết định (không tính công). Hành chính chụp
        ảnh phiếu đã ký, tải lên ERP: Máy chấm công → Thiếu lượt quẹt → Tải ảnh phiếu đã ký.
      </div>
      <div className="text-right mt-4 italic">Phong Điền, ngày ...... tháng ...... năm ..........</div>
      <div className="flex justify-around mt-2 text-center">
        <div><div className="font-bold">NGƯỜI LẬP PHIẾU</div><div className="italic">(Hành chính — ký, ghi rõ họ tên)</div></div>
        <div><div className="font-bold">GIÁM ĐỐC</div><div className="italic">(Ký, ghi rõ họ tên)</div></div>
      </div>
      <div style={{ height: 90 }} />
      <div className="text-xs text-gray-600">In từ ERP lúc {fmtDateTime(lucIn)} · {ds.length} dòng</div>
    </div>
  )
}

// ============================================================================
// TAB: Thiếu lượt quẹt theo tháng (trang Máy chấm công)
// ============================================================================

type Loc = 'can_lam' | 'can_gd' | 'tat_ca'

export default function ThieuLuotQuetPanel({ may, chiXem }: { may: string; chiXem: boolean }) {
  const { message } = App.useApp()
  const lamMoi = useLamMoi()
  const rootRef = useRef<HTMLDivElement>(null)
  const [thang, setThang] = useState(todayVN().slice(0, 7))
  const tu = `${thang}-01`
  const den = cuoiThang(thang)
  const truocLuat = den < TU_NGAY
  const l7Q = useQuery({ queryKey: ['mcc-co-luat7'], queryFn: mccService.coLuat7, staleTime: 10 * 60_000 })
  const dl = useDuLieuThieuLuot(may, tu, den, l7Q.data === true && !truocLuat)
  const caQ = useCa()
  const ca = caQ.data
  const [loc, setLoc] = useState<Loc>('can_lam')
  const [tim, setTim] = useState('')
  const [chon, setChon] = useState<string[]>([])
  const [xuLy, setXuLy] = useState<DongThieuLuot | null>(null)
  const [xemAnh, setXemAnh] = useState<string[] | null>(null)
  const [taiAnh, setTaiAnh] = useState(false)
  const [lucIn, setLucIn] = useState(() => new Date().toISOString())
  const inPhieu = () => { setLucIn(new Date().toISOString()); setTimeout(() => window.print(), 60) }

  const choGd = useMemo(() => dl.dong.filter(d => d.lan != null && d.lan > TOI_DA && !d.gd), [dl.dong])
  const hien = useMemo(() => {
    const t = tim.trim().toLowerCase()
    return dl.dong
      .filter(d => loc === 'tat_ca' || (loc === 'can_lam' ? d.canLam || d.choTinhLai : d.lan != null && d.lan > TOI_DA && !d.gd))
      .filter(d => !t || (d.tl.nhan_vien?.full_name ?? '').toLowerCase().includes(t) || (d.tl.nhan_vien?.code ?? '').toLowerCase().includes(t))
      .sort((a, b) => b.tl.moc.localeCompare(a.tl.moc))
  }, [dl.dong, loc, tim])

  const nhacNhieuM = useMutation({
    mutationFn: (ds: DongThieuLuot[]) => mccService.themNhacNho(may, ds.map(d => ({ employee_id: d.tl.employee_id, ngay: d.tl.ngay, kieu: 'da_nhac' as const }))),
    onSuccess: (_, ds) => { message.success(`Đã đánh dấu đã nhắc ${ds.length} lần`); setChon([]); lamMoi() },
    onError: (e) => message.error(dichLoiMcc(e, 'Không ghi được')),
  })
  // Một người một ngày chỉ một dấu "đã nhắc" — hai phiên cùng ngày (ngày 2 ca) dùng chung
  const dongNhac = (() => {
    const da = new Set<string>()
    return dl.dong.filter(d => chon.includes(d.key) && !d.nhac && !d.nghi && d.lan != null).filter(d => {
      const k = `${d.tl.employee_id}|${d.tl.ngay}`
      if (da.has(k)) return false
      da.add(k)
      return true
    })
  })()

  const tong = dl.dong.filter(d => d.lan != null).length
  const soCanLam = dl.dong.filter(d => d.canLam).length
  const soDaTinh = dl.dong.filter(d => d.xong && d.tl.da_tinh_cong).length

  const cot: ColumnsType<DongThieuLuot> = [
    { title: 'Ngày công', key: 'ngay', width: 105, render: (_, d) => <span className="tabular-nums">{thuCua(d.tl.ngay)} {fmtDate(d.tl.ngay)}</span> },
    {
      title: 'Nhân viên', key: 'nv', width: 190,
      render: (_, d) => (
        <span className={d.canLam ? 'font-bold text-gray-900' : 'text-gray-800'}>
          {d.tl.nhan_vien?.full_name ?? '?'}{d.tl.nhan_vien?.code ? <span className="text-xs text-gray-500 font-normal"> · {d.tl.nhan_vien.code}</span> : null}
        </span>
      ),
    },
    {
      title: 'Thiếu', key: 'loai', width: 220,
      render: (_, d) => <div><div className="text-gray-900">{LOAI_THIEU_LUOT_LABEL[d.tl.loai]}</div><div className="text-xs text-gray-500">{d.tl.gio_may}</div></div>,
    },
    {
      title: 'Lần', key: 'lan', width: 100,
      render: (_, d) => d.lan == null ? <span className="text-gray-400">—</span>
        : <span className={`tabular-nums ${d.lan > TOI_DA ? 'text-red-700 font-semibold' : ''}`}>Lần {d.lan}{d.lan > TOI_DA ? ' · cần GĐ' : ''}</span>,
    },
    { title: 'Nhắc nhở', key: 'nhac', width: 190, render: (_, d) => <ONhac d={d} /> },
    { title: 'Xác nhận', key: 'xn', width: 210, render: (_, d) => <OXacNhan d={d} ca={ca} onXemAnh={setXemAnh} /> },
    { title: 'Công', key: 'cong', width: 220, render: (_, d) => <OCong d={d} ca={ca} /> },
    {
      title: '', key: 'xl', width: 80, fixed: 'right',
      render: (_, d) => !chiXem && (
        <button onClick={() => setXuLy(d)} className={`text-sm hover:underline ${d.canLam ? 'font-bold text-emerald-800' : 'text-emerald-700'}`}>Xử lý</button>
      ),
    },
  ]

  if (l7Q.isLoading) return <PageState loading />
  if (l7Q.isError) return <PageState error={l7Q.error} onRetry={() => l7Q.refetch()} />

  return (
    <div ref={rootRef} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input type="month" value={thang} max={todayVN().slice(0, 7)} onChange={e => e.target.value && setThang(e.target.value)}
          className="border border-gray-300 rounded-md px-2 py-1 text-sm bg-white" title="Tháng (theo ngày công)" />
        {!truocLuat && l7Q.data && (
          <>
            <Radio.Group value={loc} onChange={e => setLoc(e.target.value)} optionType="button" size="small"
              options={[
                { value: 'can_lam', label: `Cần làm${soCanLam ? ` · ${soCanLam}` : ''}` },
                { value: 'can_gd', label: `Chờ Giám đốc${choGd.length ? ` · ${choGd.length}` : ''}` },
                { value: 'tat_ca', label: `Tất cả · ${tong}` },
              ]} />
            <Input allowClear prefix={<Search size={14} className="text-gray-400" />} placeholder="Tìm tên / mã NV" value={tim}
              onChange={e => setTim(e.target.value)} style={{ width: 200 }} size="small" />
            <div className="flex-1" />
            {!chiXem && (
              <>
                <Popconfirm
                  title={`Đánh dấu đã nhắc ${dongNhac.length} lần thiếu lượt?`}
                  description="Chỉ đánh dấu những lần đã nhắc người lao động thật."
                  okText="Đánh dấu" cancelText="Thôi" disabled={!dongNhac.length} onConfirm={() => nhacNhieuM.mutate(dongNhac)}
                >
                  <button disabled={!dongNhac.length || nhacNhieuM.isPending}
                    className="px-3 py-1.5 rounded-lg text-sm border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 inline-flex items-center gap-1.5">
                    <BellRing size={14} /> Đã nhắc ({dongNhac.length})
                  </button>
                </Popconfirm>
                <button onClick={inPhieu} disabled={!choGd.length}
                  className="px-3 py-1.5 rounded-lg text-sm border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 inline-flex items-center gap-1.5"
                  title="In các lần từ lần 3 chưa có quyết định của Giám đốc">
                  <Printer size={14} /> In phiếu trình Giám đốc ({choGd.length})
                </button>
                <button onClick={() => setTaiAnh(true)} disabled={!choGd.length}
                  className="px-3 py-1.5 rounded-lg text-sm bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1.5">
                  <FileSignature size={14} /> Tải ảnh phiếu đã ký
                </button>
              </>
            )}
          </>
        )}
      </div>

      {!l7Q.data ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Chưa bật luật thiếu lượt quẹt trên cơ sở dữ liệu (chờ cập nhật). Lúc này máy vẫn tính theo luật cũ.
        </div>
      ) : truocLuat ? (
        <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700 flex gap-2">
          <Info size={16} className="text-gray-500 shrink-0 mt-0.5" />
          <span>
            Luật thiếu lượt quẹt áp cho ngày công từ <b>{fmtDate(TU_NGAY)}</b>. Tháng {thangVN(thang)} vẫn theo luật cũ: quên quẹt ra tự
            chốt theo lịch kíp tối đa {LUAT_XEP_CA.quenRaToiDaThang} lần/tháng, lần sau chờ xác nhận ở tab “Xác nhận từng người”.
          </span>
        </div>
      ) : (
        <>
          <div className="text-xs text-gray-600">
            Tháng {thangVN(thang)}: <b className="tabular-nums">{tong}</b> lần thiếu lượt · <b className="tabular-nums">{soCanLam}</b> lần còn phải làm
            · <span className="tabular-nums">{soDaTinh}</span> lần đã tính công · lần {TOI_DA + 1} trở đi cần ảnh phiếu Giám đốc ký.
            Đánh dấu ở đây có hiệu lực ở lần tính công kế tiếp (≤ 5 phút).
          </div>
          <PageState loading={dl.loading} error={dl.error} onRetry={dl.refetch}
            empty={!dl.loading && hien.length === 0}
            emptyText={loc === 'can_lam' ? 'Không còn lần thiếu lượt nào phải làm' : loc === 'can_gd' ? 'Không có lần nào chờ Giám đốc' : 'Tháng này chưa có lần thiếu lượt nào'}>
            <Table
              rowKey="key" size="small" columns={chiXem ? cot.filter(c => c.key !== 'xl') : cot} dataSource={hien}
              pagination={stdPagination(50)} scroll={{ x: 1300 }}
              rowSelection={chiXem ? undefined : {
                selectedRowKeys: chon, onChange: k => setChon(k as string[]),
                getCheckboxProps: d => ({ disabled: !!d.nhac || !!d.nghi || d.lan == null }),
              }}
            />
          </PageState>
        </>
      )}

      {xuLy && <XuLyModal d={xuLy} may={may} ca={ca} onClose={() => setXuLy(null)} />}
      {xemAnh && <XemAnhModal may={may} anh={xemAnh} onClose={() => setXemAnh(null)} />}
      {taiAnh && <TaiAnhGiamDocModal may={may} cho={choGd} ca={ca} onClose={() => setTaiAnh(false)} />}
      {!truocLuat && l7Q.data && (
        <PhieuKhoPrintPortal rootRef={rootRef}><PhieuTrinhGiamDoc thang={thang} ds={[...choGd].sort((a, b) =>
          (a.tl.nhan_vien?.full_name ?? '').localeCompare(b.tl.nhan_vien?.full_name ?? '', 'vi') || a.tl.moc.localeCompare(b.tl.moc))} ca={ca} lucIn={lucIn} /></PhieuKhoPrintPortal>
      )}
    </div>
  )
}

// ============================================================================
// Xác nhận ca kíp: các lần thiếu lượt của kíp trong một ngày — CHỪA RA khỏi ca kíp, xử lý riêng từng người
// ============================================================================

/** Dữ liệu thiếu lượt của MỘT ngày công (máy của bộ phận Sản xuất). Trước ngày luật 7 / chưa có migration → rỗng, không lỗi. */
export function useThieuLuotNgay(ngay: string, bat = true) {
  const sau = ngay >= TU_NGAY
  const tbQ = useQuery({ queryKey: ['mcc-thiet-bi'], queryFn: mccService.thietBi, enabled: bat && sau, staleTime: 60_000 })
  const may = tbQ.data?.find(d => d.active && d.department_code === BO_PHAN_MAY)?.code ?? ''
  const l7Q = useQuery({ queryKey: ['mcc-co-luat7'], queryFn: mccService.coLuat7, enabled: bat && sau && !!may, staleTime: 10 * 60_000 })
  const dl = useDuLieuThieuLuot(may, ngay, ngay, bat && sau && l7Q.data === true)
  return { may, bat: bat && sau && l7Q.data === true, ...dl }
}

export function KhoiThieuLuotNgay({ may, dong }: { may: string; dong: DongThieuLuot[] }) {
  const caQ = useCa()
  const [xuLy, setXuLy] = useState<DongThieuLuot | null>(null)
  if (!dong.length) return null
  const ds = [...dong].sort((a, b) => a.tl.moc.localeCompare(b.tl.moc))
  const soLam = ds.filter(d => d.canLam).length
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50/60 p-3">
      <div className="text-sm font-semibold text-gray-900">
        Thiếu lượt quẹt — KHÔNG tính theo ca kíp · {ds.length} lần{soLam ? <> · <b>{soLam} lần còn phải làm</b> (in đậm)</> : null}
      </div>
      <div className="text-xs text-gray-600 mt-0.5">
        Xác nhận ca kíp không tính công cho những người này. Lần {TOI_DA} đầu trong tháng: nhắc nhở + xác nhận ca từng người; từ lần
        {` ${TOI_DA + 1}`}: nhắc nhở + ảnh phiếu Giám đốc ký (in phiếu, tải ảnh ở trang Máy chấm công → Thiếu lượt quẹt).
      </div>
      <ul className="mt-2 divide-y divide-amber-200">
        {ds.map(d => (
          <li key={d.key} className="py-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
            <span className={d.canLam ? 'font-bold text-gray-900' : 'text-gray-800'}>{d.tl.nhan_vien?.full_name ?? '?'}</span>
            <span className="text-gray-700">{LOAI_THIEU_LUOT_LABEL[d.tl.loai]} <span className="text-xs text-gray-500">({d.tl.gio_may})</span></span>
            {d.lan != null && <span className={`text-xs tabular-nums ${d.lan > TOI_DA ? 'text-red-700 font-semibold' : 'text-gray-600'}`}>lần {d.lan}{d.lan > TOI_DA ? ' · cần GĐ' : ''}</span>}
            <OCong d={d} ca={caQ.data} />
            <button onClick={() => setXuLy(d)} className={`ml-auto text-sm hover:underline ${d.canLam ? 'font-bold text-emerald-800' : 'text-emerald-700'}`}>Xử lý</button>
          </li>
        ))}
      </ul>
      {xuLy && <XuLyModal d={xuLy} may={may} ca={caQ.data} onClose={() => setXuLy(null)} />}
    </div>
  )
}

/** Nhãn ngắn cho bảng thành viên ca kíp (người không có dòng công vì không quẹt lượt nào) */
export const nhanThieuLuotNgan = (d: DongThieuLuot) =>
  `${LOAI_THIEU_LUOT_LABEL[d.tl.loai]}${d.lan != null ? ` — lần ${d.lan}` : ' — không đi làm'}${d.xong ? (d.tl.da_tinh_cong ? ' · đã tính công' : ' · đủ bước') : ' · chưa tính công'}`
