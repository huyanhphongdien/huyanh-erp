// ============================================================================
// GHI SỔ CA ÉP BÀNH — màn hình nhập
// File: src/pages/wms/production/ShiftBookEntryPage.tsx
// Route: /wms/production/shift-book/new  ·  /wms/production/shift-book/:id
// Số hoá biểu mẫu giấy CL.BMQT.SX.04.06 "BÁO CÁO SẢN XUẤT NHẬP KHO HÀNG NGÀY"
//
// MÀN HÌNH NÀY ĐƯỢC THIẾT KẾ QUANH MỘT SỐ ĐO ĐƯỢC:
//   Tờ giấy có 24 dòng × 6 ô = 144 ô. Ca 27/8/2026 chỉ có BA con số thật: 118 · 10 · 432.
//   Người ghi hiện mất 10–15 phút cộng trừ tay cột TỒN, cuối ca, lúc 17h55, đứng.
//   Vậy màn hình chỉ được đòi hỏi ba con số đó. Mọi thứ còn lại phải tự hiện ra:
//     · kg  = số bành × cỡ bành của CHÍNH mã đó  (không phải 33,33 cho tất cả)
//     · tồn đầu = tồn cuối của các ca trước đã được thủ kho nhận
//     · tồn cuối = tồn đầu + nhập − xuất
//   Dòng chưa gõ gì thì mờ đi và không lưu. Dòng vừa gõ thì sáng lên.
//   Enter nhảy xuống đúng ô cùng cột của dòng dưới — người ghi không rời bàn phím.
//
// ⚠ Ô kg KHÔNG cho gõ, trừ những mã chưa có cỡ bành trong danh mục.
//   Mở ô kg ra cho mọi dòng là tạo nguồn sự thật thứ hai cho một con số máy đã tính đúng,
//   và từ đó sổ kho với phiếu khoán sẽ lệch nhau mà không ai biết vì sao.
// ============================================================================

import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { rawIssueService, type ProductionOrderLite } from '../../../services/wms/rawIssueService'
import { rawLotService, type LenhChay, type RawLotBalance } from '../../../services/wms/rawLotService'
import {
  Card, Table, Button, Space, Typography, Row, Col, Select, DatePicker,
  Input, InputNumber, Tag, Spin, Alert, Switch, Tooltip, Modal, message,
} from 'antd'
import { xacNhanBatDauMa } from '../../../components/wms/xacNhanBatDauMa'
import {
  ArrowLeftOutlined, SaveOutlined, SendOutlined, CheckCircleOutlined,
  InboxOutlined, WarningOutlined, StopOutlined, PrinterOutlined,
} from '@ant-design/icons'
import dayjs, { Dayjs } from 'dayjs'
import {
  shiftBookService, computeTotals, kgCuaDong, QUYEN_DONG, type TonKho, type QuyenKy,
  SHIFT_STATUS_LABEL, SHIFT_STATUS_COLOR, MA_HANG_KHONG_DAT,
  type ShiftMaterial, type ShiftBook, type ShiftLine, type ShiftLineInput,
} from '../../../services/wms/shiftBookService'
import { facilityService, type Facility } from '../../../services/wms/facilityService'
import { xuatKhoDoiChieuService, type XuatTheoLoai } from '../../../services/wms/xuatKhoDoiChieuService'
import { shiftService, type Shift } from '../../../services/shiftService'
import { ngayCa } from '../../../utils/ngayCa'
import { useAuthStore } from '../../../stores/authStore'
import PageState from '../../../components/common/PageState'
import { dichLoiHeThong } from '../../../utils/dichLoiHeThong'
import { fmtNum, fmtKg, fmtDateTime } from '../../../utils/format'

const { Title, Text } = Typography

/**
 * Ca lấy từ DANH MỤC CA DÙNG CHUNG (bảng `shifts`) — cùng danh mục mà chấm công và
 * phân ca đang dùng, 7.096 dòng phân ca và 756 dòng chấm công tháng 8 đều trỏ vào nó.
 *
 * ⚠ Trước 28/08/2026 màn hình này gõ cứng hai ca "1 = ngày 06–18h, 2 = đêm 18–06h".
 *   Đó là danh mục ca thứ hai do phần mềm tự bịa, và nó đã mâu thuẫn thật với
 *   trang cũ `/production/shift-reports` (nơi '1' nghĩa là ca ngắn 06–14h) — cùng một cột, hai
 *   nghĩa trái nhau, không ai báo lỗi. Tờ giấy 27/8 lại ghi ca chạy "đến 22h", một ca
 *   mà hai-ca-mười-hai-tiếng không diễn đạt nổi.
 *   Đừng gõ lại danh mục ca ở đây dưới bất kỳ hình thức nào.
 *
 * ⚠ KHÔNG lọc bớt ca theo `shift_category`. Bản đầu của màn này chỉ cho chọn ca
 *   'short'/'long' vì tôi cho rằng "xưởng ép bành không chạy giờ hành chính" — nhưng
 *   dữ liệu nói ngược: Phòng Quản lý sản xuất có 1.152 dòng phân ca thì 100% là
 *   ADMIN_PROD 07:00–17:00. Lọc bỏ nó là lại tự quyết hộ nhà máy, đúng lỗi vừa gỡ.
 *   Ai làm ca nào thì người ghi chọn ca đó; danh mục có gì thì hiện nấy.
 */

/** '06:00:00' → '06:00'. Danh mục lưu kiểu TIME, người đọc chỉ cần giờ phút. */
const gioNgan = (t: string | null | undefined): string => (t ? t.slice(0, 5) : '')

interface OWork {
  nhapBanh: number
  xuatBanh: number
  nhapKgManual: number | null
  xuatKgManual: number | null
  note: string | null
}

const O_RONG: OWork = { nhapBanh: 0, xuatBanh: 0, nhapKgManual: null, xuatKgManual: null, note: null }

// Định dạng số: fmtNum (bành) / fmtKg(…, 2) (kg) của utils/format — bỏ bản `fmt` chép riêng (Đợt 3 audit UI).

export default function ShiftBookEntryPage() {
  const { id } = useParams<{ id: string }>()
  const [sp] = useSearchParams()
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.user)

  const [loading, setLoading] = useState(true)
  // Lỗi nạp danh mục / phiếu → khoá màn bằng khối lỗi + Thử lại. Trước đây chỉ hiện toast rồi để
  // form TRỐNG: mở phiếu cũ mà nạp lỗi trông y như phiếu mới, bấm Lưu là tạo phiếu trùng ca.
  const [loiNap, setLoiNap] = useState<unknown>(null)
  const [lanNap, setLanNap] = useState(0)
  const [saving, setSaving] = useState(false)
  const [materials, setMaterials] = useState<ShiftMaterial[]>([])
  const [facilities, setFacilities] = useState<Facility[]>([])
  const [shifts, setShifts] = useState<Shift[]>([])
  const [quyen, setQuyen] = useState<QuyenKy>(QUYEN_DONG)
  /** Hàng rời nhà máy theo lệnh điều xe TRONG NGÀY của phiếu này. */
  const [lenhXe, setLenhXe] = useState<XuatTheoLoai[]>([])
  const [report, setReport] = useState<ShiftBook | null>(null)
  const [balance, setBalance] = useState<Record<string, TonKho>>({})

  // Đầu phiếu
  const [facilityId, setFacilityId] = useState<string | undefined>(sp.get('facility') || undefined)
  const [ngay, setNgay] = useState<Dayjs>(sp.get('date') ? dayjs(sp.get('date')) : dayjs())
  const daChonNgay = useRef(!!sp.get('date'))   // người ghi đã tự chọn ngày → không đổi theo ca
  // KHÔNG đặt sẵn một ca mặc định: chưa ai xác nhận xưởng ép bành chạy ca dài hay ca
  // ngắn, và gõ cứng một mặc định là dựng lại đúng cái sai vừa gỡ.
  const [shiftId, setShiftId] = useState<string | undefined>(sp.get('shift') || undefined)
  // Audit C2 (30/10/2026): phiếu ca gắn lệnh sản xuất (tùy chọn) để nối ca ↔ lệnh ↔ lô NVL
  const [poId, setPoId] = useState<string | undefined>(undefined)
  const [pos, setPos] = useState<ProductionOrderLite[]>([])
  useEffect(() => { rawIssueService.listProductionOrders().then(setPos).catch(() => setPos([])) }, [])
  // GĐ6: mã nguyên liệu ca này chạy
  const [rawLotId, setRawLotId] = useState<string | undefined>(undefined)
  const [rawLots, setRawLots] = useState<RawLotBalance[]>([])
  useEffect(() => { if (facilityId) rawLotService.list(facilityId, { includeClosed: true }).then(setRawLots).catch(() => setRawLots([])) }, [facilityId])
  // GĐ6b: phiếu mới tự theo sổ mã đang chạy (đúng một mã) — người dùng vẫn đổi được
  const [runIds, setRunIds] = useState<string[] | null>(null)   // null = chưa tải / chưa chạy SQL p10
  const [khaiBusy, setKhaiBusy] = useState(false)
  const [lenhs, setLenhs] = useState<LenhChay[]>([])   // lệnh đang chạy (SQL p13): lệnh nhiều mã → phiếu ca gắn lệnh, ô mã để trống
  const taiSoChay = (fid: string) => { rawLotService.lenhDangChay(fid).then(setLenhs).catch(() => setLenhs([])); return rawLotService.dangChay(fid).then((ids) => { setRunIds(ids); return ids }).catch((e) => { console.warn('[Sổ ca] Không đọc được sổ mã đang chạy — có thể DB chưa chạy SQL p10 (rawLotService.dangChay):', e); setRunIds(null); return [] as string[] }) }
  useEffect(() => {
    if (!facilityId) return
    taiSoChay(facilityId).then((ids) => { if (ids.length === 1 && !(id && id !== 'new')) setRawLotId((cur) => cur ?? ids[0]) })
  }, [facilityId, id])
  const khaiDangChay = async () => {
    if (!facilityId || !rawLotId) return
    const xn = await xacNhanBatDauMa({ ma: rawLots.find((l) => l.raw_lot_id === rawLotId)?.ma ?? '', dangChay: lenhs.filter((g) => !g.raw_lot_ids.includes(rawLotId)).map((g) => ({ id: g.id, label: g.ma_gop })) })   // mặc định thay thế lệnh cũ (30/10)
    if (!xn) return
    setKhaiBusy(true)
    try { const r = await rawLotService.batDauLenh([rawLotId], { thayThe: xn.thayThe, gopVao: xn.gopVao }); message.success(r.da_chay ? `${r.ma_gop} đã đang chạy` : r.gop ? `Đã gộp vào lệnh ${r.code}: ${r.ma_gop}` : r.da_thay.length ? `Đã thay ${r.da_thay.join(', ')} bằng ${r.ma_gop} — các ca sau tự theo lệnh này` : `Đã khai ${r.ma_gop} đang chạy — các ca sau tự theo lệnh này`); await taiSoChay(facilityId); rawLotService.list(facilityId, { includeClosed: true }).then(setRawLots).catch(() => { /* bỏ qua */ }) }
    catch (e: any) { console.warn('[Sổ ca] batDauLenh lỗi — nếu là lỗi hàm/bảng thiếu thì DB chưa chạy SQL p10:', e); message.error(dichLoiHeThong(e, 'Không khai được mã đang chạy — báo quản trị hệ thống')) }
    finally { setKhaiBusy(false) }
  }
  const [soNguoi, setSoNguoi] = useState<number | null>(null)
  const [suCo, setSuCo] = useState<string>('')

  // Số liệu: materialId → ô nhập
  const [o, setO] = useState<Record<string, OWork>>({})
  const [chiHienDongCoSo, setChiHienDongCoSo] = useState(false)
  const [dirty, setDirty] = useState(false)

  const daKhoa = report?.status === 'received' || report?.status === 'cancelled'
  const daGui = !!report && report.status !== 'draft'

  // ── Nạp danh mục + nhà máy (1 lần) ────────────────────────────────────────
  useEffect(() => {
    let huy = false
    ;(async () => {
      try {
        const [ms, fs, ss] = await Promise.all([
          shiftBookService.listMaterials(),
          facilityService.getAllActive(),
          shiftService.getAllActive(),
        ])
        if (huy) return
        setMaterials(ms)
        setFacilities(fs)
        setShifts([...ss].sort((a, b) => a.start_time.localeCompare(b.start_time)))
        // ⚠ ĐỪNG lấy fs[0]. `facilityService.getAllActive` sắp theo TÊN, nên phần tử đầu
        //   là "Lào" chứ không phải Phong Điền — sổ ca mở ra mặc định sai nhà máy, và ô
        //   chọn nhà máy KHOÁ LẠI ngay sau khi lưu phiếu đầu tiên.
        setFacilityId((cur) => cur ?? fs.find((f) => f.code === 'PD')?.id ?? fs[0]?.id)
      } catch (e) {
        if (!huy) setLoiNap(e)
      } finally {
        if (!huy) setLoading(false)
      }
    })()
    return () => { huy = true }
  }, [lanNap])

  // ── Nạp phiếu đang sửa ────────────────────────────────────────────────────
  useEffect(() => {
    if (!id || id === 'new' || !materials.length) return
    let huy = false
    ;(async () => {
      setLoading(true)
      try {
        const { report: r, lines } = await shiftBookService.getReport(id)
        if (huy) return
        setReport(r)
        setFacilityId(r.facilityId ?? undefined)
        setNgay(dayjs(r.reportDate))
        setShiftId(r.shiftId)
        setPoId(r.productionOrderId ?? undefined)
        setRawLotId(r.rawLotId ?? undefined)
        setSoNguoi(r.headcount)
        setSuCo(r.incidents ?? '')
        const map: Record<string, OWork> = {}
        for (const l of lines) {
          map[l.materialId] = {
            nhapBanh: l.nhapBanh,
            xuatBanh: l.xuatBanh,
            nhapKgManual: l.nhapKgManual ?? null,
            xuatKgManual: l.xuatKgManual ?? null,
            note: l.note ?? null,
          }
        }
        setO(map)
        setDirty(false)
      } catch (e) {
        if (!huy) setLoiNap(e)
      } finally {
        if (!huy) setLoading(false)
      }
    })()
    return () => { huy = true }
  }, [id, materials.length, lanNap])

  // ── Người đang đăng nhập được ký bước nào ─────────────────────────
  useEffect(() => {
    if (!facilityId) return
    let huy = false
    shiftBookService.getQuyen(facilityId)
      .then((q) => { if (!huy) setQuyen(q) })
      // Không hỏi được thì giữ QUYEN_DONG: ẩn nút ký, vẫn ghi số được. Chốt thật nằm
      // ở trigger dưới DB, nên ẩn nhầm chỉ phiền chứ không làm sai dữ liệu.
      .catch(() => { if (!huy) setQuyen(QUYEN_DONG) })
    return () => { huy = true }
  }, [facilityId])

  // ── Hàng rời nhà máy hôm đó, theo lệnh điều xe ────────────────────────────
  //
  // Người ghi sổ KHÔNG tự nghĩ ra số xuất — họ CHÉP từ chuyến xe. Tờ 27/8 ghi 1.296 bành ở
  // cột xuất và chép số container xuống phần chân, đúng bằng lệnh LDD-2608-028 hôm đó.
  // Nên phần mềm đưa sẵn con số ra đây thay vì bắt gõ lại từ đầu.
  //
  // ⚠ Phần mềm CỐ Ý KHÔNG tự điền. Hai chuyện dữ liệu không quyết được, chỉ người biết:
  //   · lượng xuất của một NGÀY thuộc CA nào (lệnh điều xe chỉ có ngày, không có giờ);
  //   · "SVR_10" trên lệnh là mã nào trong bốn mã SWG/ATC/JK/STD của danh mục.
  //   Người ghi nhìn hàng thật nên biết cả hai. Máy đoán hộ là đoán vào chỗ sai được.
  useEffect(() => {
    let huy = false
    xuatKhoDoiChieuService.getChiTietNgay(ngay.format('YYYY-MM-DD'))
      .then((r) => { if (!huy) setLenhXe(r) })
      .catch(() => { if (!huy) setLenhXe([]) })
    return () => { huy = true }
  }, [ngay])

  // ── Tồn đầu kỳ theo nhà máy ───────────────────────────────────────────────
  useEffect(() => {
    if (!facilityId) return
    let huy = false
    shiftBookService.getBalance(facilityId)
      .then((b) => { if (!huy) setBalance(b) })
      .catch(() => { /* không có tồn thì cột tồn đầu để trống, không chặn nhập */ })
    return () => { huy = true }
  }, [facilityId])

  // ── Nếu đang tạo mới mà ca đó ĐÃ CÓ phiếu → mở đúng phiếu đó, đừng tạo trùng ──
  useEffect(() => {
    if (id && id !== 'new') return
    if (!facilityId || !shiftId) return
    let huy = false
    shiftBookService.findReport(facilityId, ngay.format('YYYY-MM-DD'), shiftId)
      .then((r) => {
        if (huy || !r) return
        message.info(`Ca này đã có phiếu (${SHIFT_STATUS_LABEL[r.status]}) — mở phiếu đang có.`)
        navigate(`/wms/production/shift-book/${r.id}`, { replace: true })
      })
      .catch(() => { /* im lặng: không tìm được thì cứ cho tạo mới */ })
    return () => { huy = true }
  }, [id, facilityId, shiftId, ngay, navigate])

  // ── Dòng để tính tổng ─────────────────────────────────────────────────────
  const lines: ShiftLine[] = useMemo(() => materials.map((m) => {
    const w = o[m.id] ?? O_RONG
    return {
      materialId: m.id, code: m.code, materialName: m.name, sortOrder: m.sortOrder,
      unit: m.unit, weightPerUnit: m.weightPerUnit,
      nhapBanh: w.nhapBanh, xuatBanh: w.xuatBanh,
      nhapKg: kgCuaDong(w.nhapBanh, m.weightPerUnit, w.nhapKgManual),
      xuatKg: kgCuaDong(w.xuatBanh, m.weightPerUnit, w.xuatKgManual),
      phaiNhapKgTay: m.weightPerUnit === null,
      nhapKgManual: w.nhapKgManual, xuatKgManual: w.xuatKgManual, note: w.note,
    }
  }), [materials, o])

  const tong = useMemo(() => computeTotals(lines), [lines])

  /** Dòng "có số" — dùng chung cho bộ đếm và bộ lọc, để hai chỗ không lệch nhau. */
  const coSo = (l: ShiftLine): boolean =>
    l.nhapBanh > 0 || l.xuatBanh > 0 || l.nhapKgManual != null || l.xuatKgManual != null
  const soDongCoSo = useMemo(
    // ⚠ Phải xét CẢ HAI ô kg gõ tay. Bỏ sót `xuatKgManual` thì dòng chỉ có kg XUẤT
    //   (chỉ mã CHÈN mới rơi vào cảnh này) biến mất khỏi bảng khi bật "chỉ hiện dòng có
    //   số", và đếm thiếu ở thẻ "SỐ DÒNG CÓ SỐ" — người ghi tưởng mình chưa nhập.
    () => lines.filter(coSo).length,
    [lines],
  )

  const hienThi = useMemo(
    () => (chiHienDongCoSo
      ? lines.filter(coSo)
      : lines),
    [lines, chiHienDongCoSo],
  )

  // ── Nhập liệu ─────────────────────────────────────────────────────────────
  const dat = (materialId: string, patch: Partial<OWork>) => {
    setO((cur) => ({ ...cur, [materialId]: { ...(cur[materialId] ?? O_RONG), ...patch } }))
    setDirty(true)
  }

  /**
   * Tồn ĐẦU ca — tức tồn trước khi tính phiếu đang mở.
   *
   * ⚠ `v_shift_stock_balance` chỉ cộng phiếu `received`. Khi phiếu này CHƯA được thủ kho
   *   nhận thì nó chưa nằm trong đó, lấy thẳng là đúng. Nhưng khi phiếu ĐÃ nhận rồi (mở
   *   lại để xem), số của chính nó đã nằm trong tồn — cộng thêm một lần nữa ở cột "Tồn
   *   cuối" là đếm hai lần. Ca 27/8 sẽ hiện 1.120 bành thay vì 560.
   */
  const tonDau = (r: ShiftLine): number => {
    const ton = balance[r.materialId]?.tonBanh ?? 0
    return report?.status === 'received' ? ton - r.nhapBanh + r.xuatBanh : ton
  }

  // Enter = xuống đúng ô cùng cột của dòng dưới. Người ghi không phải rời bàn phím,
  // và không phải bấm chuột 24 lần cho một ca chỉ có 3 con số.
  const bangRef = useRef<HTMLDivElement>(null)
  const nhayXuong = (cot: 'nhap' | 'xuat', viTri: number) => {
    const ke = bangRef.current?.querySelector<HTMLInputElement>(`[data-o="${cot}-${viTri + 1}"] input`)
    if (ke) { ke.focus(); ke.select() }
  }

  // ── Lưu ───────────────────────────────────────────────────────────────────
  const luu = async (imLang = false): Promise<string | null> => {
    if (!facilityId) { message.warning('Chọn nhà máy trước'); return null }
    if (!shiftId) { message.warning('Chọn ca làm việc trước'); return null }
    setSaving(true)
    try {
      let rid = report?.id
      if (!rid) {
        // ⚠ KHÔNG gửi shiftFrom/shiftTo ở đây. Giờ chuẩn của ca đã nằm trong danh mục;
        //   chép sang bảng sổ là hôm nào nhà máy đổi giờ ca thì mọi phiếu cũ vẫn giữ giờ cũ
        //   mà không ai biết. Hai cột đó chỉ để ghi NGOẠI LỆ khi ca chạy lệch giờ.
        const moi = await shiftBookService.createReport({
          facilityId,
          reportDate: ngay.format('YYYY-MM-DD'),
          shiftId,
          headcount: soNguoi,
          incidents: suCo || null,
          productionOrderId: poId ?? null,
          rawLotId: rawLotId ?? null,
        })
        setReport(moi)
        rid = moi.id
        navigate(`/wms/production/shift-book/${moi.id}`, { replace: true })
      } else {
        await shiftBookService.updateReport(rid, {
          headcount: soNguoi, incidents: suCo || null, productionOrderId: poId ?? null, rawLotId: rawLotId ?? null,
        })
      }

      const input: ShiftLineInput[] = materials.map((m) => {
        const w = o[m.id] ?? O_RONG
        return {
          materialId: m.id,
          nhapBanh: w.nhapBanh,
          xuatBanh: w.xuatBanh,
          nhapKgManual: w.nhapKgManual,
          xuatKgManual: w.xuatKgManual,
          note: w.note,
        }
      })
      await shiftBookService.saveLines(rid, input, materials)
      setDirty(false)
      if (!imLang) message.success('Đã lưu')
      return rid
    } catch (e) {
      message.error(dichLoiHeThong(e, 'Lưu không được'))
      return null
    } finally {
      setSaving(false)
    }
  }

  const chuyenBuoc = async (buoc: 'submit' | 'qc_confirm' | 'receive', nhan: string) => {
    const rid = dirty || !report ? await luu(true) : report.id
    if (!rid) return
    // ⚠ Chốt phải đặt ở CẢ 'submit' LẪN 'receive'. Phiếu vẫn sửa được số tới tận
    //   qc_confirmed, nên kiểm lúc gửi rồi thôi là để hở đúng bước làm ĐỔI TỒN KHO:
    //   ai đó thêm một dòng thiếu kg sau khi QC đã ký thì nó đi thẳng vào tồn.
    if (buoc === 'submit' || buoc === 'receive') {
      if (soDongCoSo === 0) { message.warning('Chưa có dòng nào có số — phiếu rỗng'); return }
      if (tong.thieuKg) { message.warning('Còn dòng chưa tính được kg. Nhập kg cho dòng có dấu ⚠ rồi tiếp.'); return }
    }
    Modal.confirm({
      title: nhan,
      content: buoc === 'receive'
        ? 'Sau bước này số liệu sẽ cộng vào TỒN KHO và phiếu bị khoá. Đúng thì xác nhận.'
        : 'Xác nhận số liệu trên phiếu là đúng?',
      okText: 'Xác nhận', cancelText: 'Quay lại',
      onOk: async () => {
        try {
          await shiftBookService.advance(rid, buoc, user?.employee_id ?? null)
          const { report: r } = await shiftBookService.getReport(rid)
          setReport(r)
          // ⚠ Phải nạp lại TỒN. Bước 'receive' vừa đưa phiếu này vào v_shift_stock_balance,
          //   nên `balance` đang giữ số CŨ (chưa có phiếu này) trong khi `tonDau` lại bắt
          //   đầu trừ phần của phiếu — cột Tồn đầu hiện số ÂM. Effect nạp balance chỉ phụ
          //   thuộc facilityId nên không tự chạy lại.
          if (facilityId) {
            shiftBookService.getBalance(facilityId).then(setBalance).catch(() => {})
          }
          message.success(nhan + ' — xong')
        } catch (e) {
          message.error(dichLoiHeThong(e, `${nhan} — không thực hiện được`))
        }
      },
    })
  }

  // ── Cột bảng ──────────────────────────────────────────────────────────────
  const cols = [
    {
      title: '', dataIndex: 'sortOrder', width: 40, align: 'center' as const,
      render: (v: number) => <Text type="secondary" style={{ fontSize: 12 }}>{v}</Text>,
    },
    {
      title: 'Tên hàng', dataIndex: 'materialName', width: 230,
      render: (v: string, r: ShiftLine) => {
        const koDat = (MA_HANG_KHONG_DAT as readonly string[]).includes(r.code)
        return (
          <Space size={6}>
            <Text strong={r.nhapBanh > 0 || r.xuatBanh > 0} style={{ fontSize: 13 }}>{v}</Text>
            {koDat && <Tag color="red" style={{ marginInlineEnd: 0 }}>không đạt</Tag>}
            {r.phaiNhapKgTay && (
              <Tooltip title="Chưa có cỡ bành trong danh mục nên máy không quy ra kg được — nhập kg tay">
                <WarningOutlined style={{ color: '#faad14' }} />
              </Tooltip>
            )}
          </Space>
        )
      },
    },
    {
      title: <Tooltip title="Tồn của các phiếu đã được thủ kho nhận, chưa tính phiếu này">Tồn đầu</Tooltip>,
      width: 90, align: 'right' as const,
      render: (_: unknown, r: ShiftLine) => (
        <Text type="secondary">{fmtNum(tonDau(r))}</Text>
      ),
    },
    {
      title: <Text strong style={{ color: '#1677ff' }}>NHẬP (bành)</Text>,
      width: 120, align: 'right' as const,
      render: (_: unknown, r: ShiftLine, i: number) => (
        <span data-o={`nhap-${i}`}>
          <InputNumber
            min={0} step={1} precision={0} disabled={daKhoa}
            value={r.nhapBanh || null} placeholder="0"
            onChange={(v) => dat(r.materialId, { nhapBanh: Number(v ?? 0) })}
            onPressEnter={() => nhayXuong('nhap', i)}
            style={{ width: '100%', fontWeight: r.nhapBanh > 0 ? 600 : 400 }}
          />
        </span>
      ),
    },
    {
      title: 'XUẤT (bành)', width: 120, align: 'right' as const,
      render: (_: unknown, r: ShiftLine, i: number) => (
        <span data-o={`xuat-${i}`}>
          <InputNumber
            min={0} step={1} precision={0} disabled={daKhoa}
            value={r.xuatBanh || null} placeholder="0"
            onChange={(v) => dat(r.materialId, { xuatBanh: Number(v ?? 0) })}
            onPressEnter={() => nhayXuong('xuat', i)}
            style={{ width: '100%' }}
          />
        </span>
      ),
    },
    {
      title: <Tooltip title="Tồn đầu + nhập − xuất. Máy tính, không gõ.">Tồn cuối</Tooltip>,
      width: 90, align: 'right' as const,
      render: (_: unknown, r: ShiftLine) => {
        const t = tonDau(r) + r.nhapBanh - r.xuatBanh
        return <Text strong={r.nhapBanh > 0 || r.xuatBanh > 0}>{fmtNum(t)}</Text>
      },
    },
    {
      title: <Tooltip title="Số bành × cỡ bành của chính mã đó. Máy tính.">Quy ra kg</Tooltip>,
      width: 130, align: 'right' as const,
      render: (_: unknown, r: ShiftLine) => {
        if (r.phaiNhapKgTay) {
          // ⚠ Phải có CẢ HAI ô. Bản đầu chỉ mở ô kg NHẬP: ai gõ số bành vào cột XUẤT của
          //   một mã chưa có cỡ bành thì computeTotals dựng cờ thiếu kg, nút "Giao cho QC"
          //   chặn lại, mà trên màn hình không có ô nào để gỡ ra — phiếu kẹt vĩnh viễn.
          return (
            <Space.Compact style={{ width: '100%' }}>
              <InputNumber
                min={0} step={1} disabled={daKhoa} placeholder="kg nhập"
                value={r.nhapKgManual}
                onChange={(v) => dat(r.materialId, { nhapKgManual: v === null ? null : Number(v) })}
                style={{ width: '50%', borderColor: '#faad14' }}
              />
              <InputNumber
                min={0} step={1} disabled={daKhoa} placeholder="kg xuất"
                value={r.xuatKgManual}
                onChange={(v) => dat(r.materialId, { xuatKgManual: v === null ? null : Number(v) })}
                style={{ width: '50%', borderColor: '#faad14' }}
              />
            </Space.Compact>
          )
        }
        return r.nhapBanh > 0
          ? <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtKg(r.nhapKg, 2)}</Text>
          : <Text type="secondary">—</Text>
      },
    },
  ]

  if (loading) {
    return <div style={{ padding: 48, textAlign: 'center' }}><Spin size="large" /></div>
  }

  if (loiNap) {
    return (
      <div style={{ padding: 16, maxWidth: 1200, margin: '0 auto' }}>
        <Space style={{ marginBottom: 12 }}>
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/wms/production/shift-book')}>
            Danh sách
          </Button>
          <Title level={4} style={{ margin: 0 }}>Ghi sổ ca ép bành</Title>
        </Space>
        <PageState
          error={loiNap}
          onRetry={() => { setLoiNap(null); setLoading(true); setLanNap((n) => n + 1) }}
        />
      </div>
    )
  }

  const nhaMay = facilities.find((f) => f.id === facilityId)

  // Phiếu mới: ngày đi theo ca đã chọn = ngày ca BẮT ĐẦU (ghi sổ ca đêm sau 0 giờ vẫn là hôm trước) —
  // cùng quy tắc với phiếu chèn, vì DB nối phiếu chèn vào sổ ca theo (nhà máy, ngày, ca).
  const chonCa = (v: string) => {
    setShiftId(v)
    if (report || daChonNgay.current) return
    const d = ngayCa(shifts.find((s) => s.id === v))
    setNgay((cur) => (cur.format('YYYY-MM-DD') === d ? cur : dayjs(d)))
  }

  // Danh sách ca cho ô chọn. Nếu phiếu đang mở dùng một ca đã bị TẮT trong danh mục
  // thì ca đó không còn trong `shifts` — mà antd khi không tìm được option khớp sẽ in
  // NGUYÊN uuid ra ô. Ghép thêm một option từ tên ca mà chính phiếu đã mang theo.
  const optionsCa = (() => {
    const opts = shifts.map((s) => ({
      value: s.id,
      label: `${s.name} (${gioNgan(s.start_time)}–${gioNgan(s.end_time)})`,
    }))
    if (report?.shiftId && !opts.some((o) => o.value === report.shiftId)) {
      opts.unshift({
        value: report.shiftId,
        label: `${report.shiftName ?? report.shiftCode ?? 'Ca cũ'} (không còn trong danh mục)`,
      })
    }
    return opts
  })()

  return (
    <div style={{ padding: 16, maxWidth: 1200, margin: '0 auto' }}>
      <Space style={{ marginBottom: 12 }}>
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/wms/production/shift-book')}>
          Danh sách
        </Button>
        <Title level={4} style={{ margin: 0 }}>Ghi sổ ca ép bành</Title>
        {report && <Tag color={SHIFT_STATUS_COLOR[report.status]}>{SHIFT_STATUS_LABEL[report.status]}</Tag>}
      </Space>

      {/* ── Đầu phiếu ─────────────────────────────────────────────────────── */}
      <Card size="small" style={{ marginBottom: 12 }}>
        <Row gutter={[12, 12]}>
          <Col xs={12} md={5}>
            <Text type="secondary" style={{ fontSize: 12 }}>Nhà máy</Text>
            <Select
              value={facilityId} onChange={setFacilityId} disabled={!!report}
              style={{ width: '100%' }}
              options={facilities.map((f) => ({ value: f.id, label: f.name }))}
            />
          </Col>
          <Col xs={12} md={4}>
            <Text type="secondary" style={{ fontSize: 12 }}>Ngày</Text>
            <DatePicker
              value={ngay} onChange={(d) => { if (d) { daChonNgay.current = true; setNgay(d) } }} disabled={!!report}
              format="DD/MM/YYYY" allowClear={false} style={{ width: '100%' }}
            />
          </Col>
          <Col xs={24} md={7}>
            <Text type="secondary" style={{ fontSize: 12 }}>Ca làm việc</Text>
            <Select
              value={shiftId} onChange={chonCa} disabled={!!report}
              placeholder="Chọn ca" style={{ width: '100%' }}
              options={optionsCa}
            />
          </Col>
          <Col xs={12} md={3}>
            <Text type="secondary" style={{ fontSize: 12 }}>Số công nhân</Text>
            <InputNumber
              min={0} value={soNguoi} onChange={(v) => { setSoNguoi(v === null ? null : Number(v)); setDirty(true) }}
              disabled={daKhoa} style={{ width: '100%' }}
            />
          </Col>
          <Col xs={24} md={7}>
            <Text type="secondary" style={{ fontSize: 12 }}>Mã nguyên liệu · tự theo sổ mã đang chạy</Text>
            <Select
              value={rawLotId} onChange={(v) => { setRawLotId(v); setDirty(true) }} disabled={daKhoa} allowClear showSearch optionFilterProp="label"
              placeholder="TMHG-40…" style={{ width: '100%' }} optionLabelProp="label"
              options={rawLots.filter((l) => l.trang_thai !== 'huy').map((l) => ({ value: l.raw_lot_id, label: `${l.ma}${l.trang_thai === 'dang_chay' ? ' · đang chạy' : l.trang_thai === 'da_chay_xong' ? ' · đã chạy xong' : ''}${l.rubber_type_name ? ' · ' + l.rubber_type_name : ''}` }))}
            />
            <Text type="secondary" style={{ fontSize: 11 }}>
              {runIds === null ? 'Chưa đọc được sổ mã đang chạy — chọn mã bằng tay.'
                : !rawLotId && lenhs.some((g) => g.so_ma > 1) ? `Lệnh ${lenhs.filter((g) => g.so_ma > 1).map((g) => `${g.code} gộp ${g.ma_gop}`).join('; ')} đang chạy — phiếu ca gắn lệnh, ô mã để trống. `
                : rawLotId && runIds.includes(rawLotId) ? `Đúng theo sổ mã đang chạy${(() => { const g = lenhs.find((x) => x.raw_lot_ids.includes(rawLotId)); return g && g.so_ma > 1 ? ` (lệnh ${g.code} gộp ${g.ma_gop})` : '' })()}.`
                : runIds.length === 0 ? 'Chưa khai mã nào đang chạy. ' : 'Khác mã trong sổ đang chạy. '}
              {runIds !== null && rawLotId && !runIds.includes(rawLotId) && !daKhoa && <a onClick={khaiBusy ? undefined : khaiDangChay}>{khaiBusy ? 'đang khai…' : 'Khai mã này đang chạy từ giờ'}</a>}
            </Text>
          </Col>
          <Col xs={24} md={5}>
            <Text type="secondary" style={{ fontSize: 12 }}>Lệnh sản xuất (nếu có)</Text>
            <Select
              value={poId} onChange={(v) => { setPoId(v); setDirty(true) }} disabled={daKhoa} allowClear showSearch optionFilterProp="label"
              placeholder="Không gắn" style={{ width: '100%' }}
              options={pos.map((o) => ({ value: o.id, label: `${o.code}${o.target_grade ? ' · ' + o.target_grade : ''}` }))}
            />
          </Col>
        </Row>
      </Card>

      {/* ── Tổng ca: ba con số lãnh đạo thật sự hỏi ───────────────────────── */}
      <Card size="small" style={{ marginBottom: 12 }}>
        <Row gutter={16}>
          <Col xs={12} md={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>TỔNG NHẬP</Text>
            <div><Text strong style={{ fontSize: 22 }}>{fmtNum(tong.nhapBanh)}</Text> <Text type="secondary">bành</Text></div>
            <Text type="secondary">{fmtKg(tong.nhapKg, 2)} kg</Text>
          </Col>
          <Col xs={12} md={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>TRONG ĐÓ KHÔNG ĐẠT</Text>
            <div>
              <Text strong style={{ fontSize: 22, color: tong.loiBanh > 0 ? '#cf1322' : undefined }}>
                {fmtNum(tong.loiBanh)}
              </Text> <Text type="secondary">bành</Text>
            </div>
            <Text type="secondary">
              {fmtKg(tong.loiKg, 2)} kg
              {tong.nhapBanh > 0 && ` · ${Math.round((tong.loiBanh / tong.nhapBanh) * 100)}%`}
            </Text>
          </Col>
          <Col xs={12} md={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>TỔNG XUẤT</Text>
            <div><Text strong style={{ fontSize: 22 }}>{fmtNum(tong.xuatBanh)}</Text> <Text type="secondary">bành</Text></div>
            <Text type="secondary">{fmtKg(tong.xuatKg, 2)} kg</Text>
          </Col>
          <Col xs={12} md={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>SỐ DÒNG CÓ SỐ</Text>
            <div><Text strong style={{ fontSize: 22 }}>{soDongCoSo}</Text> <Text type="secondary">/ {materials.length}</Text></div>
            <Switch
              size="small" checked={chiHienDongCoSo} onChange={setChiHienDongCoSo}
              style={{ marginTop: 4 }}
            />
            <Text type="secondary" style={{ fontSize: 12, marginLeft: 6 }}>chỉ hiện dòng có số</Text>
          </Col>
        </Row>
      </Card>

      {tong.thieuKg && (
        <Alert
          type="warning" showIcon style={{ marginBottom: 12 }}
          message="Còn dòng chưa tính được kg"
          description="Mã có dấu ⚠ chưa có cỡ bành trong danh mục. Nhập kg tay cho dòng đó, hoặc báo QC bổ sung cỡ bành vào danh mục."
        />
      )}

      {/* ── Hàng đã rời nhà máy hôm nay, theo lệnh điều xe ───────────────────
          Chỉ GỢI Ý. Bấm một dòng là chọn mã hàng để điền vào cột XUẤT — người chọn,
          không phải máy. Xem chú thích ở effect nạp lenhXe. */}
      {lenhXe.length > 0 && !daKhoa && (
        <Card size="small" style={{ marginBottom: 12 }} styles={{ body: { padding: '8px 12px' } }}>
          <Space direction="vertical" size={6} style={{ width: '100%' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              Ngày {ngay.format('DD/MM')} có hàng rời nhà máy theo lệnh điều xe — bấm để điền vào cột XUẤT
            </Text>
            <Space wrap size={8}>
              {lenhXe.map((l) => (
                <Space key={l.loaiHang} size={4}>
                  <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                    {l.loaiHang} · {fmtNum(l.soBanh)} bành · {l.soContainer} cont
                  </Tag>
                  <Select
                    size="small" style={{ minWidth: 190 }} placeholder="điền vào mã…"
                    value={undefined}
                    onChange={(mid: string) => {
                      const m = materials.find((x) => x.id === mid)
                      dat(mid, { xuatBanh: ((o[mid]?.xuatBanh) ?? 0) + l.soBanh })
                      message.success(`Đã cộng ${fmtNum(l.soBanh)} bành vào cột xuất của ${m?.name ?? ''}`)
                    }}
                    options={materials
                      .filter((m) => m.weightPerUnit !== null)
                      .map((m) => ({ value: m.id, label: m.name }))}
                  />
                </Space>
              ))}
            </Space>
          </Space>
        </Card>
      )}

      {/* ── Bảng 24 dòng, đúng thứ tự tờ giấy ─────────────────────────────── */}
      <div ref={bangRef}>
        <Table<ShiftLine>
          rowKey="materialId"
          dataSource={hienThi}
          columns={cols}
          pagination={false}
          size="small"
          bordered
          scroll={{ x: 860 }}
          rowClassName={(r) => (r.nhapBanh > 0 || r.xuatBanh > 0 ? '' : 'ha-dong-trong')}
          summary={() => (
            <Table.Summary fixed="bottom">
              <Table.Summary.Row style={{ background: 'rgba(22,119,255,.06)', fontWeight: 600 }}>
                <Table.Summary.Cell index={0} colSpan={2}>TỔNG CỘNG</Table.Summary.Cell>
                <Table.Summary.Cell index={2} align="right">—</Table.Summary.Cell>
                <Table.Summary.Cell index={3} align="right">{fmtNum(tong.nhapBanh)}</Table.Summary.Cell>
                <Table.Summary.Cell index={4} align="right">{fmtNum(tong.xuatBanh)}</Table.Summary.Cell>
                <Table.Summary.Cell index={5} align="right">—</Table.Summary.Cell>
                <Table.Summary.Cell index={6} align="right">{fmtKg(tong.nhapKg, 2)}</Table.Summary.Cell>
              </Table.Summary.Row>
            </Table.Summary>
          )}
        />
      </div>

      <Card size="small" style={{ marginTop: 12 }}>
        <Text type="secondary" style={{ fontSize: 12 }}>Sự cố trong ca (nếu có)</Text>
        <Input.TextArea
          rows={2} value={suCo} disabled={daKhoa}
          onChange={(e) => { setSuCo(e.target.value); setDirty(true) }}
          placeholder="Máy dừng, mất điện, hàng lỗi bất thường…"
        />
      </Card>

      {/* ── Ba chữ ký. Chỉ chữ ký thứ ba mới động vào tồn kho. ────────────── */}
      <Card size="small" style={{ marginTop: 12, position: 'sticky', bottom: 0, zIndex: 5 }}>
        <Row justify="space-between" align="middle" gutter={[8, 8]}>
          <Col>
            <Space size={4}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {report?.submittedAt ? `Sản xuất giao ${fmtDateTime(report.submittedAt)}` : 'Chưa giao'}
                {' → '}
                {report?.qcConfirmedAt ? `QC xác nhận ${fmtDateTime(report.qcConfirmedAt)}` : 'chờ QC'}
                {' → '}
                {report?.receivedAt ? `Thủ kho nhận ${fmtDateTime(report.receivedAt)}` : 'chờ thủ kho'}
              </Text>
            </Space>
          </Col>
          <Col>
            <Space wrap>
              {report && (
                <Button
                  icon={<PrinterOutlined />}
                  onClick={() => navigate(`/wms/production/shift-book/${report.id}/print`)}
                >
                  In phiếu
                </Button>
              )}
              {!daKhoa && (
                <Button icon={<SaveOutlined />} loading={saving} onClick={() => luu()}>
                  Lưu nháp
                </Button>
              )}
              {(!report || report.status === 'draft') && quyen.submit && (
                <Button type="primary" icon={<SendOutlined />} loading={saving}
                  onClick={() => chuyenBuoc('submit', 'Sản xuất giao hàng')}>
                  Giao cho QC
                </Button>
              )}
              {report?.status === 'submitted' && (quyen.qc_confirm ? (
                <Button type="primary" icon={<CheckCircleOutlined />}
                  onClick={() => chuyenBuoc('qc_confirm', 'QC xác nhận chất lượng')}>
                  QC xác nhận
                </Button>
              ) : (
                <Text type="secondary" style={{ fontSize: 12 }}>Chờ Phòng QC xác nhận</Text>
              ))}
              {report?.status === 'qc_confirmed' && (quyen.receive ? (
                <Button type="primary" icon={<InboxOutlined />}
                  onClick={() => chuyenBuoc('receive', 'Thủ kho nhận vào kho')}>
                  Thủ kho nhận
                </Button>
              ) : (
                <Text type="secondary" style={{ fontSize: 12 }}>Chờ thủ kho nhận</Text>
              ))}
              {report && report.status !== 'received' && report.status !== 'cancelled' && quyen.cancel && (
                <Button danger icon={<StopOutlined />} onClick={() => {
                  let lyDo = ''
                  Modal.confirm({
                    title: 'Huỷ phiếu ca',
                    content: <Input placeholder="Lý do huỷ" onChange={(e) => { lyDo = e.target.value }} />,
                    okText: 'Huỷ phiếu', okButtonProps: { danger: true }, cancelText: 'Quay lại',
                    onOk: async () => {
                      try {
                        await shiftBookService.cancelReport(report.id, lyDo)
                        message.success('Đã huỷ phiếu')
                        navigate('/wms/production/shift-book')
                      } catch (e) { message.error(dichLoiHeThong(e, 'Không huỷ được phiếu')) }
                    },
                  })
                }}>Huỷ</Button>
              )}
            </Space>
          </Col>
        </Row>
        {daGui && !daKhoa && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            Phiếu đã gửi — vẫn sửa được số cho tới khi thủ kho nhận.
          </Text>
        )}
        {report?.status === 'received' && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            Đã vào kho, phiếu khoá. Sai thì lập phiếu điều chỉnh, không sửa đè.
          </Text>
        )}
        {quyen.chua_chi_dinh_thu_kho && report?.status === 'qc_confirmed' && (
          <Text type="warning" style={{ fontSize: 12 }}>
            Chưa chỉ định ai làm thủ kho — bước nhận hàng đang mở cho mọi người.
          </Text>
        )}
        {nhaMay && <Text type="secondary" style={{ fontSize: 12, marginLeft: 12 }}>{nhaMay.name}</Text>}
      </Card>
    </div>
  )
}
