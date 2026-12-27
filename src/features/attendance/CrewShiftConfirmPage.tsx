// ============================================================================
// XÁC NHẬN CA KÍP — bộ phận chấm công bằng máy chấm công khuôn mặt
// File: src/features/attendance/CrewShiftConfirmPage.tsx · route /attendance/crew-shifts
// ============================================================================
// Owner chốt 25/12/2026: KHÔNG phân ca trước. Hệ thống SUY ca của cả kíp từ lượt quẹt (bộ nạp máy chấm công ghi gợi
// ý), người được cấp quyền XÁC NHẬN lại trong ngày hoặc hôm sau theo ca kíp báo. Ca đã xác nhận = mốc cho lần suy sau
// và là ca bộ nạp dùng để chốt công của cả kíp ở lần nạp kế tiếp. Quyền xem + xác nhận do DB quyết (useCaKipMe).
// Dữ liệu + nhãn trạng thái: src/services/caKipService.ts (một nguồn).
// Ngày làm 2 ca (ngày đổi kíp, vd Ca 1 sáng + tối Ca 3): hệ thống tự suy được khi quá nửa kíp làm đủ 2 ca; người xác nhận
// chọn thêm "Ca thứ 2 trong ngày". Mỗi phiên khớp ca nào thì chốt theo ca đó → bảng công ra "2ca".
// Đầu trang là khung luật chấm công máy (LuatChamCongMay, ban hành 01/2027). Quy ước chung của màn: IN ĐẬM = phải xác
// nhận — dòng luật cần xác nhận, và người đang "Chờ ca trưởng xác nhận" trong bảng thành viên. Bảng thành viên tô MÀU
// người cần chú ý (MAU_CHU_Y): ĐỎ + in đậm = phải xác nhận / xử lý mới có công (chờ xác nhận, thiếu lượt quẹt luật 7) ·
// VÀNG = cần soát lại (máy tự chốt mà thiếu lượt ra; trước luật 7 thêm người không quẹt lượt nào ngày kíp đi làm).
// ============================================================================

import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { App, Input, Popconfirm, Select } from 'antd'
import {
  CalendarCheck, ChevronLeft, ChevronRight, CircleCheck, History, Info, Loader2, RefreshCw, Undo2, Users,
} from 'lucide-react'
import PageState from '../../components/common/PageState'
import EnumTag from '../../components/common/EnumTag'
import { useCaKipMe } from '../../hooks/useCaKipMe'
import { GHI_TU_CHOT_THIEU_RA, LUAT_XEP_CA, TRANG_THAI_PHIEN_LABEL } from '../../lib/xepCaMayChamCong'
import { CHAM_MAY_BAT_DAU } from '../../services/monthlyTimesheetService'
import LuatChamCongMay from './LuatChamCongMay'
import { KhoiThieuLuotNgay, nhanThieuLuotNgan, useThieuLuotNgay } from './ThieuLuotQuet'
import {
  caKipService, CA_KIP_TRANG_THAI_COLORS, CA_KIP_TRANG_THAI_LABELS, coGoiY, daXacNhan, dichLoiCaKip, haiCaHopLe, tenCa,
  tenCaNgay, thanhVienNgay, trangThaiNgayKip,
} from '../../services/caKipService'
import type { BangCaKip, KipCa, NgayKip, PhienCong, TrangThaiNgayKip } from '../../services/caKipService'
import { addDaysStr, eachDayStr, todayVN } from '../../utils/dateVN'
import { fmtDate, fmtDateShort, fmtDateTime, fmtNum, fmtTime } from '../../utils/format'

const BO_PHAN = 'HAP-SX'
const TEN_BO_PHAN = 'Bộ phận Sản xuất'
const SO_NGAY = 7
const NGHI = 'NGHI'
const THU = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']

const thuCua = (d: string) => THU[new Date(`${d}T00:00:00Z`).getUTCDay()]
const ngayVNCua = (ts: string) => new Date(ts).toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
const khoa = (teamId: string, ngay: string) => `${teamId}|${ngay}`

function phutVN(m: number | null | undefined): string {
  if (!m) return ''
  const h = Math.floor(m / 60)
  const p = m % 60
  return h ? `${h} giờ${p ? ` ${p} phút` : ''}` : `${p} phút`
}

/** Giờ của một mốc; thêm ngày khi mốc rơi sang ngày khác (ca đêm ra sáng hôm sau) */
function gioMoc(ts: string | null, ngay: string): string {
  if (!ts) return '—'
  const d = ngayVNCua(ts)
  return d === ngay ? fmtTime(ts) : `${fmtTime(ts)} (${fmtDateShort(d)})`
}

/** Ghi chú bộ nạp: dòng 1 "Máy chấm công · mã máy … · kíp · Trạng thái", dòng 2+ = lý do */
function tachGhiChu(p: PhienCong): { trangThai: string; lyDo: string } {
  if (!p.may) return { trangThai: 'Chấm app / nhập tay', lyDo: '' }
  const [dau = '', ...sau] = (p.ghi_chu ?? '').split('\n')
  const tt = dau.split(' · ').pop() ?? ''
  return { trangThai: tt, lyDo: sau.join(' ').trim() }
}

/** Phiên đang chờ xác nhận (bộ nạp ghi trạng thái ở cuối dòng 1 ghi chú) — in đậm, cùng quy ước với khung luật */
const choXacNhan = (p: PhienCong) => tachGhiChu(p).trangThai === TRANG_THAI_PHIEN_LABEL.cho_xac_nhan
/** Phiên thiếu lượt quẹt (luật 7, từ 01/01/2027) — chừa ra khỏi ca kíp, xử lý riêng từng người; cũng in đậm */
const thieuLuot = (p: PhienCong) => tachGhiChu(p).trangThai === TRANG_THAI_PHIEN_LABEL.thieu_luot
const dam = (p: PhienCong) => choXacNhan(p) || thieuLuot(p)
/** Phiên máy TỰ CHỐT mà thiếu lượt ra (luật quên ra cũ, ngày trước 01/01/2027) — có công nhưng nên hỏi lại ca trưởng */
const tuChotThieuRa = (p: PhienCong) => p.may && tachGhiChu(p).lyDo.includes(GHI_TU_CHOT_THIEU_RA)

/** Mức chú ý của một dòng trong bảng thành viên: đỏ = phải xác nhận / xử lý mới có công (in đậm) · vàng = cần soát lại */
type MucChuY = 'xu_ly' | 'soat'
const mucPhien = (p: PhienCong): MucChuY | null => dam(p) ? 'xu_ly' : tuChotThieuRa(p) ? 'soat' : null
const MAU_CHU_Y: Record<MucChuY, { dong: string; vach: string; chu: string; o: string }> = {
  xu_ly: { dong: 'bg-red-100/60', vach: 'border-l-red-500', chu: 'text-red-700', o: 'bg-red-100 border-red-200 border-l-red-500' },
  soat: { dong: 'bg-amber-100/70', vach: 'border-l-amber-400', chu: 'text-amber-800', o: 'bg-amber-100 border-amber-200 border-l-amber-400' },
}

/** Ô giờ vào / ra: phiên cần chú ý mà thiếu giờ → chữ "thiếu" theo màu mức chú ý thay cho gạch ngang */
function OGio({ ts, ngay, muc }: { ts: string | null; ngay: string; muc: MucChuY | null }) {
  if (!ts && muc) return <span className={`font-semibold ${MAU_CHU_Y[muc].chu}`}>thiếu</span>
  return <>{gioMoc(ts, ngay)}</>
}

interface OKip {
  kip: KipCa
  ngay: string
  n: NgayKip | undefined
  soThanhVien: number
  soCoPhien: number
  trangThai: TrangThaiNgayKip
}

// ============================================================================
// PAGE
// ============================================================================

export default function CrewShiftConfirmPage() {
  const meQ = useCaKipMe()
  const duoc = !!meQ.data?.xac_nhan
  const homNay = todayVN()
  const batDau = CHAM_MAY_BAT_DAU[BO_PHAN] ?? '0000-01-01'
  const [den, setDen] = useState(homNay)
  const tu = addDaysStr(den, -(SO_NGAY - 1))
  const [chon, setChon] = useState<{ teamId: string; ngay: string } | null>(null)

  const bangQ = useQuery({
    queryKey: ['ca-kip-bang', BO_PHAN, tu, den],
    queryFn: () => caKipService.bang(BO_PHAN, tu, den),
    enabled: duoc,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const bang = bangQ.data
  const ngays = useMemo(() => eachDayStr(tu, den), [tu, den])

  // Màn hẹp: lưới cuộn ngang — mở sẵn ở ngày mới nhất (mép phải). Chỉ cuộn khi đổi khoảng ngày / lần đầu có dữ liệu,
  // không giật lại mỗi lần tự làm mới 60 giây.
  const luoiRef = useRef<HTMLDivElement>(null)
  const coBang = !!bang
  useEffect(() => {
    const el = luoiRef.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [tu, coBang])

  // ── Ô kíp × ngày ──
  const oKip = useMemo(() => {
    const m = new Map<string, OKip>()
    if (!bang) return m
    const ngayMap = new Map(bang.ngay.map(n => [khoa(n.team_id, n.work_date), n]))
    const coPhien = new Map<string, Set<string>>() // ngày → employee_id có dòng công
    for (const p of bang.phien) {
      if (!coPhien.has(p.date)) coPhien.set(p.date, new Set())
      coPhien.get(p.date)!.add(p.employee_id)
    }
    for (const kip of bang.kip) {
      for (const ngay of ngays) {
        const tv = thanhVienNgay(bang.thanh_vien, kip.id, ngay)
        const co = coPhien.get(ngay)
        const soCoPhien = co ? tv.filter(t => co.has(t.employee_id)).length : 0
        const n = ngayMap.get(khoa(kip.id, ngay))
        m.set(khoa(kip.id, ngay), {
          kip, ngay, n, soThanhVien: tv.length, soCoPhien,
          trangThai: trangThaiNgayKip(n, soCoPhien, ngay < batDau),
        })
      }
    }
    return m
  }, [bang, ngays, batDau])

  // Mặc định mở ô CHỜ XÁC NHẬN cũ nhất (việc cần làm trước), không có thì ô hôm nay của kíp đầu
  const macDinh = useMemo(() => {
    if (!bang) return null
    for (const ngay of ngays) {
      for (const kip of bang.kip) {
        if (oKip.get(khoa(kip.id, ngay))?.trangThai === 'cho_xac_nhan') return { teamId: kip.id, ngay }
      }
    }
    return bang.kip[0] ? { teamId: bang.kip[0].id, ngay: ngays[ngays.length - 1] } : null
  }, [bang, ngays, oKip])
  const dangChon = chon && oKip.has(khoa(chon.teamId, chon.ngay)) ? chon : macDinh
  const oDangChon = dangChon ? oKip.get(khoa(dangChon.teamId, dangChon.ngay)) : undefined
  const soCho = [...oKip.values()].filter(o => o.trangThai === 'cho_xac_nhan').length

  if (meQ.isLoading) return <div className="p-6"><PageState loading /></div>
  if (meQ.isError) return <div className="p-6"><PageState error={meQ.error} onRetry={() => meQ.refetch()} /></div>
  if (!duoc) {
    return (
      <div className="w-full p-6 max-w-3xl mx-auto">
        <div className="bg-white rounded-xl border border-gray-200 p-6 text-center">
          <CalendarCheck className="mx-auto text-gray-400" size={28} />
          <div className="mt-2 font-semibold text-gray-900">Bạn chưa được cấp quyền xác nhận ca kíp</div>
          <div className="text-sm text-gray-500 mt-1">Cần quyền này thì liên hệ quản trị ERP.</div>
        </div>
      </div>
    )
  }

  return (
    // w-full: khung <main> là flex dọc, mx-auto làm trang co theo bảng (min 760px) → tràn trên điện thoại
    <div className="w-full p-4 sm:p-6 max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
            <CalendarCheck className="text-emerald-700" size={22} /> Xác nhận ca kíp · {TEN_BO_PHAN}
          </h1>
          <p className="text-sm text-gray-500 mt-0.5 max-w-3xl">
            Bộ phận chấm công bằng máy khuôn mặt, không phân ca trước. Hệ thống suy ca của cả kíp từ lượt quẹt; người xác
            nhận chốt lại theo ca kíp báo, trong ngày hoặc hôm sau.
          </p>
          <p className="text-xs text-gray-400 mt-0.5 tabular-nums">
            {bang?.nguoi_xac_nhan.length ? `Người xác nhận: ${bang.nguoi_xac_nhan.join(', ')} · ` : ''}
            {bangQ.dataUpdatedAt
              ? `cập nhật lúc ${new Date(bangQ.dataUpdatedAt).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })}, tự làm mới mỗi phút`
              : 'đang tải…'}
            {bangQ.isFetching && <Loader2 size={11} className="inline animate-spin ml-1 align-[-2px]" />}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setDen(addDaysStr(den, -SO_NGAY))}
            className="p-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 min-h-[40px] min-w-[40px] flex items-center justify-center"
            title={`${SO_NGAY} ngày trước`}
            aria-label={`${SO_NGAY} ngày trước`}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            onClick={() => setDen(homNay)}
            disabled={den === homNay}
            className="px-3 py-1.5 rounded-lg text-sm border min-h-[40px] bg-white text-gray-700 border-gray-300 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-default"
          >
            Tới hôm nay
          </button>
          <button
            onClick={() => setDen(addDaysStr(den, SO_NGAY) > homNay ? homNay : addDaysStr(den, SO_NGAY))}
            disabled={den >= homNay}
            className="p-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 min-h-[40px] min-w-[40px] flex items-center justify-center disabled:opacity-50 disabled:cursor-default"
            title={`${SO_NGAY} ngày sau`}
            aria-label={`${SO_NGAY} ngày sau`}
          >
            <ChevronRight size={16} />
          </button>
          <button
            onClick={() => bangQ.refetch()}
            className="p-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 min-h-[40px] min-w-[40px] flex items-center justify-center"
            title="Tải lại"
            aria-label="Tải lại"
          >
            <RefreshCw size={16} className={bangQ.isFetching ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      <LuatChamCongMay ca={bang?.ca ?? []} tenBoPhan={TEN_BO_PHAN} />

      <PageState
        loading={bangQ.isLoading}
        error={bangQ.isError ? bangQ.error : undefined}
        onRetry={() => bangQ.refetch()}
        empty={!!bang && bang.kip.length === 0}
        emptyText={`${TEN_BO_PHAN} chưa có kíp nào đang hoạt động.`}
      >
        {bang && (
          <>
            {/* Lưới kíp × ngày */}
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between flex-wrap gap-2">
                <h2 className="font-semibold text-gray-800">
                  Ca của kíp · {fmtDate(tu)} – {fmtDate(den)}
                </h2>
                <span className="text-xs text-gray-500">
                  {soCho > 0 ? <><b className="text-amber-700">{soCho}</b> ô chờ xác nhận</> : 'Không còn ô nào chờ xác nhận'}
                </span>
              </div>
              <div className="overflow-x-auto" ref={luoiRef}>
                <table className="w-full text-sm min-w-[760px] table-fixed">
                  <thead>
                    <tr className="bg-gray-50 text-gray-600">
                      <th className="text-left px-3 py-2 font-medium w-32 sticky left-0 z-10 bg-gray-50">Kíp</th>
                      {ngays.map(ngay => (
                        <th key={ngay} className={`px-2 py-2 font-medium text-center tabular-nums ${ngay === homNay ? 'text-emerald-800' : ''}`}>
                          <div>{thuCua(ngay)} {fmtDateShort(ngay)}</div>
                          {ngay === homNay && <div className="text-[11px] font-normal">hôm nay</div>}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {bang.kip.map(kip => (
                      <tr key={kip.id} className="border-t border-gray-100 align-top">
                        <td className="px-3 py-2 sticky left-0 z-10 bg-white">
                          <div className="font-medium text-gray-900">{kip.name}</div>
                          <div className="text-xs text-gray-500 inline-flex items-center gap-1">
                            <Users size={12} /> {thanhVienNgay(bang.thanh_vien, kip.id, den).length} người
                          </div>
                        </td>
                        {ngays.map(ngay => {
                          const o = oKip.get(khoa(kip.id, ngay))!
                          const active = dangChon?.teamId === kip.id && dangChon.ngay === ngay
                          return (
                            <td key={ngay} className="px-1.5 py-1.5">
                              <OKipNut o={o} ca={bang.ca} active={active} onClick={() => setChon({ teamId: kip.id, ngay })} />
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="px-4 py-2.5 border-t border-gray-100 text-xs text-gray-500 flex items-start gap-1.5">
                <Info size={13} className="mt-0.5 shrink-0" />
                <span>
                  Ca đã xác nhận là mốc để hệ thống suy những ngày sau, và được áp vào bảng công ở lần nạp máy chấm công kế
                  tiếp. Ô vàng = hệ thống đã có gợi ý hoặc kíp đã quẹt máy nhưng chưa ai xác nhận.
                </span>
              </div>
            </div>

            {oDangChon && (
              <ChiTietOKip key={khoa(oDangChon.kip.id, oDangChon.ngay)} o={oDangChon} bang={bang} homNay={homNay} />
            )}
          </>
        )}
      </PageState>
    </div>
  )
}

// ============================================================================
// Ô trong lưới
// ============================================================================

function OKipNut({ o, ca, active, onClick }: { o: OKip; ca: BangCaKip['ca']; active: boolean; onClick: () => void }) {
  const n = o.n
  const xn = daXacNhan(n)
  const nhan = xn
    ? tenCaNgay(n!.confirmed_shift_id, n!.confirmed_shift2_id, n!.confirmed_off, ca)
    : coGoiY(n) ? tenCaNgay(n!.suggested_shift_id, n!.suggested_shift2_id, n!.suggested_off, ca) : '—'
  const phu = xn
    ? `bởi ${n!.confirmed_by_name ?? '—'}`
    : coGoiY(n)
      ? (n!.suggested_sure ? 'gợi ý · chắc' : 'gợi ý · chưa chắc')
      : o.soCoPhien > 0 ? 'chưa có gợi ý' : ''
  const nen = {
    da_xac_nhan: 'bg-emerald-50 border-emerald-200',
    cho_xac_nhan: 'bg-amber-50 border-amber-200',
    chua_co: 'bg-white border-gray-200',
    truoc_bat_dau: 'bg-gray-50 border-gray-200',
  }[o.trangThai]
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      aria-label={`${o.kip.name} ${fmtDate(o.ngay)}: ${nhan}, ${CA_KIP_TRANG_THAI_LABELS[o.trangThai]}`}
      className={`w-full min-h-[76px] text-left rounded-lg border px-2 py-1.5 transition-colors hover:border-emerald-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${nen} ${active ? 'ring-2 ring-emerald-600' : ''}`}
    >
      <div className={`font-medium leading-tight ${nhan === '—' ? 'text-gray-400' : 'text-gray-900'}`}>
        {xn && <CircleCheck size={13} className="inline text-emerald-700 mr-1 align-[-2px]" />}
        {nhan}
      </div>
      {phu && <div className="text-[11px] text-gray-500 mt-0.5 leading-tight">{phu}</div>}
      {o.soCoPhien > 0 && (
        <div className="text-[11px] text-gray-500 mt-0.5 tabular-nums">{o.soCoPhien}/{o.soThanhVien} có dòng công</div>
      )}
    </button>
  )
}

// ============================================================================
// Chi tiết một kíp × ngày: gợi ý, xác nhận, thành viên, nhật ký
// ============================================================================

function ChiTietOKip({ o, bang, homNay }: { o: OKip; bang: BangCaKip; homNay: string }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const n = o.n
  const xn = daXacNhan(n)
  const goiY = coGoiY(n)
  const [caChon, setCaChon] = useState<string | undefined>(undefined)
  const [ca2Chon, setCa2Chon] = useState<string | undefined>(undefined)
  const [ghiChu, setGhiChu] = useState('')

  const nhatKyQ = useQuery({
    queryKey: ['ca-kip-nhat-ky', o.kip.id, o.ngay],
    queryFn: () => caKipService.nhatKy(o.kip.id, o.ngay),
    staleTime: 30_000,
  })

  const lamMoi = () => {
    qc.invalidateQueries({ queryKey: ['ca-kip-bang'] })
    qc.invalidateQueries({ queryKey: ['ca-kip-nhat-ky', o.kip.id, o.ngay] })
  }
  const xacNhanM = useMutation({
    mutationFn: caKipService.xacNhan,
    onSuccess: () => {
      message.success(`Đã xác nhận ca của ${o.kip.name} ngày ${fmtDate(o.ngay)}`)
      setCaChon(undefined)
      setCa2Chon(undefined)
      setGhiChu('')
      lamMoi()
    },
    onError: (e) => message.error(dichLoiCaKip(e, 'Xác nhận thất bại')),
  })
  const boM = useMutation({
    mutationFn: () => caKipService.boXacNhan(o.kip.id, o.ngay),
    onSuccess: () => { message.success('Đã bỏ xác nhận'); lamMoi() },
    onError: (e) => message.error(dichLoiCaKip(e, 'Bỏ xác nhận thất bại')),
  })
  const dangGui = xacNhanM.isPending || boM.isPending

  const xacNhanGoiY = () => xacNhanM.mutate({
    teamId: o.kip.id, ngay: o.ngay, shiftId: n?.suggested_shift_id ?? null, shift2Id: n?.suggested_shift2_id ?? null,
    nghi: !!n?.suggested_off, ghiChu,
  })
  const xacNhanCaChon = () => {
    if (!caChon) return
    const nghi = caChon === NGHI
    xacNhanM.mutate({
      teamId: o.kip.id, ngay: o.ngay, shiftId: nghi ? null : caChon, shift2Id: nghi ? null : ca2Chon ?? null, nghi, ghiChu,
    })
  }
  const doiCaChon = (v: string | undefined) => {
    setCaChon(v)
    // ca thứ 2 không còn ghép được với ca vừa đổi → bỏ
    if (ca2Chon && (!v || v === NGHI || !haiCaHopLe(v, ca2Chon, bang.ca))) setCa2Chon(undefined)
  }

  const nhanCa = (c: BangCaKip['ca'][number]) => `${c.name} · ${c.start_time.slice(0, 5)}–${c.end_time.slice(0, 5)}`
  const luaChonCa = [
    ...bang.ca.map(c => ({ value: c.id, label: nhanCa(c) })),
    { value: NGHI, label: 'Nghỉ (cả kíp không làm)' },
  ]
  // Ca thứ 2 trong ngày: chỉ những ca ghép được với ca đã chọn (cách ≥ 4 giờ, vd Ca 1 + Ca 3)
  const luaChonCa2 = caChon && caChon !== NGHI
    ? bang.ca.filter(c => haiCaHopLe(caChon, c.id, bang.ca)).map(c => ({ value: c.id, label: nhanCa(c) }))
    : []

  // Thành viên + dòng công ngày này
  const thanhVien = useMemo(() => {
    const tv = thanhVienNgay(bang.thanh_vien, o.kip.id, o.ngay)
    const phien = new Map<string, PhienCong[]>()
    for (const p of bang.phien) {
      if (p.date !== o.ngay) continue
      if (!phien.has(p.employee_id)) phien.set(p.employee_id, [])
      phien.get(p.employee_id)!.push(p)
    }
    return tv
      .map(t => ({ t, ds: phien.get(t.employee_id) ?? [] }))
      .sort((a, b) => {
        const va = a.ds[0]?.check_in_time ?? a.ds[0]?.check_out_time ?? '9'
        const vb = b.ds[0]?.check_in_time ?? b.ds[0]?.check_out_time ?? '9'
        return va === vb ? a.t.full_name.localeCompare(b.t.full_name, 'vi') : va.localeCompare(vb)
      })
  }, [bang, o.kip.id, o.ngay])
  const soChoXacNhan = thanhVien.filter(({ ds }) => ds.some(choXacNhan)).length
  // Thiếu lượt quẹt của các thành viên kíp ngày này (bộ nạp đếm theo tháng) — không tính theo ca kíp
  const tlNgay = useThieuLuotNgay(o.ngay)
  const tlKip = useMemo(() => {
    const ids = new Set(thanhVien.map(x => x.t.employee_id))
    return tlNgay.dong.filter(d => ids.has(d.tl.employee_id))
  }, [tlNgay.dong, thanhVien])
  const tlTheoNguoi = useMemo(() => new Map(tlKip.map(d => [d.tl.employee_id, d])), [tlKip])
  const soThieuLuot = new Set(tlKip.filter(d => d.lan != null).map(d => d.tl.employee_id)).size

  const chiTiet = n?.suggested_detail
  const tuongLai = o.ngay > homNay

  // Tô màu người cần chú ý. Trước luật 7: người KHÔNG có dòng công trong ngày kíp đi làm (≥ nửa kíp có dòng, kíp không xác
  // nhận nghỉ) → vàng, hỏi lại ca trưởng. Từ ngày luật 7, bộ nạp đã tự xét (đơn nghỉ, máy không ghi được, chưa đăng ký mặt…)
  // → chỉ theo dữ liệu thiếu lượt quẹt, không tự đoán thêm.
  const kipDiLam = o.ngay < LUAT_XEP_CA.thieuLuotTuNgay && !tuongLai && o.soCoPhien > 0
    && o.soCoPhien * 2 >= o.soThanhVien && !(xn && n?.confirmed_off)
  const mucTheoNguoi = new Map(thanhVien.map(({ t, ds }): [string, MucChuY | null] => {
    const tl = tlTheoNguoi.get(t.employee_id)
    const ms = ds.map(mucPhien)
    return [t.employee_id,
      ms.includes('xu_ly') || tl?.canLam ? 'xu_ly'
        : ms.includes('soat') || (!ds.length && !tl && kipDiLam) ? 'soat' : null]
  }))
  const soCanSoat = [...mucTheoNguoi.values()].filter(m => m === 'soat').length
  const coMuc = (m: MucChuY) => [...mucTheoNguoi.values()].includes(m)

  return (
    <div className="bg-white rounded-xl border border-gray-200">
      <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between flex-wrap gap-2">
        <h2 className="font-semibold text-gray-900">
          {o.kip.name} · {thuCua(o.ngay)} {fmtDate(o.ngay)}
        </h2>
        <EnumTag value={o.trangThai} labels={CA_KIP_TRANG_THAI_LABELS} colors={CA_KIP_TRANG_THAI_COLORS} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 p-4">
        {/* Gợi ý của hệ thống */}
        <section className="rounded-lg border border-gray-200 p-3">
          <div className="text-xs font-medium uppercase tracking-wide text-gray-500">Hệ thống suy</div>
          {goiY ? (
            <div className="mt-1 text-base font-semibold text-gray-900">
              {tenCaNgay(n!.suggested_shift_id, n!.suggested_shift2_id, n!.suggested_off, bang.ca)}
              <span className={`ml-2 text-xs font-medium px-2 py-0.5 rounded-full ${n!.suggested_sure ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                {n!.suggested_sure ? 'chắc' : 'chưa chắc'}
              </span>
            </div>
          ) : (
            <div className="mt-1 text-sm text-gray-500">Chưa có gợi ý cho ngày này.</div>
          )}
          {/* Lý do do bộ suy viết đã gồm "x/y người khớp …" — chỉ tự ghép số khi dòng cũ không có lý do */}
          {n?.suggested_reason ? (
            <div className="text-sm text-gray-600 mt-1">{n.suggested_reason}</div>
          ) : goiY && chiTiet?.so_co_phien != null && (
            <div className="text-sm text-gray-600 mt-1 tabular-nums">
              {chiTiet.so_khop ?? 0}/{chiTiet.so_co_phien} người có phiên khớp ca này
              {chiTiet.so_lech ? ` · ${chiTiet.so_lech} người lệch` : ''}
            </div>
          )}
          {/* Gợi ý đếm phiên trên MÁY, bảng dưới đếm dòng công trên ERP — lệch khi lượt quẹt chưa được ghi vào ERP */}
          {chiTiet?.so_co_phien != null && chiTiet.so_co_phien > o.soCoPhien && (
            <div className="text-xs text-amber-800 mt-1 tabular-nums">
              Máy chấm công có phiên của {chiTiet.so_co_phien} người, ERP hiện mới có dòng công của {o.soCoPhien} người.
            </div>
          )}
          {!!chiTiet?.xep_hang?.length && (
            <div className="mt-2 text-xs text-gray-500">
              Các ca đã thử (điểm càng cao càng sát giờ quẹt của cả kíp):{' '}
              {chiTiet.xep_hang.map((g, i) => (
                <span key={g.ca} className="tabular-nums">
                  {i > 0 && ' · '}{g.ten} {fmtNum(g.diem, 1)} điểm
                </span>
              ))}
            </div>
          )}
          {n?.suggested_at && <div className="text-[11px] text-gray-400 mt-2">Suy lúc {fmtDateTime(n.suggested_at)}</div>}
        </section>

        {/* Xác nhận */}
        <section className="rounded-lg border border-gray-200 p-3">
          <div className="text-xs font-medium uppercase tracking-wide text-gray-500">Xác nhận</div>
          {xn ? (
            <div className="mt-1">
              <div className="text-base font-semibold text-emerald-800 flex items-center gap-1.5">
                <CircleCheck size={16} /> {tenCaNgay(n!.confirmed_shift_id, n!.confirmed_shift2_id, n!.confirmed_off, bang.ca)}
              </div>
              <div className="text-sm text-gray-600 mt-0.5">
                {n!.confirmed_by_name ?? '—'} xác nhận lúc {fmtDateTime(n!.confirmed_at)}
              </div>
              {n!.confirm_note && <div className="text-sm text-gray-600 mt-0.5">Ghi chú: {n!.confirm_note}</div>}
            </div>
          ) : (
            <div className="mt-1 text-sm text-gray-500">Chưa ai xác nhận.</div>
          )}

          {tuongLai ? (
            <div className="mt-3 text-sm text-gray-500">Ngày chưa tới, chưa xác nhận được.</div>
          ) : (
            <div className="mt-3 space-y-2">
              {!xn && goiY && (
                <button
                  onClick={xacNhanGoiY}
                  disabled={dangGui}
                  className="w-full sm:w-auto px-3 py-2 rounded-lg text-sm font-medium bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-60 min-h-[40px]"
                >
                  Xác nhận đúng: {tenCaNgay(n!.suggested_shift_id, n!.suggested_shift2_id, n!.suggested_off, bang.ca)}
                </button>
              )}
              <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
                <Select
                  value={caChon}
                  onChange={doiCaChon}
                  options={luaChonCa}
                  placeholder={xn ? 'Đổi sang ca khác…' : goiY ? 'Hoặc chọn ca khác…' : 'Chọn ca của kíp…'}
                  allowClear
                  className="sm:min-w-[260px]"
                  aria-label="Chọn ca của kíp"
                />
                {luaChonCa2.length > 0 && (
                  <Select
                    value={ca2Chon}
                    onChange={setCa2Chon}
                    options={luaChonCa2}
                    placeholder="+ Ca thứ 2 trong ngày (nếu kíp làm 2 ca)"
                    allowClear
                    className="sm:min-w-[260px]"
                    aria-label="Ca thứ 2 trong ngày"
                  />
                )}
                <button
                  onClick={xacNhanCaChon}
                  disabled={!caChon || dangGui}
                  className="px-3 py-2 rounded-lg text-sm font-medium border border-emerald-700 text-emerald-800 bg-white hover:bg-emerald-50 disabled:opacity-50 min-h-[40px] whitespace-nowrap"
                >
                  {xn ? 'Đổi ca' : 'Xác nhận ca đã chọn'}
                </button>
              </div>
              <Input.TextArea
                value={ghiChu}
                onChange={e => setGhiChu(e.target.value)}
                autoSize={{ minRows: 1, maxRows: 3 }}
                maxLength={300}
                placeholder="Ghi chú (không bắt buộc), vd: tổ trưởng báo kíp đổi ca"
                aria-label="Ghi chú xác nhận"
              />
              {xn && (
                <Popconfirm
                  title="Bỏ xác nhận ca của kíp ngày này?"
                  description="Hệ thống sẽ quay về tự suy cho ngày này."
                  okText="Bỏ xác nhận"
                  cancelText="Giữ"
                  onConfirm={() => boM.mutate()}
                >
                  <button
                    disabled={dangGui}
                    className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-red-700 disabled:opacity-50"
                  >
                    <Undo2 size={14} /> Bỏ xác nhận
                  </button>
                </Popconfirm>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Thành viên + giờ quẹt */}
      <div className="px-4 pb-4">
        <div className="text-sm font-semibold text-gray-800 mb-2">
          Thành viên kíp ngày này · {o.soCoPhien}/{o.soThanhVien} người có dòng công
          {soChoXacNhan > 0 && (
            <> · <b className="font-bold text-red-700">{soChoXacNhan} người chờ xác nhận</b> (tô đỏ bên dưới)</>
          )}
          {soThieuLuot > 0 && (
            <> · <b className="font-bold text-red-700">{soThieuLuot} người thiếu lượt quẹt</b> (xử lý riêng, khung dưới)</>
          )}
          {soCanSoat > 0 && (
            <> · <span className="text-amber-800">{soCanSoat} người cần soát lại</span> (tô vàng)</>
          )}
        </div>
        {(coMuc('xu_ly') || coMuc('soat')) && (
          <div className="flex flex-wrap gap-x-5 gap-y-1 mb-2 text-xs text-gray-600">
            {coMuc('xu_ly') && (
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className={`inline-block w-3.5 h-3.5 rounded-sm border border-l-4 ${MAU_CHU_Y.xu_ly.o}`} />
                Đỏ, in đậm: phải xác nhận / xử lý mới tính công
              </span>
            )}
            {coMuc('soat') && (
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className={`inline-block w-3.5 h-3.5 rounded-sm border border-l-4 ${MAU_CHU_Y.soat.o}`} />
                Vàng: máy đã chốt mà thiếu lượt ra, hoặc kíp đi làm mà người đó không quẹt — hỏi lại ca trưởng
              </span>
            )}
          </div>
        )}
        {tlNgay.error ? (
          <div className="mb-2"><PageState error={tlNgay.error} onRetry={tlNgay.refetch} minHeight={60} /></div>
        ) : tlKip.length > 0 && (
          <div className="mb-2"><KhoiThieuLuotNgay may={tlNgay.may} dong={tlKip} /></div>
        )}
        <div className="overflow-x-auto rounded-lg border border-gray-200">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="bg-gray-50 text-gray-600 text-left">
                <th className="px-3 py-2 font-medium border-l-4 border-l-transparent">Người</th>
                <th className="px-3 py-2 font-medium">Vào</th>
                <th className="px-3 py-2 font-medium">Ra</th>
                <th className="px-3 py-2 font-medium">Công</th>
                <th className="px-3 py-2 font-medium">Tình trạng</th>
              </tr>
            </thead>
            <tbody>
              {thanhVien.map(({ t, ds }) => {
                const muc = mucTheoNguoi.get(t.employee_id) ?? null
                const tl = tlTheoNguoi.get(t.employee_id)
                return (
                  <tr key={t.employee_id} className={`border-t border-gray-100 align-top ${muc ? MAU_CHU_Y[muc].dong : ''}`}>
                    <td className={`px-3 py-2 whitespace-nowrap border-l-4 ${muc ? `${MAU_CHU_Y[muc].vach} ${MAU_CHU_Y[muc].chu}` : 'border-l-transparent text-gray-900'} ${muc === 'xu_ly' ? 'font-bold' : 'font-medium'}`}>
                      {t.full_name}
                    </td>
                    {ds.length === 0 ? (
                      tl
                        ? <td colSpan={4} className={`px-3 py-2 ${tl.canLam ? `font-bold ${MAU_CHU_Y.xu_ly.chu}` : 'text-gray-600'}`}>{nhanThieuLuotNgan(tl)}</td>
                        : muc === 'soat'
                          ? (
                            <td colSpan={4} className={`px-3 py-2 ${MAU_CHU_Y.soat.chu}`}>
                              {o.ngay === homNay ? 'Chưa có lượt quẹt nào hôm nay' : 'Không có lượt quẹt nào ngày này'}
                              {' '}— kíp có đi làm, hỏi lại ca trưởng (nghỉ, quên quẹt hay chưa có mã trên máy)
                            </td>
                          )
                          : <td colSpan={4} className="px-3 py-2 text-gray-400">Chưa có dòng công ngày này</td>
                    ) : (
                      <>
                        <td className="px-3 py-2 tabular-nums whitespace-nowrap">
                          {ds.map((p, i) => <div key={i} className={dam(p) ? 'font-bold text-gray-900' : undefined}><OGio ts={p.check_in_time} ngay={o.ngay} muc={mucPhien(p)} /></div>)}
                        </td>
                        <td className="px-3 py-2 tabular-nums whitespace-nowrap">
                          {ds.map((p, i) => <div key={i} className={dam(p) ? 'font-bold text-gray-900' : undefined}><OGio ts={p.check_out_time} ngay={o.ngay} muc={mucPhien(p)} /></div>)}
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {ds.map((p, i) => (
                            <div key={i} className={dam(p) ? 'font-bold text-gray-900' : undefined}>
                              {p.shift_id ? `${tenCa(p.shift_id, false, bang.ca)} · ${fmtNum(p.work_units, 2)} công` : 'Chưa chốt'}
                              {p.late_minutes ? <span className="text-amber-700"> · trễ {phutVN(p.late_minutes)}</span> : null}
                              {p.early_leave_minutes ? <span className="text-amber-700"> · về sớm {phutVN(p.early_leave_minutes)}</span> : null}
                            </div>
                          ))}
                        </td>
                        <td className="px-3 py-2">
                          {ds.map((p, i) => {
                            const g = tachGhiChu(p)
                            const mp = mucPhien(p)
                            return (
                              <div key={i} className="leading-snug">
                                <div className={mp === 'xu_ly' ? `font-bold ${MAU_CHU_Y.xu_ly.chu}` : 'text-gray-800'}>
                                  {g.trangThai}
                                  {mp === 'soat' && (
                                    <span className="ml-1.5 inline-block rounded px-1.5 py-px align-middle text-[11px] font-semibold bg-amber-200 text-amber-900">
                                      Thiếu lượt ra
                                    </span>
                                  )}
                                </div>
                                {g.lyDo && <div className={`text-xs ${mp ? 'text-gray-700' : 'text-gray-500'}`}>{g.lyDo}</div>}
                              </div>
                            )
                          })}
                        </td>
                      </>
                    )}
                  </tr>
                )
              })}
              {thanhVien.length === 0 && (
                <tr><td colSpan={5} className="px-3 py-4 text-center text-gray-500">Kíp không có thành viên nào trong ngày này.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Nhật ký */}
      <div className="px-4 pb-4">
        <div className="text-sm font-semibold text-gray-800 mb-2 flex items-center gap-1.5">
          <History size={14} /> Nhật ký xác nhận
        </div>
        {nhatKyQ.isError ? (
          <PageState error={nhatKyQ.error} onRetry={() => nhatKyQ.refetch()} minHeight={80} />
        ) : nhatKyQ.isLoading ? (
          <div className="text-sm text-gray-400">Đang tải…</div>
        ) : !nhatKyQ.data?.length ? (
          <div className="text-sm text-gray-500">Chưa có lần xác nhận nào.</div>
        ) : (
          <ul className="space-y-1 text-sm">
            {nhatKyQ.data.map((l, i) => (
              <li key={i} className="text-gray-700">
                <span className="text-gray-500 tabular-nums">{fmtDateTime(l.at)}</span>{' · '}
                <b>{l.by_name ?? '—'}</b>{' '}
                {l.action === 'xac_nhan'
                  ? <>xác nhận <b>{tenCaNgay(l.shift_id, l.shift2_id, l.is_off, bang.ca)}</b></>
                  : <>bỏ xác nhận ({tenCaNgay(l.shift_id, l.shift2_id, l.is_off, bang.ca)})</>}
                {l.action === 'xac_nhan' && (l.suggested_shift_id || l.suggested_off) && (
                  (l.suggested_shift_id === l.shift_id && (l.suggested_shift2_id ?? null) === (l.shift2_id ?? null)
                    && !!l.suggested_off === !!l.is_off)
                    ? <span className="text-gray-500"> — đúng gợi ý</span>
                    : <span className="text-amber-700"> — khác gợi ý ({tenCaNgay(l.suggested_shift_id, l.suggested_shift2_id, l.suggested_off, bang.ca)})</span>
                )}
                {l.note && <span className="text-gray-500"> · {l.note}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
