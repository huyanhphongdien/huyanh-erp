// ============================================================================
// LỆNH GỬI MÁY CHẤM CÔNG — thêm / đổi tên / khoá / mở / xoá mã TRÊN MÁY từ ERP (owner chốt 28/12/2026)
// File: src/features/attendance/LenhMayChamCong.tsx · dùng ở /attendance/mcc (MayChamCongPage: tab Mã trên máy + tab Lệnh gửi máy)
// ============================================================================
// ERP không nói chuyện thẳng với máy: bấm ở đây = XẾP LỆNH (bảng mcc_lenh), trạm ở nhà máy làm trong lượt đọc kế tiếp (≤ 5 phút),
// đọc lại máy rồi báo kết quả. Luật chặn (mã quản trị, xoá phải khoá trước, mã thêm phải chưa từng dùng, một lệnh chờ / mã) nằm
// ở DB (fn_mcc_lenh_tao) — trang chỉ ẩn/mờ nút cho đỡ bấm nhầm. Khuôn mặt luôn đăng ký TẠI MÁY: "Thêm lên máy" chỉ giữ chỗ mã +
// tên; Hành chính ra máy đăng ký mặt vào đúng mã, lượt trạm kế tiếp tự đẩy tên + ghép nhân viên.
// ============================================================================

import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { App, Dropdown, Input, Modal, Select, Table } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { ChevronDown, Lock, PencilLine, Trash2, Unlock, UserPlus } from 'lucide-react'
import PageState from '../../components/common/PageState'
import EnumTag from '../../components/common/EnumTag'
import { LimitNotice, stdPagination } from '../../components/common/tableDefaults'
import { useDebounce } from '../../hooks/useDebounce'
import {
  dichLoiMcc, laLenhDangCho, mccService, MCC_LENH_LABELS, MCC_LENH_TRANG_THAI_COLORS, MCC_LENH_TRANG_THAI_LABELS, tenMayGoiY, tenMayHopLe,
} from '../../services/mccService'
import type { MccLenh, MccLoaiLenh, MccMa, MccNhanVienChon, MccThietBi } from '../../services/mccService'
import { fmtDateTime } from '../../utils/format'

const GIOI_HAN_LENH = 300

/** Hàng lệnh của máy: có bảng chưa + danh sách (tự làm mới 20 giây khi còn lệnh chờ) */
export function useLenhMay(may: string) {
  const coQ = useQuery({ queryKey: ['mcc-co-hang-lenh'], queryFn: mccService.coHangLenh, enabled: !!may, staleTime: 10 * 60_000 })
  const lenhQ = useQuery({
    queryKey: ['mcc-lenh', may], queryFn: () => mccService.lenh(may, GIOI_HAN_LENH), enabled: !!may && coQ.data === true,
    staleTime: 15_000,
    refetchInterval: (q) => ((q.state.data as MccLenh[] | undefined) ?? []).some(l => laLenhDangCho(l.trang_thai)) ? 20_000 : 120_000,
  })
  const dangCho = useMemo(() => {
    const m = new Map<string, MccLenh>()
    for (const l of lenhQ.data ?? []) if (laLenhDangCho(l.trang_thai) && !m.has(l.ma)) m.set(l.ma, l)
    return m
  }, [lenhQ.data])
  return { co: coQ.data === true, coQ, lenhQ, dangCho }
}

function useTaoLenh(may: string, onXong?: () => void) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (p: { loai: MccLoaiLenh; ma: string; ten?: string | null; employeeId?: string | null; lyDo?: string | null }) =>
      mccService.taoLenh({ may, ...p }),
    onSuccess: (_id, p) => {
      message.success(p.loai === 'them'
        ? `Đã giữ mã ${p.ma} — ra máy đăng ký khuôn mặt vào mã ${p.ma}, máy sẽ hiện tên trong vòng 5 phút`
        : `Đã gửi lệnh "${MCC_LENH_LABELS[p.loai]}" mã ${p.ma} — trạm làm trong vòng 5 phút`)
      qc.invalidateQueries({ queryKey: ['mcc-lenh', may] })
      onXong?.()
    },
    onError: (e) => message.error(dichLoiMcc(e, 'Không gửi được lệnh')),
  })
}

// ── Nút "Trên máy ▾" ở mỗi dòng mã ────────────────────────────────────────────
export function NutLenhMa({ tb, ma, dangCho }: { tb: MccThietBi; ma: MccMa; dangCho?: MccLenh }) {
  const [mo, setMo] = useState<MccLoaiLenh | null>(null)
  if (dangCho) {
    return (
      <span className="text-[11px] leading-tight text-amber-800" title={`Lệnh #${dangCho.id} · ${dangCho.tao_boi_ten ?? ''} · ${fmtDateTime(dangCho.tao_luc)}`}>
        {MCC_LENH_LABELS[dangCho.loai]}<br />{MCC_LENH_TRANG_THAI_LABELS[dangCho.trang_thai].toLowerCase()}
      </span>
    )
  }
  const lyDoKhoa = !ma.tren_may ? 'Mã không còn trên máy' : ma.quan_tri ? 'Mã quản trị máy — không gửi lệnh' : null
  if (lyDoKhoa) return <span className="text-[11px] text-gray-400" title={lyDoKhoa}>—</span>
  const khoa = !!ma.khoa
  const items = [
    { key: 'doi_ten', icon: <PencilLine size={14} />, label: 'Đổi tên trên máy…' },
    khoa ? { key: 'mo', icon: <Unlock size={14} />, label: 'Mở khoá…' } : { key: 'khoa', icon: <Lock size={14} />, label: 'Khoá trên máy (nghỉ việc)…' },
    { key: 'xoa', icon: <Trash2 size={14} />, label: khoa ? 'Xoá khỏi máy…' : 'Xoá khỏi máy (khoá trước đã)', disabled: !khoa, danger: khoa },
  ]
  return (
    <>
      <Dropdown trigger={['click']} menu={{ items, onClick: ({ key }) => setMo(key as MccLoaiLenh) }}>
        <button className="text-sky-700 font-semibold text-sm hover:underline inline-flex items-center gap-0.5 whitespace-nowrap">
          Trên máy <ChevronDown size={13} />
        </button>
      </Dropdown>
      {mo && <ModalLenhMa tb={tb} ma={ma} loai={mo} onDong={() => setMo(null)} />}
    </>
  )
}

function ModalLenhMa({ tb, ma, loai, onDong }: { tb: MccThietBi; ma: MccMa; loai: MccLoaiLenh; onDong: () => void }) {
  const [ten, setTen] = useState(loai === 'doi_ten' ? (ma.nv_ten ? tenMayGoiY(ma.nv_ten) : ma.ten_may ?? '') : '')
  const [lyDo, setLyDo] = useState('')
  const taoM = useTaoLenh(tb.code, onDong)
  const nhan = `mã ${ma.ma}${ma.ten_may ? ` (${ma.ten_may})` : ''}${ma.nv_ten ? ` · ${ma.nv_ten}` : ''}`
  const tenLoi = loai === 'doi_ten' && ten.trim() !== '' && !tenMayHopLe(ten)
  const khongDoi = loai === 'doi_ten' && ten.trim() === (ma.ten_may ?? '')
  const tieuDe: Record<MccLoaiLenh, string> = {
    them: '', doi_ten: 'Đổi tên trên máy', khoa: 'Khoá mã trên máy', mo: 'Mở khoá mã trên máy', xoa: 'Xoá mã khỏi máy',
  }
  return (
    <Modal open title={`${tieuDe[loai]} · ${nhan}`} onCancel={onDong} cancelText="Thôi" destroyOnHidden
      okText={loai === 'xoa' ? 'Gửi lệnh xoá' : 'Gửi lệnh'} okButtonProps={{ danger: loai === 'xoa', disabled: tenLoi || khongDoi || (loai === 'doi_ten' && !ten.trim()) }}
      confirmLoading={taoM.isPending}
      onOk={() => taoM.mutate({ loai, ma: ma.ma, ten: loai === 'doi_ten' ? ten.trim() : null, lyDo })}>
      <div className="space-y-3 text-sm">
        {loai === 'doi_ten' && (
          <div className="space-y-1">
            <Input value={ten} onChange={e => setTen(e.target.value)} maxLength={15} placeholder="VD: ANNV" autoFocus />
            <div className={`text-xs ${tenLoi ? 'text-red-700' : 'text-gray-500'}`}>
              Chữ không dấu, số, dấu cách — tối đa 15 ký tự. Kiểu đang dùng: TÊN + chữ đầu họ đệm (Nguyễn Văn An → ANNV).
            </div>
          </div>
        )}
        {loai === 'khoa' && (
          <div className="space-y-2">
            <div>Máy sẽ <b>không nhận</b> khuôn mặt / thẻ / mật mã của mã này nữa. Mã, tên và lượt quẹt cũ giữ nguyên — mở khoá lại được.</div>
            <Input value={lyDo} onChange={e => setLyDo(e.target.value)} maxLength={200} placeholder="Lý do (vd: nghỉ việc từ 01/01)" />
          </div>
        )}
        {loai === 'mo' && <div>Máy nhận lại khuôn mặt / thẻ / mật mã của mã này như trước khi khoá.</div>}
        {loai === 'xoa' && (
          <div className="space-y-2">
            <div className="rounded-lg bg-red-50 text-red-900 px-3 py-2">
              Xoá <b>khuôn mặt, thẻ, mật mã</b> của mã {ma.ma} khỏi máy. <b>Không lấy lại được</b> — muốn dùng lại phải đăng ký lại TẠI MÁY
              bằng <b>mã mới</b>. Lượt quẹt cũ vẫn giữ trên ERP và vẫn tính cho đúng người.
            </div>
            <Input value={lyDo} onChange={e => setLyDo(e.target.value)} maxLength={200} placeholder="Lý do (vd: nghỉ việc, đã khoá từ 28/12)" />
          </div>
        )}
        <div className="text-xs text-gray-500">
          Trạm ở nhà máy làm lệnh trong lượt đọc kế tiếp (≤ 5 phút), đọc lại máy rồi báo kết quả ở tab “Lệnh gửi máy”. Trạm chỉ làm khi
          tên trên máy vẫn là “{ma.ten_may ?? '—'}” như lúc gửi.
        </div>
      </div>
    </Modal>
  )
}

// ── Nút + hộp "Thêm người lên máy" ───────────────────────────────────────────
export function NutThemLenMay({ tb, maCuaNv }: { tb: MccThietBi; maCuaNv: Map<string, string[]> }) {
  const [mo, setMo] = useState(false)
  return (
    <>
      <button onClick={() => setMo(true)}
        className="px-3 py-1.5 rounded-lg text-sm min-h-[36px] bg-emerald-700 text-white hover:bg-emerald-800 inline-flex items-center gap-1.5">
        <UserPlus size={15} /> Thêm người lên máy
      </button>
      {mo && <ModalThemLenMay tb={tb} maCuaNv={maCuaNv} onDong={() => setMo(false)} />}
    </>
  )
}

function ModalThemLenMay({ tb, maCuaNv, onDong }: { tb: MccThietBi; maCuaNv: Map<string, string[]>; onDong: () => void }) {
  const [nv, setNv] = useState<MccNhanVienChon | null>(null)
  const [ten, setTen] = useState('')
  const [maTay, setMaTay] = useState<string | null>(null)
  const [tim, setTim] = useState('')
  const timD = useDebounce(tim, 400)
  const nvQ = useQuery({ queryKey: ['mcc-tim-nv', timD, tb.department_code], queryFn: () => mccService.timNhanVien(timD, tb.department_code), staleTime: 60_000 })
  const goiYQ = useQuery({ queryKey: ['mcc-ma-goi-y', tb.code], queryFn: () => mccService.maGoiY(tb.code), staleTime: 0 })
  const ma = (maTay ?? goiYQ.data ?? '').trim()
  const taoM = useTaoLenh(tb.code, onDong)
  const tuyChon = [...(nv && !(nvQ.data ?? []).some(x => x.id === nv.id) ? [nv] : []), ...(nvQ.data ?? [])]
  const maDaCo = nv ? maCuaNv.get(nv.id) ?? [] : []
  const tenLoi = ten.trim() !== '' && !tenMayHopLe(ten)
  const maLoi = ma !== '' && !/^[1-9][0-9]{0,7}$/.test(ma)
  return (
    <Modal open title="Thêm người lên máy chấm công" onCancel={onDong} cancelText="Thôi" okText="Giữ mã" destroyOnHidden
      confirmLoading={taoM.isPending} okButtonProps={{ disabled: !nv || !ten.trim() || tenLoi || !ma || maLoi }}
      onOk={() => taoM.mutate({ loai: 'them', ma, ten: ten.trim(), employeeId: nv!.id })}>
      <div className="space-y-3 text-sm">
        <div>
          <div className="text-xs font-semibold text-gray-600 mb-1">Nhân viên</div>
          <Select showSearch filterOption={false} value={nv?.id} placeholder="Gõ tên hoặc mã nhân viên" style={{ width: '100%' }}
            onSearch={setTim} loading={nvQ.isFetching} notFoundContent={nvQ.isFetching ? 'Đang tìm…' : 'Không thấy — gõ tên khác'}
            onChange={(id) => { const x = tuyChon.find(y => y.id === id) ?? null; setNv(x); if (x) setTen(tenMayGoiY(x.full_name)) }}
            options={tuyChon.filter(x => !x.status || x.status === 'active').map(x => ({
              value: x.id,
              label: `${x.full_name} · ${x.code}${x.ten_bo_phan ? ` · ${x.ten_bo_phan}` : ''}${(maCuaNv.get(x.id) ?? []).length ? ` · đã có mã ${(maCuaNv.get(x.id) ?? []).join(', ')}` : ''}`,
            }))} />
          {nv && nv.bo_phan !== tb.department_code && (
            <div className="mt-1 text-xs text-amber-800 bg-amber-50 rounded px-2 py-1">Người này không thuộc {tb.department_code} — máy sẽ không tính công cho tới khi hồ sơ chuyển về bộ phận này.</div>
          )}
          {maDaCo.length > 0 && (
            <div className="mt-1 text-xs text-sky-900 bg-sky-50 rounded px-2 py-1">Người này đã có mã {maDaCo.join(', ')} trên máy. Chỉ thêm mã mới khi đăng ký lại khuôn mặt — sau đó đánh dấu mã cũ là “Mã cũ”.</div>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-xs font-semibold text-gray-600 mb-1">Mã trên máy</div>
            <Input value={ma} onChange={e => setMaTay(e.target.value.replace(/\D/g, ''))} maxLength={8} placeholder={goiYQ.isLoading ? 'Đang lấy mã…' : ''} />
            <div className={`text-[11px] mt-0.5 ${maLoi ? 'text-red-700' : 'text-gray-500'}`}>Gợi ý: số kế tiếp chưa từng dùng ({goiYQ.data ?? '…'})</div>
          </div>
          <div>
            <div className="text-xs font-semibold text-gray-600 mb-1">Tên hiện trên máy</div>
            <Input value={ten} onChange={e => setTen(e.target.value)} maxLength={15} placeholder="VD: ANNV" />
            <div className={`text-[11px] mt-0.5 ${tenLoi ? 'text-red-700' : 'text-gray-500'}`}>Không dấu, tối đa 15 ký tự</div>
          </div>
        </div>
        <div className="rounded-lg bg-emerald-50 text-emerald-900 px-3 py-2 space-y-1">
          <div className="font-semibold">Sau khi bấm “Giữ mã”:</div>
          <div>1. Ra máy chấm công → <b>Đăng ký người dùng</b> → nhập ID <b className="tabular-nums">{ma || '…'}</b> → đăng ký khuôn mặt cho người này.</div>
          <div>2. Trong vòng 5 phút trạm thấy mã {ma || '…'} → đẩy tên <b>{ten.trim() || '…'}</b> lên máy và tự ghép với {nv?.full_name ?? 'nhân viên'}.</div>
          <div className="text-xs text-emerald-800">Gõ nhầm ID ở máy → mã mới lạ hiện ở “Cần xem” — huỷ lệnh này rồi ghép mã đó bằng nút Sửa.</div>
        </div>
      </div>
    </Modal>
  )
}

// ── Tab "Lệnh gửi máy" ───────────────────────────────────────────────────────
export function TabLenhMay({ may, chiXem }: { may: string; chiXem: boolean }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const { co, coQ, lenhQ } = useLenhMay(may)
  const huyM = useMutation({
    mutationFn: (id: number) => mccService.huyLenh(id),
    onSuccess: () => { message.success('Đã huỷ lệnh'); qc.invalidateQueries({ queryKey: ['mcc-lenh', may] }) },
    onError: (e) => message.error(dichLoiMcc(e, 'Không huỷ được')),
  })
  if (coQ.isLoading || coQ.isError) return <PageState loading={coQ.isLoading} error={coQ.error} onRetry={() => coQ.refetch()} />
  if (!co) return <div className="text-sm text-gray-500 py-6 text-center">Chưa bật lệnh gửi máy (chờ cập nhật cơ sở dữ liệu).</div>
  const ds = lenhQ.data ?? []
  const cot: ColumnsType<MccLenh> = [
    { title: 'Lúc gửi', key: 'luc', width: 120, render: (_, l) => <span className="tabular-nums">{fmtDateTime(l.tao_luc)}</span> },
    { title: 'Mã', dataIndex: 'ma', width: 70, render: v => <span className="font-semibold tabular-nums">{v}</span> },
    {
      title: 'Việc', key: 'viec', width: 230,
      render: (_, l) => (
        <div>
          <div className="text-gray-900">{MCC_LENH_LABELS[l.loai]}{l.ten ? <> → <b>{l.ten}</b></> : null}</div>
          <div className="text-[11px] text-gray-500">
            {l.ten_truoc ? `trên máy: ${l.ten_truoc}` : ''}{l.nhan_vien ? `${l.ten_truoc ? ' · ' : ''}${l.nhan_vien.full_name} · ${l.nhan_vien.code}` : ''}
            {l.ly_do ? ` · ${l.ly_do}` : ''}
          </div>
        </div>
      ),
    },
    {
      title: 'Trạng thái', key: 'tt', width: 190,
      render: (_, l) => (
        <div>
          <EnumTag value={l.trang_thai} labels={MCC_LENH_TRANG_THAI_LABELS} colors={MCC_LENH_TRANG_THAI_COLORS} />
          {l.lam_luc && laLenhDangCho(l.trang_thai) && <div className="text-[11px] text-gray-500 mt-0.5">trạm xem lần cuối {fmtDateTime(l.lam_luc)}</div>}
          {l.xong_luc && <div className="text-[11px] text-gray-500 mt-0.5">{fmtDateTime(l.xong_luc)}</div>}
          {l.huy_luc && <div className="text-[11px] text-gray-500 mt-0.5">{l.huy_boi_ten} · {fmtDateTime(l.huy_luc)}</div>}
        </div>
      ),
    },
    { title: 'Trạm báo', key: 'kq', render: (_, l) => <span className="text-xs text-gray-700">{l.ket_qua ?? ''}</span> },
    { title: 'Người gửi', dataIndex: 'tao_boi_ten', width: 150, render: v => <span className="text-xs">{v ?? '—'}</span> },
    {
      title: '', key: 'huy', width: 70, fixed: 'right',
      render: (_, l) => (l.trang_thai === 'cho' || l.trang_thai === 'cho_may') && !chiXem ? (
        <button onClick={() => Modal.confirm({
          title: `Huỷ lệnh "${MCC_LENH_LABELS[l.loai]}" mã ${l.ma}?`, okText: 'Huỷ lệnh', cancelText: 'Thôi', okButtonProps: { danger: true },
          onOk: () => huyM.mutateAsync(l.id),
        })} className="text-red-700 font-semibold text-sm hover:underline">Huỷ</button>
      ) : null,
    },
  ]
  return (
    <div className="space-y-2">
      <div className="text-xs text-gray-500">
        Trạm làm lệnh trong lượt đọc kế tiếp (≤ 5 phút) và đọc lại máy để kiểm. “Chờ đăng ký mặt tại máy” = mã đã giữ, chờ Hành chính
        đăng ký khuôn mặt vào đúng mã đó ở máy. Trạm đang làm thì không huỷ được.
      </div>
      <PageState loading={lenhQ.isLoading} error={lenhQ.error} onRetry={() => lenhQ.refetch()} empty={!lenhQ.isLoading && ds.length === 0} emptyText="Chưa gửi lệnh nào">
        <Table rowKey="id" size="small" columns={cot} dataSource={ds} pagination={stdPagination(50)} scroll={{ x: 1000 }} />
        <LimitNotice shown={ds.length} limit={GIOI_HAN_LENH} />
      </PageState>
    </div>
  )
}
