// ============================================================================
// MÁY CHẤM CÔNG KHUÔN MẶT — trạng thái trạm + ghép mã + bỏ lượt thử + xác nhận từng người
// File: src/features/attendance/MayChamCongPage.tsx · route /attendance/mcc
// ============================================================================
// Trạm ở nhà máy đọc máy chấm công 5 phút/lần, đẩy lượt quẹt lên ERP rồi gọi hàm máy chủ mcc-nap tính công (owner duyệt
// 26/12/2026). Trang này thay cho việc sửa tay bộ nạp: Hành chính ghép mã mới với nhân viên, bỏ qua mã quản trị / mã thử,
// đánh dấu mã cũ, bỏ lượt quẹt thử, xác nhận "hoàn thành ca" / "về sớm thật" / "giờ vào thật" của từng người, và xem trạm còn
// đọc máy không.
// Mọi thay đổi có hiệu lực ở lần tính công kế tiếp (≤ 5 phút) hoặc khi bấm "Tính công ngay". Quyền do DB quyết
// (useCaKipMe = người xác nhận ca kíp). Dữ liệu + nhãn: src/services/mccService.ts (một nguồn).
// ============================================================================

import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { App, Input, Modal, Popconfirm, Radio, Select, Table, Tabs } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { AlertTriangle, CalendarCheck, Eye, History, Loader2, Play, RefreshCw, ScanFace, Undo2 } from 'lucide-react'
import PageState from '../../components/common/PageState'
import EnumTag from '../../components/common/EnumTag'
import { LimitNotice, stdPagination } from '../../components/common/tableDefaults'
import { useCaKipMe } from '../../hooks/useCaKipMe'
import { useDebounce } from '../../hooks/useDebounce'
import { LUAT_XEP_CA, thoiLuong } from '../../lib/xepCaMayChamCong'
import {
  dichLoiMcc, laXacNhanChotCa, maCanXem, mccDangChayThu, mccService, MCC_DOC_COLORS, MCC_DOC_LABELS, MCC_NAP_COLORS, MCC_NAP_LABELS, MCC_NHAT_KY_LOAI_COLORS,
  MCC_NHAT_KY_LOAI_LABELS, MCC_NHAT_KY_SUA_LABELS, MCC_XAC_NHAN_COLORS, MCC_XAC_NHAN_LABELS, trangThaiDocMay,
} from '../../services/mccService'
import type { MccKetQuaTinh, MccKieuXacNhan, MccLuot, MccMa, MccNhanVienChon, MccNhatKy, MccThietBi, MccXacNhan } from '../../services/mccService'
import ThieuLuotQuetPanel from './ThieuLuotQuet'
import { NutLenhMa, NutThemLenMay, TabLenhMay, useLenhMay } from './LenhMayChamCong'
import { addDaysStr, todayVN } from '../../utils/dateVN'
import { fmtDate, fmtDateTime, fmtNum } from '../../utils/format'

const GIOI_HAN_LUOT = 3000
const GIOI_HAN_NK = 300

const gioGiay = (ts: string) => new Date(ts).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false })
function truoc(ts: string | null | undefined): string {
  if (!ts) return ''
  const phut = Math.round((Date.now() - Date.parse(ts)) / 60_000)
  if (phut < 1) return 'vừa xong'
  if (phut < 60) return `${phut} phút trước`
  const gio = Math.floor(phut / 60)
  return gio < 48 ? `${gio} giờ ${phut % 60 ? `${phut % 60} phút ` : ''}trước` : `${Math.floor(gio / 24)} ngày trước`
}

type LocMa = 'can_xem' | 'da_ghep' | 'bo_qua' | 'chua_ghep' | 'tat_ca'

export default function MayChamCongPage() {
  const meQ = useCaKipMe()
  const duoc = !!meQ.data?.xac_nhan
  const { message } = App.useApp()
  const qc = useQueryClient()

  const tbQ = useQuery({ queryKey: ['mcc-thiet-bi'], queryFn: mccService.thietBi, enabled: duoc, refetchInterval: 60_000, staleTime: 20_000 })
  const tb: MccThietBi | undefined = tbQ.data?.find(d => d.active) ?? tbQ.data?.[0]
  const may = tb?.code ?? ''

  const maQ = useQuery({ queryKey: ['mcc-ma', may], queryFn: () => mccService.ma(may), enabled: !!may, staleTime: 30_000 })
  const lenhMay = useLenhMay(may)
  const [tab, setTab] = useState('ma')
  const [ketQua, setKetQua] = useState<(MccKetQuaTinh & { chayKho: boolean; choXoa: boolean }) | null>(null)

  const tinhM = useMutation({
    mutationFn: (o: { chayKho: boolean; choXoa?: boolean }) => mccService.tinhCong(may, o),
    onSuccess: (kq, o) => {
      setKetQua({ ...kq, chayKho: o.chayKho, choXoa: !!o.choXoa })
      if (!o.chayKho) {
        qc.invalidateQueries({ queryKey: ['mcc-thiet-bi'] })
        qc.invalidateQueries({ queryKey: ['mcc-nhat-ky'] })
        message.success(`Đã tính công: ${MCC_NAP_LABELS[kq.ket_qua] ?? kq.ket_qua}`)
      }
    },
    onError: (e) => message.error(dichLoiMcc(e, 'Không tính công được')),
  })

  if (meQ.isLoading) return <div className="p-6"><PageState loading /></div>
  if (meQ.isError) return <div className="p-6"><PageState error={meQ.error} onRetry={() => meQ.refetch()} /></div>
  if (!duoc) {
    return (
      <div className="w-full p-6 max-w-3xl mx-auto">
        <div className="bg-white rounded-xl border border-gray-200 p-6 text-center">
          <ScanFace className="mx-auto text-gray-400" size={28} />
          <div className="mt-2 font-semibold text-gray-900">Bạn chưa được cấp quyền xem máy chấm công</div>
          <div className="text-sm text-gray-500 mt-1">Quyền này đi cùng quyền xác nhận ca kíp — liên hệ quản trị ERP.</div>
        </div>
      </div>
    )
  }
  if (tbQ.isLoading || tbQ.isError || !tb) {
    return (
      <div className="p-6">
        <PageState loading={tbQ.isLoading} error={tbQ.error} onRetry={() => tbQ.refetch()} empty={!tb} emptyText="Chưa khai báo máy chấm công nào trên ERP" />
      </div>
    )
  }

  const canXem = (maQ.data ?? []).filter(m => maCanXem(m, tb.department_code)).length
  const soLenhCho = lenhMay.dangCho.size
  const dangChay = tinhM.isPending
  const thu = mccDangChayThu(tb)   // chạy thử song song → trang chỉ để xem

  return (
    <div className="w-full p-4 sm:p-6 max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
            <ScanFace className="text-emerald-700" size={22} /> Máy chấm công · {tb.ten}
          </h1>
          <p className="text-sm text-gray-500 mt-0.5 max-w-3xl">
            Trạm ở nhà máy đọc máy 5 phút/lần, ERP tự tính công cho bộ phận {tb.department_code} từ {fmtDate(tb.ngay_bat_dau)}.
            Ghép mã mới, bỏ lượt quẹt thử, xác nhận từng người ở đây — có hiệu lực ở lần tính kế tiếp hoặc khi bấm “Tính công ngay”.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => { tbQ.refetch(); maQ.refetch(); qc.invalidateQueries({ queryKey: ['mcc-luot'] }); qc.invalidateQueries({ queryKey: ['mcc-nhat-ky'] }); qc.invalidateQueries({ queryKey: ['mcc-xac-nhan'] }) }}
            className="p-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 min-h-[40px] min-w-[40px] flex items-center justify-center"
            title="Tải lại" aria-label="Tải lại"
          >
            <RefreshCw size={16} className={tbQ.isFetching ? 'animate-spin' : ''} />
          </button>
          <button
            onClick={() => tinhM.mutate({ chayKho: true })}
            disabled={dangChay}
            className="px-3 py-1.5 rounded-lg text-sm border min-h-[40px] bg-white text-gray-700 border-gray-300 hover:bg-gray-50 disabled:opacity-50 inline-flex items-center gap-1.5"
            title="Tính thử, xem sẽ thêm / sửa / xoá gì — không ghi"
          >
            <Eye size={15} /> Xem trước
          </button>
          {thu ? (
            <button disabled title="Đang chạy thử song song với bộ nạp cũ — mở khi chuyển chính thức"
              className="px-3 py-1.5 rounded-lg text-sm min-h-[40px] bg-emerald-700 text-white opacity-50 inline-flex items-center gap-1.5 cursor-not-allowed">
              <Play size={15} /> Tính công ngay
            </button>
          ) : (
            <Popconfirm
              title="Tính công ngay?"
              description="Dùng lượt quẹt đã về ERP, ghi bảng công như lần tính tự động."
              okText="Tính" cancelText="Thôi"
              onConfirm={() => tinhM.mutate({ chayKho: false })}
            >
              <button
                disabled={dangChay}
                className="px-3 py-1.5 rounded-lg text-sm min-h-[40px] bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {dangChay ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />} Tính công ngay
              </button>
            </Popconfirm>
          )}
        </div>
      </div>

      {thu && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <b>Đang chạy thử song song với bộ nạp cũ — trang này tạm chỉ để xem.</b> Bộ nạp cũ vẫn ghi công; dữ liệu của nó được chép
          sang đây 5 phút/lần nên ghép mã, bỏ lượt, xác nhận làm lúc này sẽ bị ghi đè. Khi bộ mới khớp hoàn toàn với bộ cũ, trạm
          chuyển chính thức và các nút sửa tự mở. “Xem trước” vẫn dùng được (không ghi gì).
        </div>
      )}

      <TheTrangThai tb={tb} canXem={canXem} onXemMa={() => setTab('ma')}
        onXemTruocXoa={() => tinhM.mutate({ chayKho: true, choXoa: true })} dangChay={dangChay} />

      {ketQua && (
        <KetQuaTinh kq={ketQua} dangChay={dangChay} chiXem={thu} onDong={() => setKetQua(null)}
          onDongYXoa={() => tinhM.mutate({ chayKho: false, choXoa: true })}
          onXemTruocXoa={() => tinhM.mutate({ chayKho: true, choXoa: true })} />
      )}

      <div className="bg-white rounded-xl border border-gray-200 px-4 pb-4">
        <Tabs
          activeKey={tab} onChange={setTab}
          items={[
            { key: 'ma', label: `Mã trên máy${canXem ? ` · ${canXem} cần xem` : ''}`, children: <TabMa tb={tb} maQ={maQ} chiXem={thu} /> },
            { key: 'luot', label: 'Lượt quẹt', children: <TabLuot tb={tb} dsMa={maQ.data ?? []} chiXem={thu} /> },
            { key: 'xn', label: 'Xác nhận từng người', children: <TabXacNhan may={may} dsMa={maQ.data ?? []} chiXem={thu} /> },
            { key: 'tl', label: 'Thiếu lượt quẹt', children: <ThieuLuotQuetPanel may={may} chiXem={thu} /> },
            ...(lenhMay.co ? [{ key: 'lenh', label: `Lệnh gửi máy${soLenhCho ? ` · ${soLenhCho} đang chờ` : ''}`, children: <TabLenhMay may={may} chiXem={thu} /> }] : []),
            { key: 'nk', label: 'Nhật ký', children: <TabNhatKy may={may} /> },
          ]}
        />
      </div>
    </div>
  )
}

// ============================================================================
// Thẻ trạng thái: đọc máy · tính công · việc cần xem
// ============================================================================
function TheTrangThai({ tb, canXem, onXemMa, onXemTruocXoa, dangChay }: {
  tb: MccThietBi; canXem: number; onXemMa: () => void; onXemTruocXoa: () => void; dangChay: boolean
}) {
  const doc = trangThaiDocMay(tb)
  const xoaKhongThay = tb.nap_ket_qua === 'dung' ? (tb.nap_chi_tiet?.xoa_khong_thay ?? []) : []
  const chuaGhep = tb.nap_chi_tiet?.ma_chua_ghep ?? []
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Đọc máy chấm công</span>
          <EnumTag value={doc} labels={MCC_DOC_LABELS} colors={MCC_DOC_COLORS} />
        </div>
        <div className="text-sm text-gray-900">
          Lần đọc được gần nhất: <b className="tabular-nums">{tb.doc_luc ? fmtDateTime(tb.doc_luc) : '—'}</b>
          {tb.doc_luc && <span className="text-gray-500"> · {truoc(tb.doc_luc)}</span>}
        </div>
        {tb.doc_ket_qua === 'loi' && (
          <div className="text-sm text-red-700">Lần gửi {tb.doc_thu_luc ? fmtDateTime(tb.doc_thu_luc) : ''}: không đọc được máy — {tb.doc_thong_diep}</div>
        )}
        <div className="text-xs text-gray-500 tabular-nums">
          Trên máy {fmtNum(tb.so_ma_tren_may)} mã{tb.so_luot_tren_may != null ? ` · ${fmtNum(tb.so_luot_tren_may)} lượt` : ''}{tb.gio_may ? ` · giờ máy ${tb.gio_may.slice(11)}` : ''}
          {tb.tram_may_tinh ? ` · trạm ${tb.tram_may_tinh}` : ''}
        </div>
        {doc !== 'dang_doc' && (
          <div className="text-xs text-amber-800 bg-amber-50 rounded-md px-2 py-1">
            Ca nào chưa thấy lượt ra sẽ CHƯA tự chốt cho tới khi trạm đọc lại được máy (máy tính trạm tắt / mất mạng / máy chấm công tắt).
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Tính công</span>
          <EnumTag value={tb.nap_ket_qua} labels={MCC_NAP_LABELS} colors={MCC_NAP_COLORS} empty="Chưa tính lần nào" />
        </div>
        <div className="text-sm text-gray-900">
          Lần tính gần nhất: <b className="tabular-nums">{tb.nap_luc ? fmtDateTime(tb.nap_luc) : '—'}</b>
          {tb.nap_luc && <span className="text-gray-500"> · {truoc(tb.nap_luc)}</span>}
        </div>
        {tb.nap_thong_diep && <div className="text-xs text-gray-600 line-clamp-3" title={tb.nap_thong_diep}>{tb.nap_thong_diep}</div>}
        {xoaKhongThay.length > 0 && (
          <div className="text-xs text-red-800 bg-red-50 rounded-md px-2 py-1.5 space-y-1">
            <div className="font-semibold flex items-center gap-1"><AlertTriangle size={13} /> Đang dừng: {xoaKhongThay.length} dòng công của máy phải xoá mà không có dòng thay</div>
            <div>Thường do vừa ghép lại mã, bỏ lượt quẹt thử, hoặc người đã nghỉ việc / chuyển bộ phận. Xem trước rồi đồng ý thì máy mới tính tiếp.</div>
            <button onClick={onXemTruocXoa} disabled={dangChay} className="underline font-semibold disabled:opacity-50">Xem trước khi đồng ý</button>
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-1.5">
        <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Cần Hành chính xem</span>
        {canXem === 0 && chuaGhep.length === 0
          ? <div className="text-sm text-emerald-700">Không có mã nào cần xem.</div>
          : (
            <>
              {canXem > 0 && (
                <div className="text-sm text-gray-900">
                  <button onClick={onXemMa} className="font-semibold text-amber-700 underline">{canXem} mã</button> cần ghép / kiểm tra lại người ghép
                </div>
              )}
              {chuaGhep.length > 0 && (
                <div className="text-xs text-gray-600">Mã có lượt quẹt nhưng chưa ghép (không tính công): {chuaGhep.join(', ')}</div>
              )}
            </>
          )}
        <div className="text-xs text-gray-400">Mã mới đăng ký trên máy chỉ được tính công sau khi ghép với hồ sơ nhân viên.</div>
      </div>
    </div>
  )
}

function KetQuaTinh({ kq, dangChay, chiXem, onDong, onDongYXoa, onXemTruocXoa }: {
  kq: MccKetQuaTinh & { chayKho: boolean; choXoa: boolean }; dangChay: boolean; chiXem: boolean
  onDong: () => void; onDongYXoa: () => void; onXemTruocXoa: () => void
}) {
  const xoa = (kq.chi_tiet?.xoa_khong_thay as string[] | undefined) ?? []
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
          {kq.chayKho ? 'Xem trước (chưa ghi)' : 'Kết quả tính công'}
          <EnumTag value={kq.ket_qua} labels={MCC_NAP_LABELS} colors={MCC_NAP_COLORS} />
        </div>
        <button onClick={onDong} className="text-xs text-gray-500 hover:text-gray-800">Đóng</button>
      </div>
      <div className="text-sm text-gray-700">{kq.thong_diep}</div>
      {xoa.length > 0 && (
        <div className="text-sm bg-red-50 text-red-900 rounded-lg p-3 space-y-2">
          <div className="font-semibold">{xoa.length} dòng công của máy sẽ bị XOÁ mà không có dòng thay:</div>
          <ul className="list-disc pl-5 text-xs space-y-0.5">{xoa.map(x => <li key={x}>{x}</li>)}</ul>
          {chiXem ? (
            <div className="text-xs">Đang chạy thử song song — chưa đồng ý xoá / ghi từ ERP được.</div>
          ) : kq.chayKho && kq.choXoa ? (
            <Popconfirm title="Xoá các dòng trên và ghi công?" description="Chỉ đồng ý khi đã chắc (vd vừa ghép lại mã, bỏ lượt quẹt thử)." okText="Đồng ý" cancelText="Thôi" onConfirm={onDongYXoa}>
              <button disabled={dangChay} className="px-3 py-1.5 rounded-lg bg-red-700 text-white text-sm disabled:opacity-50">Đồng ý xoá &amp; ghi công</button>
            </Popconfirm>
          ) : kq.chayKho && (
            <button onClick={onXemTruocXoa} disabled={dangChay} className="px-3 py-1.5 rounded-lg border border-red-300 bg-white text-sm disabled:opacity-50">Xem trước nếu đồng ý xoá</button>
          )}
        </div>
      )}
      <details>
        <summary className="text-xs text-gray-500 cursor-pointer select-none">Chi tiết từng người, từng dòng ({kq.dong.length} dòng)</summary>
        <pre className="mt-2 text-[11px] leading-snug bg-gray-50 rounded-lg p-3 overflow-x-auto max-h-[420px] whitespace-pre-wrap">{kq.dong.join('\n')}</pre>
      </details>
    </div>
  )
}

// ============================================================================
// Tab: mã trên máy
// ============================================================================
function TabMa({ tb, maQ, chiXem }: { tb: MccThietBi; maQ: { data?: MccMa[]; isLoading: boolean; error: unknown; refetch: () => unknown }; chiXem: boolean }) {
  const [loc, setLoc] = useState<LocMa>('can_xem')
  const [tim, setTim] = useState('')
  const timD = useDebounce(tim, 300)
  const [sua, setSua] = useState<MccMa | null>(null)
  const ds = maQ.data ?? []
  const lenhMay = useLenhMay(tb.code)
  const guiMay = lenhMay.co && !chiXem
  const dem = useMemo(() => ({
    can_xem: ds.filter(m => maCanXem(m, tb.department_code)).length,
    da_ghep: ds.filter(m => m.employee_id && !m.bo_qua).length,
    bo_qua: ds.filter(m => m.bo_qua).length,
    chua_ghep: ds.filter(m => !m.employee_id && !m.bo_qua).length,
    tat_ca: ds.length,
  }), [ds, tb.department_code])
  // nhân viên → các mã đang ghép (để hộp ghép báo "đã có mã …", tránh ghép trùng)
  const maCuaNv = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const x of ds) if (x.employee_id && !x.bo_qua) m.set(x.employee_id, [...(m.get(x.employee_id) ?? []), x.ma])
    return m
  }, [ds])
  const locMacDinh: LocMa = loc === 'can_xem' && dem.can_xem === 0 ? 'da_ghep' : loc
  const hien = useMemo(() => {
    const t = timD.trim().toLowerCase()
    return ds.filter(m => {
      if (locMacDinh === 'can_xem' && !maCanXem(m, tb.department_code)) return false
      if (locMacDinh === 'da_ghep' && !(m.employee_id && !m.bo_qua)) return false
      if (locMacDinh === 'bo_qua' && !m.bo_qua) return false
      if (locMacDinh === 'chua_ghep' && !(!m.employee_id && !m.bo_qua)) return false
      return !t || [m.ma, m.ten_may, m.nv_ten, m.nv_ma].some(x => (x ?? '').toLowerCase().includes(t))
    })
  }, [ds, locMacDinh, timD, tb.department_code])

  const cot: ColumnsType<MccMa> = [
    {
      title: 'Mã', dataIndex: 'ma', width: 90,
      render: (_, m) => (
        <div>
          <div className="font-semibold tabular-nums">{m.ma}</div>
          {!m.tren_may && <div className="text-[11px] text-gray-500">đã xoá khỏi máy{m.mat_luc ? ` ${fmtDateTime(m.mat_luc)}` : ''}</div>}
        </div>
      ),
    },
    { title: 'Tên trên máy', dataIndex: 'ten_may', width: 130, render: v => v || <span className="text-gray-400">—</span> },
    {
      title: 'Đăng ký', key: 'dk', width: 150,
      render: (_, m) => (
        <div className="flex flex-wrap gap-1 text-[11px]">
          {m.khuon_mat && <span className="px-1.5 rounded bg-emerald-50 text-emerald-800">mặt</span>}
          {m.the_tu && <span className="px-1.5 rounded bg-sky-50 text-sky-800">thẻ</span>}
          {m.mat_ma && <span className="px-1.5 rounded bg-gray-100 text-gray-700">mật mã</span>}
          {!!m.van_tay && <span className="px-1.5 rounded bg-gray-100 text-gray-700">{m.van_tay} vân tay</span>}
          {m.quan_tri && <span className="px-1.5 rounded bg-amber-50 text-amber-800">quản trị</span>}
          {m.khoa && <span className="px-1.5 rounded bg-red-50 text-red-800 font-semibold">đã khoá</span>}
        </div>
      ),
    },
    {
      title: 'Nhân viên', key: 'nv', width: 230,
      render: (_, m) => m.employee_id ? (
        <div>
          <div className="text-gray-900">{m.nv_ten}{m.ma_cu && <span className="ml-1 text-[11px] px-1.5 rounded bg-gray-100 text-gray-600">mã cũ</span>}</div>
          <div className="text-[11px] text-gray-500">{m.nv_ma}{m.nv_ten_bo_phan ? ` · ${m.nv_ten_bo_phan}` : ''}{m.nv_trang_thai && m.nv_trang_thai !== 'active' ? ' · KHÔNG còn đi làm' : ''}</div>
        </div>
      ) : <span className="text-gray-400">—</span>,
    },
    {
      title: 'Tính công', key: 'tt', width: 200,
      render: (_, m) => {
        const xem = maCanXem(m, tb.department_code)
        if (m.bo_qua) return <span className="text-gray-500">Bỏ qua</span>
        if (xem) return <span className="text-amber-700 text-xs font-medium">{xem}</span>
        return m.employee_id ? <span className="text-emerald-700">Tính công</span> : <span className="text-gray-400">Chưa ghép</span>
      },
    },
    {
      title: 'Lượt gần nhất', key: 'luot', width: 130,
      render: (_, m) => m.luot_cuoi ? (
        <div className="tabular-nums">
          <div>{fmtDateTime(m.luot_cuoi)}</div>
          <div className="text-[11px] text-gray-500">{m.so_luot_30n} lượt / 30 ngày</div>
        </div>
      ) : <span className="text-gray-400">—</span>,
    },
    {
      title: 'Ghi chú', key: 'gc',
      render: (_, m) => (
        <div className="text-xs">
          <div className="text-gray-700">{m.ghi_chu}</div>
          {m.sua_boi_ten && <div className="text-gray-400">{m.sua_boi_ten}{m.sua_luc ? ` · ${fmtDateTime(m.sua_luc)}` : ''}</div>}
        </div>
      ),
    },
    ...(guiMay ? [{
      title: 'Trên máy', key: 'may', width: 110, fixed: 'right' as const,
      render: (_: unknown, m: MccMa) => <NutLenhMa tb={tb} ma={m} dangCho={lenhMay.dangCho.get(m.ma)} />,
    }] : []),
    {
      title: '', key: 'sua', width: 70, fixed: 'right',
      render: (_, m) => <button onClick={() => setSua(m)} className="text-emerald-700 font-semibold text-sm hover:underline">Sửa</button>,
    },
  ]

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Radio.Group value={locMacDinh} onChange={e => setLoc(e.target.value)} optionType="button" buttonStyle="solid" size="middle"
          options={[
            { value: 'can_xem', label: `Cần xem (${dem.can_xem})` },
            { value: 'da_ghep', label: `Đã ghép (${dem.da_ghep})` },
            { value: 'chua_ghep', label: `Chưa ghép (${dem.chua_ghep})` },
            { value: 'bo_qua', label: `Bỏ qua (${dem.bo_qua})` },
            { value: 'tat_ca', label: `Tất cả (${dem.tat_ca})` },
          ]} />
        <Input.Search allowClear placeholder="Tìm mã / tên trên máy / nhân viên" value={tim} onChange={e => setTim(e.target.value)} style={{ maxWidth: 300 }} />
        {guiMay && <div className="ml-auto"><NutThemLenMay tb={tb} maCuaNv={maCuaNv} /></div>}
      </div>
      <PageState loading={maQ.isLoading} error={maQ.error} onRetry={() => maQ.refetch()} empty={!maQ.isLoading && hien.length === 0}
        emptyText={locMacDinh === 'can_xem' ? 'Không có mã nào cần xem' : 'Không có mã nào'}>
        <Table rowKey="ma" size="small" columns={chiXem ? cot.filter(c => c.key !== 'sua') : cot} dataSource={hien} pagination={stdPagination(50)} scroll={{ x: guiMay ? 1260 : 1150 }} />
      </PageState>
      {sua && <ModalSuaMa tb={tb} ma={sua} maCuaNv={maCuaNv} onDong={() => setSua(null)} />}
    </div>
  )
}

function ModalSuaMa({ tb, ma, maCuaNv, onDong }: { tb: MccThietBi; ma: MccMa; maCuaNv: Map<string, string[]>; onDong: () => void }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const [cach, setCach] = useState<'ghep' | 'bo_qua' | 'bo_ghep'>(ma.bo_qua ? 'bo_qua' : ma.employee_id ? 'ghep' : 'ghep')
  const [nv, setNv] = useState<MccNhanVienChon | null>(ma.employee_id ? {
    id: ma.employee_id, code: ma.nv_ma ?? '', full_name: ma.nv_ten ?? '', status: ma.nv_trang_thai, bo_phan: ma.nv_bo_phan, ten_bo_phan: ma.nv_ten_bo_phan,
  } : null)
  const [maCu, setMaCu] = useState(ma.ma_cu)
  const [ghiChu, setGhiChu] = useState(ma.ghi_chu ?? '')
  // ô tìm trống = mọi người đang làm của bộ phận máy (ứng viên hay gặp nhất); gõ tên/mã = tìm toàn công ty
  const [tim, setTim] = useState('')
  const timD = useDebounce(tim, 400)
  const nvQ = useQuery({
    queryKey: ['mcc-tim-nv', timD, tb.department_code],
    queryFn: () => mccService.timNhanVien(timD, tb.department_code),
    enabled: cach === 'ghep', staleTime: 60_000,
  })
  const maKhac = (id: string) => (maCuaNv.get(id) ?? []).filter(x => x !== ma.ma)
  const luuM = useMutation({
    mutationFn: () => mccService.suaMa(tb.code, ma.ma, cach === 'ghep'
      ? { employee_id: nv!.id, bo_qua: false, ma_cu: maCu, ghi_chu: ghiChu }
      : cach === 'bo_qua' ? { employee_id: ma.employee_id, bo_qua: true, ma_cu: ma.ma_cu, ghi_chu: ghiChu }
        : { employee_id: null, bo_qua: false, ma_cu: false, ghi_chu: ghiChu }),
    onSuccess: () => {
      message.success(`Đã lưu mã ${ma.ma} — có hiệu lực ở lần tính công kế tiếp`)
      qc.invalidateQueries({ queryKey: ['mcc-ma'] })
      qc.invalidateQueries({ queryKey: ['mcc-nhat-ky'] })
      onDong()
    },
    onError: (e) => message.error(dichLoiMcc(e, 'Không lưu được')),
  })
  const tuyChon = [...(nv && !(nvQ.data ?? []).some(x => x.id === nv.id) ? [nv] : []), ...(nvQ.data ?? [])]
  const khacBoPhan = cach === 'ghep' && nv && nv.bo_phan !== tb.department_code
  const nghi = cach === 'ghep' && nv && nv.status && nv.status !== 'active'
  return (
    <Modal open title={`Mã ${ma.ma}${ma.ten_may ? ` · ${ma.ten_may}` : ''}`} onCancel={onDong} okText="Lưu" cancelText="Thôi"
      onOk={() => luuM.mutate()} confirmLoading={luuM.isPending} okButtonProps={{ disabled: cach === 'ghep' && !nv }} destroyOnHidden>
      <div className="space-y-3">
        <Radio.Group value={cach} onChange={e => setCach(e.target.value)} className="flex flex-col gap-1">
          <Radio value="ghep">Ghép với nhân viên — lượt quẹt của mã này tính công cho người đó</Radio>
          <Radio value="bo_qua">Bỏ qua — không tính công (quản trị máy, người chấm app, mã thử, đã nghỉ)</Radio>
          {(ma.employee_id || ma.bo_qua) && <Radio value="bo_ghep">Bỏ ghép — để trống, chưa tính công</Radio>}
        </Radio.Group>
        {cach === 'ghep' && (
          <div className="space-y-2">
            <Select
              showSearch filterOption={false} value={nv?.id} placeholder="Gõ tên hoặc mã nhân viên"
              onSearch={setTim} onChange={(id) => setNv(tuyChon.find(x => x.id === id) ?? null)}
              loading={nvQ.isFetching} style={{ width: '100%' }}
              notFoundContent={nvQ.isFetching ? 'Đang tìm…' : 'Không thấy — gõ tên khác'}
              options={tuyChon.map(x => ({
                value: x.id,
                label: `${x.full_name} · ${x.code}${x.ten_bo_phan ? ` · ${x.ten_bo_phan}` : ''}${x.status && x.status !== 'active' ? ' · không còn đi làm' : ''}`
                  + (maKhac(x.id).length ? ` · đã có mã ${maKhac(x.id).join(', ')}` : ''),
              }))}
            />
            {nv && maKhac(nv.id).length > 0 && !maCu && (
              <div className="text-xs text-sky-900 bg-sky-50 rounded px-2 py-1">
                Người này đã có mã {maKhac(nv.id).join(', ')}. Nếu mã {ma.ma} là mã CŨ (đã đăng ký lại bằng mã kia) → tick ô “Mã cũ” bên dưới;
                nếu mã {ma.ma} là mã MỚI → lưu xong, mở mã kia và đánh dấu là mã cũ.
              </div>
            )}
            {khacBoPhan && <div className="text-xs text-amber-800 bg-amber-50 rounded px-2 py-1">Người này không thuộc {tb.department_code} — máy sẽ KHÔNG tính công cho tới khi hồ sơ chuyển về bộ phận này.</div>}
            {nghi && <div className="text-xs text-amber-800 bg-amber-50 rounded px-2 py-1">Hồ sơ không còn đang làm — máy sẽ không tính công.</div>}
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={maCu} onChange={e => setMaCu(e.target.checked)} className="mt-1" />
              <span>Mã cũ của người này — người đã đăng ký lại khuôn mặt bằng mã khác. Lượt cũ vẫn tính cho đúng người; ghi chú dòng công dùng mã mới.</span>
            </label>
          </div>
        )}
        <Input.TextArea rows={2} placeholder="Ghi chú (vd: đăng ký khuôn mặt 25/12, công nhân mới)" value={ghiChu} onChange={e => setGhiChu(e.target.value)} maxLength={300} />
        <div className="text-xs text-gray-500">
          Ghép lại mã đã có công cho người khác → dòng công cũ của máy sẽ phải xoá: lần tính kế tiếp sẽ DỪNG và hỏi đồng ý ở thẻ “Tính công”.
        </div>
      </div>
    </Modal>
  )
}

// ============================================================================
// Tab: lượt quẹt
// ============================================================================
// Nhãn "tính / không tính" của một lượt — chép đúng luật chọn người trong mcc-nap (nap.ts): lượt bỏ qua, mã bỏ qua, mã chưa
// ghép, người không thuộc bộ phận của máy / không còn đi làm đều KHÔNG tính; mã cũ vẫn tính cho đúng người. Chỉ để hiển thị.
function trangThaiLuot(l: MccLuot, m: MccMa | undefined, tb: MccThietBi): { chu: string; lop: string; nutBo: boolean } {
  const xam = 'text-gray-500', vang = 'text-amber-700'
  if (l.bo_qua) {
    return { chu: `Không tính — ${l.bo_qua_ly_do || 'quẹt thử'}${l.bo_qua_boi_ten ? ` · ${l.bo_qua_boi_ten}` : ''}${l.bo_qua_luc ? ` ${fmtDateTime(l.bo_qua_luc)}` : ''}`, lop: xam, nutBo: false }
  }
  if (ngayVN(l.punch_at) < tb.ngay_bat_dau) return { chu: `Ngoài kỳ — trước ngày bắt đầu chấm máy (${fmtDate(tb.ngay_bat_dau)})`, lop: xam, nutBo: false }
  if (m?.bo_qua) return { chu: 'Không tính — mã bỏ qua', lop: xam, nutBo: false }
  if (!m?.employee_id) return { chu: 'Chưa tính — mã chưa ghép nhân viên', lop: vang, nutBo: true }
  if (m.nv_trang_thai && m.nv_trang_thai !== 'active') return { chu: 'Không tính — người không còn đi làm', lop: vang, nutBo: true }
  if (m.nv_bo_phan !== tb.department_code) return { chu: `Không tính — người không thuộc ${tb.department_code}`, lop: vang, nutBo: true }
  return { chu: m.ma_cu ? 'Tính (mã cũ — cùng người)' : 'Tính', lop: 'text-emerald-700', nutBo: true }
}
const ngayVN = (ts: string) => new Date(ts).toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })

function TabLuot({ tb, dsMa, chiXem }: { tb: MccThietBi; dsMa: MccMa[]; chiXem: boolean }) {
  const may = tb.code
  const { message } = App.useApp()
  const qc = useQueryClient()
  const homNay = todayVN()
  const [tu, setTu] = useState(addDaysStr(homNay, -1))
  const [den, setDen] = useState(homNay)
  const [tim, setTim] = useState('')
  const timD = useDebounce(tim, 300)
  const [lyDo, setLyDo] = useState('Quẹt thử')
  const luotQ = useQuery({ queryKey: ['mcc-luot', may, tu, den], queryFn: () => mccService.luot(may, tu, den, GIOI_HAN_LUOT), staleTime: 30_000, refetchInterval: 120_000 })
  const theoMa = useMemo(() => new Map(dsMa.map(m => [m.ma, m])), [dsMa])
  const hien = useMemo(() => {
    const t = timD.trim().toLowerCase()
    return (luotQ.data ?? []).filter(l => {
      if (!t) return true
      const m = theoMa.get(l.ma)
      return [l.ma, m?.ten_may, m?.nv_ten].some(x => (x ?? '').toLowerCase().includes(t))
    })
  }, [luotQ.data, timD, theoMa])
  const boM = useMutation({
    mutationFn: (p: { l: MccLuot; boQua: boolean }) => mccService.boLuot(may, p.l.ma, p.l.punch_at, p.boQua, lyDo),
    onSuccess: (_, p) => {
      message.success(p.boQua ? 'Đã bỏ lượt — có hiệu lực ở lần tính công kế tiếp' : 'Đã tính lại lượt')
      qc.invalidateQueries({ queryKey: ['mcc-luot'] })
      qc.invalidateQueries({ queryKey: ['mcc-nhat-ky'] })
    },
    onError: (e) => message.error(dichLoiMcc(e, 'Không lưu được')),
  })
  const cot: ColumnsType<MccLuot> = [
    {
      title: 'Giờ quẹt', dataIndex: 'punch_at', width: 150,
      render: v => <span className="tabular-nums">{gioGiay(v)} · {fmtDate(ngayVN(v))}</span>,
    },
    { title: 'Mã', dataIndex: 'ma', width: 70, render: v => <b className="tabular-nums">{v}</b> },
    { title: 'Tên trên máy', key: 'ten', width: 120, render: (_, l) => theoMa.get(l.ma)?.ten_may || <span className="text-gray-400">—</span> },
    {
      title: 'Nhân viên', key: 'nv', width: 200,
      render: (_, l) => {
        const m = theoMa.get(l.ma)
        if (!m) return <span className="text-gray-400">—</span>
        if (m.bo_qua) return <span className="text-gray-500">mã bỏ qua{m.nv_ten ? ` · ${m.nv_ten}` : ''}</span>
        return m.nv_ten ?? <span className="text-amber-700 text-xs">chưa ghép</span>
      },
    },
    {
      title: 'Tính công', key: 'tt',
      render: (_, l) => {
        const s = trangThaiLuot(l, theoMa.get(l.ma), tb)
        return <span className={`text-xs ${s.lop}`}>{s.chu}</span>
      },
    },
    {
      title: '', key: 'tl', width: 130, fixed: 'right',
      render: (_, l) => l.bo_qua ? (
        <button onClick={() => boM.mutate({ l, boQua: false })} disabled={boM.isPending} className="text-sm text-gray-600 hover:text-gray-900 hover:underline inline-flex items-center gap-1"><Undo2 size={13} /> Tính lại</button>
      ) : trangThaiLuot(l, theoMa.get(l.ma), tb).nutBo && (
        <Popconfirm
          title={`Bỏ lượt ${gioGiay(l.punch_at)} của mã ${l.ma}?`}
          description={<Input size="small" value={lyDo} onChange={e => setLyDo(e.target.value)} placeholder="Lý do" style={{ width: 220 }} />}
          okText="Bỏ lượt" cancelText="Thôi" onConfirm={() => boM.mutate({ l, boQua: true })}
        >
          <button className="text-sm text-gray-500 hover:text-red-700 hover:underline">Bỏ (quẹt thử)</button>
        </Popconfirm>
      ),
    },
  ]
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-gray-500">Từ</span>
        <input type="date" value={tu} max={den} onChange={e => e.target.value && setTu(e.target.value)} className="border border-gray-300 rounded-md px-2 py-1" />
        <span className="text-gray-500">đến</span>
        <input type="date" value={den} min={tu} max={homNay} onChange={e => e.target.value && setDen(e.target.value)} className="border border-gray-300 rounded-md px-2 py-1" />
        <Input.Search allowClear placeholder="Tìm mã / tên" value={tim} onChange={e => setTim(e.target.value)} style={{ maxWidth: 240 }} />
        <span className="text-xs text-gray-400 tabular-nums">{fmtNum(hien.length)} lượt</span>
      </div>
      <LimitNotice shown={luotQ.data?.length ?? 0} limit={GIOI_HAN_LUOT} what="lượt" />
      <PageState loading={luotQ.isLoading} error={luotQ.error} onRetry={() => luotQ.refetch()} empty={!luotQ.isLoading && hien.length === 0} emptyText="Không có lượt quẹt nào trong khoảng này">
        <Table rowKey={l => `${l.ma}|${l.punch_at}`} size="small" columns={chiXem ? cot.filter(c => c.key !== 'tl') : cot} dataSource={hien} pagination={stdPagination(50)} scroll={{ x: 900 }} />
      </PageState>
    </div>
  )
}

// ============================================================================
// Tab: xác nhận từng người
// ============================================================================
function TabXacNhan({ may, dsMa, chiXem }: { may: string; dsMa: MccMa[]; chiXem: boolean }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const xnQ = useQuery({ queryKey: ['mcc-xac-nhan', may], queryFn: () => mccService.xacNhan(may), staleTime: 30_000 })
  const caQ = useQuery({ queryKey: ['mcc-ca-san-xuat'], queryFn: mccService.caSanXuat, staleTime: 5 * 60_000 })
  const nguoi = useMemo(() => {
    const m = new Map<string, { id: string; ten: string; ma: string[] }>()
    for (const x of dsMa) {
      if (!x.employee_id || x.bo_qua) continue
      const g = m.get(x.employee_id) ?? { id: x.employee_id, ten: x.nv_ten ?? '?', ma: [] }
      g.ma.push(x.ma)
      m.set(x.employee_id, g)
    }
    return [...m.values()].sort((a, b) => a.ten.localeCompare(b.ten, 'vi'))
  }, [dsMa])
  const [nv, setNv] = useState<string | undefined>()
  const [ngay, setNgay] = useState(todayVN())
  const [kieu, setKieu] = useState<MccKieuXacNhan>('du_ca')
  const [ca, setCa] = useState<string | undefined>()
  const [gio, setGio] = useState('')
  const [ghiChu, setGhiChu] = useState('')
  const themM = useMutation({
    mutationFn: () => mccService.themXacNhan({ device_code: may, employee_id: nv!, ngay, kieu, ca_code: ca ?? null, gio: gio || null, ghi_chu: ghiChu }),
    onSuccess: () => {
      message.success('Đã thêm xác nhận — có hiệu lực ở lần tính công kế tiếp')
      setGhiChu(''); setGio('')
      qc.invalidateQueries({ queryKey: ['mcc-xac-nhan'] })
      qc.invalidateQueries({ queryKey: ['mcc-nhat-ky'] })
    },
    onError: (e) => message.error(dichLoiMcc(e, 'Không thêm được')),
  })
  const huyM = useMutation({
    mutationFn: (id: number) => mccService.huyXacNhan(id),
    onSuccess: () => {
      message.success('Đã huỷ xác nhận')
      qc.invalidateQueries({ queryKey: ['mcc-xac-nhan'] })
      qc.invalidateQueries({ queryKey: ['mcc-nhat-ky'] })
    },
    onError: (e) => message.error(dichLoiMcc(e, 'Không huỷ được')),
  })
  const tenCa = (code: string | null) => caQ.data?.find(c => c.code === code)?.name ?? code ?? '—'
  const du = !!nv && !!ngay && (laXacNhanChotCa(kieu) ? !!ca : /^([01]\d|2[0-3]):[0-5]\d$/.test(gio))
  const cot: ColumnsType<MccXacNhan> = [
    { title: 'Ngày ca', dataIndex: 'ngay', width: 100, render: v => <span className="tabular-nums">{fmtDate(v)}</span> },
    { title: 'Nhân viên', key: 'nv', width: 190, render: (_, x) => x.nhan_vien ? `${x.nhan_vien.full_name} · ${x.nhan_vien.code}` : '—' },
    { title: 'Loại', dataIndex: 'kieu', width: 130, render: v => <EnumTag value={v} labels={MCC_XAC_NHAN_LABELS} colors={MCC_XAC_NHAN_COLORS} /> },
    { title: 'Ca / giờ', key: 'cg', width: 140, render: (_, x) => laXacNhanChotCa(x.kieu) ? tenCa(x.ca_code) : `từ ${x.gio}` },
    { title: 'Ghi vào công', dataIndex: 'loi', render: v => <span className="text-xs text-gray-700">{v}</span> },
    {
      title: 'Trạng thái', key: 'tt', width: 190,
      render: (_, x) => x.huy_luc
        ? <span className="text-xs text-gray-500">Đã huỷ{x.huy_boi_ten ? ` · ${x.huy_boi_ten}` : ''} {fmtDateTime(x.huy_luc)}</span>
        : <span className="text-xs text-emerald-700">Đang áp{x.tao_boi_ten ? ` · ${x.tao_boi_ten}` : ''} {fmtDateTime(x.tao_luc)}</span>,
    },
    {
      title: '', key: 'huy', width: 70, fixed: 'right',
      render: (_, x) => !x.huy_luc && (
        <Popconfirm title="Huỷ xác nhận này?" description="Lần tính kế tiếp tính lại theo giờ máy." okText="Huỷ xác nhận" cancelText="Thôi" onConfirm={() => huyM.mutate(x.id)}>
          <button className="text-sm text-gray-500 hover:text-red-700 hover:underline">Huỷ</button>
        </Popconfirm>
      ),
    },
  ]
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-2">
        <div className="text-sm font-semibold text-gray-900 flex items-center gap-1.5"><CalendarCheck size={15} /> Thêm xác nhận cho một người, một ngày</div>
        {chiXem && <div className="text-xs text-amber-800">Đang chạy thử song song — mở thêm / huỷ xác nhận khi chuyển chính thức.</div>}
        <div className={`flex flex-wrap items-center gap-2 ${chiXem ? 'hidden' : ''}`}>
          <Select showSearch placeholder="Nhân viên (đã ghép mã)" value={nv} onChange={setNv} style={{ width: 260 }}
            optionFilterProp="label" options={nguoi.map(x => ({ value: x.id, label: `${x.ten} · mã ${x.ma.join(', ')}` }))} />
          <input type="date" value={ngay} max={todayVN()} onChange={e => e.target.value && setNgay(e.target.value)} className="border border-gray-300 rounded-md px-2 py-1 text-sm bg-white" title="Ngày ca" />
          <Radio.Group value={kieu} onChange={e => setKieu(e.target.value)} optionType="button"
            options={(['du_ca', 've_som', 'gio_vao'] as const).map(k => ({ value: k, label: MCC_XAC_NHAN_LABELS[k] }))} />
          {laXacNhanChotCa(kieu)
            ? <Select placeholder="Ca" value={ca} onChange={setCa} style={{ width: 200 }} loading={caQ.isLoading}
                options={(caQ.data ?? []).map(c => ({ value: c.code, label: `${c.name} (${c.start_time.slice(0, 5)}–${c.end_time.slice(0, 5)})` }))} />
            : <input type="time" value={gio} onChange={e => setGio(e.target.value.slice(0, 5))} className="border border-gray-300 rounded-md px-2 py-1 text-sm bg-white" title="Giờ vào thật" />}
          <Input placeholder="Ghi chú (tuỳ chọn)" value={ghiChu} onChange={e => setGhiChu(e.target.value)} style={{ maxWidth: 240 }} maxLength={200} />
          <button onClick={() => themM.mutate()} disabled={!du || themM.isPending}
            className="px-3 py-1.5 rounded-lg text-sm bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50">Thêm xác nhận</button>
        </div>
        <ul className="text-xs text-gray-600 list-disc pl-5 space-y-0.5">
          <li><b>Hoàn thành ca</b>: ca trưởng báo người đó làm đủ ca → chốt đúng ca đã chọn, ĐỦ công (không trừ trễ / về sớm), giữ nguyên giờ máy.</li>
          <li><b>Về sớm thật</b>: người đó làm đúng ca đã chọn nhưng về sớm thật (ra trước giờ hết ca hơn {thoiLuong(LUAT_XEP_CA.raTruocHetCaPhut)}, hoặc lần quẹt thêm chính là lúc về) → chốt ca đó theo giờ máy, ghi phút về sớm (và trễ nếu có) để HCNS quyết ở bảng công. Máy không có giờ ra nào (quên quẹt ra hẳn) thì không áp được — chọn Hoàn thành ca.</li>
          <li><b>Giờ vào thật</b>: người đăng ký khuôn mặt giữa ca (đã làm từ trước) → phiên vẫn chờ lượt ra như thường; trễ + phút làm tính từ giờ này. Đi kèm Về sớm thật được.</li>
          <li>Mỗi người mỗi ngày một lời chốt ca (Hoàn thành ca hoặc Về sớm thật); ngày làm 2 ca thì áp cho phiên của đúng ca đã chọn. Đổi ý thì huỷ lời cũ rồi thêm lời mới.</li>
        </ul>
      </div>
      <PageState loading={xnQ.isLoading} error={xnQ.error} onRetry={() => xnQ.refetch()} empty={!xnQ.isLoading && !(xnQ.data ?? []).length} emptyText="Chưa có xác nhận nào">
        <Table rowKey="id" size="small" columns={chiXem ? cot.filter(c => c.key !== 'huy') : cot} dataSource={xnQ.data ?? []} pagination={stdPagination(20)} scroll={{ x: 1000 }}
          rowClassName={x => x.huy_luc ? 'opacity-60' : ''} />
      </PageState>
    </div>
  )
}

// ============================================================================
// Tab: nhật ký
// ============================================================================
function TabNhatKy({ may }: { may: string }) {
  const nkQ = useQuery({ queryKey: ['mcc-nhat-ky', may], queryFn: () => mccService.nhatKy(may, GIOI_HAN_NK), staleTime: 30_000, refetchInterval: 60_000 })
  const cot: ColumnsType<MccNhatKy> = [
    { title: 'Lúc', dataIndex: 'luc', width: 120, render: v => <span className="tabular-nums">{fmtDateTime(v)}</span> },
    { title: 'Loại', dataIndex: 'loai', width: 130, render: v => <EnumTag value={v} labels={MCC_NHAT_KY_LOAI_LABELS} colors={MCC_NHAT_KY_LOAI_COLORS} /> },
    {
      title: 'Kết quả', dataIndex: 'ket_qua', width: 160,
      render: (v, x) => x.loai === 'nap' && v in MCC_NAP_LABELS
        ? <EnumTag value={v} labels={MCC_NAP_LABELS} colors={MCC_NAP_COLORS} />
        : <span className="text-xs text-gray-600">{x.loai === 'doc' ? (v === 'ok' ? 'Đọc được' : 'Không đọc được') : MCC_NHAT_KY_SUA_LABELS[v] ?? v}</span>,
    },
    { title: 'Nội dung', dataIndex: 'thong_diep', render: v => <span className="text-xs text-gray-700 break-words">{v}</span> },
  ]
  return (
    <div className="space-y-2">
      <div className="text-xs text-gray-500 flex items-center gap-1.5"><History size={13} /> Đọc máy (khi đổi trạng thái / có mã mới), tính công (khi có ghi / dừng / lỗi), Hành chính sửa.</div>
      <LimitNotice shown={nkQ.data?.length ?? 0} limit={GIOI_HAN_NK} what="dòng nhật ký" />
      <PageState loading={nkQ.isLoading} error={nkQ.error} onRetry={() => nkQ.refetch()} empty={!nkQ.isLoading && !(nkQ.data ?? []).length} emptyText="Chưa có nhật ký">
        <Table rowKey="id" size="small" columns={cot} dataSource={nkQ.data ?? []} pagination={stdPagination(50)} scroll={{ x: 800 }} />
      </PageState>
    </div>
  )
}

