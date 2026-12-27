import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  Card, Button, Input, Select, Typography, Space, Row, Col, Alert, Divider,
  Tag, InputNumber, message, Modal, AutoComplete, Radio, Steps,
} from 'antd'
import B2BPartnerPicker from '@/components/B2BPartnerPicker'
import {
  ArrowLeftOutlined, SaveOutlined, PrinterOutlined, CheckOutlined,
  CameraOutlined, ThunderboltOutlined,
} from '@ant-design/icons'
import { useAuthStore } from '@/stores/authStore'
import { useCurrentFacility } from '@/stores/facilityStore'
import weighbridgeService from '@erp/services/wms/weighbridgeService'
import { PALLET_ENABLED } from '../featureFlags'
import { isLoadedWeighFirst } from '../weighFlow'
import drcLookupService, { type DrcLookupRow } from '@erp/services/wms/drcLookupService'
import stockInService from '@erp/services/wms/stockInService'
import stockOutService from '@erp/services/wms/stockOutService'
import transferService, { type InterFacilityTransfer } from '@erp/services/wms/transferService'
import { supabase } from '@erp/lib/supabase'
import { useKeliScale } from '@erp/hooks/useKeliScale'
import { dealWmsService } from '@erp/services/b2b/dealWmsService'
import type { ActiveDealForStockIn } from '@erp/services/b2b/dealWmsService'
import { salesOrderService } from '@erp/services/sales/salesOrderService'
import type { SalesOrderContainer } from '@erp/services/sales/salesTypes'
import { dispatchService, type DispatchOrder, type DispatchLine } from '@erp/services/logistics/dispatchService'
import {
  dispatchAllowedFor, dispatchOptionGroups, filterDispatchOption, renderDispatchOption,
  dispatchMainLabel, dispatchSubLabel, autoMatchDispatch, normPlate, DispatchPickHint,
} from '../dispatchPick'
import type { WeighbridgeTicket } from '@erp/services/wms/wms.types'
import {
  calculateWeights, saveRubberFields, saveCalculatedValues, getRubberSuppliers,
  type RubberWeighData, type WeightCalculation,
} from '@/services/rubberWeighService'
import CameraPanel from '@/components/CameraPanel'
import ScaleSettings from '@/components/ScaleSettings'

const { Title, Text } = Typography
const PRIMARY = '#1B4D3E'
const MONO: React.CSSProperties = { fontFamily: "'JetBrains Mono', monospace" }

const RUBBER_TYPES = [
  { value: 'mu_dong', label: 'Mủ đông' },
  { value: 'mu_nuoc', label: 'Mủ nước' },
  { value: 'mu_tap', label: 'Mủ tạp' },
  { value: 'svr', label: 'SVR' },
]

// Nhãn ngắn (có icon) cho panel "Nhập mủ gần đây" — đủ 5 loại mủ thô
const RUBBER_LABELS: Record<string, string> = {
  mu_nuoc: '💧 Mủ nước', mu_tap: '🪨 Mủ tạp', mu_dong: '🧊 Mủ đông',
  mu_chen: '🥣 Mủ chén', mu_to: '🟫 Mủ RSS3', mu_rss3: '🟫 Mủ RSS3', svr: 'SVR',
}

const DESTINATIONS = [
  { value: 'cong_1', label: 'Cổng 1' },
  { value: 'cong_2', label: 'Cổng 2' },
  { value: 'cong_3', label: 'Cổng 3' },
  { value: 'bai_mu', label: 'Bãi mủ' },
]

interface SupplierOption {
  id: string
  code: string
  name: string
}

export default function WeighingPage() {
  const navigate = useNavigate()
  const { ticketId } = useParams()
  const { operator } = useAuthStore()
  const { facility: currentFacility, error: facilityError } = useCurrentFacility()
  // useKeliScale: thử cấu hình đã lưu trước + chặn dò trùng (fix kẹt "Chưa kết nối" ở TL 1200/8/None/1)
  const scale = useKeliScale()

  // Ticket state
  const [ticket, setTicket] = useState<WeighbridgeTicket | null>(null)
  // P4: danh sách nhập mủ gần đây (IN, theo facility) — panel cột phải khi tạo phiếu
  const [recentTickets, setRecentTickets] = useState<WeighbridgeTicket[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  // Form state
  const [vehiclePlate, setVehiclePlate] = useState('')
  const [driverName, setDriverName] = useState('')
  const [driverPhone, setDriverPhone] = useState('')
  const [plateHistory, setPlateHistory] = useState<string[]>([])
  const [tareSuggestion, setTareSuggestion] = useState<{ avgTare: number | null; lastTare: number | null; count: number } | null>(null)
  // G-7: cảnh báo cùng biển số cân lần 2 trong ngày (có thể là cân lại hoặc 2 chuyến)
  const [dupPlateWarning, setDupPlateWarning] = useState<{ count: number; codes: string[] } | null>(null)
  // Loại phiếu cân — IN (cân 2 lần: gross→tare) | OUT (cân 2 lần: tare xe rỗng→gross xe+hàng)
  //                  | GATE (cân cổng hàng nội bộ: vào→ra, chênh lệch = hàng — chỉ Phong Điền)
  const [ticketDirection, setTicketDirection] = useState<'in' | 'out' | 'gate' | 'fetch'>('in')

  // S3 OUT: Sales Order + Container picker (optional cho OUT — cho phép xuất lẻ không SO)
  const [salesOrders, setSalesOrders] = useState<Array<{
    id: string; code: string; customer_name: string; grade: string;
    quantity_kg: number; container_count: number; container_type: string;
    port_of_destination: string | null; vessel_name: string | null;
  }>>([])
  const [selectedSalesOrderId, setSelectedSalesOrderId] = useState<string>('')
  const [containers, setContainers] = useState<SalesOrderContainer[]>([])
  const [selectedContainerId, setSelectedContainerId] = useState<string>('')
  const [loadingSO, setLoadingSO] = useState(false)
  const [loadingContainers, setLoadingContainers] = useState(false)
  const [sealNoActual, setSealNoActual] = useState('')

  // ĐỢT 2: Lệnh điều động — cân XUẤT đi cảng chọn lệnh → đồng bộ KL/seal thực về lệnh.
  const [dispatchOrders, setDispatchOrders] = useState<DispatchOrder[]>([])
  const [selectedDispatchOrderId, setSelectedDispatchOrderId] = useState<string>('')
  // 1 lệnh = 1 xe = TẤT CẢ container của lệnh → chọn lệnh là tự áp cho cả xe (không chọn từng cont).
  const [dispatchLines, setDispatchLines] = useState<DispatchLine[]>([])
  const [loadingDispatch, setLoadingDispatch] = useState(false)
  // Ô chọn lệnh hiện ở loại phiếu nào (luật lọc lệnh ở dispatchPick.tsx): XUẤT ở NM xuất khẩu (PĐ),
  // Nhận mủ NM khác / Cân mủ đi lấy ở mọi trạm, CỔNG + NHẬP ở PĐ — bảo vệ PĐ cân xe công ty bằng cả 4 loại.
  const dispatchPickShown =
    (ticketDirection === 'out' && !!currentFacility?.can_ship_to_customer) ||
    ticketDirection === 'fetch' ||
    ((ticketDirection === 'in' || ticketDirection === 'gate') && currentFacility?.code === 'PD')
  // Biển số + loại phiếu đã tự khớp lệnh — bảo vệ bấm ✕ bỏ lệnh thì KHÔNG tự khớp lại cùng biển đó nữa.
  const autoMatchedKeyRef = useRef('')

  // F3 Transfer: pending transfers cho NM hiện tại (theo direction)
  // - OUT + facility != PD → transfers đang gửi từ facility này
  // - IN  + facility = PD  → transfers đến PD chờ cân nhận
  const [transferOptions, setTransferOptions] = useState<InterFacilityTransfer[]>([])
  const [selectedTransferId, setSelectedTransferId] = useState<string>('')
  const [loadingTransfers, setLoadingTransfers] = useState(false)
  // Khi user chọn transfer → tổng KL hàng dự kiến (sum items.weight_planned_kg).
  // Dùng để compute TARE = GROSS - planned ở cân OUT TL/LAO.
  const [transferPlannedKg, setTransferPlannedKg] = useState<number>(0)

  // Deal/Supplier
  const [deals, setDeals] = useState<ActiveDealForStockIn[]>([])
  const [selectedDealId, setSelectedDealId] = useState<string>('')
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([])
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>('')
  // Mặc định "Đối tác trực tiếp" (Deal chưa dùng nhiều) → bớt 1 thao tác cho người cân.
  const [sourceType, setSourceType] = useState<'deal' | 'supplier' | 'partner_direct'>('partner_direct')
  // partner_direct: cân không có deal — chọn đại lý B2B trực tiếp + rubber_type
  const [directPartnerId, setDirectPartnerId] = useState<string | null>(null)
  // Tên nguồn (đại lý/NCC/deal) để ghim tóm tắt khi cân lần 2 — đỡ nhầm
  const [selectedSourceName, setSelectedSourceName] = useState<string>('')
  const [directRawRubberType, setDirectRawRubberType] = useState<'mu_nuoc'|'mu_tap'|'mu_dong'|'mu_chen'|'mu_to'>('mu_tap')

  // Delivery plans (xe đã khai báo trước ở tab "Thông tin giao hàng")
  const [deliveryPlans, setDeliveryPlans] = useState<any[]>([])
  const [selectedPlanId, setSelectedPlanId] = useState<string>('')

  // Rubber fields
  // Đã gộp còn 4 loại nhập (bỏ Mủ đông → gộp nhóm Mủ tạp); default Mủ tạp.
  // KHÔNG mặc định loại mủ — bắt thợ cân chọn rõ ràng. Trước đây mặc định 'mu_tap'
  // nên phiếu mủ nước bị ghi nhầm thành mủ tạp mỗi khi quên đổi (phải sửa bằng SQL).
  const [rubberType, setRubberType] = useState<string>('')
  // XUẤT: xe về PD có thể chở NHIỀU loại mủ → chọn nhiều (lưu "mu_dong,mu_nuoc")
  const [outRubberTypes, setOutRubberTypes] = useState<string[]>([])
  // Phiếu cân KHÔNG nhập giá / DRC kỳ vọng. Giá giải tại Đề nghị thanh toán
  // (deal hoặc Phiếu chốt giá); price_unit suy từ loại mủ (mủ nước = giá khô).
  const priceUnit: 'wet' | 'dry' = rubberType === 'mu_nuoc' ? 'dry' : 'wet'

  // F2 Tân Lâm — quy trình mủ nước: đo ĐỐT + DRC tại cân lần 2 (sau lấy mẫu + đốt)
  // DRC% tra từ bảng drc_lookup (QC sửa được qua /settings/drc-lookup).
  // Operator có thể override.
  const [dotReading, setDotReading] = useState<number | null>(null)
  const [actualDrc, setActualDrc] = useState<number | null>(null)
  // G-6: track nguồn DRC (lookup từ bảng drc_lookup vs operator nhập tay)
  const [drcSource, setDrcSource] = useState<'lookup' | 'manual' | null>(null)
  const [drcLookupRows, setDrcLookupRows] = useState<DrcLookupRow[]>([])
  const [consolidationCode, setConsolidationCode] = useState<string>('')
  const [destination, setDestination] = useState<string>('bai_mu')
  const [deductionKg, setDeductionKg] = useState<number>(0)
  const [notes, setNotes] = useState('')

  // Đợt 1 pallet — số pallet trên xe TẠI LẦN CÂN đang thao tác. Giữ nguyên giữa
  // lần 1 → lần 2 để "pre-fill L2 = L1"; operator chỉnh nếu dỡ bớt/lấy thêm pallet.
  const [palletPlastic, setPalletPlastic] = useState<number>(0)
  const [palletSteel, setPalletSteel] = useState<number>(0)
  // 4-lần-cân (đi lấy mủ): số TL khai để PĐ cân lần 2 đối chiếu.
  const [tlNetKg, setTlNetKg] = useState<number | null>(null)
  const [tlReturnPallet, setTlReturnPallet] = useState<{ plastic: number; steel: number } | null>(null)
  const [containerModalOpen, setContainerModalOpen] = useState(false)  // popup TL bỏ cân xe container
  // Tách lô (nhiều mã hàng trên xe) — mở sau khi cân xong tổng.
  const [splitOpen, setSplitOpen] = useState(false)
  const [lotDropCode, setLotDropCode] = useState('')
  const [lotDropType, setLotDropType] = useState<string>('')
  const [lotKeepCode, setLotKeepCode] = useState('')
  const [lotKeepType, setLotKeepType] = useState<string>('')
  const [weighAfter, setWeighAfter] = useState<number | null>(null)
  const [palletAfterPlastic, setPalletAfterPlastic] = useState(0)
  const [palletAfterSteel, setPalletAfterSteel] = useState(0)
  const [savingLots, setSavingLots] = useState(false)
  const [savedLots, setSavedLots] = useState<Array<{
    lot_code: string; rubber_type: string; net_kg: number
    grade?: string | null; bale_count?: number | null; bale_kg?: number | null; declared_kg?: number | null
  }>>([])
  // Tách lô INLINE cho NHẬP (cổng 1): khai NGAY khi cân lần 2 (lúc dỡ), lấy số
  // cân trung gian trực tiếp từ COM. Dãy cân: gross(tổng) → w1 → … → tare(rỗng).
  // Lô i = cân trước − cân sau. weighAfter của lô CUỐI không dùng (đóng bằng tare).
  const [nhapSplitOn, setNhapSplitOn] = useState(false)
  type NhapLot = {
    code: string; rubberType: string; weighAfter: number | null
    // Thành phẩm (cargo_kind='finished'): grade + số bành × kg/bành + KL khai báo (Lý lịch mủ)
    grade?: string; baleCount?: number | null; baleKg?: number | null; declaredKg?: number | null
  }
  const emptyLot = (): NhapLot => ({ code: '', rubberType: '', weighAfter: null, grade: '', baleCount: null, baleKg: 33.33, declaredKg: null })
  const [nhapLots, setNhapLots] = useState<NhapLot[]>([emptyLot(), emptyLot()])
  // ── Loại hàng: mủ nguyên liệu (mặc định) | thành phẩm / hàng thương mại (30/09/2026) ──
  // Thành phẩm: không loại mủ, không DRC, không đại lý/deal; nguồn = nhà máy bán + số Lý lịch mủ;
  // KL từng mã hàng cân bậc thang ở cân lần 2 (bắt buộc), đối chiếu với khai báo và bành × kg.
  const [cargoKind, setCargoKind] = useState<'raw' | 'finished'>('raw')
  const [fgSupplierName, setFgSupplierName] = useState('')
  const [fgSourceHistory, setFgSourceHistory] = useState<string[]>([])
  const [manifestNo, setManifestNo] = useState('')
  // Owner (30/09): form tạo phiếu chỉ cần Mã hàng + Loại hàng; số bành / KL khai báo là chi tiết tuỳ chọn, ẩn mặc định.
  const [fgShowDetail, setFgShowDetail] = useState(false)
  const isFinished = cargoKind === 'finished'
  const FG_GRADES = ['SVR 3L', 'SVR 5', 'SVR 10', 'SVR 20', 'SVR CV60', 'SVR L', 'RSS1', 'RSS3', 'Khác']
  // Ngưỡng cờ đối chiếu (tạm, chờ owner chốt "ai chịu chênh lệch"): khai báo 1%, bành×kg 0,5%
  const FG_TOL_DECLARED = 0.01
  const FG_TOL_BALES = 0.005
  // Định mức bì (kg/cái) từ bảng pallet_types — fallback nhựa 10 / sắt 50.
  const [palletUnits, setPalletUnits] = useState<{ plastic: number; steel: number }>({ plastic: 10, steel: 50 })
  const palletKg = (palletPlastic || 0) * palletUnits.plastic + (palletSteel || 0) * palletUnits.steel

  // Manual weight input
  const [manualWeight, setManualWeight] = useState<number | null>(null)

  // Calculation
  const [calc, setCalc] = useState<WeightCalculation | null>(null)

  const plateInputRef = useRef<any>(null)
  const cameraCaptureRef = useRef<((label?: string) => Promise<void>) | null>(null)

  // ============================================================================
  // LOAD DATA
  // ============================================================================

  useEffect(() => {
    // Load deals — filter theo facility hiện tại: trạm cân PD chỉ thấy deal đi PD.
    // Legacy deals (target_facility_id = NULL) vẫn hiện để backward compatible.
    dealWmsService.getActiveDealsForStockIn(undefined, currentFacility?.id)
      .then((d) => { console.log('Deals loaded (facility=', currentFacility?.code, '):', d); setDeals(d) })
      .catch((err) => console.error('Deal load error:', err))
    getRubberSuppliers().then((s) => setSuppliers(s.map((x: any) => ({ id: x.id, code: x.code, name: x.name })))).catch(() => {})
    // Gợi ý nhà máy bán thành phẩm: tên đã dùng ở phiếu thành phẩm trước + điểm bốc hàng thương mại/đi lấy mủ
    // trong Lệnh điều động (Hoàng Đại, Thái Hoà…). Gõ tự do vẫn được — đây chỉ là gợi ý để khỏi gõ sai chính tả.
    // + danh mục đối tác B2B (b2b_partners: đại lý, NCC, cơ sở gia công). App cân chạy bằng anon
    //   (đăng nhập PIN, không có Supabase auth) nên KHÔNG đọc được business_partners (RLS chỉ authenticated)
    //   — b2b_partners không bật RLS nên đọc được.
    Promise.allSettled([
      supabase.from('weighbridge_tickets').select('supplier_name').eq('cargo_kind', 'finished').not('supplier_name', 'is', null).limit(300),
      supabase.from('dispatch_orders').select('pickup_location').in('trip_type', ['trading', 'fetch_mu']).not('pickup_location', 'is', null).limit(300),
      supabase.from('b2b_partners').select('name, short_name').eq('is_deleted', false).limit(1000),
    ]).then((rs) => {
      const names = new Set<string>()
      for (const r of rs) {
        if (r.status !== 'fulfilled' || !r.value.data) continue
        for (const row of r.value.data as any[]) {
          for (const v of [row.supplier_name, row.pickup_location, row.name, row.short_name]) {
            const s = String(v ?? '').trim()
            if (s && !/kho nhà|\(kho nhà\)/i.test(s)) names.add(s)
          }
        }
      }
      setFgSourceHistory(Array.from(names))
    })
    // Load bảng tra DRC (cache 5 phút trong service)
    drcLookupService.getAll().then(setDrcLookupRows).catch((err) => console.warn('drc_lookup load error:', err))
    // Đợt 1: định mức pallet (nhựa/sắt) từ danh mục. Lỗi/chưa migrate → giữ default 10/50.
    supabase.from('pallet_types').select('code, unit_weight_kg, is_active')
      .then(({ data }) => {
        if (!data) return
        const map: Record<string, number> = {}
        for (const r of data as any[]) { if (r.is_active !== false) map[r.code] = Number(r.unit_weight_kg) }
        setPalletUnits((prev) => ({ plastic: map.plastic ?? prev.plastic, steel: map.steel ?? prev.steel }))
      })
  }, [currentFacility?.id, currentFacility?.code])

  // P4: Load nhập mủ gần đây (6 phiếu IN mới nhất tại NM này) — reload sau mỗi lần
  // tạo/hoàn tất phiếu (ticket?.id đổi) để operator thấy phiếu vừa cân.
  // Query trực tiếp để lấy thêm qc_actual_drc + created_at (panel hiển thị DRC + giờ).
  useEffect(() => {
    if (!currentFacility?.id) return
    ;(async () => {
      const { data, error } = await supabase
        .from('weighbridge_tickets')
        .select('id, code, vehicle_plate, supplier_name, rubber_type, net_weight, status, created_at, qc_actual_drc')
        .eq('facility_id', currentFacility.id)
        .eq('ticket_type', 'in')
        .neq('status', 'cancelled')
        .order('created_at', { ascending: false })
        .limit(6)
      if (error) { console.warn('recent tickets load error:', error); return }
      setRecentTickets((data || []) as any)
    })()
  }, [currentFacility?.id, ticket?.id])

  // S3 OUT: Load active sales orders khi user chuyển sang OUT
  // CHỈ load ở NM xuất khẩu (PD, can_ship_to_customer=true). TL/LAO không cần.
  useEffect(() => {
    if (ticketDirection !== 'out' || ticket) return
    if (!currentFacility?.can_ship_to_customer) return
    setLoadingSO(true)
    salesOrderService.getActiveForShipping()
      .then(setSalesOrders)
      .catch(err => console.warn('SO load error:', err))
      .finally(() => setLoadingSO(false))
  }, [ticketDirection, ticket, currentFacility])

  // F3: Load pending transfers theo direction + facility
  // - OUT + facility != PD → transfers gửi từ facility này (chưa cân xuất)
  // - IN  + bất kỳ facility → transfers đến facility này (chưa cân nhận, in_transit/arrived)
  useEffect(() => {
    if (ticket || !currentFacility) return
    setLoadingTransfers(true)
    const loader = ticketDirection === 'out'
      ? transferService.getPendingForWeighOut(currentFacility.id)
      : transferService.getPendingForWeighIn(currentFacility.id)
    loader
      .then(setTransferOptions)
      .catch((err) => console.warn('Transfer load error:', err))
      .finally(() => setLoadingTransfers(false))
  }, [ticketDirection, ticket, currentFacility])

  // S3 OUT: Load containers khi user chọn SO
  useEffect(() => {
    if (!selectedSalesOrderId) {
      setContainers([])
      setSelectedContainerId('')
      return
    }
    setLoadingContainers(true)
    salesOrderService.getContainers(selectedSalesOrderId)
      .then(c => {
        // Filter chỉ container chưa shipped
        setContainers(c.filter(x => x.status !== 'shipped'))
      })
      .catch(err => console.warn('Container load error:', err))
      .finally(() => setLoadingContainers(false))
  }, [selectedSalesOrderId])

  const selectedSO = salesOrders.find(s => s.id === selectedSalesOrderId)
  const selectedContainer = containers.find(c => c.id === selectedContainerId)
  // Auto-fill seal_no từ container khi chọn
  useEffect(() => {
    if (selectedContainer?.seal_no) setSealNoActual(selectedContainer.seal_no)
  }, [selectedContainerId])

  // Load lệnh điều động cho mọi loại phiếu có ô chọn lệnh (dispatchPickShown) — nạp lại mỗi lần đổi loại phiếu.
  function reloadDispatchOrders() {
    setLoadingDispatch(true)
    dispatchService.listForWeighing()
      .then(setDispatchOrders)
      .catch(e => console.warn('Load dispatch orders failed:', e))
      .finally(() => setLoadingDispatch(false))
  }
  useEffect(() => {
    if (dispatchPickShown) reloadDispatchOrders()
  }, [ticketDirection, dispatchPickShown])

  // Đổi loại phiếu khi CHƯA tạo phiếu: bỏ lệnh đã chọn nếu loại phiếu mới không có ô chọn lệnh hoặc
  // không nhận loại chuyến đó (vd chọn lệnh đi cảng ở XUẤT rồi chuyển sang CỔNG) — kẻo gắn nhầm lúc tạo.
  useEffect(() => {
    if (ticket || !selectedDispatchOrderId) return
    const d = dispatchOrders.find(o => o.id === selectedDispatchOrderId)
    if (!dispatchPickShown || (d && !dispatchAllowedFor(ticketDirection, d))) setSelectedDispatchOrderId('')
  }, [ticketDirection, dispatchPickShown])

  // Load TẤT CẢ container của lệnh khi chọn lệnh (cả xe) — chỉ XUẤT cần (chia KL về từng container).
  // Các loại phiếu khác KHÔNG đọc dispatch_order_lines (fetch không có dòng hàng; anon từng bị RLS chặn → lỗi 400).
  useEffect(() => {
    if (!selectedDispatchOrderId || ticketDirection !== 'out') { setDispatchLines([]); return }
    dispatchService.getById(selectedDispatchOrderId).then(res => {
      if (res) setDispatchLines(res.lines)
    }).catch(e => console.warn('Load dispatch lines failed:', e))
  }, [selectedDispatchOrderId, ticketDirection])

  // TỰ khớp lệnh theo BIỂN SỐ khi operator quên chọn (mọi loại phiếu có ô chọn lệnh, chưa tạo phiếu).
  // Luật ở dispatchPick.autoMatchDispatch: chỉ lệnh mới, đúng 1 lệnh khớp. Mỗi biển × loại phiếu chỉ tự
  // khớp MỘT lần — bản cũ khớp lại ngay sau khi bảo vệ bấm ✕, không bỏ được lệnh khớp sai.
  useEffect(() => {
    if (ticket || !dispatchPickShown || selectedDispatchOrderId) return
    const key = `${ticketDirection}|${normPlate(vehiclePlate)}`
    if (autoMatchedKeyRef.current === key) return
    const d = autoMatchDispatch(dispatchOrders, ticketDirection, vehiclePlate)
    if (d) {
      autoMatchedKeyRef.current = key
      setSelectedDispatchOrderId(d.id)
      if (!driverName && d.driver_name) setDriverName(d.driver_name)
      if (!driverPhone && d.driver_phone) setDriverPhone(d.driver_phone)
      message.info(`Đã tự khớp lệnh ${d.code} theo biển số ${vehiclePlate} — sai thì bấm ✕ ở ô lệnh để bỏ`)
    }
  }, [vehiclePlate, dispatchOrders, ticket, ticketDirection, selectedDispatchOrderId, dispatchPickShown])

  // PĐ cân lần 2 (đi lấy mủ): tra pallet CÒN TRÊN XE (TL đã khai) để điền sẵn + đối chiếu,
  // KỂ CẢ phiếu chưa nối reference — tự khớp lệnh theo biển số. Đồng thời set order id để
  // lưu pd_net + ẩn lệnh khi hoàn tất.
  useEffect(() => {
    if (currentFacility?.code !== 'PD') return
    if (ticket?.ticket_type !== 'fetch' || ticket?.status !== 'weighing_tare') return
    if (tlReturnPallet) return  // đã nạp rồi
    const norm = (s?: string | null) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    let orderId = (ticket as any).reference_id || selectedDispatchOrderId || ''
    if (!orderId) {
      const plate = norm(ticket.vehicle_plate || vehiclePlate)
      const m = dispatchOrders.filter(d => (d as any).trip_type === 'fetch_mu' && norm(d.tractor_plate) === plate)
      if (m.length === 1) orderId = m[0].id
    }
    if (!orderId) return
    const oid = orderId
    dispatchService.getFetchReturnPallet(oid).then(ret => {
      console.log('[fetch L2 PĐ] tra pallet TL khai:', ret, '· order=', oid)
      if (ret.plastic || ret.steel) {
        setTlReturnPallet({ plastic: ret.plastic, steel: ret.steel })
        setTlNetKg(ret.tlNetKg)
        // PALLET TẠM KHÓA: KHÔNG điền pallet vào phiếu cân nữa (khỏi trừ vào NET).
        if (PALLET_ENABLED) { setPalletPlastic(ret.plastic); setPalletSteel(ret.steel) }
      }
      if (!selectedDispatchOrderId) setSelectedDispatchOrderId(oid)
    }).catch(() => {})
  }, [ticket, currentFacility, dispatchOrders, vehiclePlate, tlReturnPallet, selectedDispatchOrderId])

  // Mở lại phiếu XUẤT: khôi phục lệnh điều động đã gắn (reference_id) hoặc khớp biển số
  // → hộp khoá hiện đúng lệnh, đồng bộ KL về lệnh khi hoàn tất.
  useEffect(() => {
    if (ticket?.ticket_type !== 'out' || selectedDispatchOrderId) return
    const norm = (s?: string | null) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    let orderId = (ticket as any).reference_id || ''
    if (!orderId) {
      const plate = norm(ticket.vehicle_plate)
      const m = dispatchOrders.filter(d => norm(d.tractor_plate) === plate)
      if (m.length === 1) orderId = m[0].id
    }
    if (orderId) setSelectedDispatchOrderId(orderId)
  }, [ticket, dispatchOrders, selectedDispatchOrderId])

  const selectedDispatch = dispatchOrders.find(d => d.id === selectedDispatchOrderId)
  const dispatchPlannedKg = dispatchLines.reduce((s, l) => s + (l.weight_kg || 0), 0)

  // Load existing ticket if editing
  useEffect(() => {
    if (ticketId) {
      loadTicket(ticketId)
    }
  }, [ticketId])

  async function loadTicket(id: string) {
    setLoading(true)
    try {
      const t = await weighbridgeService.getById(id)
      if (t) {
        setTicket(t)
        // Sync direction toggle với ticket type từ DB
        if (t.ticket_type === 'in' || t.ticket_type === 'out' || t.ticket_type === 'gate' || t.ticket_type === 'fetch') {
          setTicketDirection(t.ticket_type)
        }
        setVehiclePlate(t.vehicle_plate)
        setDriverName(t.driver_name || '')
        setNotes(t.notes || '')
        // Load rubber fields from extended columns
        const ext = t as any
        // Sync SO/container nếu OUT
        if (ext.sales_order_id) setSelectedSalesOrderId(ext.sales_order_id)
        if (ext.container_id) setSelectedContainerId(ext.container_id)
        // ĐỢT 2: Sync lệnh điều động đã gắn (reference_type='dispatch_order')
        console.log('[fetch] reference trên phiếu:', ext.reference_type, ext.reference_id)
        if (ext.reference_type === 'dispatch_order' && ext.reference_id) setSelectedDispatchOrderId(ext.reference_id)
        if (ext.deal_id) { setSelectedDealId(ext.deal_id); setSourceType('deal') }
        if (ext.supplier_id) { setSelectedSupplierId(ext.supplier_id); setSourceType('supplier') }
        if (ext.partner_id && !ext.deal_id && !ext.supplier_id) setSourceType('partner_direct')
        // Thành phẩm: bật lại chế độ + luôn tách lô theo mã hàng ở cân lần 2
        if (ext.cargo_kind === 'finished' || ext.source_type === 'finished_goods') {
          setCargoKind('finished')
          setFgSupplierName(ext.supplier_name || '')
          setManifestNo(ext.manifest_no || '')
          setNhapSplitOn(true)
        }
        // Tên nguồn để ghim tóm tắt: ưu tiên supplier_name, nếu trống thì tra b2b_partners theo partner_id
        if (ext.supplier_name) {
          setSelectedSourceName(ext.supplier_name)
        } else if (ext.partner_id) {
          supabase.from('b2b_partners').select('name').eq('id', ext.partner_id).maybeSingle()
            .then(({ data }) => { if (data?.name) setSelectedSourceName(data.name) })
        }
        if (ext.rubber_type) {
          setRubberType(ext.rubber_type)
          if (t.ticket_type === 'out') setOutRubberTypes(String(ext.rubber_type).split(',').map((s) => s.trim()).filter(Boolean))
        }
        if (ext.destination) setDestination(ext.destination)
        if (ext.deduction_kg) setDeductionKg(ext.deduction_kg)
        // F2 TL: restore ĐỐT + DRC thực + consolidation_code nếu đã save trước đó
        if (ext.field_dot_reading != null) setDotReading(ext.field_dot_reading)
        if (ext.qc_actual_drc != null) setActualDrc(ext.qc_actual_drc)
        if (ext.qc_drc_source === 'lookup' || ext.qc_drc_source === 'manual') {
          setDrcSource(ext.qc_drc_source)
        }
        if (ext.consolidation_code) setConsolidationCode(ext.consolidation_code)
        // Đợt 1: pre-fill pallet lần 2 = lần 1 (đọc slot đã lưu ở lần cân 1).
        // NHẬP: L1=gross → slot gross. XUẤT/CỔNG: L1=tare → slot tare.
        const isReverseFlow = t.ticket_type === 'out' || t.ticket_type === 'gate' || t.ticket_type === 'fetch'
        if (t.status === 'weighing_tare' && t.ticket_type === 'fetch' && currentFacility?.code === 'PD' && ext.reference_id) {
          // 4-lần-cân — PĐ cân VỀ (mốc 4): pallet điền sẵn từ số TL khai (pallet_return) để đối chiếu.
          try {
            const ret = await dispatchService.getFetchReturnPallet(ext.reference_id)
            console.log('[fetch L2 PĐ] pallet TL khai (return):', ret)
            setTlReturnPallet({ plastic: ret.plastic, steel: ret.steel })
            setTlNetKg(ret.tlNetKg)
            // PALLET TẠM KHÓA: chỉ đọc số TL khai để HIỂN THỊ đối chiếu, không điền vào phiếu cân.
            if (PALLET_ENABLED) {
              if (ret.plastic || ret.steel) { setPalletPlastic(ret.plastic); setPalletSteel(ret.steel) }
              else { setPalletPlastic(Number(ext.pallet_plastic_tare || 0)); setPalletSteel(Number(ext.pallet_steel_tare || 0)) }
            }
          } catch {
            if (PALLET_ENABLED) { setPalletPlastic(Number(ext.pallet_plastic_tare || 0)); setPalletSteel(Number(ext.pallet_steel_tare || 0)) }
          }
        } else if (!PALLET_ENABLED) {
          // PALLET TẠM KHÓA: không điền lại pallet cho lần cân 2 → NET = |lần 1 − lần 2|.
          setPalletPlastic(0); setPalletSteel(0)
        } else if (t.status === 'weighing_tare') {
          setPalletPlastic(Number((isReverseFlow ? ext.pallet_plastic_tare : ext.pallet_plastic_gross) || 0))
          setPalletSteel(Number((isReverseFlow ? ext.pallet_steel_tare : ext.pallet_steel_gross) || 0))
        } else if (t.ticket_type === 'fetch') {
          // Đợt 2 — Cân lần 1 đi lấy mủ: pallet MANG ĐI đã lưu vào slot tare lúc tạo phiếu.
          // Slot có số → hiện lại. Slot trống → GIỮ NGUYÊN state (đã điền lúc chọn lệnh),
          // TUYỆT ĐỐI không reset 0 (đây là chỗ trước đây xoá mất pallet).
          const pp = Number(ext.pallet_plastic_tare || 0)
          const ps = Number(ext.pallet_steel_tare || 0)
          console.log('[fetch L1] pallet từ phiếu (slot tare):', { pp, ps })
          if (pp || ps) { setPalletPlastic(pp); setPalletSteel(ps) }
        } else {
          setPalletPlastic(0)
          setPalletSteel(0)
        }
        // Calculate if both weights exist
        if (t.gross_weight != null && t.tare_weight != null) {
          recalculate(t.gross_weight, t.tare_weight, ext.deduction_kg || 0, undefined, undefined, ext.price_unit,
            Number(ext.pallet_kg_gross || 0), Number(ext.pallet_kg_tare || 0))
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Không thể tải phiếu cân')
    } finally {
      setLoading(false)
    }
  }

  // ============================================================================
  // VEHICLE AUTOCOMPLETE
  // ============================================================================

  async function handlePlateSearch(search: string) {
    setVehiclePlate(search.toUpperCase())
    if (search.length >= 2) {
      const history = await weighbridgeService.getPlateHistory(search)
      setPlateHistory(history)
    }
  }

  // G-7: check cùng biển số đã có phiếu cân hôm nay chưa.
  // Chạy khi plate dài đủ (full plate) — không bắn warning khi typing dở.
  async function checkPlateDupToday(plate: string) {
    const trimmed = plate.trim().toUpperCase()
    if (trimmed.length < 5) { setDupPlateWarning(null); return }
    const todayStart = new Date(); todayStart.setHours(0,0,0,0)
    let q = supabase
      .from('weighbridge_tickets')
      .select('code, status')
      .eq('vehicle_plate', trimmed)
      .gte('created_at', todayStart.toISOString())
      .neq('status', 'cancelled')
      // Bỏ phiếu CÂN MỦ LẺ ra: hộ dân bán mủ sáng bằng xe cùng biển số sẽ làm banner này
      // báo trùng giả, kèm mã ML-... mà thao tác viên cân xe không tra được ở đâu.
      // .or(is null, neq) vì .neq trần sẽ loại luôn dòng ticket_type NULL.
      .or('ticket_type.is.null,ticket_type.neq.retail')
    if (ticket?.id) q = q.neq('id', ticket.id)
    const { data } = await q
    const codes = (data || []).map((r: any) => r.code).filter(Boolean)
    setDupPlateWarning(codes.length > 0 ? { count: codes.length, codes } : null)
  }

  async function handlePlateSelect(plate: string) {
    setVehiclePlate(plate)
    // Auto-fill from history
    const recent = await weighbridgeService.getRecentByPlate(plate, 1)
    if (recent.length > 0) {
      setDriverName(recent[0].driver_name || '')
    }
    // Tare suggestion
    const suggestion = await weighbridgeService.getSuggestedTare(plate)
    setTareSuggestion(suggestion)
  }

  // ============================================================================
  // DEAL AUTO-FILL
  // ============================================================================

  async function loadDeliveryPlans(dealId: string) {
    try {
      const { dealDeliveryPlanService } = await import('@erp/services/b2b/dealDeliveryPlanService')
      const plans = await dealDeliveryPlanService.getByDeal(dealId)
      setDeliveryPlans(plans)
    } catch (e) {
      console.warn('[loadDeliveryPlans] failed:', e)
      setDeliveryPlans([])
    }
  }

  async function handleDealSelect(dealId: string) {
    setSelectedDealId(dealId)
    setSelectedSupplierId('')
    setSelectedPlanId('')
    const deal = deals.find((d) => d.id === dealId)
    if (!deal) return
    setSelectedSourceName(deal.partner_name || '')

    // Load xe đã khai báo cho Deal này
    loadDeliveryPlans(dealId)

    // Auto-fill from deal (đã select expected_drc, unit_price, price_unit,
    // rubber_type trong getActiveDealsForStockIn)
    const ext = deal as any
    if (ext.rubber_type) {
      setRubberType(ext.rubber_type)
    } else if (ext.product_name) {
      const lower = ext.product_name.toLowerCase()
      if (lower.includes('đông') || lower.includes('dong')) setRubberType('mu_dong')
      else if (lower.includes('nước') || lower.includes('nuoc')) setRubberType('mu_nuoc')
      else if (lower.includes('tạp') || lower.includes('tap')) setRubberType('mu_tap')
      else if (lower.includes('svr')) setRubberType('svr')
    }
    // Giá / DRC kỳ vọng / price_unit: KHÔNG auto-fill từ deal nữa — giá giải tại ĐNTT.

    // Biển số + tài xế: operator chọn từ dropdown "Xe đã khai báo" (các
    // plan status='pending') hoặc tự nhập nếu xe chưa khai báo.
  }

  function handlePlanSelect(planId: string) {
    setSelectedPlanId(planId)
    const plan = deliveryPlans.find((p) => p.id === planId)
    if (!plan) return
    // Prefill xe + tài xế từ kế hoạch
    setVehiclePlate((plan.vehicle_plate || '').toUpperCase())
    setDriverName(plan.driver_name || '')
    setDriverPhone(plan.driver_phone || '')
    if (plan.notes) setNotes(prev => prev || plan.notes)
  }

  // ============================================================================
  // CALCULATIONS
  // ============================================================================

  function recalculate(
    gross: number, tare: number, ded: number,
    drc?: number | null, price?: number | null, pUnit?: 'wet' | 'dry',
    palletGrossKg = 0, palletTareKg = 0,
  ) {
    const c = calculateWeights(gross, tare, {
      deduction_kg: ded,
      expected_drc: drc ?? undefined,
      unit_price: price ?? undefined,
      price_unit: pUnit,
      pallet_gross_kg: palletGrossKg,
      pallet_tare_kg: palletTareKg,
    })
    setCalc(c)
    return c
  }

  // ============================================================================
  // ACTIONS
  // ============================================================================

  /** Gắn phiếu cân ↔ lệnh điều động (link xuôi reference_*). Lỗi không chặn cân nhưng PHẢI báo —
   *  bản cũ bọc try/catch quanh supabase (không bao giờ throw) nên gắn hỏng là im lặng. */
  async function linkTicketToDispatch(ticketId: string, orderId: string) {
    const { error: linkErr } = await supabase.from('weighbridge_tickets')
      .update({ reference_type: 'dispatch_order', reference_id: orderId })
      .eq('id', ticketId)
    if (linkErr) {
      console.warn('Gắn lệnh điều động lỗi:', linkErr.message)
      message.warning('Chưa gắn được lệnh điều động vào phiếu — phiếu vẫn cân bình thường, báo quản trị để gắn lại.')
    }
  }

  /** Chọn lệnh ở ô XUẤT / NHẬP / CỔNG: điền sẵn biển số + tài xế + SĐT; phiếu đã tạo (chọn muộn) → gắn ngay. */
  async function pickDispatch(v?: string) {
    setSelectedDispatchOrderId(v || '')
    const d = v ? dispatchOrders.find(o => o.id === v) : null
    if (d) {
      if (d.tractor_plate) setVehiclePlate(d.tractor_plate.toUpperCase())
      if (d.driver_name) setDriverName(d.driver_name)
      if (d.driver_phone) setDriverPhone(d.driver_phone)
    }
    if (ticket && v) await linkTicketToDispatch(ticket.id, v)
  }

  async function handleCreate() {
    if (!vehiclePlate.trim()) {
      setError('Nhập biển số xe')
      return
    }
    // Phiếu nhập mủ phải gắn NGUỒN để không "vô chủ" (mủ bộc phát phải gắn đại lý → tính thưởng).
    // Bỏ qua nếu là phiếu chuyển kho nội bộ (transfer) — không phải nguồn mua.
    if (ticketDirection === 'in' && isFinished) {
      // Thành phẩm: biết mua của ai + ít nhất 1 mã hàng có loại hàng (grade). Số cân lấy ở cân lần 2.
      if (!fgSupplierName.trim()) { setError('Nhập tên nhà máy / nhà cung cấp bán thành phẩm'); return }
      const declared = nhapLots.filter(l => l.code.trim() || l.grade || l.baleCount || l.declaredKg)
      if (!declared.length) { setError('Khai ít nhất 1 mã hàng trên xe (loại hàng SVR 3L / SVR 10 / RSS…)'); return }
      if (declared.some(l => !l.grade)) { setError('Mỗi mã hàng phải chọn LOẠI HÀNG (grade)'); return }
    } else if (ticketDirection === 'in' && !selectedTransferId) {
      if (sourceType === 'deal' && !selectedDealId) { setError('Vui lòng chọn Deal nguồn'); return }
      if (sourceType === 'supplier' && !selectedSupplierId) { setError('Vui lòng chọn nhà cung cấp'); return }
      if (sourceType === 'partner_direct' && !directPartnerId) { setError('Mủ bộc phát phải gắn đại lý (để gom & tính thưởng) — vui lòng chọn đại lý'); return }
      // Bắt buộc chọn LOẠI MỦ (không còn mặc định) — chọn nhầm sẽ sai lô nhập, thưởng và tiền.
      if (!rubberType) { setError('Vui lòng chọn LOẠI MỦ (Mủ nước / Mủ tạp / …)'); return }
    }
    // TẠM BỎ ràng buộc gắn phiếu chuyển kho cho XUẤT — đang chốt quy trình cân
    // xuất 2 lần trước, chưa đụng tới phiếu/trừ kho. Bật lại khi xong quy trình:
    // if (ticketDirection === 'out' && !currentFacility?.can_ship_to_customer && !selectedTransferId) {
    //   setError('Xuất ở nhà máy này phải gắn PHIẾU CHUYỂN KHO — vui lòng chọn phiếu chuyển ở trên'); return
    // }
    setLoading(true)
    setError('')
    try {
      const t = await weighbridgeService.create(
        {
          vehicle_plate: vehiclePlate.trim(),
          driver_name: driverName || undefined,
          driver_phone: driverPhone || undefined,
          ticket_type: ticketDirection,
          notes: notes || undefined,
          facility_id: currentFacility?.id || null,
          facility_code: currentFacility?.code || null,  // → mã CX-<NM>-... không trùng giữa nhà máy
        },
        operator?.id,
      )

      // Gắn Lệnh điều động (mọi loại phiếu có ô chọn lệnh) — báo cáo biết chuyến nào, XUẤT còn đồng bộ KL
      // về container khi hoàn tất, Nhận mủ ghi KL mủ về lệnh.
      if (dispatchPickShown && selectedDispatchOrderId) await linkTicketToDispatch(t.id, selectedDispatchOrderId)

      // GATE (cân cổng — hàng nội bộ): KHÔNG gắn nguồn mủ/deal/transfer/SO,
      // KHÔNG lưu rubber fields (không dính tồn kho/DRC). Chỉ biển số + ghi chú (+ lệnh điều động ở trên).
      if (ticketDirection === 'gate') {
        setTicket(t)
        setSuccess('Đã tạo phiếu cân cổng — Sẵn sàng cân lần 1 (xe vào)')
        navigate(`/weigh/${t.id}`, { replace: true })
        return
      }

      // Mã hàng/Lô hàng đã gõ ngay ở bước Tạo phiếu → lưu (create() không gửi
      // consolidation_code). Ở cân lần 1 thì ô Mã hàng/Lô tự lưu onBlur.
      if (consolidationCode.trim()) {
        try {
          await supabase.from('weighbridge_tickets')
            .update({ consolidation_code: consolidationCode.trim() }).eq('id', t.id)
        } catch (e) { console.warn('Link consolidation_code failed:', e) }
      }

      // S3 OUT: link sales_order + container nếu user đã chọn
      if (ticketDirection === 'out' && (selectedSalesOrderId || selectedContainerId)) {
        try {
          const updates: Record<string, any> = {}
          if (selectedSalesOrderId) updates.sales_order_id = selectedSalesOrderId
          if (selectedContainerId) updates.container_id = selectedContainerId
          await supabase.from('weighbridge_tickets').update(updates).eq('id', t.id)
        } catch (e) {
          console.warn('Link SO/container failed:', e)
        }
      }

      // ĐỢT 2 fetch: LƯU THẲNG pallet MANG ĐI (đã điền lúc chọn lệnh) vào slot tare (L1=tare)
      // ngay lúc tạo phiếu → cân lần 1 hiện lại đúng dù đã chuyển trang (khỏi query lại lệnh).
      if (PALLET_ENABLED && ticketDirection === 'fetch' && (palletPlastic || palletSteel)) {
        try {
          await supabase.from('weighbridge_tickets').update({
            pallet_plastic_tare: palletPlastic || 0,
            pallet_steel_tare: palletSteel || 0,
            pallet_kg_tare: palletKg || 0,
          }).eq('id', t.id)
        } catch (e) { console.warn('[fetch] lưu pallet mang đi lỗi:', e) }
      }

      // F3: Link transfer_id nếu user đã chọn phiếu chuyển kho
      if (selectedTransferId) {
        try {
          await supabase.from('weighbridge_tickets').update({ transfer_id: selectedTransferId }).eq('id', t.id)
        } catch (e) {
          console.warn('Link transfer failed:', e)
        }
      }
      setTicket(t)

      // Save rubber fields. Không lưu đơn giá / DRC kỳ vọng — giải tại ĐNTT.
      // source_type lưu thẳng từ UI để khỏi đoán qua FK (Commit C - audit fix).
      const rubberData: RubberWeighData = {
        // XUẤT: gộp nhiều loại "mu_dong,mu_nuoc" (chọn tay); NHẬP: 1 loại
        rubber_type: ticketDirection === 'out'
          ? (outRubberTypes.length ? outRubberTypes.join(',') : '')
          : rubberType,
        price_unit: priceUnit,
        destination: destination || undefined,
        deduction_kg: deductionKg,
        source_type: ticketDirection === 'in' ? (isFinished ? 'finished_goods' : sourceType) : 'transfer',
      }
      if (ticketDirection === 'in' && isFinished) {
        // Thành phẩm: không rubber_type/partner (bridge intake tự bỏ qua), giá theo kg
        rubberData.rubber_type = undefined
        rubberData.supplier_name = fgSupplierName.trim()
        rubberData.price_unit = 'wet'
        try {
          await supabase.from('weighbridge_tickets')
            .update({ cargo_kind: 'finished', manifest_no: manifestNo.trim() || null })
            .eq('id', t.id)
          // Lưu các mã hàng đã khai (net_kg = 0, sẽ được thay bằng số cân thật ở cân lần 2)
          const declared = nhapLots.filter(l => l.code.trim() || l.grade || l.baleCount || l.declaredKg)
          if (declared.length) {
            await supabase.from('weighbridge_ticket_lots').delete().eq('ticket_id', t.id)
            const { error: lotErr } = await supabase.from('weighbridge_ticket_lots').insert(declared.map((l, i) => ({
              ticket_id: t.id,
              lot_code: l.code.trim() || null,
              grade: l.grade || null,
              bale_count: l.baleCount ?? null,
              bale_kg: l.baleKg ?? null,
              declared_kg: l.declaredKg ?? null,
              net_kg: 0,
              is_derived: i === declared.length - 1,
              sort_order: i + 1,
            })))
            if (lotErr) console.warn('[thành phẩm] lưu mã hàng khai báo lỗi:', lotErr.message)
            setNhapLots(declared.map(l => ({ ...l, weighAfter: null })))
          }
        } catch (e) { console.warn('[thành phẩm] lưu cargo_kind lỗi:', e) }
      } else if (sourceType === 'deal' && selectedDealId) {
        const deal = deals.find((d) => d.id === selectedDealId)
        rubberData.deal_id = selectedDealId
        rubberData.partner_id = (deal as any)?.partner_id
        rubberData.supplier_name = deal?.partner_name || ''
      } else if (sourceType === 'supplier' && selectedSupplierId) {
        const sup = suppliers.find((s) => s.id === selectedSupplierId)
        rubberData.supplier_id = selectedSupplierId
        rubberData.supplier_name = sup?.name
      } else if (sourceType === 'partner_direct' && directPartnerId) {
        // Cân không có deal: chọn đại lý B2B trực tiếp + chọn loại mủ
        rubberData.partner_id = directPartnerId
        rubberData.rubber_type = rubberType  // mu_* (từ card "Loại mủ") — trigger bridge → intake
      }
      await saveRubberFields(t.id, rubberData)

      setSuccess('Đã tạo phiếu — Sẵn sàng cân lần 1')
      navigate(`/weigh/${t.id}`, { replace: true })
    } catch (err: any) {
      setError(err?.message || 'Không thể tạo phiếu cân')
    } finally {
      setLoading(false)
    }
  }

  async function handleRecordWeight() {
    if (!ticket) return

    const weight = scale.connected && scale.liveWeight
      ? scale.liveWeight.weight
      : manualWeight

    if (!weight || weight <= 0) {
      setError('Chưa có số cân. Đọc từ cân hoặc nhập tay.')
      return
    }

    setLoading(true)
    setError('')
    try {
      let updated: WeighbridgeTicket
      // Đợt 1: pallet CHỈ áp cho XUẤT ở NM vệ tinh (TL/LAO) và CỔNG (nhập nội bộ) ở PĐ.
      // Nhập mủ thường (TL mủ nước / PĐ đại lý) + xuất bán khách (PĐ) → không có pallet.
      // Service tự gắn kg vào slot gross/tare theo luồng + tính net mủ thuần.
      // PALLET TẠM KHÓA → luôn gửi 0, KL pallet KHÔNG còn trừ vào NET (xem featureFlags.ts).
      const palletRelevant = PALLET_ENABLED && (
        (!currentFacility?.can_ship_to_customer && ticket.ticket_type === 'out') ||
        (currentFacility?.code === 'PD' && ticket.ticket_type === 'gate') ||
        ticket.ticket_type === 'fetch')
      const palletInput = palletRelevant
        ? { plastic: palletPlastic || 0, steel: palletSteel || 0, kg: palletKg }
        : { plastic: 0, steel: 0, kg: 0 }
      // OUT 2-weigh — đo THỰC khối lượng hàng:
      //   • Lần 1 = XE RỖNG (tare)  → lần 2 = XE + HÀNG (gross)
      //   • NET hàng = gross − tare (không còn neo theo planned / tare cố định container)
      // OUT và GATE dùng chung luồng 2-weigh đo thực (NET hàng = |lần2 − lần1|).
      // OUT: lần1 = xe rỗng → lần2 = xe + hàng. GATE (cân cổng): lần1 = xe vào → lần2 = xe ra.
      // FETCH ở PĐ (xe VỀ đã đầy mủ) → cân ĐẦY trước như NHẬP: rơi xuống nhánh dưới.
      // Phiếu fetch cũ đang cân dở (đã cân rỗng lần 1) vẫn đi nhánh này → không vỡ.
      const fetchLoadedFirst =
        ticket.ticket_type === 'fetch' && isLoadedWeighFirst(ticket, currentFacility?.code)
      if (!fetchLoadedFirst &&
          (ticket.ticket_type === 'out' || ticket.ticket_type === 'gate' || ticket.ticket_type === 'fetch')) {
        const isGateTicket = ticket.ticket_type === 'gate'
        if (ticket.status === 'weighing_gross') {
          // Lần 1
          updated = await weighbridgeService.updateOutTareFirst(ticket.id, weight, operator?.id, palletInput)
          setTicket(updated)
          setSuccess(isGateTicket
            ? `Cân lần 1 (xe vào): ${weight.toLocaleString()} kg — chờ cân lần 2 (xe ra)`
            : `Cân lần 1 (xe rỗng): ${weight.toLocaleString()} kg — chờ xếp hàng rồi cân lần 2`)
          setManualWeight(null)
          if (cameraCaptureRef.current) cameraCaptureRef.current('L1').catch(() => {})
        } else {
          // Lần 2 → tính NET mủ = (gross − pallet_gross) − (tare − pallet_tare)
          updated = await weighbridgeService.updateOutGrossSecond(ticket.id, weight, operator?.id, palletInput)
          setTicket(updated)
          const c = recalculate(weight, updated.tare_weight!, deductionKg, undefined, undefined, priceUnit,
            Number((updated as any).pallet_kg_gross || 0), Number((updated as any).pallet_kg_tare || 0))
          setSuccess(isGateTicket
            ? `Cân lần 2 (xe ra): ${weight.toLocaleString()} kg → KL hàng: ${c.net_weight.toLocaleString('vi-VN')} kg`
            : `Cân lần 2 (xe + hàng): ${weight.toLocaleString()} kg → NET hàng: ${c.net_weight.toLocaleString('vi-VN')} kg`)
          setManualWeight(null)
          if (cameraCaptureRef.current) cameraCaptureRef.current('L2').catch(() => {})
          // ĐỢT 2: ghi KL net về lệnh điều động (chỉ XUẤT, không gate).
          // 1 lệnh = cả xe → áp cho TẤT CẢ container của lệnh, chia net theo tỉ lệ kế hoạch.
          if (selectedDispatchOrderId && dispatchLines.length > 0 && ticket.ticket_type === 'out') {
            dispatchService.syncWeighing({
              orderId: selectedDispatchOrderId,
              lineIds: dispatchLines.map(l => l.id),
              ticketId: ticket.id,
              netWeight: c.net_weight,
            }).catch(e => console.warn('Sync dispatch weighing failed:', e))
          }
        }
        return
      }

      if (ticket.status === 'weighing_gross') {
        updated = await weighbridgeService.updateGrossWeight(ticket.id, weight, operator?.id, palletInput)
        setTicket(updated)
        setSuccess(`Cân lần 1 (Xe + hàng): ${weight.toLocaleString()} kg`)
        setManualWeight(null)
        // Auto chụp + lưu ảnh camera lần 1
        if (cameraCaptureRef.current) {
          cameraCaptureRef.current('L1').catch(() => {})
        }
      } else {
        // F2 TL: nếu là mủ nước + có ĐỐT/DRC nhập → save kèm tare weight
        // (quy trình: cân gross → lấy mẫu → đốt → xã mủ → cân tare + ĐỐT/DRC)
        const drcExtras = (rubberType === 'mu_nuoc' || dotReading != null || actualDrc != null)
          ? {
              field_dot_reading: dotReading,
              qc_actual_drc: actualDrc,
              qc_drc_source: drcSource,
              consolidation_code: consolidationCode.trim() || null,
            }
          : undefined
        updated = await weighbridgeService.updateTareWeight(ticket.id, weight, operator?.id, drcExtras, palletInput)
        setTicket(updated)
        // Tách lô INLINE (NHẬP ở PĐ, hoặc thành phẩm ở mọi nhà máy): lưu KL từng lô = hiệu 2 lần cân liên tiếp (best-effort).
        if (nhapSplitOn && ticket.ticket_type === 'in' && (currentFacility?.code === 'PD' || isFinished) && updated.gross_weight) {
          try { await saveNhapSplitLots(updated.gross_weight, weight) }
          catch (e: any) { console.warn('Lưu tách lô NHẬP lỗi:', e?.message || e) }
        }
        // Recalculate với DRC thực đo tại cân (không còn fallback expectedDrc).
        const c = recalculate(
          updated.gross_weight!, weight, deductionKg,
          actualDrc, undefined, priceUnit,
          Number((updated as any).pallet_kg_gross || 0), Number((updated as any).pallet_kg_tare || 0),
        )
        setSuccess(`Cân lần 2 (Xe rỗng): ${weight.toLocaleString()} kg — KL mủ: ${c.net_weight.toLocaleString()} kg`)
        setManualWeight(null)
        // Auto chụp + lưu ảnh camera lần 2
        if (cameraCaptureRef.current) {
          cameraCaptureRef.current('L2').catch(() => {})
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Không thể ghi trọng lượng')
    } finally {
      setLoading(false)
    }
  }

  async function handleComplete(skipChecks = false) {
    if (!ticket) return
    if (!skipChecks) {
      // ⚠ CHỐNG CHỌN NHẦM LOẠI MỦ: ĐỐT/DRC chỉ tồn tại ở MỦ NƯỚC. Nếu phiếu có
      // ĐỐT/DRC (ô nhập, hoặc thợ cân gõ tay vào Ghi chú vì card DRC không hiện)
      // mà loại mủ KHÔNG phải mủ nước → gần như chắc chắn chọn nhầm.
      // Chặn ở đây vì lô nhập (rubber_intake_batches) chỉ sinh khi HOÀN TẤT —
      // lúc này vẫn đổi lại loại mủ được.
      const drcInNotes = /(\bdrc\b|đốt|\bdot\b)/i.test(notes || '')
      const wrongRubberType =
        ticket.ticket_type === 'in' && !isFinished &&
        rubberType !== 'mu_nuoc' &&
        (drcInNotes || dotReading != null || actualDrc != null)
      if (wrongRubberType) {
        Modal.confirm({
          title: '⚠ Loại mủ có thể bị chọn NHẦM',
          content:
            'Phiếu này có ĐỐT/DRC — mà ĐỐT/DRC chỉ dùng cho MỦ NƯỚC, còn Loại mủ đang chọn KHÔNG phải mủ nước. ' +
            'Hãy quay lại đổi Loại mủ sang "💧 Mủ nước" (vẫn sửa được vì phiếu chưa hoàn tất). ' +
            'Nếu vẫn hoàn tất sai, lô nhập + thưởng + tiền sẽ sai và phải nhờ admin sửa bằng SQL.',
          okText: 'Vẫn hoàn tất',
          okButtonProps: { danger: true },
          cancelText: 'Quay lại đổi loại mủ',
          onOk: () => handleComplete(true),
        })
        return
      }
    }
    // Guard Tân Lâm: phiếu mủ nước IN cần ĐỐT + DRC để tính KL khô. Hoàn tất mà
    // thiếu DRC → mất dữ liệu quan trọng. Cảnh báo trước, cho phép vẫn hoàn tất.
    if (!skipChecks) {
      const missingDrc =
        ticket.ticket_type === 'in' && !isFinished &&
        (rubberType === 'mu_nuoc' || dotReading != null) &&
        actualDrc == null
      if (missingDrc) {
        Modal.confirm({
          title: 'Chưa nhập DRC cho mủ nước',
          content:
            'Phiếu mủ nước cần ĐỐT + DRC để tính khối lượng khô. Hoàn tất khi chưa có DRC sẽ thiếu dữ liệu quyết toán. Vẫn hoàn tất?',
          okText: 'Vẫn hoàn tất',
          okButtonProps: { danger: true },
          cancelText: 'Quay lại nhập DRC',
          onOk: () => handleComplete(true),
        })
        return
      }
    }
    setLoading(true)
    setError('')
    try {
      const updated = await weighbridgeService.complete(ticket.id)
      setTicket(updated)

      // Đợt 2 fetch (đi lấy mủ): lưu loại mủ + mã lô + ghi kết quả cân vào lệnh (4 lần đối chiếu).
      if (ticket.ticket_type === 'fetch') {
        try {
          await supabase.from('weighbridge_tickets').update({
            rubber_type: rubberType || null,
            consolidation_code: consolidationCode.trim() || null,
          }).eq('id', ticket.id)
        } catch (e) { console.warn('[fetch] lưu loại mủ/lô lỗi:', e) }

        const fetchOrderId = (ticket as any).reference_id || selectedDispatchOrderId
        const netKg = Number(updated.net_weight || 0)
        const nowIso = new Date().toISOString()
        if (fetchOrderId) {
          try {
            if (currentFacility?.code === 'PD') {
              // PĐ cân VỀ (mốc 4) → ghi KL mủ PĐ + ẨN lệnh (xong quá trình).
              await dispatchService.savePdWeigh(fetchOrderId, netKg, nowIso)
              await dispatchService.markFetchWeighed(fetchOrderId, ticket.id)
            } else {
              // TL/LAO cân RỜI NM (mốc 3) → ghi KL mủ TL + pallet CÒN TRÊN XE.
              // KHÔNG ẩn lệnh — PĐ còn cân lần về (mốc 4).
              await dispatchService.saveTlWeigh(fetchOrderId, {
                ticketId: ticket.id, netKg,
                palletPlastic: palletPlastic || 0, palletSteel: palletSteel || 0,
                weighedAt: nowIso,
              })
            }
          } catch (e) { console.warn('[fetch] ghi kết quả cân vào lệnh lỗi:', e) }
        }
      }

      // Save calculated values
      if (calc) {
        await saveCalculatedValues(ticket.id, calc)
      }

      // ĐỒNG BỘ ĐỐT/DRC sang lý lịch mủ NGAY khi hoàn tất (mủ nước phải có DRC/ĐỐT).
      // Bridge tạo batch lúc complete; cập nhật thẳng để không phụ thuộc bridge copy / nút Lưu tay.
      if (ticket.ticket_type === 'in' && (actualDrc != null || dotReading != null)) {
        try {
          await supabase.from('rubber_intake_batches')
            .update({ drc_percent: actualDrc, field_dot_reading: dotReading })
            .eq('weighbridge_ticket_id', ticket.id)
        } catch (e) { console.warn('[complete] sync ĐỐT/DRC sang lý lịch lỗi:', e) }
      }

      // Update deal if linked — chỉ cho IN (deal nhập). OUT không sync ở đây
      // vì stock-out chưa confirmed (chỉ tạo draft, user pick batch + confirm sau).
      if (selectedDealId && updated.net_weight && ticket.ticket_type === 'in') {
        try {
          await dealWmsService.updateDealStockInTotals(selectedDealId)
        } catch { /* non-blocking */ }

        // Match delivery plan theo vehicle_plate → auto-fill actual_kg +
        // variance. Admin đã declare plan trước → cân xong auto match.
        // Non-blocking: nếu không có plan match thì bỏ qua (xe không được
        // khai báo trước, vẫn cân bình thường).
        try {
          const { dealDeliveryPlanService } = await import('@erp/services/b2b/dealDeliveryPlanService')
          await dealDeliveryPlanService.matchFromWeighbridge({
            deal_id: selectedDealId,
            vehicle_plate: vehiclePlate.trim(),
            weigh_ticket_id: ticket.id,
            actual_kg: updated.net_weight,
          })
          // Reload plans để dropdown gạch xe vừa cân
          loadDeliveryPlans(selectedDealId)
        } catch (err) {
          console.warn('[delivery-plan] match failed (non-blocking):', err)
        }
      }

      // C1: Auto-sync INBOUND → tạo phiếu nhập kho NVL từ phiếu cân
      //     (feature flag VITE_AUTO_WEIGHBRIDGE_SYNC). Chỉ chạy cho
      //     ticket_type='in' — tránh lỡ tạo stock-in từ outbound ticket.
      if (
        ticket.ticket_type === 'in' &&
        import.meta.env.VITE_AUTO_WEIGHBRIDGE_SYNC === 'true'
      ) {
        try {
          // F2 multi-facility: chỉ pick kho NVL CÙNG facility với phiếu cân.
          // Trước fix: order code asc → KHO-LAO-NVL ("L") đứng trước KHO-NVL ("N")
          // → tất cả phiếu nhập từ trạm cân PD đều bị tạo ở kho Lào (BUG).
          const ticketFacilityId = (ticket as any).facility_id || currentFacility?.id || null
          let whQuery = supabase
            .from('warehouses')
            .select('id, code, name, facility_id')
            .eq('is_active', true)
            .in('type', ['raw', 'mixed'])
            .order('code', { ascending: true })
          if (ticketFacilityId) whQuery = whQuery.eq('facility_id', ticketFacilityId)
          const { data: rawWh } = await whQuery.limit(1)
          if (rawWh && rawWh.length > 0) {
            const result = await stockInService.createFromWeighbridgeTicket(
              ticket.id,
              rawWh[0].id,
            )
            if (result.reused) {
              message.info(`Phiếu nhập đã tồn tại: ${result.stockIn?.code || ''}`)
            } else {
              message.success(`Đã tạo phiếu nhập NVL ${rawWh[0].code}: ${result.stockIn?.code || ''}`)
            }
          } else {
            console.warn(`[auto-sync in] không tìm thấy kho NVL cho facility ${ticketFacilityId || 'unknown'}`)
            message.warning('Phiếu cân hoàn tất nhưng không tìm thấy kho NVL cho nhà máy này — phải tạo phiếu nhập tay')
          }
        } catch (syncErr: any) {
          console.warn('[auto-sync in] tạo phiếu nhập thất bại:', syncErr?.message || syncErr)
        }
      }

      // ── Pattern C: cân OUT cho SO + Container → processContainerShipment ──
      // 1 phiếu xuất / SO, mỗi container add detail + trừ kho ngay.
      // Khi tất cả containers shipped → confirm phiếu xuất + SO → shipped.
      // Chỉ trigger khi có selectedSalesOrderId + selectedContainerId.
      // Nếu không có SO → fallback auto-sync cũ (tạo draft).
      if (ticket.ticket_type === 'out' && selectedSalesOrderId && selectedContainerId) {
        try {
          const ticketFacilityId = (ticket as any).facility_id || currentFacility?.id || null
          let tpQuery = supabase
            .from('warehouses')
            .select('id, code')
            .eq('is_active', true)
            .in('type', ['finished', 'mixed'])
            .order('code', { ascending: true })
          if (ticketFacilityId) tpQuery = tpQuery.eq('facility_id', ticketFacilityId)
          const { data: tpWh } = await tpQuery.limit(1)
          const whId = tpWh?.[0]?.id
          if (!whId) throw new Error('Không tìm thấy kho TP')

          // Lưu ý: processContainerShipment chỉ tạo detail 'picked' (KHÔNG trừ kho ở đây);
          // trừ kho 1 lần khi ERP bấm Xác nhận (confirmStockOut) — tránh trừ kép.
          const result = await stockOutService.processContainerShipment({
            sales_order_id: selectedSalesOrderId,
            container_id: selectedContainerId,
            weighbridge_ticket_id: ticket.id,
            warehouse_id: whId,
            net_weight_kg: updated.net_weight || 0,
            seal_no_actual: sealNoActual || undefined,
            user_id: operator?.id || null,
            operator_name: operator?.name || null,
          })

          if (result.reused) {
            message.success(`Thêm container vào phiếu xuất ${result.stockOutCode}`)
          } else {
            message.success(`Tạo phiếu xuất ${result.stockOutCode}`)
          }

          if (result.allContainersShipped) {
            message.success('✅ Tất cả container đã ship — phiếu xuất confirmed, SO → shipped')
          } else {
            message.info('📦 Container shipped — còn container khác chưa cân')
          }
        } catch (syncErr: any) {
          console.error('[Pattern C] processContainerShipment failed:', syncErr)
          message.error('Lỗi xuất kho: ' + (syncErr?.message || ''))
        }
      }
      // Fallback: cân OUT không có SO (xuất lẻ) → tạo draft cũ
      else if (
        ticket.ticket_type === 'out' &&
        !selectedSalesOrderId &&
        import.meta.env.VITE_AUTO_WEIGHBRIDGE_OUT_SYNC === 'true'
      ) {
        try {
          const ticketFacilityId = (ticket as any).facility_id || currentFacility?.id || null
          let tpQuery = supabase
            .from('warehouses')
            .select('id, code, name, facility_id')
            .eq('is_active', true)
            .in('type', ['finished', 'mixed'])
            .order('code', { ascending: true })
          if (ticketFacilityId) tpQuery = tpQuery.eq('facility_id', ticketFacilityId)
          const { data: tpWh } = await tpQuery.limit(1)
          if (tpWh && tpWh.length > 0) {
            const result = await stockOutService.createDraftFromWeighbridgeTicketOut(
              ticket.id,
              tpWh[0].id,
            )
            if (result.reused) {
              message.info(`Phiếu xuất draft đã tồn tại: ${result.stockOut?.code || ''}`)
            } else {
              message.success(`Đã tạo phiếu xuất draft: ${result.stockOut?.code || ''}`)
            }
          }
        } catch (syncErr: any) {
          console.warn('[auto-sync out fallback] failed:', syncErr?.message || syncErr)
        }
      }

      // F3: Auto-trigger transfer state machine nếu ticket gắn với phiếu chuyển
      const linkedTransferId = (ticket as any).transfer_id || selectedTransferId
      if (linkedTransferId && updated.net_weight && updated.net_weight > 0) {
        try {
          if (ticket.ticket_type === 'out') {
            // Cân xuất tại NM gửi → confirmShipped → in_transit
            await transferService.confirmShipped({
              transfer_id: linkedTransferId,
              weighbridge_ticket_id: ticket.id,
              weight_out_kg: updated.net_weight,
              user_id: operator?.id,
            })
            message.success(`Phiếu chuyển: hàng đã rời ${currentFacility?.name} → đang vận chuyển`)
          } else {
            // Cân nhận tại NM nhận → confirmReceived → received hoặc arrived (chờ duyệt)
            const result = await transferService.confirmReceived({
              transfer_id: linkedTransferId,
              weighbridge_ticket_id: ticket.id,
              weight_in_kg: updated.net_weight,
              user_id: operator?.id,
            })
            if (result.needs_approval) {
              message.warning(`Hao hụt ${result.loss_pct}% vượt ngưỡng — cần BGD duyệt`)
            } else {
              message.success(`Phiếu chuyển hoàn tất — hao hụt ${result.loss_pct}% (OK)`)
            }
          }
        } catch (transferErr: any) {
          console.error('Transfer state machine error:', transferErr)
          message.error('Lỗi cập nhật phiếu chuyển: ' + (transferErr?.message || ''))
        }
      }

      message.success(`Hoàn tất — NET: ${updated.net_weight?.toLocaleString()} kg`)

      // Auto navigate to print page after 1 second
      setTimeout(() => {
        navigate(`/print/${ticket.id}`)
      }, 1000)
    } catch (err: any) {
      setError(err?.message || 'Không thể hoàn tất')
    } finally {
      setLoading(false)
    }
  }

  // Lưu/sửa ĐỐT + DRC độc lập (kể cả khi phiếu ĐÃ hoàn tất) — QC đo đốt xong sau.
  // Cập nhật cả weighbridge_tickets lẫn lô nhập rubber_intake_batches (nếu đã sinh)
  // để KL khô (dry_weight_kg GENERATED) + công nợ tính đúng.
  async function handleSaveDrc() {
    if (!ticket) return
    setLoading(true)
    setError('')
    try {
      const cc = consolidationCode.trim() || null
      const { error: e1 } = await supabase
        .from('weighbridge_tickets')
        .update({ field_dot_reading: dotReading, qc_actual_drc: actualDrc, qc_drc_source: drcSource, consolidation_code: cc })
        .eq('id', ticket.id)
      if (e1) throw e1
      // Đồng bộ sang lô nhập: ghi drc_percent (cột THỰC, lái dry_weight_kg GENERATED +
      // hiển thị list + áp giá). Trước đây ghi nhầm planned_drc_percent → list trống DRC/KL khô.
      await supabase
        .from('rubber_intake_batches')
        .update({ field_dot_reading: dotReading, drc_percent: actualDrc, consolidation_code: cc })
        .eq('weighbridge_ticket_id', ticket.id)

      const dry = actualDrc != null && ticket.net_weight ? ticket.net_weight * actualDrc / 100 : null
      message.success('Đã lưu ĐỐT/DRC' + (dry != null ? ` — KL khô ${dry.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} kg` : ''))
      const t = await weighbridgeService.getById(ticket.id)
      if (t) setTicket(t)
    } catch (err: any) {
      message.error('Lưu ĐỐT/DRC lỗi: ' + (err?.message || ''))
    } finally {
      setLoading(false)
    }
  }

  async function handleCancel() {
    if (!ticket) return
    Modal.confirm({
      title: 'Hủy phiếu cân?',
      content: 'Phiếu sẽ bị hủy và không thể khôi phục.',
      okText: 'Hủy phiếu',
      cancelText: 'Không',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await weighbridgeService.cancel(ticket.id, 'Hủy từ app cân')
          message.info('Đã hủy phiếu')
          navigate('/', { replace: true })
        } catch (err: any) {
          setError(err?.message || 'Không thể hủy')
        }
      },
    })
  }

  function handlePrint() {
    // Dùng trang in đẹp /print/:id (giống nút in ở list) thay vì window.print()
    // in nguyên trang nhập liệu (xấu, lệch khổ).
    if (ticket?.id) navigate(`/print/${ticket.id}`)
    else window.print()
  }

  // ============================================================================
  // KEYBOARD SHORTCUTS
  // ============================================================================

  // Keyboard shortcuts removed to prevent accidental actions

  // ============================================================================
  // ── Tách lô: load các lô đã lưu khi mở phiếu ──
  useEffect(() => {
    if (!ticket?.id) { setSavedLots([]); return }
    supabase.from('weighbridge_ticket_lots').select('lot_code, rubber_type, net_kg, grade, bale_count, bale_kg, declared_kg, weigh_after_kg, is_derived')
      .eq('ticket_id', ticket.id).order('sort_order')
      .then(({ data }) => {
        const rows = (data as any[]) || []
        setSavedLots(rows)
        // Thành phẩm chưa hoàn tất: nạp lại các mã đã khai lúc tạo phiếu để cân lần 2 chỉ còn lấy số
        if ((ticket as any)?.cargo_kind === 'finished' && rows.length && ticket.status !== 'completed') {
          setNhapLots(rows.map((r: any) => ({
            code: r.lot_code || '', rubberType: '', grade: r.grade || '',
            baleCount: r.bale_count ?? null, baleKg: r.bale_kg ?? 33.33, declaredKg: r.declared_kg ?? null,
            weighAfter: null,
          })))
        }
      })
  }, [ticket?.id, ticket?.status])

  // ── Tách lô: tính KL từng lô + lưu ──
  const tongNet = Number(ticket?.net_weight || 0)
  // Xe rỗng THUẦN = tare − pallet_tare (đúng cho cả NHẬP lẫn đi lấy mủ, không phụ thuộc pallet lúc cân đầy).
  const xeRongNet = Number(ticket?.tare_weight || 0) - Number((ticket as any)?.pallet_kg_tare || 0)
  const palletAfterKg = (palletAfterPlastic || 0) * palletUnits.plastic + (palletAfterSteel || 0) * palletUnits.steel
  const afterNet = weighAfter != null ? weighAfter - palletAfterKg : null  // xe + lô còn (trừ pallet)
  const lotKeepKg = afterNet != null ? Math.max(0, Math.round(afterNet - xeRongNet)) : null  // lô còn = (xe+lô còn) − xe rỗng
  const lotDropKg = lotKeepKg != null ? Math.round(tongNet - lotKeepKg) : null                // lô đã dỡ = tổng − còn

  async function saveLots() {
    if (!ticket?.id || lotDropKg == null || lotKeepKg == null) return
    setSavingLots(true)
    try {
      await supabase.from('weighbridge_ticket_lots').delete().eq('ticket_id', ticket.id)
      const { error } = await supabase.from('weighbridge_ticket_lots').insert([
        { ticket_id: ticket.id, lot_code: lotDropCode.trim() || null, rubber_type: lotDropType || null, net_kg: lotDropKg, is_derived: false, sort_order: 1 },
        { ticket_id: ticket.id, lot_code: lotKeepCode.trim() || null, rubber_type: lotKeepType || null, net_kg: lotKeepKg, is_derived: true, sort_order: 2 },
      ])
      if (error) throw error
      message.success('Đã lưu tách lô. In phiếu sẽ hiện chi tiết từng lô.')
      setSavedLots([
        { lot_code: lotDropCode.trim(), rubber_type: lotDropType, net_kg: lotDropKg },
        { lot_code: lotKeepCode.trim(), rubber_type: lotKeepType, net_kg: lotKeepKg },
      ])
      setSplitOpen(false)
    } catch (e: any) { message.error('Lưu tách lô lỗi: ' + (e?.message || '')) }
    finally { setSavingLots(false) }
  }

  // ── Tách lô INLINE (NHẬP): KL từng lô = hiệu 2 lần cân liên tiếp ──
  // Dãy cân: W0 = gross (tổng) → w1…w(N-1) (cân sau dỡ từng lô) → WN = tare (rỗng).
  // Lô i = W(i-1) − W(i). tareVal = số cân lần 2 (rỗng) đang/đã đo.
  function computeNhapLotKgs(tareVal: number | null): Array<number | null> {
    const N = nhapLots.length
    const gross = Number(ticket?.gross_weight || 0)
    const W: Array<number | null> = [gross, ...nhapLots.slice(0, N - 1).map(l => l.weighAfter), tareVal]
    const out: Array<number | null> = []
    for (let i = 1; i <= N; i++) {
      const a = W[i - 1], b = W[i]
      out.push(a != null && b != null ? Math.round(a - b) : null)
    }
    return out
  }

  async function saveNhapSplitLots(gross: number, tare: number) {
    if (!ticket?.id) return
    const N = nhapLots.length
    const W = [gross, ...nhapLots.slice(0, N - 1).map(l => Number(l.weighAfter || 0)), tare]
    const rows = nhapLots.map((l, i) => ({
      ticket_id: ticket.id,
      lot_code: l.code.trim() || null,
      rubber_type: isFinished ? null : (l.rubberType || null),
      net_kg: Math.round(W[i] - W[i + 1]),
      is_derived: i === N - 1,        // lô cuối = phần còn lại (đóng bằng tare)
      sort_order: i + 1,
      // Thành phẩm: grade + số bành × kg/bành + KL khai báo; số cân sau dỡ để truy vết
      grade: isFinished ? (l.grade || null) : null,
      bale_count: isFinished ? (l.baleCount ?? null) : null,
      bale_kg: isFinished ? (l.baleKg ?? null) : null,
      declared_kg: isFinished ? (l.declaredKg ?? null) : null,
      weigh_after_kg: W[i + 1],
    }))
    await supabase.from('weighbridge_ticket_lots').delete().eq('ticket_id', ticket.id)
    const { error } = await supabase.from('weighbridge_ticket_lots').insert(rows)
    if (error) throw error
    setSavedLots(rows.map(r => ({
      lot_code: r.lot_code || '', rubber_type: r.rubber_type || '', net_kg: r.net_kg,
      grade: r.grade, bale_count: r.bale_count, bale_kg: r.bale_kg, declared_kg: r.declared_kg,
    })))
  }

  // RENDER
  // ============================================================================

  const isCreate = !ticket
  const isWeighingGross = ticket?.status === 'weighing_gross'
  const isWeighingTare = ticket?.status === 'weighing_tare'
  const isCompleted = ticket?.status === 'completed'
  const isOut = ticketDirection === 'out'
  const isGate = ticketDirection === 'gate'
  // Đợt 2 — "Nhận mủ NM khác" (đi lấy mủ TL→PĐ): cân đảo chiều như OUT, chỉ PĐ.
  const isFetch = ticketDirection === 'fetch' || ticket?.ticket_type === 'fetch'

  // Tách lô NHẬP đang bật (ở cân lần 2, PĐ) — dùng để KHOÁ nút "Ghi cân lần 2"
  // cho tới khi đã LẤY SỐ đủ các lô (tránh nhầm "Lấy số" với "Ghi cân lần 2").
  // Thành phẩm: tách lô theo mã hàng ở MỌI nhà máy và luôn bật (1 mã = 1 lô).
  const nhapSplitAllowed = ticket?.ticket_type === 'in' && (currentFacility?.code === 'PD' || isFinished)
  const nhapSplitActive = nhapSplitAllowed && isWeighingTare && nhapSplitOn
  const nhapAllInterCaptured = nhapLots.slice(0, nhapLots.length - 1).every(l => l.weighAfter != null && (l.weighAfter as number) > 0)
  const nhapInterDecreasing = (() => {
    const s = [Number(ticket?.gross_weight || 0), ...nhapLots.slice(0, nhapLots.length - 1).map(l => Number(l.weighAfter || 0))]
    for (let i = 0; i < s.length - 1; i++) if (s[i + 1] >= s[i]) return false
    return true
  })()
  const nhapSplitReady = !nhapSplitActive || (nhapAllInterCaptured && nhapInterDecreasing)
  // Thành phẩm: tới cân lần 2 là bật tách theo mã hàng ngay (không có nút bật/tắt).
  useEffect(() => {
    if (isFinished && isWeighingTare && !nhapSplitOn) setNhapSplitOn(true)
  }, [isFinished, isWeighingTare, nhapSplitOn])
  // GATE cân giống OUT (lần1 = tare, lần2 = gross). PD-only.
  // FETCH: PĐ (xe VỀ đã đầy) cân ĐẦY trước như NHẬP; TL/LAO (xe tới rỗng) vẫn cân RỖNG trước.
  const fetchLoadedFirstView = isFetch && isLoadedWeighFirst(ticket, currentFacility?.code)
  const isReverseWeigh = isOut || isGate || (isFetch && !fetchLoadedFirstView)
  const canShowGate = currentFacility?.code === 'PD'
  // FETCH (đi lấy mủ): PĐ = nhận (cân 1+4); TL/LAO = nguồn (cân 2+3). 4 lần cân đối chiếu.
  const canFetch = ['PD', 'TL', 'LAO'].includes(currentFacility?.code || '')
  const isFetchSource = isFetch && currentFacility?.code !== 'PD'  // TL/LAO = phía xuất mủ
  // Pallet: XUẤT của NM vệ tinh (TL/LAO) + CỔNG (PĐ) + FETCH (mọi trạm — pallet trên xe).
  const showPallet = PALLET_ENABLED && (
    (!currentFacility?.can_ship_to_customer && (isOut || ticket?.ticket_type === 'out')) ||
    (currentFacility?.code === 'PD' && (isGate || ticket?.ticket_type === 'gate')) ||
    isFetch || ticket?.ticket_type === 'fetch')
  // Panel kết quả: MỌI loại phiếu ghi "Cân lần 1 / Cân lần 2" theo đúng thứ tự cân.
  //   NHẬP:      lần 1 = Gross (xe+hàng)        → lần 2 = Tare (xe rỗng)
  //   XUẤT/CỔNG: lần 1 = Tare (xe rỗng/xe vào)  → lần 2 = Gross (xe+hàng/xe ra)
  const isGateView = isGate || ticket?.ticket_type === 'gate'
  const reverseView = isReverseWeigh || ticket?.ticket_type === 'out' || ticket?.ticket_type === 'gate'
  const box1Label = 'Cân lần 1'
  const box2Label = 'Cân lần 2'
  const box3Label = isGateView ? 'KL hàng' : 'KL tịnh'
  const box1Val = reverseView ? ticket?.tare_weight : ticket?.gross_weight
  const box2Val = reverseView ? ticket?.gross_weight : ticket?.tare_weight
  // NHẬP: lần1 gross → lần2 tare (chờ tare==null). XUẤT/CỔNG: lần1 tare → lần2 gross (chờ gross==null).
  const secondPending = isReverseWeigh
    ? (isWeighingTare && ticket?.gross_weight == null)
    : (isWeighingTare && ticket?.tare_weight == null)
  const canRecord = isWeighingGross || secondPending
  const canComplete = isReverseWeigh
    ? (isWeighingTare && ticket?.gross_weight != null && ticket?.tare_weight != null)
    : (isWeighingTare && ticket?.tare_weight != null)

  const selectedDeal = deals.find((d) => d.id === selectedDealId)

  return (
    <div style={{ minHeight: '100vh', background: '#f0f2f5' }}>
      {/* Header — 3-column layout giống HomePage */}
      <div style={{ background: PRIMARY, padding: '6px 20px', position: 'sticky', top: 0, zIndex: 20 }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr auto 1fr',
            alignItems: 'center',
            gap: 16,
            maxWidth: 'min(1800px, 95vw)',
            margin: '0 auto',
          }}
        >
          {/* TRÁI — Back button + logo + tên công ty */}
          <Space size={10} align="center">
            <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate('/')} style={{ color: '#fff' }} />
            <div
              style={{
                background: '#fff',
                padding: '5px 8px',
                borderRadius: 8,
                display: 'flex',
                alignItems: 'center',
                boxShadow: '0 2px 6px rgba(0,0,0,0.12)',
              }}
            >
              <img
                src="/logo.png"
                alt="Huy Anh Rubber"
                style={{ height: 28, width: 'auto', display: 'block' }}
              />
            </div>
            <div style={{ lineHeight: 1.25 }}>
              <div style={{ color: '#fff', fontSize: 13, fontWeight: 700 }}>Công ty TNHH MTV</div>
              <div style={{ color: '#FFD54F', fontSize: 11, fontWeight: 500 }}>Cao su Huy Anh</div>
            </div>
          </Space>

          {/* GIỮA — Tên trạm cân + mã phiếu */}
          <div style={{ textAlign: 'center' }}>
            <Title level={4} style={{ color: '#fff', margin: 0, fontSize: 18, letterSpacing: 0.5 }}>
              ⚖️ TRẠM CÂN {currentFacility ? currentFacility.name.toUpperCase() : 'HUY ANH'}
            </Title>
            <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 12 }}>
              {isCreate ? 'Tạo phiếu cân mới' : `Phiếu ${ticket?.code}`}
              {currentFacility && <> • <span style={{ color: '#FFD54F' }}>🏭 {currentFacility.code}</span></>}
            </Text>
          </div>

          {/* PHẢI — Status tags */}
          <Space size={6} style={{ justifySelf: 'end' }}>
            {ticket && (
              <Tag color={isCompleted ? 'success' : isWeighingTare ? 'warning' : 'processing'} style={{ margin: 0 }}>
                {isCompleted ? 'Hoàn tất' : isWeighingTare ? 'Chờ cân L2' : 'Chờ cân L1'}
              </Tag>
            )}
            <Tag color={scale.connected ? 'green' : 'red'} style={{ cursor: 'pointer', margin: 0 }} onClick={() => navigate('/settings')}>
              {scale.connected ? '● Cân OK' : '○ Chưa kết nối'}
            </Tag>
          </Space>
        </div>
      </div>

      <div style={{ maxWidth: 'min(1800px, 95vw)', margin: '0 auto', padding: '8px 16px 12px' }}>
        {error && <Alert type="error" message={error} showIcon closable onClose={() => setError('')} style={{ marginBottom: 12 }} />}
        {success && <Alert type="success" message={success} showIcon closable onClose={() => setSuccess('')} style={{ marginBottom: 12 }} />}
        {facilityError && <Alert type="warning" message={`Lỗi facility: ${facilityError}`} showIcon style={{ marginBottom: 12 }} />}

        {/* Thanh tiến trình — NHẬP / XUẤT / CỔNG đều cân 2 lần (thứ tự ngược nhau):
            NHẬP: Gross (xe+hàng) → Tare (xe rỗng). XUẤT: Xe rỗng → Xe + hàng. CỔNG: Xe vào → Xe ra. */}
        {(ticketDirection === 'in' || ticketDirection === 'out' || isGate || isFetch) && (
          <Card size="small" style={{ borderRadius: 12, marginBottom: 8 }} styles={{ body: { padding: '8px 12px' } }}>
            <Steps
              size="small"
              current={isCompleted ? 3 : isWeighingTare ? 2 : isWeighingGross ? 1 : 0}
              items={isGate
                ? [
                    { title: 'Tạo phiếu' },
                    { title: 'Cân lần 1', description: 'Xe vào' },
                    { title: 'Cân lần 2', description: 'Xe ra' },
                    { title: 'Hoàn tất' },
                  ]
                : (ticketDirection === 'out' || (isFetch && !fetchLoadedFirstView))
                ? [
                    { title: 'Tạo phiếu' },
                    { title: 'Cân lần 1', description: 'Xe rỗng' },
                    { title: 'Cân lần 2', description: 'Xe + hàng' },
                    { title: 'Hoàn tất' },
                  ]
                : [
                    { title: 'Tạo phiếu' },
                    { title: 'Cân lần 1', description: 'Xe + hàng' },
                    {
                      title: 'Cân lần 2',
                      // Đi lấy mủ (fetch): PĐ không đốt/DRC ở trạm cân → chỉ "Xe rỗng".
                      description: (!isFetch && (rubberType === 'mu_nuoc' || dotReading != null))
                        ? 'Lấy mẫu · đốt · DRC · xe rỗng'
                        : 'Xe rỗng',
                    },
                    { title: 'Hoàn tất' },
                  ]
              }
            />
          </Card>
        )}

        <Row gutter={16}>
          {/* LEFT: Form — xếp dọc 1 cột (theo mock), rộng hơn camera */}
          <Col xs={24} lg={15} xxl={14}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
              {/* S3: Loại phiếu — IN (cân 2 lần) | OUT (cân 1 lần) */}
              <Card size="small" title="Loại phiếu cân" style={{ borderRadius: 12 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button
                    type={ticketDirection === 'in' ? 'primary' : 'default'}
                    onClick={() => setTicketDirection('in')}
                    style={ticketDirection === 'in' ? { background: PRIMARY, borderColor: PRIMARY, flex: 1 } : { flex: 1 }}
                    disabled={!!ticket}
                    size="large"
                  >
                    📥 NHẬP (vào kho)
                  </Button>
                  {/* XUẤT (ra kho): PĐ (xuất bán khách). Satellite (TL/LAO) đã thay bằng
                      "Cân mủ đi lấy" nên ẨN — trừ khi đang mở phiếu XUẤT cũ để xem tiếp. */}
                  {(currentFacility?.can_ship_to_customer || ticket?.ticket_type === 'out') && (
                    <Button
                      type={ticketDirection === 'out' ? 'primary' : 'default'}
                      onClick={() => setTicketDirection('out')}
                      style={ticketDirection === 'out' ? { background: '#E8A838', borderColor: '#E8A838', flex: 1 } : { flex: 1 }}
                      disabled={!!ticket}
                      size="large"
                    >
                      📤 XUẤT (ra kho)
                    </Button>
                  )}
                  {/* CỔNG — cân hàng nội bộ (không phải mủ). Chỉ Phong Điền. */}
                  {canShowGate && (
                    <Button
                      type={ticketDirection === 'gate' ? 'primary' : 'default'}
                      onClick={() => setTicketDirection('gate')}
                      style={ticketDirection === 'gate' ? { background: '#6B7280', borderColor: '#6B7280', flex: 1 } : { flex: 1 }}
                      disabled={!!ticket}
                      size="large"
                    >
                      🚪 CỔNG (hàng nội bộ)
                    </Button>
                  )}
                  {/* FETCH — đi lấy mủ TL→PĐ. PĐ = nhận (cân về); TL/LAO = nguồn (cân xuất). */}
                  {canFetch && (
                    <Button
                      type={ticketDirection === 'fetch' ? 'primary' : 'default'}
                      onClick={() => setTicketDirection('fetch')}
                      style={ticketDirection === 'fetch' ? { background: '#0E7490', borderColor: '#0E7490', flex: 1 } : { flex: 1 }}
                      disabled={!!ticket}
                      size="large"
                    >
                      {currentFacility?.code === 'PD' ? '🚚 Nhận mủ NM khác' : '🚚 Cân mủ đi lấy (xuất)'}
                    </Button>
                  )}
                </div>
                <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 6 }}>
                  {ticketDirection === 'in'
                    ? 'Cân 2 lần: Xe + hàng → Xe rỗng → KL mủ'
                    : ticketDirection === 'gate'
                    ? 'Cân hàng nội bộ (không phải mủ) — 2 lần: Xe vào → Xe ra → KL hàng. Không tính tồn kho.'
                    : ticketDirection === 'fetch'
                    ? (currentFacility?.code === 'PD'
                        ? 'Nhận mủ NM khác — cân 2 lần Ở PĐ: Xe + mủ (xe VỀ) → Xe rỗng (sau khi dỡ) → KL mủ PĐ.'
                        : 'Cân mủ đi lấy — 2 lần Ở NM này: Xe rỗng (đến) → Xe + mủ (rời NM) → KL mủ.')
                    : 'Cân 2 lần: Xe rỗng → Xe + hàng → KL hàng'}
                </Text>
              </Card>

              {/* FETCH — Nhận mủ NM khác: lệnh đi lấy mủ + loại mủ + lô */}
              {isFetch && (
                <Card size="small" title={isFetchSource ? '🚚 Cân mủ đi lấy (xuất tại NM này)' : '🚚 Nhận mủ từ NM khác (đi lấy mủ)'} style={{ borderRadius: 12, borderColor: '#0E7490' }}>
                  <div style={{ marginBottom: 10 }}>
                    <Text style={{ fontSize: 12, color: '#64748b' }}>Lệnh điều động (đi lấy mủ · chở mủ · việc nội bộ)</Text>
                    {ticket ? (
                      // ĐÃ TẠO PHIẾU → KHOÁ lệnh, hiển thị read-only suốt 2 lần cân đến khi hoàn tất.
                      // Ưu tiên mã lệnh (selectedDispatch); nếu chưa tra được thì hiện biển số/tài xế trên phiếu.
                      <div style={{ marginTop: 4, padding: '8px 12px', background: '#ECFEFF', border: '1px solid #A5F3FC', borderRadius: 8, color: '#0E7490' }}>
                        <div style={{ fontSize: 13, fontWeight: 700 }}>
                          🔒 {selectedDispatch
                            ? dispatchMainLabel(selectedDispatch)
                            : `${ticket.vehicle_plate || ''}${ticket.driver_name ? ` · ${ticket.driver_name}` : ''}`}
                        </div>
                        <div style={{ fontSize: 11, fontWeight: 400, color: '#0891B2', marginTop: 2 }}>Lệnh đã khoá — không đổi được đến khi hoàn tất 2 lần cân</div>
                      </div>
                    ) : (<>
                    <Select
                      value={selectedDispatchOrderId || undefined}
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder="Chọn lệnh điều động — gõ mã, biển số, tài xế hoặc việc"
                      allowClear
                      loading={loadingDispatch}
                      showSearch
                      filterOption={filterDispatchOption}
                      optionRender={renderDispatchOption}
                      notFoundContent="Không có lệnh phù hợp — bấm ↻ Tải lại nếu lệnh vừa tạo"
                      onChange={(v) => {
                        setSelectedDispatchOrderId(v || '')
                        const d = v ? dispatchOrders.find(o => o.id === v) : null
                        if (d) {
                          if (d.tractor_plate) setVehiclePlate(d.tractor_plate.toUpperCase())
                          if (d.driver_name) setDriverName(d.driver_name)
                          if (d.driver_phone) setDriverPhone(d.driver_phone)
                          const ext = d as any
                          setPalletPlastic(Number(ext.pallet_plastic_out || 0))
                          setPalletSteel(Number(ext.pallet_steel_out || 0))
                          if (ext.fetch_rubber_type) setRubberType(ext.fetch_rubber_type)
                          if (ext.fetch_lot_code) setConsolidationCode(ext.fetch_lot_code)
                        }
                      }}
                      options={dispatchOptionGroups(dispatchOrders, 'fetch')}
                    />
                    <DispatchPickHint onReload={reloadDispatchOrders} loading={loadingDispatch} sub={selectedDispatch ? dispatchSubLabel(selectedDispatch) : null} />
                    </>)}
                  </div>
                  {/* Xe container: bàn cân TL không cân được → bỏ cân TL, chỉ PĐ cân. */}
                  {isFetchSource && !ticket && selectedDispatchOrderId && (
                    <Button danger block style={{ marginBottom: 10 }} onClick={() => setContainerModalOpen(true)}>
                      🚛 Xe container — bỏ cân TL (chỉ khai pallet)
                    </Button>
                  )}
                  <Modal
                    open={containerModalOpen}
                    title="🚛 Xe container — bỏ cân TL"
                    okText="Đánh dấu bỏ cân TL"
                    okButtonProps={{ danger: true }}
                    cancelText="Huỷ"
                    onCancel={() => setContainerModalOpen(false)}
                    onOk={async () => {
                      try {
                        await dispatchService.markTlSkipped(selectedDispatchOrderId, { plastic: palletPlastic || 0, steel: palletSteel || 0 })
                        message.success('Đã đánh dấu TL bỏ cân + lưu pallet rời TL. Đưa mủ về PĐ để cân.')
                        setContainerModalOpen(false)
                        setSelectedDispatchOrderId(''); setVehiclePlate(''); setDriverName(''); setDriverPhone('')
                        setPalletPlastic(0); setPalletSteel(0)
                      } catch (e: any) { message.error('Lỗi đánh dấu: ' + (e?.message || '')) }
                    }}
                  >
                    <div style={{ fontSize: 13, marginBottom: 10 }}>
                      Bàn cân TL không cân được xe container → TL <b>KHÔNG cân KL</b>, nhưng vẫn <b>đếm số pallet CÒN TRÊN XE</b> rời TL để PĐ đối chiếu:
                    </div>
                    <Row gutter={8}>
                      {([['Nhựa', palletUnits.plastic, palletPlastic, setPalletPlastic],
                         ['Sắt', palletUnits.steel, palletSteel, setPalletSteel]] as const).map(([lbl, unit, val, setter]) => (
                        <Col span={12} key={lbl}>
                          <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>{lbl} ({unit}kg/cái)</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <Button size="small" onClick={() => setter(Math.max(0, (val || 0) - 1))}>−</Button>
                            <InputNumber size="small" min={0} precision={0} value={val} onChange={(v) => setter(Math.max(0, Number(v) || 0))} style={{ width: 70 }} />
                            <Button size="small" onClick={() => setter((val || 0) + 1)}>+</Button>
                          </div>
                        </Col>
                      ))}
                    </Row>
                    <div style={{ fontSize: 12, color: '#0369A1', marginTop: 8 }}>
                      = <b>{palletKg.toLocaleString('vi-VN')} kg</b> pallet còn trên xe → ghi vào lệnh, PĐ cân lần 2 đối chiếu.
                    </div>
                  </Modal>
                  <Row gutter={8}>
                    <Col xs={24} sm={14}>
                      <Text style={{ fontSize: 12, color: '#64748b' }}>Loại mủ nhận về</Text>
                      <Select
                        value={rubberType || undefined}
                        style={{ width: '100%', marginTop: 4 }}
                        placeholder="Chọn loại mủ"
                        disabled={isCompleted}
                        onChange={(v) => {
                          setRubberType(v)
                          // Lưu NGAY khi sửa ở cân lần 2 (không đợi Hoàn tất) — tránh mất khi thoát/refresh.
                          if (ticket?.id && !isCompleted) {
                            supabase.from('weighbridge_tickets').update({ rubber_type: v || null }).eq('id', ticket.id)
                              .then(({ error }) => { if (error) console.warn('Lưu loại mủ thất bại:', error.message) })
                          }
                        }}
                        options={['mu_tap', 'mu_nuoc', 'mu_dong', 'mu_to', 'mu_rss3'].map(v => ({ value: v, label: RUBBER_LABELS[v] || v }))}
                      />
                    </Col>
                    <Col xs={24} sm={10}>
                      <Text style={{ fontSize: 12, color: '#64748b' }}>Mã lô (nếu có)</Text>
                      <Input
                        value={consolidationCode}
                        onChange={(e) => setConsolidationCode(e.target.value)}
                        onBlur={() => {
                          // Lưu NGAY mã lô khi sửa ở cân lần 2 (giống ghi chú) — tránh mất khi thoát/refresh.
                          if (ticket?.id && !isCompleted) {
                            supabase.from('weighbridge_tickets').update({ consolidation_code: consolidationCode.trim() || null }).eq('id', ticket.id)
                              .then(({ error }) => { if (error) console.warn('Lưu mã lô thất bại:', error.message) })
                          }
                        }}
                        placeholder="vd: TMMN-11-02"
                        style={{ marginTop: 4 }}
                        disabled={isCompleted}
                      />
                    </Col>
                  </Row>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 6 }}>
                    {isFetchSource
                      ? 'Xe tới NM còn RỖNG → cân lần 1 = xe rỗng, xếp mủ xong cân lần 2 = xe + mủ. KL mủ = lần 2 − lần 1.'
                      : 'Xe VỀ đã có mủ → cân lần 1 = xe + mủ NGAY khi về, dỡ hết mủ rồi cân lần 2 = xe rỗng. KL mủ = lần 1 − lần 2.'}
                  </Text>
                </Card>
              )}

              {/* CỔNG: Nội dung hàng nội bộ (→ notes) */}
              {isGate && (
                <Card size="small" title="📦 Nội dung hàng (cân cổng)" style={{ borderRadius: 12, borderColor: '#6B7280' }}>
                  <Input.TextArea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    onBlur={() => {
                      // Lưu ngay nếu phiếu đã tạo (notes chỉ gửi lúc create) — nếu không, in ra bị trống.
                      if (ticket?.id && !isCompleted) {
                        supabase.from('weighbridge_tickets')
                          .update({ notes: notes || null }).eq('id', ticket.id)
                          .then(({ error }) => { if (error) console.warn('Lưu nội dung hàng thất bại:', error.message) })
                      }
                    }}
                    rows={2}
                    placeholder="VD: Vật tư - dầu DO, phế liệu sắt, thành phẩm SVR 3L..."
                    disabled={isCompleted}
                  />
                  <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 6 }}>
                    Cân 2 lần: xe vào → xe ra. Chênh lệch = khối lượng hàng. Không liên quan tồn kho mủ / DRC / thanh toán.
                  </Text>
                </Card>
              )}

              {/* F3: Transfer picker — hiện cho cả OUT (NM gửi) và IN (NM nhận) khi có pending */}
              {transferOptions.length > 0 && !ticket && (
                <Card
                  size="small"
                  title={`🔀 Phiếu chuyển kho ${ticketDirection === 'out' ? '(cân xuất tại NM gửi)' : '(cân nhận tại NM đến)'}`}
                  style={{ borderRadius: 12, borderColor: '#1B4D3E', borderWidth: 2 }}
                >
                  <Space direction="vertical" size={8} style={{ width: '100%' }}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Có {transferOptions.length} phiếu chuyển đang chờ cân — chọn nếu xe này thuộc phiếu chuyển kho
                    </Text>
                    <Select
                      value={selectedTransferId || undefined}
                      onChange={async (v) => {
                        setSelectedTransferId(v || '')
                        const tr = transferOptions.find((x) => x.id === v)
                        // Auto-fill biển số xe từ phiếu chuyển
                        if (tr?.vehicle_plate && !vehiclePlate) setVehiclePlate(tr.vehicle_plate)
                        if (tr?.driver_name && !driverName) setDriverName(tr.driver_name)
                        // F3 cân OUT: load planned KL hàng (sum items.weight_planned_kg)
                        // dùng để compute TARE = GROSS - planned khi user nhập số cân
                        if (v) {
                          try {
                            const full = await transferService.getById(v)
                            const planned = (full?.items || []).reduce(
                              (s, i) => s + (i.weight_planned_kg || 0), 0,
                            )
                            setTransferPlannedKg(planned)
                          } catch {
                            setTransferPlannedKg(0)
                          }
                        } else {
                          setTransferPlannedKg(0)
                        }
                      }}
                      placeholder={loadingTransfers ? 'Đang tải...' : 'Chọn phiếu chuyển (hoặc bỏ trống nếu không phải transfer)'}
                      style={{ width: '100%' }}
                      allowClear
                      loading={loadingTransfers}
                      showSearch
                      optionFilterProp="label"
                      options={transferOptions.map((t) => ({
                        value: t.id,
                        label: `${t.code} — ${t.from_facility?.code}→${t.to_facility?.code}${t.vehicle_plate ? ` · ${t.vehicle_plate}` : ''}`,
                      }))}
                    />
                    {selectedTransferId && (() => {
                      const tr = transferOptions.find((x) => x.id === selectedTransferId)
                      if (!tr) return null
                      return (
                        <div style={{ padding: 10, background: '#F0FDF4', borderRadius: 8, fontSize: 12, border: '1px solid #BBF7D0' }}>
                          <Space size={4} wrap>
                            <Tag color="blue">{tr.from_facility?.code}</Tag>→
                            <Tag color="green">{tr.to_facility?.code}</Tag>
                            <Text type="secondary">|</Text>
                            <Text>Mã: <Text strong>{tr.code}</Text></Text>
                            {ticketDirection === 'out' && transferPlannedKg > 0 && (
                              <>
                                <Text type="secondary">|</Text>
                                <Text>📦 KL dự kiến: <Text strong style={{ color: '#1B4D3E' }}>{transferPlannedKg.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} kg</Text> <Text type="secondary">(tham khảo)</Text></Text>
                              </>
                            )}
                            {ticketDirection === 'in' && tr.weight_out_kg && (
                              <>
                                <Text type="secondary">|</Text>
                                <Text>Cân xuất TL: <Text strong>{tr.weight_out_kg.toLocaleString('vi-VN')} kg</Text></Text>
                              </>
                            )}
                          </Space>
                          {ticketDirection === 'out' && (
                            <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px dashed #BBF7D0', color: '#1B4D3E' }}>
                              ⚖️ Cân <Text strong>2 lần</Text>: lần 1 = <Text strong>xe rỗng</Text> → lần 2 = <Text strong>xe + hàng</Text>.
                              KL hàng thực = lần 2 − lần 1 (trừ kho theo số đo thực này).
                            </div>
                          )}
                        </div>
                      )
                    })()}
                  </Space>
                </Card>
              )}

              {/* ĐỢT 2: Lệnh điều động — cân XUẤT đi cảng chọn lệnh để biết HÀNG GÌ + đồng bộ
                  KL/seal thực về lệnh. Chỉ hiện ở NM xuất khẩu (PD), ẩn khi đã chọn transfer. */}
              {ticketDirection === 'out' && !selectedTransferId && currentFacility?.can_ship_to_customer && (
                <Card size="small" title="🚚 Lệnh điều động (xuất đi cảng · xe công ty)" style={{ borderRadius: 12, borderColor: PRIMARY }}>
                  <Space direction="vertical" size={12} style={{ width: '100%' }}>
                    <div>
                      <Text type="secondary" style={{ fontSize: 12 }}>Chọn lệnh điều động — để biết hàng gì + ghi KL cân về lệnh</Text>
                      {(ticket && selectedDispatchOrderId) ? (
                        <div style={{ marginTop: 4, padding: '8px 12px', background: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: 8, color: '#065F46' }}>
                          <div style={{ fontSize: 13, fontWeight: 700 }}>
                            🔒 {selectedDispatch ? dispatchMainLabel(selectedDispatch) : 'Lệnh đã gắn (đang tải…)'}
                          </div>
                          <div style={{ fontSize: 11, fontWeight: 400, color: '#059669', marginTop: 2 }}>Lệnh đã khoá — không đổi được khi đang cân</div>
                        </div>
                      ) : (<>
                      <Select
                        value={selectedDispatchOrderId || undefined}
                        // Chọn lệnh → tự điền Biển số xe + Tài xế + SĐT; phiếu ĐÃ TẠO (chọn sau cân lần 1) → gắn ngay
                        // để khi hoàn tất đồng bộ KL về đúng lệnh.
                        onChange={v => { void pickDispatch(v) }}
                        placeholder="Chọn lệnh điều động — gõ mã, biển số, tài xế hoặc việc"
                        style={{ width: '100%' }}
                        disabled={isCompleted}
                        allowClear
                        loading={loadingDispatch}
                        showSearch
                        filterOption={filterDispatchOption}
                        optionRender={renderDispatchOption}
                        notFoundContent="Không có lệnh phù hợp — bấm ↻ Tải lại nếu lệnh vừa tạo"
                        // Nhóm Hôm nay → Hôm qua → Ngày tới → Cũ hơn; nhãn NGÀY · Mã · Loại chuyến · Biển số · Tài xế (dispatchPick.tsx).
                        options={dispatchOptionGroups(dispatchOrders, 'out')}
                      />
                      <DispatchPickHint onReload={reloadDispatchOrders} loading={loadingDispatch} sub={null} />
                      </>)}
                      {selectedDispatch && (
                        <div style={{ marginTop: 8, padding: 8, background: '#ECFDF5', borderRadius: 8 }}>
                          {/* Chuyến nội bộ không có khách → hiện việc của chuyến (lý do) thay cho "—". */}
                          <Text strong style={{ color: '#065F46' }}>{selectedDispatch.customer_name || dispatchSubLabel(selectedDispatch)}</Text>
                          <br />
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            🚛 {selectedDispatch.tractor_plate || '—'}{selectedDispatch.trailer_plate ? ` + ${selectedDispatch.trailer_plate}` : ''}
                            {selectedDispatch.driver_name ? ` · 👤 ${selectedDispatch.driver_name}` : ''}
                            {selectedDispatch.destination ? ` · ${selectedDispatch.destination}` : ''}
                          </Text>
                        </div>
                      )}
                    </div>

                    {/* Tóm tắt container của lệnh — TỰ áp cho cả xe, không cần chọn từng cont. */}
                    {selectedDispatchOrderId && dispatchLines.length > 0 && (
                      <div style={{ padding: 10, background: '#F0FDF4', borderRadius: 8 }}>
                        <Text strong style={{ color: '#065F46', fontSize: 13 }}>
                          {dispatchLines.length} container · tổng KL kế hoạch {dispatchPlannedKg.toLocaleString()} kg
                        </Text>
                        <div style={{ marginTop: 6 }}>
                          {dispatchLines.map(l => (
                            <Tag key={l.id} color={l.actual_weight_kg != null ? 'green' : 'default'} style={{ marginBottom: 4 }}>
                              {l.container_no || '(chưa số)'}{l.grade ? ` · ${l.grade}` : ''}{l.actual_weight_kg != null ? ' · ✅ đã cân' : ''}
                            </Tag>
                          ))}
                        </div>
                        <Text type="secondary" style={{ fontSize: 11.5 }}>
                          Cân cả xe 1 lần → KL thực tự chia về từng container theo tỉ lệ kế hoạch khi hoàn tất.
                        </Text>
                      </div>
                    )}
                  </Space>
                </Card>
              )}

              {/* S3 OUT: Sales Order + Container picker — CHỈ hiện ở NM xuất khẩu (PD).
                  Ẩn ở TL/LAO (can_ship_to_customer=false), khi đã chọn transfer, HOẶC
                  khi ĐÃ CHỌN LỆNH ĐIỀU ĐỘNG (lệnh đã có đủ thông tin hàng → SO card thừa). */}
              {ticketDirection === 'out' && !selectedTransferId && !selectedDispatchOrderId && currentFacility?.can_ship_to_customer && (
                <Card size="small" title="Đơn hàng xuất (tuỳ chọn — trừ kho theo SO)" style={{ borderRadius: 12, borderColor: '#E8A838' }}>
                  <Space direction="vertical" size={12} style={{ width: '100%' }}>
                    <div>
                      <Text type="secondary" style={{ fontSize: 12 }}>Sales Order (tuỳ chọn — bỏ trống nếu xuất lẻ)</Text>
                      <Select
                        value={selectedSalesOrderId || undefined}
                        onChange={v => { setSelectedSalesOrderId(v || ''); setSelectedContainerId('') }}
                        placeholder="Chọn đơn hàng bán..."
                        style={{ width: '100%' }}
                        disabled={!!ticket}
                        allowClear
                        loading={loadingSO}
                        showSearch
                        optionFilterProp="label"
                        options={salesOrders.map(s => ({
                          value: s.id,
                          label: `${s.code} — ${s.customer_name} — ${s.grade} — ${(s.quantity_kg / 1000).toFixed(1)}T`,
                        }))}
                      />
                      {selectedSO && (
                        <div style={{ marginTop: 8, padding: 8, background: '#FEF3C7', borderRadius: 8 }}>
                          <Text strong style={{ color: '#92400E' }}>{selectedSO.customer_name}</Text>
                          <br />
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {selectedSO.grade} · {selectedSO.container_count}× {selectedSO.container_type}
                            {selectedSO.port_of_destination && ` · ${selectedSO.port_of_destination}`}
                          </Text>
                          {selectedSO.vessel_name && (
                            <><br /><Text type="secondary" style={{ fontSize: 11 }}>🚢 {selectedSO.vessel_name}</Text></>
                          )}
                        </div>
                      )}
                    </div>

                    {selectedSalesOrderId && (
                      <div>
                        <Text type="secondary" style={{ fontSize: 12 }}>Container (1 phiếu cân = 1 container)</Text>
                        <Select
                          value={selectedContainerId || undefined}
                          onChange={v => setSelectedContainerId(v || '')}
                          placeholder="Chọn container..."
                          style={{ width: '100%' }}
                          disabled={!!ticket}
                          allowClear
                          loading={loadingContainers}
                          notFoundContent={containers.length === 0 ? 'SO chưa có container nào sẵn sàng' : undefined}
                          options={containers.map(c => ({
                            value: c.id,
                            label: `${c.container_no || '(chưa số)'} · ${c.container_type} · ${c.bale_count || 0} bành${c.status ? ` · ${c.status}` : ''}`,
                          }))}
                        />
                        {selectedContainer && (
                          <div style={{ marginTop: 8, padding: 8, background: '#F0F9FF', borderRadius: 8, fontSize: 12 }}>
                            ⚖️ Cân <Text strong>2 lần</Text> đo thực: lần 1 = xe + <Text strong>container RỖNG</Text> → lần 2 = + <Text strong>HÀNG</Text>. NET = hàng (không gồm vỏ container).
                          </div>
                        )}
                      </div>
                    )}

                    <div>
                      <Text type="secondary" style={{ fontSize: 12 }}>Số seal thực tế (nếu khác kế hoạch)</Text>
                      <Input
                        value={sealNoActual}
                        onChange={e => setSealNoActual(e.target.value)}
                        placeholder="VD: ABC1234567"
                        disabled={!!ticket}
                      />
                    </div>
                  </Space>
                </Card>
              )}

              {/* IN-only: Source Deal/Supplier */}
              {ticketDirection === 'in' && (
              <Card size="small" title={isFinished ? '📦 Nguồn hàng — thành phẩm / hàng thương mại' : 'Nguồn mủ'} style={{ borderRadius: 12 }}>
                <Space direction="vertical" size={12} style={{ width: '100%' }}>
                  {/* Loại hàng — chọn lúc tạo phiếu. Thành phẩm: không loại mủ/DRC/đại lý;
                      KL từng MÃ HÀNG cân bậc thang ở cân lần 2 (xem khối "Các mã hàng trên xe"). */}
                  <div>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>Loại hàng trên xe</Text>
                    <Radio.Group
                      value={cargoKind}
                      disabled={!isCreate}
                      buttonStyle="solid"
                      onChange={(e) => {
                        const v = e.target.value as 'raw' | 'finished'
                        setCargoKind(v)
                        if (v === 'finished') { setRubberType(''); setSelectedDealId(''); setDirectPartnerId(null); setSelectedSupplierId(''); setNhapLots([emptyLot()]) }
                        else setNhapLots([emptyLot(), emptyLot()])
                      }}
                      style={{ width: '100%', display: 'flex', gap: 8 }}
                    >
                      <Radio.Button value="raw" style={{ flex: 1, textAlign: 'center' }}>🧪 Mủ nguyên liệu</Radio.Button>
                      <Radio.Button value="finished" style={{ flex: 1, textAlign: 'center' }}>📦 Thành phẩm / hàng TM</Radio.Button>
                    </Radio.Group>
                  </div>
                  {isFinished && (
                    <div>
                      <Text type="secondary" style={{ fontSize: 12 }}>Nhà máy / nhà cung cấp bán hàng <span style={{ color: '#dc2626' }}>*</span></Text>
                      <AutoComplete
                        size="large"
                        value={fgSupplierName}
                        onChange={(v) => setFgSupplierName(v || '')}
                        placeholder="Gõ để tìm — VD: Ea H'Leo, Hoàng Đại… (chưa có thì gõ tên mới)"
                        disabled={!isCreate}
                        style={{ width: '100%' }}
                        allowClear
                        filterOption={false}
                        options={(() => {
                          // Gộp: đối tác ERP (business_partners) + tên đã dùng ở phiếu thành phẩm + điểm bốc hàng
                          // trong Lệnh điều động + NCC mủ. So khớp bỏ dấu, bỏ khoảng trắng & dấu câu
                          // ("h leo" ↔ "Ea H'Leo"). Không khớp gì → gợi ý DÙNG TÊN MỚI (lần sau tự có).
                          const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')
                          const q = norm(fgSupplierName || '')
                          const seen = new Set<string>()
                          const out: Array<{ value: string; label: string }> = []
                          const push = (name: string, tag: string) => {
                            const t = name.trim(); const k = norm(t)
                            if (!k || seen.has(k)) return
                            if (q && !k.includes(q)) return
                            seen.add(k)
                            out.push({ value: t, label: `${t}  ·  ${tag}` })
                          }
                          fgSourceHistory.forEach(n => push(n, 'đối tác / đã cân'))
                          suppliers.forEach(s => push(s.name, `NCC${s.code ? ' ' + s.code : ''}`))
                          const typed = (fgSupplierName || '').trim()
                          if (typed && !seen.has(norm(typed))) {
                            out.unshift({ value: typed, label: `➕ Dùng tên mới: "${typed}" — lần sau sẽ tự gợi ý` })
                          }
                          return out.slice(0, 30)
                        })()}
                      />
                      <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                        Gõ vài chữ để tìm (không cần dấu). Nhà máy chưa có trong danh sách → gõ đủ tên rồi Enter, phiếu sau sẽ tự gợi ý.
                      </div>
                      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>Số Lý lịch mủ / chứng từ đi kèm (tuỳ chọn)</Text>
                      <Input
                        value={manifestNo}
                        onChange={e => setManifestNo(e.target.value)}
                        placeholder="VD: LLM-2026-09-29-01"
                        disabled={!isCreate}
                      />
                      {/* Loại hàng / mã hàng trên xe — khai TRƯỚC theo Lý lịch mủ (tài xế đưa ở cổng).
                          Cân lần 2 chỉ còn việc lấy số cân sau mỗi lần dỡ. Lưu tạm vào weighbridge_ticket_lots (net_kg = 0). */}
                      {isCreate && (
                        <div style={{ marginTop: 10 }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              Loại hàng / mã hàng trên xe <span style={{ color: '#dc2626' }}>*</span> <span style={{ color: '#94a3b8' }}>(mỗi mã 1 dòng)</span>
                            </Text>
                            <Space size={4}>
                              <Button size="small" type={fgShowDetail ? 'primary' : 'default'} style={fgShowDetail ? { background: '#7C3AED', borderColor: '#7C3AED' } : {}}
                                onClick={() => setFgShowDetail(v => !v)}>{fgShowDetail ? '● Số bành / khai báo' : 'Số bành / khai báo…'}</Button>
                              <Button size="small" onClick={() => setNhapLots(prev => [...prev, emptyLot()])}>+ Thêm mã</Button>
                              {nhapLots.length > 1 && <Button size="small" danger onClick={() => setNhapLots(prev => prev.slice(0, -1))}>− Bớt</Button>}
                            </Space>
                          </div>
                          {nhapLots.map((lot, i) => (
                            <div key={i} style={{ border: '1px solid #DDD6FE', borderRadius: 8, padding: '8px 10px', marginBottom: 6, background: i % 2 ? '#fff' : '#FAF5FF' }}>
                              <Row gutter={6} align="middle">
                                <Col span={2} style={{ textAlign: 'center' }}>
                                  <span style={{ display: 'inline-flex', width: 22, height: 22, borderRadius: '50%', background: '#7C3AED', color: '#fff', fontWeight: 800, fontSize: 12, alignItems: 'center', justifyContent: 'center' }}>{i + 1}</span>
                                </Col>
                                <Col span={12}>
                                  <Input size="small" value={lot.code} placeholder="Mã hàng (vd TM H'LEO-01)"
                                    onChange={e => setNhapLots(prev => prev.map((l, k) => k === i ? { ...l, code: e.target.value } : l))} />
                                </Col>
                                <Col span={10}>
                                  <Select size="small" value={lot.grade || undefined} placeholder="Loại hàng (grade)" style={{ width: '100%' }}
                                    options={FG_GRADES.map(g => ({ value: g, label: g }))}
                                    onChange={v => setNhapLots(prev => prev.map((l, k) => k === i ? { ...l, grade: v } : l))} />
                                </Col>
                              </Row>
                              {fgShowDetail && (<>
                              <Row gutter={6} style={{ marginTop: 6 }}>
                                <Col span={2} />
                                <Col span={7}>
                                  <InputNumber size="small" min={0} precision={0} value={lot.baleCount ?? undefined} placeholder="Số bành" style={{ width: '100%' }}
                                    onChange={v => setNhapLots(prev => prev.map((l, k) => k === i ? { ...l, baleCount: v == null ? null : Number(v) } : l))} />
                                </Col>
                                <Col span={7}>
                                  <InputNumber size="small" min={0} step={0.01} value={lot.baleKg ?? undefined} placeholder="kg/bành" style={{ width: '100%' }}
                                    onChange={v => setNhapLots(prev => prev.map((l, k) => k === i ? { ...l, baleKg: v == null ? null : Number(v) } : l))} />
                                </Col>
                                <Col span={8}>
                                  <InputNumber size="small" min={0} value={lot.declaredKg ?? undefined} placeholder="KL khai báo (kg)" style={{ width: '100%' }}
                                    formatter={(v) => (v == null || `${v}` === '' ? '' : `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ','))}
                                    onChange={v => setNhapLots(prev => prev.map((l, k) => k === i ? { ...l, declaredKg: v == null ? null : Number(v) } : l))} />
                                </Col>
                              </Row>
                              {lot.baleCount && lot.baleKg && lot.declaredKg ? (() => {
                                const byBales = lot.baleCount * lot.baleKg
                                const d = lot.declaredKg - byBales
                                const off = Math.abs(d) / byBales > FG_TOL_BALES
                                return (
                                  <div style={{ fontSize: 11, marginTop: 4, color: off ? '#B45309' : '#15803D' }}>
                                    {off ? '⚠️' : '✓'} {lot.baleCount} bành × {lot.baleKg} = {Math.round(byBales).toLocaleString('vi-VN')} kg {off ? `— lệch ${d > 0 ? '+' : ''}${Math.round(d).toLocaleString('vi-VN')} kg so với khai báo, kiểm lại Lý lịch mủ` : 'khớp khai báo'}
                                  </div>
                                )
                              })() : null}
                              </>)}
                            </div>
                          ))}
                          {fgShowDetail && (
                            <div style={{ fontSize: 12, color: '#5B21B6', textAlign: 'right' }}>
                              Σ khai báo: <b>{nhapLots.reduce((s, l) => s + (Number(l.declaredKg) || 0), 0).toLocaleString('vi-VN')} kg</b>
                              {' · '}Σ bành: <b>{nhapLots.reduce((s, l) => s + (Number(l.baleCount) || 0), 0).toLocaleString('vi-VN')}</b>
                            </div>
                          )}
                        </div>
                      )}
                      <div style={{ fontSize: 11, color: '#6D28D9', marginTop: 8, background: '#F5F3FF', border: '1px solid #DDD6FE', borderRadius: 8, padding: '6px 10px' }}>
                        Xe có nhiều mã hàng → <b>mỗi mã được cân riêng</b>: cân đầy → dỡ hết mã 1 → lên cân → dỡ mã 2 → … → xe rỗng.
                        Ở <b>cân lần 2</b> chỉ còn bấm 📥 lấy số sau mỗi lần dỡ; app đối chiếu KL cân với khai báo và số bành × kg.
                      </div>
                    </div>
                  )}
                  {!isFinished && (<>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Button
                      size="large"
                      type={sourceType === 'deal' ? 'primary' : 'default'}
                      onClick={() => setSourceType('deal')}
                      style={sourceType === 'deal' ? { background: PRIMARY, borderColor: PRIMARY, flex: 1 } : { flex: 1 }}
                      disabled={!isCreate}
                    >
                      📦 Theo Deal (đã chốt)
                    </Button>
                    <Button
                      size="large"
                      type={sourceType !== 'deal' ? 'primary' : 'default'}
                      onClick={() => { if (sourceType === 'deal') setSourceType('partner_direct') }}
                      style={sourceType !== 'deal' ? { background: PRIMARY, borderColor: PRIMARY, flex: 1 } : { flex: 1 }}
                      disabled={!isCreate}
                    >
                      👤 Đối tác trực tiếp
                    </Button>
                  </div>

                  {sourceType === 'deal' ? (
                    <div>
                      <Text type="secondary" style={{ fontSize: 12 }}>Chọn Deal B2B</Text>
                      <Select
                        size="large"
                        value={selectedDealId || undefined}
                        onChange={handleDealSelect}
                        placeholder="Chọn Deal..."
                        style={{ width: '100%' }}
                        disabled={!isCreate}
                        allowClear
                        showSearch
                        optionFilterProp="label"
                        options={deals.map((d) => ({
                          value: d.id,
                          label: `${d.deal_number} — ${d.partner_name} — Còn ${(d.remaining_kg / 1000).toFixed(1)}T`,
                        }))}
                      />
                      {selectedDeal && (
                        <div style={{ marginTop: 8, padding: 8, background: '#F0FDF4', borderRadius: 8 }}>
                          <Text strong style={{ color: '#15803D' }}>{selectedDeal.partner_name}</Text>
                          <br />
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {selectedDeal.product_name} • Còn {(selectedDeal.remaining_kg / 1000).toFixed(1)} T
                          </Text>
                        </div>
                      )}

                      {/* Dropdown chọn xe đã khai báo — chỉ hiện nếu deal có plan */}
                      {selectedDealId && deliveryPlans.length > 0 && (
                        <div style={{ marginTop: 12 }}>
                          <Text type="secondary" style={{ fontSize: 12 }}>Xe đã khai báo ({deliveryPlans.filter(p => p.status === 'pending').length} chờ / {deliveryPlans.length} tổng)</Text>
                          <Select
                            value={selectedPlanId || undefined}
                            onChange={handlePlanSelect}
                            placeholder="Chọn xe đã khai báo (hoặc bỏ qua nếu xe mới)"
                            style={{ width: '100%' }}
                            disabled={!isCreate}
                            allowClear
                            options={deliveryPlans.map((p) => {
                              const weighed = p.status === 'weighed'
                              const declared = `${(p.declared_kg / 1000).toFixed(2)}T`
                              const driver = p.driver_name ? ` · ${p.driver_name}` : ''
                              return {
                                value: p.id,
                                disabled: weighed || p.status === 'cancelled',
                                label: (
                                  <span style={{
                                    textDecoration: weighed ? 'line-through' : 'none',
                                    color: weighed ? '#9ca3af' : undefined,
                                  }}>
                                    {p.vehicle_plate} — {declared}{driver}
                                    {weighed && <Tag color="green" style={{ marginLeft: 6 }}>Đã cân</Tag>}
                                    {p.status === 'cancelled' && <Tag color="default" style={{ marginLeft: 6 }}>Hủy</Tag>}
                                    {p.status === 'no_show' && <Tag color="red" style={{ marginLeft: 6 }}>Không đến</Tag>}
                                  </span>
                                ) as any,
                              }
                            })}
                          />
                          {selectedPlanId && (
                            <div style={{ marginTop: 6, padding: 6, background: '#EFF6FF', borderRadius: 6, fontSize: 12 }}>
                              <Text type="secondary">Đã điền biển số + tài xế từ kế hoạch. Cân xong sẽ tự match.</Text>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Đối tác trực tiếp — GỘP đại lý B2B + NCC trong 1 ô search (kết quả có nhãn) */
                    <div>
                      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                        Tìm đối tác — đại lý B2B hoặc NCC (Lào / NCC Việt)
                      </Text>
                      <B2BPartnerPicker
                        includeSuppliers
                        value={sourceType === 'supplier' ? (selectedSupplierId || null) : directPartnerId}
                        onChange={(id, opt) => {
                          if (!id || !opt) {
                            setSourceType('partner_direct'); setDirectPartnerId(null); setSelectedSupplierId('')
                          } else if (opt.kind === 'supplier') {
                            setSourceType('supplier'); setSelectedSupplierId(id); setDirectPartnerId(null); setSelectedDealId('')
                          } else {
                            setSourceType('partner_direct'); setDirectPartnerId(id); setSelectedSupplierId('')
                          }
                          setSelectedSourceName(opt?.name || '')
                        }}
                        disabled={!isCreate}
                      />
                    </div>
                  )}

                  {/* Loại mủ — chips gọn nằm TRONG Nguồn mủ (theo mock). Bind rubberType
                      (lái priceUnit + DRC); partner_direct lưu rubber_type = rubberType. */}
                  <div>
                    <Divider style={{ margin: '4px 0 10px' }} />
                    <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
                      Loại mủ <span style={{ color: '#dc2626', fontWeight: 700 }}>*</span>{' '}
                      <span style={{ color: '#94a3b8' }}>(bắt buộc — lái cả lô nhập, thưởng &amp; tiền. Sửa được tới khi HOÀN TẤT)</span>
                    </Text>
                    <Radio.Group
                      value={rubberType}
                      onChange={(e) => {
                        const v = e.target.value
                        // Lối tắt: thợ cân tìm "thành phẩm" ở hàng Loại mủ → chuyển sang chế độ thành phẩm
                        // (= chọn 📦 ở ô "Loại hàng trên xe" phía trên). Chỉ lúc tạo phiếu.
                        if (v === '__finished') {
                          if (!isCreate) return
                          setCargoKind('finished'); setRubberType(''); setSelectedDealId(''); setDirectPartnerId(null); setSelectedSupplierId(''); setNhapLots([emptyLot()])
                          return
                        }
                        setRubberType(v)
                        // Phiếu ĐÃ tạo nhưng CHƯA hoàn tất → lưu lại ngay. An toàn vì lô nhập
                        // (rubber_intake_batches) chỉ sinh lúc HOÀN TẤT → thợ cân tự sửa được
                        // nếu lỡ chọn nhầm, khỏi phải nhờ admin chạy SQL.
                        if (ticket && ticket.status !== 'completed') {
                          saveRubberFields(ticket.id, {
                            rubber_type: v,
                            price_unit: v === 'mu_nuoc' ? 'dry' : 'wet',
                          }).catch((err: any) => setError('Lưu loại mủ lỗi: ' + (err?.message || '')))
                        }
                      }}
                      disabled={ticket?.status === 'completed'}
                      buttonStyle="solid"
                      style={{ width: '100%', display: 'flex', flexWrap: 'wrap', gap: 8 }}
                    >
                      <Radio.Button value="mu_nuoc">💧 Mủ nước</Radio.Button>
                      <Radio.Button value="mu_tap">🪨 Mủ tạp</Radio.Button>
                      <Radio.Button value="mu_chen">🥣 Mủ chén</Radio.Button>
                      <Radio.Button value="mu_rss3">🟫 Mủ RSS3</Radio.Button>
                      <Radio.Button value="__finished" disabled={!isCreate} style={{ borderColor: '#C4B5FD', color: '#5B21B6' }}>📦 Thành phẩm SVR / RSS</Radio.Button>
                    </Radio.Group>
                    {sourceType === 'partner_direct' && (
                      <Text type="secondary" style={{ fontSize: 11, marginTop: 8, display: 'block' }}>
                        ⇒ Nhóm bonus: <strong style={{ color: rubberType === 'mu_nuoc' ? '#1677ff' : '#d97706' }}>
                          {rubberType === 'mu_nuoc' ? 'Mủ nước' : 'Mủ tạp'}
                        </strong>
                      </Text>
                    )}
                  </div>
                  </>)}
                </Space>
              </Card>
              )}

              {/* Vehicle info */}
              <Card size="small" title="Thông tin vận chuyển" style={{ borderRadius: 12 }}>
                <Row gutter={[12, 12]}>
                  {/* CỔNG + NHẬP ở PĐ: xe CÔNG TY đi theo lệnh điều động (chở viên nén, nhận hàng 3L…) → bảo vệ chọn lệnh
                      để điền sẵn xe/tài xế + gắn phiếu vào chuyến. XUẤT và Nhận mủ có ô chọn riêng ở thẻ phía trên. */}
                  {dispatchPickShown && (ticketDirection === 'in' || ticketDirection === 'gate') && (
                    <Col span={24}>
                      <Text type="secondary" style={{ fontSize: 12 }}>Lệnh điều động (xe công ty)</Text>
                      {(ticket && selectedDispatchOrderId) ? (
                        <div style={{ marginTop: 4, padding: '8px 12px', background: '#F1F5F9', border: '1px solid #CBD5E1', borderRadius: 8, color: '#334155' }}>
                          <div style={{ fontSize: 13, fontWeight: 700 }}>
                            🔒 {selectedDispatch ? dispatchMainLabel(selectedDispatch) : 'Lệnh đã gắn'}
                          </div>
                          {selectedDispatch && <div style={{ fontSize: 12, marginTop: 2 }}>📋 {dispatchSubLabel(selectedDispatch)}</div>}
                        </div>
                      ) : (<>
                        <Select
                          size="large"
                          value={selectedDispatchOrderId || undefined}
                          onChange={v => { void pickDispatch(v) }}
                          placeholder="Xe công ty → chọn lệnh (gõ mã, biển số, tài xế…). Xe ngoài: bỏ trống"
                          style={{ width: '100%', marginTop: 4 }}
                          disabled={isCompleted}
                          allowClear
                          loading={loadingDispatch}
                          showSearch
                          filterOption={filterDispatchOption}
                          optionRender={renderDispatchOption}
                          notFoundContent="Không có lệnh phù hợp — bấm ↻ Tải lại nếu lệnh vừa tạo"
                          options={dispatchOptionGroups(dispatchOrders, ticketDirection)}
                        />
                        <DispatchPickHint
                          onReload={reloadDispatchOrders}
                          loading={loadingDispatch}
                          sub={selectedDispatch ? dispatchSubLabel(selectedDispatch) : null}
                          note="Chọn lệnh sẽ điền sẵn biển số, tài xế và gắn phiếu cân vào chuyến."
                        />
                      </>)}
                    </Col>
                  )}
                  <Col span={24}>
                    <Text type="secondary" style={{ fontSize: 12 }}>Biển số xe *</Text>
                    <AutoComplete
                      size="large"
                      value={vehiclePlate}
                      onChange={(v) => {
                        const upper = (v || '').toUpperCase()
                        setVehiclePlate(upper)
                        if (upper.length >= 2) handlePlateSearch(upper)
                        checkPlateDupToday(upper)
                      }}
                      onSelect={(v) => { handlePlateSelect(v); checkPlateDupToday(v) }}
                      onBlur={() => checkPlateDupToday(vehiclePlate)}
                      placeholder="VD: 43C-123.45"
                      style={{ width: '100%' }}
                      disabled={isCompleted}
                      options={plateHistory.map((p) => ({ value: p, label: p }))}
                    />
                    {dupPlateWarning && dupPlateWarning.count > 0 && (
                      <div style={{
                        marginTop: 6, padding: '6px 10px', borderRadius: 6,
                        background: '#FFF7E6', border: '1px solid #FFD591',
                        fontSize: 12, color: '#D46B08',
                      }}>
                        ⚠ Biển <b>{vehiclePlate}</b> đã có {dupPlateWarning.count} phiếu cân hôm nay
                        ({dupPlateWarning.codes.slice(0,3).join(', ')}
                        {dupPlateWarning.codes.length > 3 ? '...' : ''}).
                        Kiểm tra trước khi tạo phiếu mới (cân lại? 2 chuyến?).
                      </div>
                    )}
                    {tareSuggestion && tareSuggestion.count > 0 && (
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        💡 Xe rỗng TB {tareSuggestion.count} lần: {tareSuggestion.avgTare?.toLocaleString()} kg
                      </Text>
                    )}
                  </Col>
                  <Col span={12}>
                    <Text type="secondary" style={{ fontSize: 12 }}>Tài xế</Text>
                    <Input
                      size="large"
                      value={driverName}
                      onChange={(e) => setDriverName(e.target.value)}
                      placeholder="Tên tài xế..."
                      disabled={isCompleted}
                    />
                  </Col>
                  <Col span={12}>
                    <Text type="secondary" style={{ fontSize: 12 }}>SĐT tài xế</Text>
                    <Input
                      size="large"
                      value={driverPhone}
                      onChange={(e) => setDriverPhone(e.target.value)}
                      placeholder="0905..."
                      disabled={isCompleted}
                    />
                  </Col>
                </Row>
              </Card>

              {/* F2 Tân Lâm — Card "Đo DRC tại cân" cho mủ nước
                  Hiển thị khi: ticket existing + IN + mủ nước (auto-detect TL flow)
                  Quy trình: gross → lấy mẫu → đốt → xã mủ → cân tare + nhập ĐỐT/DRC */}
              {ticket && ticketDirection === 'in' && (rubberType === 'mu_nuoc' || dotReading != null) && (
              <Card
                size="small"
                title={
                  <Space>
                    <span style={{ fontSize: 16 }}>🧪</span>
                    <Text strong style={{ color: PRIMARY }}>Đo DRC tại cân (Tân Lâm)</Text>
                  </Space>
                }
                style={{ borderRadius: 12, borderColor: PRIMARY, borderWidth: 2 }}
              >
                <Row gutter={[12, 12]}>
                  <Col span={12}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      ĐỐT <span style={{ color: '#999' }}>(metrolac)</span>
                    </Text>
                    <InputNumber
                      value={dotReading}
                      onChange={(v) => {
                        const n = typeof v === 'number' ? v : null
                        setDotReading(n)
                        // Mỗi lần ĐỐT đổi → cập nhật lại DRC từ bảng drc_lookup.
                        // QC vẫn có thể override sau bằng cách sửa trực tiếp ô DRC.
                        // Clear ĐỐT (n=null) → clear DRC luôn.
                        if (n == null) {
                          setActualDrc(null)
                          setDrcSource(null)
                        } else {
                          const suggested = drcLookupService.lookupSync(drcLookupRows, n)
                          if (suggested != null) {
                            setActualDrc(suggested)
                            setDrcSource('lookup')
                          }
                        }
                      }}
                      style={{ width: '100%' }}
                      min={100}
                      max={350}
                      placeholder="180-241"
                    />
                  </Col>
                  <Col span={12}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      DRC thực (%){' '}
                      {drcSource === 'lookup' && (
                        <span style={{ color: '#52c41a' }}>· auto từ bảng</span>
                      )}
                      {drcSource === 'manual' && (
                        <span style={{ color: '#fa8c16' }}>· nhập tay</span>
                      )}
                      {drcSource == null && (
                        <span style={{ color: '#999' }}>tự tính từ ĐỐT</span>
                      )}
                    </Text>
                    <InputNumber
                      value={actualDrc}
                      onChange={(v) => {
                        const n = typeof v === 'number' ? v : null
                        setActualDrc(n)
                        // Operator chỉnh tay → override source thành 'manual'.
                        // Nếu clear → reset source.
                        setDrcSource(n == null ? null : 'manual')
                      }}
                      style={{ width: '100%' }}
                      min={0}
                      max={100}
                      step={0.1}
                      placeholder="0-100"
                    />
                  </Col>
                  {/* Preview KL khô khi có đủ data */}
                  {ticket?.net_weight && actualDrc && (
                    <Col span={24}>
                      <div style={{
                        background: '#F0F9F4', border: '1px solid #b7eb8f',
                        borderRadius: 8, padding: '8px 12px',
                      }}>
                        <Text style={{ fontSize: 12 }}>
                          📊 KL khô = {ticket.net_weight.toLocaleString()} kg × {actualDrc}% = {' '}
                          <Text strong style={{ color: PRIMARY, fontSize: 14 }}>
                            {(ticket.net_weight * actualDrc / 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} kg
                          </Text>
                        </Text>
                      </div>
                    </Col>
                  )}
                  <Col span={24}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Mã LLM (gộp xe) <span style={{ color: '#999' }}>tùy chọn</span>
                    </Text>
                    <Input
                      value={consolidationCode}
                      onChange={(e) => setConsolidationCode(e.target.value)}
                      placeholder="VD: TMMN-07 XE 1 (19/05)"
                    />
                  </Col>
                  <Col span={24}>
                    <Text type="secondary" style={{ fontSize: 11, fontStyle: 'italic' }}>
                      💡 Nhập ĐỐT + DRC. QC có thể nhập/sửa cả khi phiếu ĐÃ hoàn tất rồi bấm "Lưu ĐỐT/DRC".
                      Auto-suggest DRC dùng <strong>bảng quy đổi HAQT</strong> ({drcLookupRows.length} dòng) — QC sửa được ở Cài đặt → Bảng quy đổi DRC.
                    </Text>
                  </Col>
                  <Col span={24}>
                    <Button
                      type="primary" block onClick={handleSaveDrc} loading={loading}
                      style={{ background: PRIMARY, borderColor: PRIMARY }}
                    >
                      💾 Lưu ĐỐT/DRC
                    </Button>
                  </Col>
                </Row>
              </Card>
              )}

              {/* XUẤT CHUYỂN KHO mủ thô (TL/LAO → PD): chọn loại mủ thô trên xe.
                  ẨN ở nhà máy XUẤT BÁN thành phẩm (PD, can_ship_to_customer) — PD xuất bành
                  SVR/RSS đi cảng, không phải mủ thô; thông tin thành phẩm nhập ở ô Ghi chú.
                  Vẫn hiện nếu đang gắn phiếu chuyển kho (mủ thô). */}
              {ticketDirection === 'out' && (!currentFacility?.can_ship_to_customer || !!selectedTransferId) && (
                <Card size="small" title="Loại mủ trên xe (chọn nhiều)" style={{ borderRadius: 12 }}>
                  <Space wrap>
                    {[
                      { value: 'mu_nuoc', label: '💧 Mủ nước' },
                      { value: 'mu_tap', label: '🪨 Mủ tạp' },
                      { value: 'mu_dong', label: '🧊 Mủ đông' },
                      { value: 'mu_chen', label: '🥣 Mủ chén' },
                      { value: 'mu_rss3', label: '🟫 Mủ RSS3' },
                    ].map((opt) => {
                      const active = outRubberTypes.includes(opt.value)
                      return (
                        <Button
                          key={opt.value}
                          size="large"
                          type={active ? 'primary' : 'default'}
                          disabled={isCompleted}
                          onClick={() => setOutRubberTypes(
                            active ? outRubberTypes.filter((v) => v !== opt.value) : [...outRubberTypes, opt.value],
                          )}
                          style={active ? { background: PRIMARY, borderColor: PRIMARY } : {}}
                        >
                          {opt.label}
                        </Button>
                      )
                    })}
                  </Space>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 8 }}>
                    Chọn tất cả loại mủ đang có trên xe (in lên phiếu). Có thể chọn nhiều.
                  </Text>
                </Card>
              )}

              {/* NHẬP + XUẤT: Ghi chú (mã hàng, lô hàng…). CỔNG có card "Nội dung hàng" riêng. */}
              {ticketDirection !== 'gate' && (
                <Card size="small" title="🏷️ Mã hàng / Lô hàng &amp; Ghi chú" style={{ borderRadius: 12 }}>
                  {/* NHẬP (cổng 1): ô Mã hàng/Lô hàng có cấu trúc — khai NGAY ở cân lần 1,
                      giống ô Mã lô của "Nhận mủ NM khác" (cổng 4). Lưu vào consolidation_code. */}
                  {ticketDirection === 'in' && (
                    <div style={{ marginBottom: 10 }}>
                      <Text style={{ fontSize: 12, color: '#64748b' }}>Mã hàng / Lô hàng (in lên phiếu)</Text>
                      <Input
                        value={consolidationCode}
                        onChange={(e) => setConsolidationCode(e.target.value)}
                        onBlur={() => {
                          // Lưu ngay khi đang cân (phiếu đã tạo) — tránh mất khi thoát/refresh.
                          if (ticket?.id && !isCompleted) {
                            supabase.from('weighbridge_tickets')
                              .update({ consolidation_code: consolidationCode.trim() || null }).eq('id', ticket.id)
                              .then(({ error }) => { if (error) console.warn('Lưu mã hàng/lô thất bại:', error.message) })
                          }
                        }}
                        placeholder="vd: TM72, TMBG-01, TMMN-11-02…"
                        disabled={isCompleted}
                        style={{ marginTop: 4 }}
                      />
                    </div>
                  )}
                  <Input.TextArea value={notes} onChange={(e) => setNotes(e.target.value)}
                    onBlur={() => {
                      // notes chỉ được gửi lúc create(). Nếu phiếu ĐÃ tạo (đang cân) mà
                      // operator mới nhập/sửa ghi chú → phải UPDATE xuống DB, nếu không phiếu
                      // in ra (đọc từ DB) sẽ trống dù màn hình có chữ.
                      if (ticket?.id && !isCompleted) {
                        supabase.from('weighbridge_tickets')
                          .update({ notes: notes || null }).eq('id', ticket.id)
                          .then(({ error }) => { if (error) console.warn('Lưu ghi chú thất bại:', error.message) })
                      }
                    }}
                    rows={2} placeholder={ticketDirection === 'in' ? 'Ghi chú thêm (in lên phiếu)…' : 'Nhập mã hàng / lô hàng / ghi chú thêm (in lên phiếu)...'} disabled={isCompleted} />
                </Card>
              )}

              {/* Camera */}
              {ticket && (
                <CameraPanel
                  ticketId={ticket.id}
                  disabled={isCompleted}
                  captureRef={cameraCaptureRef}
                  autoOnly  // ẩn nút chụp tay — ảnh chỉ tự chụp khi bấm Ghi cân (tránh dư ảnh)
                />
              )}

            </div>
          </Col>

          {/* RIGHT: Scale + Summary — sticky, luôn thấy số cân khi cuộn form */}
          <Col xs={24} lg={9} xxl={10}>
            <div style={{ position: 'sticky', top: 72, display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
              {/* SỐ PHIẾU CÂN — luôn hiển thị nổi bật */}
              <Card
                size="small"
                style={{ borderRadius: 12, background: PRIMARY, border: 'none' }}
                styles={{ body: { padding: '7px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' } }}
              >
                <div>
                  <div style={{ color: 'rgba(255,255,255,.75)', fontSize: 10, letterSpacing: 1, textTransform: 'uppercase' }}>Số phiếu cân</div>
                  <div style={{ ...MONO, color: '#fff', fontSize: 18, fontWeight: 800, letterSpacing: 1 }}>
                    {ticket?.code || '— tự sinh khi tạo —'}
                  </div>
                </div>
                {ticket && (
                  <Tag color={isCompleted ? 'success' : isWeighingTare ? 'warning' : 'processing'} style={{ margin: 0 }}>
                    {isCompleted ? '✓ Hoàn tất' : isWeighingTare ? '⏳ Chờ cân L2' : '⏳ Chờ cân L1'}
                  </Tag>
                )}
              </Card>

              {/* ĐANG CÂN CHO — ghim nguồn (đại lý/NCC/deal) + loại mủ khi đã tạo phiếu (IN),
                  để cân lần 2 không nhầm đại lý/loại */}
              {ticket && ticketDirection === 'in' && (
                <Card
                  size="small"
                  style={{ borderRadius: 12, background: '#F0F9F4', border: '1px solid #b7eb8f' }}
                  styles={{ body: { padding: '10px 14px' } }}
                >
                  <div style={{ fontSize: 10, color: '#15803d', letterSpacing: 1, textTransform: 'uppercase' }}>Đang cân cho</div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: '#1B4D3E', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {isFinished ? '📦' : '👤'} {selectedSourceName || fgSupplierName || '— chưa rõ nguồn —'}
                    <Tag color={isFinished ? 'purple' : sourceType === 'supplier' ? 'blue' : sourceType === 'deal' ? 'orange' : 'green'} style={{ marginLeft: 8, fontSize: 10 }}>
                      {isFinished ? 'Thành phẩm' : sourceType === 'supplier' ? 'NCC' : sourceType === 'deal' ? 'Deal' : 'Đại lý'}
                    </Tag>
                  </div>
                  <div style={{ fontSize: 13, color: '#374151', marginTop: 2 }}>
                    {isFinished
                      ? <>
                          {(() => {
                            const declared = nhapLots.filter(l => l.code.trim() || l.grade)
                            return declared.length
                              ? <>{declared.length} mã: <strong>{declared.map(l => `${l.code.trim() || '?'} ${l.grade || ''}${l.declaredKg ? ` ${Number(l.declaredKg).toLocaleString('vi-VN')} kg` : ''}`.trim()).join(' · ')}</strong></>
                              : <>Hàng thương mại — khai mã hàng ở cân lần 2</>
                          })()}
                          {manifestNo ? <> · Lý lịch mủ <strong>{manifestNo}</strong></> : null}
                        </>
                      : <>Loại mủ: <strong>{RUBBER_LABELS[rubberType] || rubberType}</strong></>}
                  </div>
                </Card>
              )}

              {/* CỔNG — ghim nội dung hàng + biển số khi đã tạo phiếu */}
              {ticket && isGate && (
                <Card
                  size="small"
                  style={{ borderRadius: 12, background: '#F3F4F6', border: '1px solid #D1D5DB' }}
                  styles={{ body: { padding: '10px 14px' } }}
                >
                  <div style={{ fontSize: 10, color: '#4B5563', letterSpacing: 1, textTransform: 'uppercase' }}>Cân cổng — hàng nội bộ</div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    🚪 {ticket.vehicle_plate}
                    <Tag color="default" style={{ marginLeft: 8, fontSize: 10 }}>Cổng</Tag>
                  </div>
                  <div style={{ fontSize: 13, color: '#374151', marginTop: 2 }}>
                    Hàng: <strong>{notes || '— chưa nhập nội dung —'}</strong>
                  </div>
                </Card>
              )}

              {/* Live Scale Display */}
              {ticket && !isCompleted && canRecord && (
                <Card size="small" style={{ borderRadius: 12 }}>
                  <div style={{ textAlign: 'center' }}>
                    <Text type="secondary" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 2 }}>
                      {isGate
                        ? (isWeighingGross ? '⚖️ Cân lần 1 (Xe vào)' : '⚖️ Cân lần 2 (Xe ra)')
                        : (isOut || (isFetch && !fetchLoadedFirstView))
                        ? (isWeighingGross ? '⚖️ Cân lần 1 (Xe rỗng)' : '⚖️ Cân lần 2 (Xe + hàng)')
                        : (isWeighingGross ? '⚖️ Cân lần 1 (Xe + hàng)' : '⚖️ Cân lần 2 (Xe rỗng)')}
                    </Text>

                    {/* Scale reading */}
                    {scale.connected && scale.liveWeight ? (
                      <div style={{
                        background: '#111', borderRadius: 12, padding: '16px 24px', margin: '12px 0',
                        border: '2px solid #333',
                      }}>
                        <div style={{ ...MONO, fontSize: 'clamp(56px, 6vw, 120px)', fontWeight: 700, color: '#00FF41', lineHeight: 1.1 }}>
                          {scale.liveWeight.weight.toLocaleString()}
                        </div>
                        <Text style={{ color: '#666', fontSize: 14 }}>
                          {scale.liveWeight.unit} {scale.liveWeight.stable ? '● Ổn định' : '○ Chưa ổn định...'}
                        </Text>
                      </div>
                    ) : (
                      <div style={{ margin: '12px 0' }}>
                        <Text type="secondary" style={{ fontSize: 12 }}>Nhập trọng lượng thủ công:</Text>
                        <InputNumber
                          value={manualWeight}
                          onChange={(v) => setManualWeight(v)}
                          style={{ width: '100%', marginTop: 4, fontSize: 'clamp(20px, 2vw, 32px)' }}
                          size="large"
                          min={0}
                          placeholder="Nhập trọng lượng (kg)"
                          formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
                          addonAfter="kg"
                        />
                      </div>
                    )}

                    {/* Scale error */}
                    {scale.error && (
                      <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', padding: 10, borderRadius: 8, marginBottom: 8 }}>
                        <Text type="danger" style={{ fontSize: 12 }}>
                          ⚠️ {scale.error}
                        </Text>
                      </div>
                    )}

                    {/* Tare suggestion */}
                    {isWeighingTare && tareSuggestion && tareSuggestion.avgTare && (
                      <div style={{ background: '#FFFBE6', padding: 8, borderRadius: 8, marginBottom: 8 }}>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          💡 Xe rỗng TB {tareSuggestion.count} lần trước: {tareSuggestion.avgTare?.toLocaleString()} kg
                        </Text>
                        <Button
                          type="link" size="small"
                          onClick={() => setManualWeight(tareSuggestion.avgTare)}
                        >
                          Dùng giá trị này
                        </Button>
                      </div>
                    )}

                    {/* Đợt 1 — khai pallet trên xe (chỉ XUẤT ở TL/LAO + CỔNG nhập ở PĐ) */}
                    {showPallet && canRecord && (
                      <div style={{ background: '#F0F9FF', border: '1px solid #BAE6FD', borderRadius: 8, padding: 10, marginBottom: 8 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: '#0369A1', marginBottom: 6 }}>
                          📦 Pallet trên xe {isWeighingGross ? '(lần cân 1)' : '(lần cân 2)'}
                        </div>
                        <Row gutter={8}>
                          {([['Nhựa', palletUnits.plastic, palletPlastic, setPalletPlastic],
                             ['Sắt', palletUnits.steel, palletSteel, setPalletSteel]] as const).map(([lbl, unit, val, setter]) => (
                            <Col span={12} key={lbl}>
                              <div style={{ fontSize: 11, color: '#64748b', marginBottom: 2 }}>{lbl} ({unit}kg/cái)</div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <Button size="small" onClick={() => setter(Math.max(0, (val || 0) - 1))}>−</Button>
                                <InputNumber size="small" min={0} precision={0} value={val}
                                  onChange={(v) => setter(Math.max(0, Number(v) || 0))} style={{ width: 60 }} />
                                <Button size="small" onClick={() => setter((val || 0) + 1)}>+</Button>
                              </div>
                            </Col>
                          ))}
                        </Row>
                        <div style={{ fontSize: 12, color: '#0369A1', marginTop: 6 }}>
                          = <b>{palletKg.toLocaleString('vi-VN')} kg</b> pallet — trừ khỏi lần cân này để ra KL mủ thuần.
                          {!isWeighingGross && ' (điền sẵn = lần 1, chỉnh nếu dỡ bớt/lấy thêm)'}
                        </div>
                        {/* 4-lần-cân: PĐ cân về đối chiếu pallet với số TL khai. */}
                        {tlReturnPallet && (() => {
                          const lech = (palletPlastic || 0) !== tlReturnPallet.plastic || (palletSteel || 0) !== tlReturnPallet.steel
                          return (
                            <div style={{ fontSize: 11, marginTop: 4, padding: '4px 8px', borderRadius: 6, background: lech ? '#FEF2F2' : '#F0FDF4', border: `1px solid ${lech ? '#FECACA' : '#BBF7D0'}`, color: lech ? '#B91C1C' : '#15803D' }}>
                              {lech ? '🔴' : '✅'} TL khai pallet rời NM: <b>{tlReturnPallet.plastic} nhựa + {tlReturnPallet.steel} sắt</b>
                              {lech && <> — bạn đang khai <b>{palletPlastic || 0} + {palletSteel || 0}</b>, <b>LỆCH!</b> Kiểm tra lại.</>}
                            </div>
                          )
                        })()}
                        {palletKg === 0 && (
                          <div style={{ fontSize: 11, color: '#B45309', marginTop: 4 }}>
                            ⚠️ Xe trung chuyển thường có pallet — khai nếu có để KL mủ không lẫn bì.
                          </div>
                        )}
                      </div>
                    )}

                    {/* Tách lô INLINE — NHẬP ở PĐ (mủ) hoặc THÀNH PHẨM ở mọi nhà máy, ở cân lần 2 (lúc dỡ). Lấy số trung gian thẳng từ COM. */}
                    {nhapSplitAllowed && isWeighingTare && canRecord && (
                      <div style={{ textAlign: 'left', background: '#F5F3FF', border: '1.5px solid #C4B5FD', borderRadius: 10, padding: 12, margin: '14px 0 10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <span style={{ fontWeight: 700, color: '#5B21B6', fontSize: 14 }}>{isFinished ? '📦 Các mã hàng trên xe — cân từng mã' : '🔀 Xe chở nhiều lô?'}</span>
                          {isFinished ? (
                            <Tag color="purple" style={{ margin: 0 }}>{nhapLots.length} mã</Tag>
                          ) : (
                            <Button size="small" type={nhapSplitOn ? 'primary' : 'default'}
                              style={nhapSplitOn ? { background: '#7C3AED', borderColor: '#7C3AED' } : {}}
                              onClick={() => {
                                const next = !nhapSplitOn
                                setNhapSplitOn(next)
                                if (next && rubberType) setNhapLots(prev => prev.map((l, i) => (i === 0 && !l.rubberType) ? { ...l, rubberType } : l))
                              }}>
                              {nhapSplitOn ? '● Đang tách lô' : 'Bật tách lô'}
                            </Button>
                          )}
                        </div>

                        {nhapSplitOn && (() => {
                          const tareRaw = (scale.connected && scale.liveWeight) ? scale.liveWeight.weight : manualWeight
                          // Xe rỗng KHÔNG thể = 0 → coi 0/rỗng là "chưa cân" (tránh hiện ✓/KL sai).
                          const tareLive = (tareRaw != null && tareRaw > 0) ? tareRaw : null
                          const kgs = computeNhapLotKgs(tareLive)
                          const gross = Number(ticket?.gross_weight || 0)
                          const N = nhapLots.length
                          const setLot = (idx: number, patch: Partial<NhapLot>) =>
                            setNhapLots(prev => prev.map((l, i) => i === idx ? { ...l, ...patch } : l))
                          const fmtKg = (v: number) => Math.round(v).toLocaleString('vi-VN')
                          const unitLbl = isFinished ? 'mã' : 'lô'
                          const rubberOpts = ['mu_tap', 'mu_nuoc', 'mu_dong', 'mu_to', 'mu_rss3'].map(v => ({ value: v, label: RUBBER_LABELS[v] || v }))
                          // Nhắc thứ tự: lô cần lấy số kế tiếp = lô đầu tiên (chưa phải lô cuối) chưa có số HỢP LỆ (>0).
                          const firstUnsetIdx = nhapLots.findIndex((l, idx) => idx < N - 1 && !(l.weighAfter != null && (l.weighAfter as number) > 0))
                          // Kiểm thứ tự cân: dãy phải GIẢM DẦN (tổng > w1 > … > rỗng).
                          const seq: Array<number | null> = [gross, ...nhapLots.slice(0, N - 1).map(l => l.weighAfter), tareLive]
                          let orderIssue: string | null = null
                          for (let s = 0; s < seq.length - 1; s++) {
                            const a = seq[s], b = seq[s + 1]
                            if (a != null && b != null && b >= a) {
                              const la = s === 0 ? 'TỔNG' : `cân sau lô ${s}`
                              const lb = (s + 1) === seq.length - 1 ? 'XE RỖNG' : `cân sau lô ${s + 1}`
                              orderIssue = `"${lb}" (${b.toLocaleString('vi-VN')} kg) không nhỏ hơn "${la}" (${a.toLocaleString('vi-VN')} kg) — kiểm tra thứ tự / số cân.`
                              break
                            }
                          }
                          return (
                            <div style={{ marginTop: 10 }}>
                              <div style={{ fontSize: 12, color: '#6D28D9', marginBottom: 8 }}>
                                Tổng (cân lần 1): <b>{gross.toLocaleString('vi-VN')} kg</b>. Dỡ hết 1 {unitLbl} rồi bấm 📥 lấy số cân (lúc CÒN {unitLbl} khác trên xe). {isFinished ? 'Mã' : 'Lô'} CUỐI tự tính khi cân <b>XE RỖNG</b> — nhập ở <b>ô cân phía trên</b>.
                                {isFinished && <> Xe chỉ có 1 mã → bớt còn 1 mã, cân rỗng là xong.</>}
                              </div>
                              {nhapLots.map((lot, i) => {
                                const isLast = i === N - 1
                                // Lô cuối = "còn lại", KHÔNG có bước lấy số riêng → không đánh ✓
                                // (chốt bằng nút GHI CÂN LẦN 2 khi xe trống). Lô thường: cần số >0.
                                const captured = isLast ? false : (lot.weighAfter != null && (lot.weighAfter as number) > 0)
                                const isNext = !isLast && i === firstUnsetIdx
                                const waiting = !isLast && !captured && firstUnsetIdx !== -1 && i > firstUnsetIdx
                                return (
                                  <div key={i} style={{ marginBottom: 8, paddingBottom: 8, borderBottom: i < N - 1 ? '1px dashed #DDD6FE' : 'none', opacity: waiting ? 0.5 : 1 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                                      <span style={{ width: 22, height: 22, borderRadius: '50%', background: captured ? '#16A34A' : (isNext ? '#D97706' : '#7C3AED'), color: '#fff', fontWeight: 800, fontSize: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 22px' }}>{captured ? '✓' : i + 1}</span>
                                      <span style={{ fontSize: 12, fontWeight: 700, color: '#5B21B6' }}>{isFinished ? 'Mã' : 'Lô'} {i + 1}{isLast ? ' (còn lại)' : ''}</span>
                                      <span style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 800, color: kgs[i] != null && (kgs[i] as number) > 0 ? '#15803D' : '#B45309' }}>
                                        {kgs[i] != null ? `${(kgs[i] as number).toLocaleString('vi-VN')} kg` : '— kg'}
                                      </span>
                                    </div>
                                    {isFinished ? (
                                      <>
                                        <Row gutter={6}>
                                          <Col span={13}><Input size="small" value={lot.code} placeholder="Mã hàng (vd TM H'LEO-01)" onChange={e => setLot(i, { code: e.target.value })} /></Col>
                                          <Col span={11}><Select size="small" value={lot.grade || undefined} placeholder="Grade" style={{ width: '100%' }}
                                            options={FG_GRADES.map(g => ({ value: g, label: g }))} onChange={v => setLot(i, { grade: v })} /></Col>
                                        </Row>
                                        <Row gutter={6} style={{ marginTop: 4 }}>
                                          <Col span={8}>
                                            <InputNumber size="small" min={0} precision={0} value={lot.baleCount ?? undefined} placeholder="Số bành" style={{ width: '100%' }}
                                              onChange={v => setLot(i, { baleCount: v == null ? null : Number(v) })} />
                                          </Col>
                                          <Col span={8}>
                                            <InputNumber size="small" min={0} step={0.01} value={lot.baleKg ?? undefined} placeholder="kg/bành" style={{ width: '100%' }}
                                              onChange={v => setLot(i, { baleKg: v == null ? null : Number(v) })} />
                                          </Col>
                                          <Col span={8}>
                                            <InputNumber size="small" min={0} value={lot.declaredKg ?? undefined} placeholder="KL khai báo" style={{ width: '100%' }}
                                              formatter={(v) => (v == null || `${v}` === '' ? '' : `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ','))}
                                              onChange={v => setLot(i, { declaredKg: v == null ? null : Number(v) })} />
                                          </Col>
                                        </Row>
                                        <div style={{ fontSize: 10, color: '#94A3B8', marginTop: 2 }}>số bành · kg/bành (33,33 / 35 / 111,1 RSS) · KL khai báo theo Lý lịch mủ</div>
                                        {/* Đối chiếu 3 số: cân thật vs khai báo vs bành × kg — cờ theo ngưỡng tạm */}
                                        {(() => {
                                          const kg = kgs[i]
                                          if (kg == null) return null
                                          const byBales = lot.baleCount && lot.baleKg ? lot.baleCount * lot.baleKg : null
                                          const rows: Array<{ label: string; ref: number; tol: number }> = []
                                          if (lot.declaredKg) rows.push({ label: 'Khai báo', ref: lot.declaredKg, tol: FG_TOL_DECLARED })
                                          if (byBales) rows.push({ label: `${lot.baleCount} bành × ${lot.baleKg}`, ref: byBales, tol: FG_TOL_BALES })
                                          if (!rows.length) return <div style={{ fontSize: 11, color: '#B45309', marginTop: 4 }}>⚠️ Chưa có KL khai báo / số bành để đối chiếu.</div>
                                          return (
                                            <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                                              {rows.map(r => {
                                                const d = kg - r.ref
                                                const p = r.ref > 0 ? d / r.ref : 0
                                                const flag = Math.abs(p) > r.tol
                                                return (
                                                  <div key={r.label} style={{ fontSize: 11, fontWeight: 600, color: flag ? '#B91C1C' : '#15803D' }}>
                                                    {flag ? '🔴' : '✅'} {r.label}: {fmtKg(r.ref)} kg → cân lệch <b>{d > 0 ? '+' : ''}{fmtKg(d)} kg</b> ({(p * 100).toFixed(2)}%)
                                                    {flag && <span style={{ fontWeight: 400 }}> — vượt {r.tol * 100}%, ghi lý do vào Ghi chú</span>}
                                                  </div>
                                                )
                                              })}
                                            </div>
                                          )
                                        })()}
                                      </>
                                    ) : (
                                      <Row gutter={6}>
                                        <Col span={13}><Input size="small" value={lot.code} placeholder="Mã lô" onChange={e => setLot(i, { code: e.target.value })} /></Col>
                                        <Col span={11}><Select size="small" value={lot.rubberType || undefined} placeholder="Loại mủ" style={{ width: '100%' }} options={rubberOpts} onChange={v => setLot(i, { rubberType: v })} /></Col>
                                      </Row>
                                    )}
                                    {!isLast && (
                                      <div style={{ marginTop: 5 }}>
                                        <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 3, color: captured ? '#15803D' : (isNext ? '#B45309' : '#94A3B8') }}>
                                          {captured ? `✓ Đã lấy số cân sau dỡ ${unitLbl} ${i + 1}`
                                            : isNext ? `⏳ DỠ ${unitLbl.toUpperCase()} ${i + 1} XONG → bấm 📥 lấy số cân`
                                            : `Chờ lấy số ${unitLbl} ${i} trước`}
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                          <InputNumber size="small" value={lot.weighAfter} min={0} style={{ flex: 1 }} disabled={waiting}
                                            formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
                                            onChange={v => setLot(i, { weighAfter: (v as number) })} />
                                          {scale.connected && scale.liveWeight && (
                                            <Button size="small" type="primary" disabled={waiting}
                                              style={waiting ? {} : { background: '#7C3AED', borderColor: '#7C3AED', whiteSpace: 'nowrap' }}
                                              onClick={() => setLot(i, { weighAfter: scale.liveWeight!.weight })}>📥 Lấy số {unitLbl} {i + 1}</Button>
                                          )}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
                              {/* Đóng dãy bằng XE RỖNG = số cân lần 2 (ô cân phía trên) — để thợ cân thấy rõ nguồn số */}
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '2px 0 8px', padding: '7px 10px', borderRadius: 8, background: '#EDE9FE', border: '1px dashed #C4B5FD' }}>
                                <span style={{ fontSize: 12, fontWeight: 800, color: '#5B21B6' }}>⬇ {isFinished ? 'Mã' : 'Lô'} cuối chốt bằng XE RỖNG (khi xe trống)</span>
                                <span style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 800, color: tareLive != null ? '#5B21B6' : '#B45309' }}>
                                  {tareLive != null ? `${tareLive.toLocaleString('vi-VN')} kg` : '↑ cân ở ô trên'}
                                </span>
                              </div>
                              <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                                <Button size="small" onClick={() => setNhapLots(prev => [...prev.slice(0, -1), emptyLot(), prev[prev.length - 1]])}>+ Thêm {unitLbl}</Button>
                                {N > (isFinished ? 1 : 2) && <Button size="small" danger onClick={() => setNhapLots(prev => prev.length <= 1 ? prev : prev.filter((_, i) => i !== prev.length - 2))}>− Bớt {unitLbl}</Button>}
                              </div>
                              {orderIssue && (
                                <div style={{ fontSize: 12, fontWeight: 600, padding: '6px 10px', borderRadius: 7, marginBottom: 6, background: '#FEF2F2', border: '1px solid #FECACA', color: '#B91C1C' }}>
                                  🔴 Thứ tự cân sai: {orderIssue}
                                </div>
                              )}
                              {tareLive != null ? (() => {
                                const sum = kgs.reduce((s: number, k) => s + (k || 0), 0)
                                const net = gross - tareLive
                                const ok = Math.abs(sum - net) <= 2 && kgs.every(k => k != null && (k as number) > 0)
                                return (
                                  <div style={{ fontSize: 12, padding: '6px 10px', borderRadius: 7, background: ok ? '#F0FDF4' : '#FEF2F2', border: `1px solid ${ok ? '#BBF7D0' : '#FECACA'}`, color: ok ? '#15803D' : '#B91C1C' }}>
                                    {ok ? '✅' : '⚠️'} Σ {kgs.length} {unitLbl} = <b>{sum.toLocaleString('vi-VN')}</b> kg = KL tịnh (tổng {gross.toLocaleString('vi-VN')} − rỗng {tareLive.toLocaleString('vi-VN')}) = <b>{net.toLocaleString('vi-VN')}</b> kg
                                    {!ok && ' — kiểm tra số cân trung gian.'}
                                  </div>
                                )
                              })() : (
                                <div style={{ fontSize: 12, padding: '6px 10px', borderRadius: 7, background: '#FEF3C7', border: '1px solid #FDE68A', color: '#92400E' }}>
                                  → Nhập/cân <b>XE RỖNG</b> ở ô cân phía trên để hiện KL từng lô.
                                </div>
                              )}
                              <div style={{ fontSize: 11, color: '#7C3AED', marginTop: 6 }}>
                                Khai xong → dỡ HẾT rồi cân <b>XE RỖNG</b> (ô trên) → bấm <b>GHI CÂN LẦN 2</b> để lưu tách lô.
                              </div>
                            </div>
                          )
                        })()}
                      </div>
                    )}

                    {canRecord && (
                      <Button
                        type="primary" size="large" block
                        icon={<ThunderboltOutlined />}
                        disabled={nhapSplitActive && !nhapSplitReady}
                        onClick={() => {
                          // Tách lô: chống nhầm với "Lấy số" — xác nhận xe đã dỡ HẾT
                          // trước khi ghi số hiện tại thành XE RỖNG (và chốt phiếu).
                          if (nhapSplitActive) {
                            Modal.confirm({
                              title: 'Ghi cân lần 2 = XE RỖNG?',
                              content: 'Xác nhận xe đã DỠ HẾT — trên xe không còn lô nào. Số cân hiện tại sẽ ghi thành XE RỖNG và lưu tách lô, chốt phiếu. Nếu trên xe VẪN CÒN lô, hãy bấm nút tím "📥 Lấy số lô …" chứ không phải nút này.',
                              okText: '✓ Xe đã trống — Ghi cân lần 2',
                              cancelText: 'Chưa, để cân tiếp',
                              okButtonProps: { style: { background: '#D97706', borderColor: '#D97706' } },
                              onOk: () => handleRecordWeight(),
                            })
                          } else {
                            handleRecordWeight()
                          }
                        }}
                        loading={loading}
                        style={{ height: 'clamp(48px, 4.5vw, 72px)', fontSize: 'clamp(16px, 1.6vw, 24px)', fontWeight: 700,
                          background: (nhapSplitActive && !nhapSplitReady) ? '#9CA3AF' : '#D97706',
                          borderColor: (nhapSplitActive && !nhapSplitReady) ? '#9CA3AF' : '#D97706' }}
                      >
                        {isWeighingGross ? 'GHI CÂN LẦN 1' : (nhapSplitActive ? 'GHI XE RỖNG · LƯU LÔ' : 'GHI CÂN LẦN 2')}
                      </Button>
                    )}
                    {nhapSplitActive && !nhapSplitReady && (
                      <div style={{ fontSize: 11, color: '#B45309', marginTop: 6, textAlign: 'center' }}>
                        ⏳ Bấm <b>📥 Lấy số</b> đủ các lô (đúng thứ tự, số giảm dần) rồi mới ghi cân lần 2.
                      </div>
                    )}
                  </div>
                </Card>
              )}

              {/* Weight Summary */}
              <Card size="small" style={{ borderRadius: 12 }} styles={{ body: { padding: 0 } }}>
                <Row>
                  <Col span={8} style={{ textAlign: 'center', padding: '10px 8px' }}>
                    <Text type="secondary" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1 }}>{box1Label}</Text>
                    <div style={{ ...MONO, fontSize: 20, fontWeight: 700 }}>
                      {box1Val != null ? box1Val.toLocaleString() : '---'}
                    </div>
                    <Text type="secondary" style={{ fontSize: 11 }}>kg</Text>
                  </Col>
                  <Col span={8} style={{ textAlign: 'center', padding: '10px 8px', borderLeft: '1px solid #f0f0f0', borderRight: '1px solid #f0f0f0' }}>
                    <Text type="secondary" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1 }}>{box2Label}</Text>
                    <div style={{ ...MONO, fontSize: 20, fontWeight: 700 }}>
                      {box2Val != null ? box2Val.toLocaleString() : '---'}
                    </div>
                    <Text type="secondary" style={{ fontSize: 11 }}>kg</Text>
                  </Col>
                  <Col span={8} style={{ textAlign: 'center', padding: '10px 8px', background: calc ? '#F0FDF4' : undefined }}>
                    <Text type="secondary" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1 }}>{box3Label}</Text>
                    <div style={{ ...MONO, fontSize: 20, fontWeight: 700, color: calc ? '#15803D' : '#141414' }}>
                      {calc ? calc.net_weight.toLocaleString() : (ticket?.net_weight != null ? ticket.net_weight.toLocaleString() : '---')}
                    </div>
                    <Text type="secondary" style={{ fontSize: 12 }}>kg</Text>
                  </Col>
                </Row>
              </Card>

              {/* Chi tiết lô — hiện ngay trên màn hình khi phiếu đã tách lô (theo dõi khỏi cần in) */}
              {savedLots.length > 0 && savedLots.some(l => Number(l.net_kg) > 0) && (
                <Card size="small" title={isFinished ? `📦 Khối lượng từng mã hàng (${savedLots.length} mã)` : `🔀 Chi tiết lô (${savedLots.length} lô)`} style={{ borderRadius: 12, marginTop: 8, borderColor: '#C4B5FD' }}
                  styles={{ header: { background: '#F5F3FF', color: '#5B21B6', minHeight: 38 }, body: { padding: '8px 14px' } }}>
                  {savedLots.map((l, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderBottom: i < savedLots.length - 1 ? '1px dashed #EDE9FE' : 'none' }}>
                      <span style={{ fontSize: 13 }}>
                        <b>{l.lot_code || '(không mã)'}</b>
                        <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
                          {l.grade
                            ? <>{l.grade}{l.bale_count ? ` · ${l.bale_count} bành` : ''}{l.declared_kg ? ` · khai ${Number(l.declared_kg).toLocaleString('vi-VN')} kg` : ''}</>
                            : (RUBBER_LABELS[l.rubber_type] || l.rubber_type || '—')}
                        </Text>
                      </span>
                      <b style={{ ...MONO, fontSize: 14 }}>{Number(l.net_kg).toLocaleString('vi-VN')} kg</b>
                    </div>
                  ))}
                  <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0 2px', marginTop: 4, borderTop: '2px solid #EDE9FE' }}>
                    <b style={{ color: '#5B21B6' }}>TỔNG</b>
                    <b style={{ ...MONO, color: '#5B21B6', fontSize: 14 }}>{savedLots.reduce((s, l) => s + (Number(l.net_kg) || 0), 0).toLocaleString('vi-VN')} kg</b>
                  </div>
                </Card>
              )}

              {/* Tách lô SAU hoàn tất — cho fetch/XUẤT/CỔNG (luồng cân rỗng→đầy→dỡ→cân).
                  NHẬP KHÔNG dùng nút này nữa: đã tách INLINE ngay ở cân lần 2 (lúc dỡ). */}
              {!isCreate && tongNet > 0 && ticket?.ticket_type !== 'in' && (
                <>
                  <Button block size="large" style={{ marginTop: 8, height: 44, borderColor: '#7C3AED', color: '#7C3AED', fontWeight: 600 }} onClick={() => setSplitOpen(true)}>
                    🔀 Tách lô (nhiều mã hàng){savedLots.length ? ` · đã tách ${savedLots.length} lô` : ''}
                  </Button>
                  <Modal
                    open={splitOpen}
                    title="🔀 Tách lô — nhiều mã hàng trên xe"
                    width={520}
                    okText={savingLots ? 'Đang lưu…' : '💾 Lưu tách lô'}
                    okButtonProps={{ disabled: lotDropKg == null || savingLots, loading: savingLots }}
                    cancelText="Đóng"
                    onCancel={() => setSplitOpen(false)}
                    onOk={saveLots}
                  >
                    <div style={{ background: '#F5F3FF', border: '1px solid #DDD6FE', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 13 }}>
                      Tổng NET (cả 2 lô): <b>{tongNet.toLocaleString('vi-VN')} kg</b><br />
                      <span style={{ color: '#64748b', fontSize: 12 }}>Xe rỗng = {Number(ticket?.tare_weight || 0).toLocaleString('vi-VN')}{Number((ticket as any)?.pallet_kg_tare || 0) > 0 && <> − pallet {Number((ticket as any)?.pallet_kg_tare || 0).toLocaleString('vi-VN')}</>} = {xeRongNet.toLocaleString('vi-VN')} kg (dùng để tính lô còn)</span>
                    </div>
                    <Row gutter={8} style={{ marginBottom: 8 }}>
                      <Col span={14}><Text style={{ fontSize: 12, color: '#64748b' }}>Lô ĐÃ DỠ xuống — Mã lô</Text>
                        <Input value={lotDropCode} onChange={e => setLotDropCode(e.target.value)} placeholder="vd: TM72" /></Col>
                      <Col span={10}><Text style={{ fontSize: 12, color: '#64748b' }}>Loại mủ</Text>
                        <Select value={lotDropType || undefined} onChange={setLotDropType} placeholder="Chọn" style={{ width: '100%' }}
                          options={['mu_tap', 'mu_nuoc', 'mu_dong', 'mu_to', 'mu_rss3'].map(v => ({ value: v, label: RUBBER_LABELS[v] || v }))} /></Col>
                    </Row>
                    <Row gutter={8} style={{ marginBottom: 12 }}>
                      <Col span={14}><Text style={{ fontSize: 12, color: '#64748b' }}>Lô CÒN trên xe — Mã lô</Text>
                        <Input value={lotKeepCode} onChange={e => setLotKeepCode(e.target.value)} placeholder="vd: HAQT-05-01" /></Col>
                      <Col span={10}><Text style={{ fontSize: 12, color: '#64748b' }}>Loại mủ</Text>
                        <Select value={lotKeepType || undefined} onChange={setLotKeepType} placeholder="Chọn" style={{ width: '100%' }}
                          options={['mu_tap', 'mu_nuoc', 'mu_dong', 'mu_to', 'mu_rss3'].map(v => ({ value: v, label: RUBBER_LABELS[v] || v }))} /></Col>
                    </Row>
                    <div style={{ borderTop: '1px dashed #ddd', paddingTop: 10 }}>
                      <Text style={{ fontSize: 12, color: '#64748b' }}>Cân xe SAU KHI DỠ (xe + lô còn) — kg</Text>
                      {scale.connected && scale.liveWeight ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                          <div style={{ flex: 1, background: '#0F172A', borderRadius: 8, padding: '6px 12px', textAlign: 'center' }}>
                            <span style={{ fontFamily: 'monospace', fontSize: 'clamp(26px, 2.6vw, 48px)', fontWeight: 700, color: '#00FF41' }}>{scale.liveWeight.weight.toLocaleString()}</span>
                            <span style={{ color: '#94a3b8', fontSize: 11 }}> kg từ cân</span>
                          </div>
                          <Button type="primary" onClick={() => setWeighAfter(scale.liveWeight!.weight)}>📥 Lấy số</Button>
                        </div>
                      ) : null}
                      <InputNumber value={weighAfter} onChange={v => setWeighAfter(v)} min={0} style={{ width: '100%', marginTop: 4 }}
                        placeholder={scale.connected ? 'Bấm "Lấy số" hoặc gõ tay' : 'Gõ số cân (cân chưa kết nối cổng)'} />
                      <div style={{ fontSize: 11, color: scale.connected ? '#15803d' : '#b45309', marginTop: 2 }}>
                        {scale.connected ? '● Cân đã nối cổng COM — bấm "Lấy số" để ghi trực tiếp, tránh gõ sai.' : '○ Cân chưa kết nối — gõ tay số cân.'}
                      </div>
                      <div style={{ marginTop: 8 }}>
                        <Text style={{ fontSize: 12, color: '#64748b' }}>Pallet sau khi dỡ</Text>
                        <Row gutter={8} style={{ marginTop: 4 }}>
                          {([['Nhựa', palletUnits.plastic, palletAfterPlastic, setPalletAfterPlastic], ['Sắt', palletUnits.steel, palletAfterSteel, setPalletAfterSteel]] as const).map(([lbl, unit, val, setter]) => (
                            <Col span={12} key={lbl}>
                              <div style={{ fontSize: 11, color: '#64748b' }}>{lbl} ({unit}kg)</div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <Button size="small" onClick={() => setter(Math.max(0, (val || 0) - 1))}>−</Button>
                                <InputNumber size="small" min={0} precision={0} value={val} onChange={v => setter(Math.max(0, Number(v) || 0))} style={{ width: 60 }} />
                                <Button size="small" onClick={() => setter((val || 0) + 1)}>+</Button>
                              </div>
                            </Col>
                          ))}
                        </Row>
                      </div>
                    </div>
                    {lotDropKg != null && (
                      <div style={{ background: '#F0FDF4', border: '1px solid #BBF7D0', borderRadius: 8, padding: '10px 12px', marginTop: 12, fontSize: 14 }}>
                        → Lô đã dỡ ({RUBBER_LABELS[lotDropType] || lotDropType || '?'}): <b>{lotDropKg.toLocaleString('vi-VN')} kg</b><br />
                        → Lô còn ({RUBBER_LABELS[lotKeepType] || lotKeepType || '?'}): <b>{(lotKeepKg || 0).toLocaleString('vi-VN')} kg</b>
                        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>Cộng lại = {((lotDropKg || 0) + (lotKeepKg || 0)).toLocaleString('vi-VN')} kg (= Tổng)</div>
                      </div>
                    )}
                  </Modal>
                </>
              )}

              {/* P4: Nhập mủ gần đây — dưới tổng kết (theo mock), avatar loại mủ + DRC/Net + link */}
              {isCreate && (
                <Card
                  size="small"
                  title={<span style={{ fontSize: 13 }}>🧾 Nhập mủ gần đây</span>}
                  style={{ borderRadius: 12 }}
                  styles={{ body: { padding: 0 } }}
                >
                  {recentTickets.length === 0 ? (
                    <div style={{ padding: 16, textAlign: 'center', color: '#94a3b8', fontSize: 12 }}>
                      Chưa có phiếu nhập nào tại {currentFacility?.name ?? 'nhà máy này'}.
                    </div>
                  ) : (
                    <>
                      <div style={{ maxHeight: 150, overflowY: 'auto' }}>
                        {recentTickets.map((t, idx) => {
                          const ext = t as any
                          const who = (ext.supplier_name || t.vehicle_plate || '—') as string
                          const rt = ext.rubber_type as string | undefined
                          const drc = ext.qc_actual_drc as number | null | undefined
                          const plate = t.vehicle_plate || ''
                          const time = ext.created_at
                            ? new Date(ext.created_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
                            : ''
                          const emoji = rt && RUBBER_LABELS[rt] ? RUBBER_LABELS[rt].split(' ')[0] : '🧪'
                          const rtName = rt && RUBBER_LABELS[rt] ? RUBBER_LABELS[rt].replace(/^\S+\s/, '') : (rt || '')
                          return (
                            <div
                              key={t.id}
                              onClick={() => navigate(`/weigh/${t.id}`)}
                              style={{
                                display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px',
                                cursor: 'pointer', borderTop: idx === 0 ? 'none' : '1px solid #f5f5f5',
                              }}
                            >
                              <div style={{ width: 30, height: 30, borderRadius: '50%', background: '#f0f5f3', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, flexShrink: 0 }}>
                                {emoji}
                              </div>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ fontSize: 13, fontWeight: 600, color: '#1f2937', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{who}</div>
                                <div style={{ fontSize: 11, color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {rtName}{plate ? ` · ${plate}` : ''}{time ? ` · ${time}` : ''}
                                </div>
                              </div>
                              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                                <div style={{ ...MONO, fontSize: 14, fontWeight: 700, color: '#1f2937' }}>
                                  {t.net_weight != null ? t.net_weight.toLocaleString('vi-VN') : '—'}
                                  <span style={{ fontSize: 10, color: '#999', fontWeight: 400 }}> kg</span>
                                </div>
                                <div style={{ fontSize: 10, color: drc != null ? '#2563eb' : '#94a3b8' }}>
                                  {drc != null
                                    ? `DRC ${drc}%`
                                    : t.status === 'completed' ? 'Tịnh' : t.status === 'weighing_tare' ? 'Chờ L2' : 'Chờ L1'}
                                </div>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                      <div
                        onClick={() => navigate('/')}
                        style={{ textAlign: 'center', padding: '8px 0', borderTop: '1px solid #f0f0f0', color: PRIMARY, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                      >
                        Xem tất cả phiếu hôm nay →
                      </div>
                    </>
                  )}
                </Card>
              )}

              {/* Card 'Tính toán' đã bỏ — trạm cân chỉ quan tâm KL, tiền
                  tính sau ở Deal/Quyết toán */}

              {/* QC gate đã bỏ — DRC là thông số quan trọng, để QC lab
                  chuyên trách test sau (tab QC của Deal / Quick Scan).
                  Trạm cân chỉ chịu trách nhiệm Gross/Tare/Net. */}

              {/* Action buttons */}
              {ticket && (
                <Row gutter={8}>
                  {canComplete && (
                    <Col span={12}>
                      <Button
                        type="primary" size="large" block
                        icon={<CheckOutlined />}
                        onClick={() => handleComplete()}
                        loading={loading}
                        style={{ height: 48, background: '#16A34A', borderColor: '#16A34A' }}
                      >
                        HOÀN TẤT
                      </Button>
                    </Col>
                  )}
                  {isCompleted && (
                    <Col span={12}>
                      <Button size="large" block icon={<PrinterOutlined />} onClick={handlePrint}
                        style={{ height: 48 }}>
                        IN PHIẾU
                      </Button>
                    </Col>
                  )}
                  {isCompleted && (
                    <Col span={12}>
                      <Button type="primary" size="large" block
                        onClick={() => navigate('/weigh')}
                        style={{ height: 48, background: PRIMARY, borderColor: PRIMARY }}>
                        Cân xe tiếp
                      </Button>
                    </Col>
                  )}
                  {!isCompleted && (
                    <Col span={canComplete ? 12 : 24}>
                      <Button size="large" block danger onClick={handleCancel}>
                        Hủy phiếu
                      </Button>
                    </Col>
                  )}
                </Row>
              )}

            </div>
          </Col>

          {/* Thanh TẠO PHIẾU — Col full-width DƯỚI cả 2 cột, căn khít theo lưới Row */}
          {isCreate && (
            <Col xs={24} style={{ marginTop: 6 }}>
              <Button
                type="primary" block
                onClick={handleCreate} loading={loading}
                disabled={!vehiclePlate.trim()}
                style={{ height: 50, fontSize: 17, fontWeight: 700, background: PRIMARY, borderColor: PRIMARY, borderRadius: 12 }}
              >
                Tạo phiếu &amp; Bắt đầu cân
              </Button>
            </Col>
          )}
        </Row>
      </div>
    </div>
  )
}
