// ============================================================================
// KhoMixIssue — phiếu chèn trên điện thoại theo mockup 30/10:
//   · đang ở dây chuyền (issued): màn TRẢ CUỐI CA — cân phần còn lại, 2 ảnh, một chạm = ghi trả + ký bên giao
//   · sau đó: màn "đã trả" rồi DÒNG THỜI GIAN phiếu (ảnh gắn từng mốc) + nút ký của QS / thủ kho, sửa, hủy
// File: src/pages/mobile/kho/KhoMixIssue.tsx · Route: /m/kho/chen/phieu/:id
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { mixService, MIX_BI_UOC_DUONG_CU, MIX_PURPOSE_LABELS, MIX_SOURCE_LABELS, MIX_VI_TRI_LABELS, type MixIssue, type MixViTri } from '../../../services/wms/mixService'
import { rawPhotoService, type RawPhoto } from '../../../services/wms/rawPhotoService'
import { rawSettingsService } from '../../../services/wms/rawSettingsService'
import { rawLotService, type RawLotBalance } from '../../../services/wms/rawLotService'
import { RAW_SETTINGS_DEFAULT, type RawSettings } from '../../../services/wms/raw.types'
import { useMixRole } from '../../../hooks/useMixRole'
import { fmtD, fmtDt, fmtKg } from './khoCommon'
import { detectShift, hhmm, I, KmxPhotoTiles, Lightbox, type ShiftPick } from './khoMixUtil'
import { useAuthStore } from '../../../stores/authStore'
import type { OpsShiftOption } from '../../../services/opsService'
import './khoMix.css'

const hm = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '')
const STATUS_CHIP: Record<MixIssue['status'], { cls: string; text: string }> = {
  issued: { cls: 'ok', text: 'Ở dây chuyền' }, returned: { cls: 'amb', text: 'Chờ QS ký' }, submitted: { cls: 'gold', text: 'Chờ QC duyệt' },
  qc_confirmed: { cls: 'blue', text: 'Chờ thủ kho nhận' }, received: { cls: 'ok', text: 'Đã nhận' }, cancelled: { cls: 'red', text: 'Đã hủy' },
}

export default function KhoMixIssue() {
  const { id } = useParams<{ id: string }>()
  const nav = useNavigate()
  const [i, setI] = useState<MixIssue | null>(null)
  const [pOut, setPOut] = useState<RawPhoto[]>([])
  const [pRet, setPRet] = useState<RawPhoto[]>([])
  const [settings, setSettings] = useState<RawSettings>(RAW_SETTINGS_DEFAULT)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [kgRet, setKgRet] = useState('')
  // trả cũng cân cả pallet như sổ tay: số bành còn · hàng + pallet · bì → trả = cân − bì
  const [retMode, setRetMode] = useState<'pallet' | 'kg'>(() => { try { return localStorage.getItem('kmx_can_mode') === 'kg' ? 'kg' : 'pallet' } catch { return 'pallet' } })
  const [retSoBanh, setRetSoBanh] = useState('')
  const [dungHetChon, setDungHetChon] = useState(false)   // dùng hết → bỏ cân 2, chỉ cân 3 (pallet rỗng)
  const [retGross, setRetGross] = useState('')
  // bì đường cũ (phiếu không pallet): mặc định = bì tạm 27,5 (MIX_BI_UOC_DUONG_CU, chỉ đường cũ)
  const [retPallet, setRetPallet] = useState(() => { try { return localStorage.getItem('kmx_pallet_kg') || String(MIX_BI_UOC_DUONG_CU) } catch { return String(MIX_BI_UOC_DUONG_CU) } })
  // đổi mã nguyên liệu gốc của phiếu
  const [maList, setMaList] = useState<RawLotBalance[] | null>(null)
  const [maChon, setMaChon] = useState<string[]>([])
  const [doiMa, setDoiMa] = useState(false)
  const [lan, setLan] = useState<number | null>(null)   // lần chèn thứ mấy trong ca
  const [viTriChon, setViTriChon] = useState<MixViTri | null>(null)
  const [handover, setHandover] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [justDone, setJustDone] = useState<{ kgUsed: number; signed: boolean } | null>(null)
  const [editRet, setEditRet] = useState(false)
  const [cancelAsk, setCancelAsk] = useState(false)
  // sửa cân lúc lấy (trước bước QS ký)
  const [editLay, setEditLay] = useState(false)
  const [lMode, setLMode] = useState<'pallet' | 'kg'>('pallet')
  const [lGross, setLGross] = useState(''); const [lKg, setLKg] = useState(''); const [lBanh, setLBanh] = useState('')
  const [cancelReason, setCancelReason] = useState('')
  // C4: phiếu bàn giao chưa có ca → bắt chọn ca + tổ trước khi trả
  const user = useAuthStore((s) => s.user)
  const [shift, setShift] = useState<ShiftPick | null>(null)
  const [shifts, setShifts] = useState<OpsShiftOption[]>([])
  const [pickShift, setPickShift] = useState(false)
  const [team, setTeam] = useState(() => { try { return localStorage.getItem('kmx_team') || '' } catch { return '' } })   // nhớ tổ như màn Lấy
  const teams = ['Vang', 'Hiền']
  const [big, setBig] = useState<{ src: string; cap: string } | null>(null)
  const retPhotoRef = useRef<HTMLElement | null>(null)   // chạm "Dùng hết" → tự mở máy ảnh chụp toàn cảnh
  const role = useMixRole(i?.facility_id ?? null)

  const load = useCallback(async () => {
    if (!id) return
    setErr(null)
    try {
      const x = await mixService.getIssue(id)
      if (!x) { setErr('Không tìm thấy phiếu'); return }
      const [a, b, s] = await Promise.all([rawPhotoService.list('mix_issue_out', x.id), rawPhotoService.list('mix_issue_return', x.id), rawSettingsService.getForFacility(x.facility_id)])
      setI(x); setPOut(a); setPRet(b); setSettings(s)
      mixService.listIssues({ facilityId: x.facility_id, date: x.shift_date, limit: 100 })
        .then((list) => { const same = list.filter((y) => y.status !== 'cancelled' && y.shift_id === x.shift_id).sort((p, q) => p.out_at.localeCompare(q.out_at)); const k = same.findIndex((y) => y.id === x.id); setLan(k >= 0 ? k + 1 : null) })
        .catch(() => { /* bỏ qua */ })
    } catch (e: any) { setErr(e?.message || 'Không tải được phiếu') }
  }, [id])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!i || i.shift_id || i.status !== 'issued') return
    let alive = true
    detectShift(user?.employee_id || null).then((d) => { if (alive) { setShifts(d.shifts); setShift((cur) => cur ?? d.pick) } }).catch(() => { /* bỏ qua */ })
    return () => { alive = false }
  }, [i?.id, i?.shift_id, i?.status]) // eslint-disable-line react-hooks/exhaustive-deps
  // phiếu cũ đã có bì (khai lần trả trước / bì chốt) → điền sẵn số đó thay cho mặc định 27,5
  useEffect(() => { if (i && i.pallet_kg !== null) setRetPallet(String(i.pallet_kg)) }, [i?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // phiếu pallet: mặc định chọn sẵn "Dùng hết" (đa số ca dùng hết — owner 17/11); chạm "Còn dư" là đổi.
  // Nút Ghi ghi rõ "trả 0 kg" nên bấm nhầm vẫn thấy ngay; sửa lại được tới khi QC duyệt.
  useEffect(() => { if (i && i.pallet_id && i.status === 'issued') setDungHetChon(true) }, [i?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const required = settings.anh_bat_buoc?.length ? settings.anh_bat_buoc : ['toan_canh', 'man_hinh_can']
  const missOut = rawPhotoService.missing(pOut, required)
  const editable = !!i && ['issued', 'returned'].includes(i.status)

  async function run(key: string, fn: () => Promise<any>, ok: string) {
    setBusy(key); setMsg(null)
    try { const r = await fn(); setMsg({ ok: true, text: ok }); await load(); return r }
    catch (e: any) { setMsg({ ok: false, text: e?.message || 'Thao tác thất bại' }); return undefined }
    finally { setBusy(null) }
  }

  const retGrossN = retGross === '' ? null : Number(retGross)
  const retPalletN = retPallet === '' ? 0 : Number(retPallet)
  // lúc lấy có cân tổng → lúc trả bắt buộc cân cả pallet + khai bì (không gõ thẳng kg)
  const bangTai = i?.vi_tri === 'bang_tai'   // băng tải: trả theo số bành còn × kg/bành hoặc kg, không pallet
  const retModeEff: 'pallet' | 'kg' = i && i.gross_kg !== null ? 'pallet' : bangTai ? 'kg' : retMode
  // bì khai ở lần trả (chỉ phiếu KHÔNG pallet): dùng hết → số trên cân chính là pallet rỗng
  // lần trả nhập 2 số: bì pallet (mặc định bì tạm 27,5, chỉ đường cũ) và số trên cân hàng trả + pallet; dùng hết = cân bằng bì
  // p19: phiếu có pallet → bì đã chốt lúc lấy (Sổ pallet), không hỏi bì; dùng hết = 0 không cân; còn dư cân 1 lần
  const coPallet = !!i?.pallet_id
  const biN = coPallet ? (i?.pallet_kg ?? 0) : retPalletN
  const dungHet = retModeEff === 'pallet' && dungHetChon
  const requiredRet = coPallet && dungHet ? required.filter((k) => k !== 'man_hinh_can') : required   // dùng hết không cân → không cần ảnh màn hình cân
  const missRet = rawPhotoService.missing(pRet, requiredRet)
  const kgRetN = editRet ? (kgRet === '' ? null : Number(kgRet))
    : dungHet ? (coPallet || (retPallet !== '' && Number.isFinite(biN) && biN > 0) ? 0 : null)
    : retModeEff === 'pallet' ? (retGrossN !== null && Number.isFinite(retGrossN) && (coPallet || retPallet !== '') && Number.isFinite(biN) ? Math.round((retGrossN - biN) * 100) / 100 : null)
    : kgRet === '' ? (bangTai && retSoBanh !== '' && i ? Math.round(Number(retSoBanh) * (i.lot_kg_per_banh || 35) * 100) / 100 : null) : Number(kgRet)
  // kg lấy tính lại = cân tổng lúc lấy − bì khai lúc trả
  const kgOutNew = i ? (!coPallet && i.gross_kg !== null && !editRet && retModeEff === 'pallet' && retPallet !== '' && Number.isFinite(biN) ? Math.round((i.gross_kg - biN) * 100) / 100 : i.kg_out) : 0   // pallet: kg lấy đã là kg hàng thật
  const kgTxt = (n: number | null) => (n === null ? '—' : n.toLocaleString('vi-VN', { maximumFractionDigits: 1 }))
  const retSoBanhAuto = i && kgRetN !== null && Number.isFinite(kgRetN) && kgRetN >= 0 ? Math.round(kgRetN / (i.lot_kg_per_banh || 35)) : null
  const retSoBanhN = retSoBanh === '' ? retSoBanhAuto : Math.round(Number(retSoBanh))
  const chinhBanhTra = (d: number) => { setRetSoBanh(String(Math.max((retSoBanhN ?? 0) + d, 0))); if (bangTai) setKgRet('') }
  const lGrossN = lGross === '' ? null : Number(lGross)
  const lKgN = lMode === 'pallet' ? (lGrossN !== null && Number.isFinite(lGrossN) ? (coPallet ? Math.round((lGrossN - biN) * 100) / 100 : lGrossN) : null) : lKg === '' ? null : Number(lKg)   // pallet: trừ bì sổ; đường cũ: cân tổng, bì khai lúc trả
  const lKgOk = lKgN !== null && Number.isFinite(lKgN) && lKgN > 0
  const lBanhAuto = i && lKgOk ? Math.max(Math.round(Math.max(lKgN! - (lMode === 'pallet' && !coPallet ? MIX_BI_UOC_DUONG_CU : 0), 0) / (i.lot_kg_per_banh || 35)), 1) : null   // đường cũ: ước bớt bì chuẩn 27,5 (cùng số với fn_mix_sua_lay p20)
  const lBanhN = lBanh === '' ? lBanhAuto : Math.round(Number(lBanh))
  const moSuaLay = () => {
    if (!i) return
    if (i.gross_kg !== null) { setLMode('pallet'); setLGross(String(i.gross_kg)) } else { setLMode('kg'); setLKg(String(i.kg_out)) }
    setLBanh(''); setEditLay(true)
  }
  const kgRetOk = !!i && kgRetN !== null && Number.isFinite(kgRetN) && kgRetN >= 0 && kgOutNew > 0 && kgRetN <= kgOutNew + 0.01

  async function traVaKy() {
    if (!i || !kgRetOk) return
    setBusy('tra'); setMsg(null)
    try {
      const r = await mixService.tra(i.id, kgRetN!, handover, note.trim() || null, null, i.shift_id ? null : shift?.id ?? null, i.shift_id ? null : (team.trim() || null), { grossKg: retModeEff === 'pallet' && !dungHet ? retGrossN : null, palletKg: retModeEff === 'pallet' && !coPallet ? biN : null, soBanhTra: retSoBanhN, dungHet })
      let signed = false
      try { await mixService.ky(i.id, 'submit'); signed = true }
      catch (e: any) { setMsg({ ok: false, text: `Đã ghi trả nhưng chưa ký được: ${e?.message || ''}` }) }
      setJustDone({ kgUsed: r.kg_used, signed }); await load()
    } catch (e: any) { setMsg({ ok: false, text: e?.message || 'Không ghi được' }) }
    finally { setBusy(null) }
  }

  async function moDoiMa() {
    if (!i) return
    if (doiMa) { setDoiMa(false); return }
    setDoiMa(true); setMaChon(i.raw_lot_ids ?? (i.raw_lot_id ? [i.raw_lot_id] : [])); setViTriChon(i.vi_tri)
    if (maList === null) {
      try { setMaList((await rawLotService.maDangChay(i.facility_id)).slice(0, 12)) } catch { setMaList([]) }
    }
  }

  async function luuSuaLay() {
    if (!i || !lKgOk) return
    const r = await run('sualay', () => mixService.suaLay(i.id, { kg: lMode === 'kg' ? lKgN : null, grossKg: lMode === 'pallet' ? lGrossN : null, palletKg: null, soBanh: lBanhN, palletId: coPallet ? i.pallet_id : null }), '')
    if (r) { setMsg({ ok: true, text: `Đã sửa cân lấy: ${kgTxt(r.kg_truoc)} → ${kgTxt(r.kg_sau)} kg · ${r.so_banh} bành` }); setEditLay(false) }
  }
  // thẻ sửa cân lúc lấy: hiện khi phiếu chưa qua QS ký và người dùng được khai báo
  const suaLayBox = () => {
    if (!i || !['issued', 'returned'].includes(i.status) || !role.khaiBao) return null
    if (!editLay) return <button type="button" className="kmx-btn ghost" style={{ color: '#1B4D3E', fontSize: 13 }} onClick={moSuaLay}>Gõ nhầm cân lúc lấy? Sửa cân lúc lấy</button>
    return (
      <section className="kmx-card" aria-label="Sửa cân lúc lấy" style={{ gap: 10, borderColor: '#1B4D3E' }}>
        <div className="kmx-row">
          <span className="kmx-strong" style={{ fontSize: 13 }}>Sửa cân lúc lấy · đang ghi {kgTxt(i.kg_out)} kg</span>
          <button type="button" className="kmx-pill sm" onClick={() => setLMode(lMode === 'pallet' ? 'kg' : 'pallet')}>{lMode === 'pallet' ? 'Gõ thẳng kg' : 'Cân cả pallet'}</button>
        </div>
        {lMode === 'pallet' ? (
          <>
            <label className="kmx-col" style={{ gap: 4 }}><span className="kmx-lbl">{coPallet ? `Cân cả pallet (kg) · máy trừ bì ${i.pallet_code} ${kgTxt(biN)} kg đã chốt` : 'Cân cả pallet (kg) · bì khai lúc trả'}</span><input className="kmx-text kmx-mono" style={{ fontWeight: 700, fontSize: 17 }} type="number" inputMode="decimal" value={lGross} onChange={(e) => { setLGross(e.target.value); setLBanh('') }} aria-label="Cân cả pallet" /></label>
            <div className="kmx-tint" style={{ background: '#E8F5F0', color: '#0D2E25' }}><span>{coPallet ? `${lGross || '…'} − bì ${kgTxt(biN)} = kg hàng` : 'Cả pallet · bì sẽ trừ lúc trả'}</span><span className="kmx-num sm">{lKgN === null ? '—' : `${kgTxt(lKgN)} kg`}</span></div>
          </>
        ) : (
          <>
            {coPallet && <span className="kmx-sm">Gõ thẳng <b>kg hàng thật</b> (không tính pallet) — phiếu vẫn giữ pallet {i.pallet_code}, bì đã chốt.</span>}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><input className="kmx-input" type="number" inputMode="decimal" value={lKg} onChange={(e) => { setLKg(e.target.value); setLBanh('') }} aria-label="Kg lấy" /><span style={{ fontSize: 18, fontWeight: 700, color: '#6B7280' }}>kg</span></div>
          </>
        )}
        <div className="kmx-row" style={{ alignItems: 'center' }}>
          <span className="kmx-col"><span className="kmx-lbl">Số bành</span><span className="kmx-sm">tự tính {i.lot_kg_per_banh} kg/bành</span></span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="kmx-pill sm" style={{ width: 44, padding: 0, fontSize: 20 }} aria-label="Bớt 1 bành" disabled={lBanhN === null || lBanhN <= 0} onClick={() => setLBanh(String(Math.max((lBanhN ?? 0) - 1, 0)))}>−</button>
            <span className="kmx-num md" style={{ minWidth: 40, textAlign: 'center' }}>{lBanhN ?? '—'}</span>
            <button type="button" className="kmx-pill sm" style={{ width: 44, padding: 0, fontSize: 20 }} aria-label="Thêm 1 bành" disabled={lBanhN === null} onClick={() => setLBanh(String((lBanhN ?? 0) + 1))}>+</button>
          </div>
        </div>
        {i.kg_return !== null && lKgOk && lKgN! < i.kg_return && <span className="kmx-sm" style={{ color: '#B91C1C', fontWeight: 600 }}>Kg lấy mới nhỏ hơn kg đã trả ({kgTxt(i.kg_return)}), sửa kg trả trước.</span>}
        <div className="kmx-grid2">
          <button type="button" className="kmx-btn sec" style={{ background: '#1B4D3E', color: '#fff' }} disabled={!lKgOk || busy === 'sualay'} onClick={luuSuaLay}>{busy === 'sualay' ? 'Đang lưu…' : 'Lưu cân mới'}</button>
          <button type="button" className="kmx-btn sec" onClick={() => setEditLay(false)}>Thôi</button>
        </div>
        <span className="kmx-sm">Máy ghi lại ai sửa, lúc nào và số trước khi sửa. Tồn ở dây chuyền và tiêu hao tính lại theo số mới.</span>
      </section>
    )
  }

  async function ky(buoc: 'submit' | 'qc_confirm' | 'receive') {
    if (!i) return
    const r = await run(buoc, () => mixService.ky(i.id, buoc), buoc === 'receive' ? 'Thủ kho đã nhận, kho chèn và sổ ca đã cập nhật' : 'Đã ký')
    if (buoc === 'receive' && r?.next_issue_id) nav(`/m/kho/chen/phieu/${r.next_issue_id}`, { replace: true })
  }

  if (err) return <div className="kmx"><header className="kmx-hd"><button type="button" className="kmx-back" aria-label="Quay lại" onClick={() => nav('/m/kho/chen')}>{I.back}</button><div className="kmx-hd-txt"><span className="kmx-title">Phiếu chèn</span></div></header><div className="kmx-body"><div className="kmx-msg err">{err}</div></div></div>
  if (!i) return <div className="kmx"><header className="kmx-hd"><button type="button" className="kmx-back" aria-label="Quay lại" onClick={() => nav('/m/kho/chen')}>{I.back}</button><div className="kmx-hd-txt"><span className="kmx-title">Phiếu chèn</span></div></header><div className="kmx-body"><div className="kmx-skel" /><div className="kmx-skel" /></div></div>

  const st = i.status
  const caTo = `${i.shift_name || fmtD(i.shift_date)}${i.team ? ` · Ca ${i.team}` : ''}`
  const canSubmit = role.khaiBao
  const canQc = role.duyetQc
  const canReceive = role.nhanKho
  const pct = i.kg_used !== null && i.kg_out > 0 ? Math.round((100 * i.kg_used) / i.kg_out) : 0

  // ── màn "đã trả" ngay sau một chạm ──
  if (justDone) {
    return (
      <div className="kmx">
        <header className="kmx-hd" style={{ flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 12, padding: 'calc(28px + env(safe-area-inset-top)) 24px 22px' }}>
          <span className="kmx-check sm"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></span>
          <div className="kmx-col" style={{ alignItems: 'center', gap: 4 }}><span style={{ fontSize: 24, fontWeight: 800 }}>{justDone.signed ? 'Đã trả, bạn đã ký' : 'Đã trả, chưa ký'}</span><span style={{ fontSize: 13, color: '#D1E3DC' }}>{i.code} · {caTo} · {hm(i.return_at)}</span></div>
        </header>
        <div className="kmx-body"><div className="kmx-inner">
          {msg && !msg.ok && <div className="kmx-msg err">{msg.text}</div>}
          <section className="kmx-card kmx-grid3" aria-label="Kết quả ca" style={{ display: 'grid' }}>
            <div className="kmx-col kmx-center"><span className="kmx-lbl">Lấy</span><span className="kmx-num md">{kgTxt(i.kg_out)}</span></div>
            <div className="kmx-col kmx-center"><span className="kmx-lbl">Trả</span><span className="kmx-num md">{kgTxt(i.kg_return)}</span></div>
            <div className="kmx-col kmx-center kmx-stat ok"><span className="kmx-lbl ok">Tiêu hao</span><span className="kmx-num md ok">{kgTxt(i.kg_used)}</span></div>
          </section>
          <section className="kmx-card" aria-label="Tiến độ ký" style={{ gap: 0 }}>
            <h2 className="kmx-h2" style={{ marginBottom: 10 }}>{justDone.signed ? 'Còn 2 chữ ký nữa' : 'Còn 3 chữ ký'}</h2>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '6px 0' }}><span className={`kmx-tl-dot ${justDone.signed ? 'done' : 'now'}`} style={{ position: 'static' }}>{justDone.signed ? I.checkSm : '1'}</span><span className="kmx-col" style={{ paddingTop: 3 }}><span className="kmx-strong">{justDone.signed ? 'QS đã ký khai báo' : 'QS ký khai báo · chưa'}</span><span className="kmx-sm">{i.submitted_name || i.return_name || ''}{i.team ? ` · Ca ${i.team}` : ''}{i.submitted_at ? ` · ${hm(i.submitted_at)}` : ''}</span></span></div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '6px 0' }}><span className={`kmx-tl-dot ${justDone.signed ? 'now' : 'todo'}`} style={{ position: 'static' }}>2</span><span className="kmx-col" style={{ paddingTop: 3 }}><span className="kmx-strong" style={{ color: justDone.signed ? '#B45309' : '#6B7280' }}>QC duyệt · đang chờ</span><span className="kmx-sm">QC thấy phiếu trong mục Chờ ký, ký được cả ca một chạm</span></span></div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '6px 0' }}><span className="kmx-tl-dot todo" style={{ position: 'static' }}>3</span><span className="kmx-col" style={{ paddingTop: 3 }}><span className="kmx-strong" style={{ color: '#6B7280' }}>Thủ kho nhận</span><span className="kmx-sm">Lúc này kho chèn mới trừ {kgTxt(i.kg_used)} kg, sổ ca tự điền dòng CHÈN</span></span></div>
          </section>
          <div className="kmx-note info">{I.info}<span>{justDone.signed ? 'Bạn không cần làm gì thêm. Có gì sai thì mở phiếu để sửa kg trả trước khi QS ký.' : 'Mở phiếu để chụp ảnh còn thiếu rồi bấm Ký bên giao.'}</span></div>
        </div></div>
        <div className="kmx-foot">
          <button type="button" className="kmx-btn" onClick={() => nav('/m/kho/chen')}>Về trang chính</button>
          <button type="button" className="kmx-btn ghost" onClick={() => setJustDone(null)}>Xem phiếu</button>
        </div>
      </div>
    )
  }

  // ── màn TRẢ CUỐI CA (đang ở dây chuyền) ──
  if (st === 'issued') {
    const tieuHao = kgRetN !== null && Number.isFinite(kgRetN) ? Math.max(kgOutNew - kgRetN, 0) : null
    const p = tieuHao !== null && kgOutNew > 0 ? Math.round((100 * tieuHao) / kgOutNew) : 0
    const ready = kgRetOk && missRet.length === 0 && missOut.length === 0 && (!!i.shift_id || !!shift)
    return (
      <div className="kmx">
        <header className="kmx-hd">
          <button type="button" className="kmx-back" aria-label="Về trang chính" onClick={() => nav('/m/kho/chen')}>{I.back}</button>
          <div className="kmx-hd-txt"><span className="kmx-eyebrow">{lan ? `Lần ${lan} · ` : ''}{i.code} · {caTo}</span><span className="kmx-title">{lan ? `Trả lần ${lan}` : 'Trả cuối ca'}</span></div>
        </header>
        <div className="kmx-body"><div className="kmx-inner">
          {msg && <div className={`kmx-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</div>}
          <div className="kmx-card" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px' }}>
            <span className="kmx-col"><span className="kmx-lbl">Đã lấy đầu ca</span><span className="kmx-md">{hm(i.out_at)} · lô {i.lot_so_lo || i.lot_code}{i.pallet_code ? ` · pallet ${i.pallet_code} (bì ${kgTxt(i.pallet_kg)} kg)` : ''}{i.vi_tri ? ` · ${MIX_VI_TRI_LABELS[i.vi_tri].toLowerCase()}` : ''}{i.so_banh !== null ? ` · ${i.so_banh} bành` : ''}{i.ma_goc_all ? ` · vào mã ${i.ma_goc_all}` : ''} · {pOut.length} ảnh</span></span>
            <span className="kmx-num md" style={{ whiteSpace: 'nowrap' }}>{kgTxt(i.kg_out)} <span className="kmx-sm">kg</span></span>
          </div>
          {suaLayBox()}
          {missOut.length > 0 && (
            <section className="kmx-card" style={{ borderColor: '#FECACA' }}>
              <div className="kmx-note red" style={{ padding: 0, background: 'transparent' }}>{I.info}<span>Lúc lấy còn thiếu {missOut.length} ảnh bắt buộc. Chụp bổ sung ở đây rồi mới ký được.</span></div>
              <KmxPhotoTiles refType="mix_issue_out" refId={i.id} photos={pOut} required={required} facilityCode={i.facility_code || undefined} onChange={load} onError={(t) => setMsg({ ok: false, text: t })} />
            </section>
          )}
          {!i.shift_id && (
            <section className="kmx-card" aria-label="Ca và tổ" style={{ gap: 10, borderColor: shift ? '#E5E7EB' : '#FECACA' }}>
              <div className="kmx-row">
                <span className="kmx-col"><span className="kmx-lbl">Ca nhận bàn giao · bắt buộc</span><span className="kmx-strong" style={{ fontSize: 15 }}>{shift ? `${shift.name}${shift.start_time ? ` · ${hhmm(shift.start_time)}–${hhmm(shift.end_time)}` : ''}` : 'Chưa chọn ca'}</span><span className="kmx-sm" style={{ color: shift ? '#15803D' : '#B45309' }}>{shift?.nguon === 'cham_cong' ? 'tự nhận theo chấm công của bạn' : shift?.nguon === 'gio' ? 'tự nhận theo giờ hiện tại' : shift ? 'bạn chọn' : 'phiếu bàn giao từ ca trước, cần ghi rõ ca này'}</span></span>
                <button type="button" className="kmx-pill sm" onClick={() => setPickShift((v) => !v)}>{pickShift ? 'Đóng' : 'Đổi ca'}</button>
              </div>
              {pickShift && <div className="kmx-seg">{shifts.map((s) => <button key={s.id} type="button" className={shift?.id === s.id ? 'on' : ''} onClick={() => { setShift({ id: s.id, name: s.name, code: s.code, start_time: s.start_time, end_time: s.end_time, nguon: 'tay' }); setPickShift(false) }}>{s.name}</button>)}</div>}
              <div className="kmx-col" style={{ gap: 6 }}><span className="kmx-lbl">Tổ trưởng · ca của ai</span><div className="kmx-seg">{teams.map((t) => <button key={t} type="button" className={team === t ? 'on' : ''} onClick={() => { setTeam(t); try { localStorage.setItem('kmx_team', t) } catch { /* bỏ qua */ } }}>Ca {t}</button>)}</div></div>
            </section>
          )}
          {coPallet && (
            <section className="kmx-card" aria-label="Pallet về thế nào" style={{ gap: 10 }}>
              <div className="kmx-row"><span className="kmx-strong" style={{ fontSize: 13 }}>Pallet <span className="kmx-mono">{i.pallet_code}</span> về thế nào?</span><span className="kmx-sm" style={{ flex: '0 0 auto' }}>bì {kgTxt(i.pallet_kg)} kg · Sổ pallet</span></div>
              <div className="kmx-big2">
                {/* chạm Dùng hết → mở luôn máy ảnh chụp 1 toàn cảnh (nếu chưa chụp) — lần trả chuẩn chỉ còn 3 chạm */}
                <button type="button" className={dungHetChon ? 'on' : ''} onClick={() => {
                  setDungHetChon(true); setRetGross(''); setRetSoBanh('')
                  if (!pRet.some((p) => p.kind === 'toan_canh')) retPhotoRef.current?.querySelector<HTMLButtonElement>('button.kmx-ph')?.click()
                }}>Dùng hết<small>pallet rỗng · không cân</small></button>
                <button type="button" className={!dungHetChon ? 'on' : ''} onClick={() => { setDungHetChon(false); setRetSoBanh('') }}>Còn dư<small>cân cả pallet một lần</small></button>
              </div>
              {!dungHetChon ? (
                <>
                  <label htmlFor="kmx-ret" className="kmx-lbl">Số đọc trên cân · hàng còn + pallet</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <input id="kmx-ret" className={`kmx-input${retGross !== '' && !kgRetOk ? ' red' : ''}`} type="number" inputMode="decimal" placeholder="0" value={retGross} onChange={(e) => { setRetGross(e.target.value); setRetSoBanh('') }} />
                    <span style={{ fontSize: 18, fontWeight: 700, color: '#6B7280' }}>kg</span>
                  </div>
                  <div className="kmx-tint" style={{ background: '#E8F5F0', color: '#0D2E25' }}><span>{retGross !== '' ? `${kgTxt(retGrossN)} − bì ${kgTxt(biN)} = trả` : `− bì ${kgTxt(biN)} kg = hàng trả`}</span><span className="kmx-num sm">{kgRetN === null ? '—' : `${kgTxt(kgRetN)} kg`}</span></div>
                </>
              ) : <div className="kmx-tint" style={{ background: '#DCFCE7', color: '#0D2E25' }}><span>Dùng hết · trả 0 kg · không cân</span><span className="kmx-num sm ok">tiêu hao {kgTxt(i.kg_out)} kg</span></div>}
              <div className="kmx-row" style={{ alignItems: 'center' }}>
                <span className="kmx-col"><span className="kmx-lbl">Số bành còn</span><span className="kmx-sm">tự tính {i.lot_kg_per_banh} kg/bành{i.so_banh !== null ? ` · lấy ${i.so_banh} bành` : ''}{retSoBanh !== '' ? ' · bạn đã chỉnh' : ''}</span></span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button type="button" className="kmx-pill sm" style={{ width: 44, padding: 0, fontSize: 20 }} aria-label="Bớt 1 bành" disabled={dungHetChon || retSoBanhN === null || retSoBanhN <= 0} onClick={() => chinhBanhTra(-1)}>−</button>
                  <span className="kmx-num md" style={{ minWidth: 40, textAlign: 'center' }}>{retSoBanhN ?? '—'}</span>
                  <button type="button" className="kmx-pill sm" style={{ width: 44, padding: 0, fontSize: 20 }} aria-label="Thêm 1 bành" disabled={dungHetChon || retSoBanhN === null} onClick={() => chinhBanhTra(1)}>+</button>
                </div>
              </div>
              {tieuHao !== null && !dungHetChon && (
                <div className="kmx-tint col">
                  <div className="kmx-row"><span style={{ fontWeight: 600 }}>Tiêu hao ca này</span><span className="kmx-num md">{kgTxt(tieuHao)} kg</span></div>
                  <div className="kmx-bar"><span style={{ width: `${Math.min(p, 100)}%` }} /></div>
                  <div className="kmx-row" style={{ fontSize: 12, fontWeight: 600, color: '#4B5563' }}><span>Đã dùng {kgTxt(tieuHao)} kg ({p} %)</span><span>Trả {kgTxt(kgRetN)} kg</span></div>
                </div>
              )}
              {kgRetN !== null && !kgRetOk && <span className="kmx-sm" style={{ color: '#B91C1C', fontWeight: 600 }}>Số trả phải từ 0 đến {kgTxt(kgOutNew)} kg</span>}
              {settings.chen_ban_giao_ca && !dungHetChon && (
                <label className="kmx-check-row" htmlFor="kmx-handover">
                  <input id="kmx-handover" type="checkbox" checked={handover} onChange={(e) => setHandover(e.target.checked)} />
                  <span>Để <b>{kgRetN !== null && kgRetN > 0 ? `${kgTxt(kgRetN)} kg` : 'phần còn lại'}</b> lại dây chuyền cho ca sau<br /><span className="kmx-sm">Pallet {i.pallet_code} ở lại dây chuyền; máy tự mở phiếu cho ca kế khi thủ kho nhận.</span></span>
                </label>
              )}
              <span className="kmx-sm">Không còn cân pallet rỗng: bì {i.pallet_code} đã khai trong Sổ pallet. Thấy bì sai thì báo thủ kho cân lại; phiếu này vẫn giữ bì lúc lấy.</span>
            </section>
          )}
          {!coPallet && <section className="kmx-card" aria-label="Cân phần còn lại" style={{ gap: 10 }}>
            <span className="kmx-strong" style={{ fontSize: 13 }}>{retModeEff === 'pallet' ? 'Ba lần cân: 1 lúc lấy · 2 hàng trả + pallet · 3 pallet rỗng' : bangTai ? 'Băng tải: bấm − + số bành còn, hoặc gõ kg hàng trả' : 'Gõ thẳng kg hàng trả'}</span>
            {i.gross_kg === null && !bangTai && <button type="button" className="kmx-pill sm" style={{ alignSelf: 'flex-end' }} onClick={() => setRetMode(retModeEff === 'pallet' ? 'kg' : 'pallet')}>{retModeEff === 'pallet' ? 'Gõ thẳng kg' : 'Cân cả pallet'}</button>}
            {retModeEff === 'pallet' ? (
              <>
                <div className="kmx-tint" style={{ background: '#F3F4F6', color: '#374151' }}><span><b>Cân 1</b> · lúc lấy, cả hàng + pallet</span><span className="kmx-num sm">{i.gross_kg !== null ? `${kgTxt(i.gross_kg)} kg` : '—'}</span></div>
                <div className="kmx-row" style={{ alignItems: 'center' }}>
                  <span className="kmx-lbl"><b>Cân 2</b> · hàng trả + pallet{dungHetChon ? ' · bỏ qua' : ''}</span>
                  <button type="button" className={`kmx-pill sm${dungHetChon ? '' : ''}`} style={dungHetChon ? { background: '#1B4D3E', color: '#fff', borderColor: '#1B4D3E' } : undefined} onClick={() => { setDungHetChon((v) => !v); setRetGross(''); setRetSoBanh('') }}>{dungHetChon ? 'Dùng hết ✓ · còn hàng?' : 'Dùng hết · bỏ cân 2'}</button>
                </div>
                {!dungHetChon ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <input id="kmx-ret" className={`kmx-input${retGross !== '' && !kgRetOk ? ' red' : ''}`} type="number" inputMode="decimal" placeholder="0" value={retGross} onChange={(e) => { setRetGross(e.target.value); setRetSoBanh('') }} />
                    <span style={{ fontSize: 18, fontWeight: 700, color: '#6B7280' }}>kg</span>
                  </div>
                ) : <span className="kmx-sm" style={{ color: '#15803D', fontWeight: 600 }}>Không còn hàng trả → sang cân 3.</span>}
                <label className="kmx-col" style={{ gap: 4 }}><span className="kmx-lbl"><b>Cân 3</b> · pallet rỗng (bì) · mặc định {kgTxt(MIX_BI_UOC_DUONG_CU)} kg (bì tạm đường cũ) · nên cân pallet rỗng thật rồi gõ số đó</span><input id={dungHetChon ? 'kmx-ret' : 'kmx-ret-bi'} className="kmx-text kmx-mono" style={{ fontWeight: 700, fontSize: 17 }} type="number" inputMode="decimal" value={retPallet} onChange={(e) => { setRetPallet(e.target.value); setRetSoBanh('') }} aria-label="Cân pallet rỗng" /></label>
                <div className="kmx-tint" style={{ background: '#E8F5F0', color: '#0D2E25' }}><span>Hàng trả = {dungHet ? '0 (dùng hết)' : `${retGross || '0'} − ${retPallet || '0'}`}</span><span className="kmx-num sm">{kgRetN === null ? '—' : `${kgTxt(kgRetN)} kg`}</span></div>
              </>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input id="kmx-ret" className={`kmx-input${kgRet !== '' && !kgRetOk ? ' red' : ''}`} type="number" inputMode="decimal" placeholder={bangTai && kgRetN !== null ? kgTxt(kgRetN) : '0'} value={kgRet} onChange={(e) => { setKgRet(e.target.value); setRetSoBanh('') }} />
                  <span style={{ fontSize: 18, fontWeight: 700, color: '#6B7280' }}>kg</span>
                </div>
                {bangTai && <button type="button" className="kmx-pill sm" style={{ alignSelf: 'flex-end' }} onClick={() => { setKgRet('0'); setRetSoBanh('') }}>Dùng hết · trả 0 bành</button>}
              </>
            )}
            {i.gross_kg !== null && retModeEff === 'pallet' && retPallet !== '' && Number.isFinite(biN) && (
              <span className="kmx-sm">Cân 1 − cân 3: kg lấy = {kgTxt(i.gross_kg)} − {kgTxt(biN)} = <b>{kgTxt(kgOutNew)} kg</b>{Math.abs(kgOutNew - i.kg_out) > 0.05 ? ` (lúc lấy tạm ghi ${kgTxt(i.kg_out)})` : ''}.</span>
            )}
            <div className="kmx-row" style={{ alignItems: 'center' }}>
              <span className="kmx-col"><span className="kmx-lbl">Số bành còn</span><span className="kmx-sm">tự tính {i.lot_kg_per_banh} kg/bành{i.so_banh !== null ? ` · lấy ${i.so_banh} bành` : ''}{retSoBanh !== '' ? ' · bạn đã chỉnh' : ''}</span></span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button type="button" className="kmx-pill sm" style={{ width: 44, padding: 0, fontSize: 20 }} aria-label="Bớt 1 bành" disabled={retSoBanhN === null || retSoBanhN <= 0} onClick={() => chinhBanhTra(-1)}>−</button>
                <span className="kmx-num md" style={{ minWidth: 40, textAlign: 'center' }}>{retSoBanhN ?? '—'}</span>
                <button type="button" className="kmx-pill sm" style={{ width: 44, padding: 0, fontSize: 20 }} aria-label="Thêm 1 bành" disabled={retSoBanhN === null} onClick={() => chinhBanhTra(1)}>+</button>
              </div>
            </div>
            {tieuHao !== null && (
              <div className="kmx-tint col">
                <div className="kmx-row"><span style={{ fontWeight: 600 }}>Tiêu hao ca này</span><span className="kmx-num md">{kgTxt(tieuHao)} kg</span></div>
                <div className="kmx-bar"><span style={{ width: `${Math.min(p, 100)}%` }} /></div>
                <div className="kmx-row" style={{ fontSize: 12, fontWeight: 600, color: '#4B5563' }}><span>Đã dùng {kgTxt(tieuHao)} kg ({p} %)</span><span>Trả {kgTxt(kgRetN)} kg</span></div>
              </div>
            )}
            {kgRetN !== null && !kgRetOk && <span className="kmx-sm" style={{ color: '#B91C1C', fontWeight: 600 }}>Số trả phải từ 0 đến {kgTxt(kgOutNew)} kg</span>}
            {settings.chen_ban_giao_ca && (
              <label className="kmx-check-row" htmlFor="kmx-handover">
                <input id="kmx-handover" type="checkbox" checked={handover} onChange={(e) => setHandover(e.target.checked)} />
                <span>Để <b>{kgRetN !== null && kgRetN > 0 ? `${kgTxt(kgRetN)} kg` : 'phần còn lại'}</b> lại dây chuyền cho ca sau<br /><span className="kmx-sm">Không cân về kho; máy tự mở phiếu cho ca kế khi thủ kho nhận.</span></span>
              </label>
            )}
          </section>}
          <section className="kmx-card" aria-label="Chụp ảnh lúc trả" ref={retPhotoRef}>
            <div className="kmx-row"><span className="kmx-strong" style={{ fontSize: 13 }}>{dungHet ? (coPallet ? 'Chụp 1 ảnh pallet rỗng' : 'Chụp 2 ảnh pallet rỗng trên cân') : 'Chụp 2 ảnh phần trả'}</span><span className={`kmx-chip ${missRet.length ? 'red' : 'ok'}`}>{requiredRet.length - missRet.length}/{requiredRet.length}{missRet.length ? ` · thiếu ${missRet.length}` : ' đã chụp'}</span></div>
            <KmxPhotoTiles refType="mix_issue_return" refId={i.id} photos={pRet} required={requiredRet} facilityCode={i.facility_code || undefined} labels={{ toan_canh: dungHet ? 'Pallet rỗng toàn cảnh' : 'Toàn cảnh phần trả', man_hinh_can: 'Màn hình cân' }} onChange={load} onError={(t) => setMsg({ ok: false, text: t })} />
            <span className="kmx-sm">{coPallet && dungHet ? 'Dùng hết với pallet: chỉ cần 1 ảnh toàn cảnh pallet rỗng (bì đã có trong Sổ pallet). Ảnh bổ sung không bắt buộc.' : 'Đủ 2 ảnh thì nút dưới mới sáng, kể cả dùng hết (ảnh pallet rỗng là bằng chứng bì). Ảnh bổ sung không bắt buộc.'}</span>
          </section>
          <div className="kmx-col" style={{ gap: 6 }}>
            <label htmlFor="kmx-rnote" className="kmx-sm" style={{ fontWeight: 600 }}>Ghi chú (không bắt buộc)</label>
            <input id="kmx-rnote" className="kmx-text" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="kmx-col" style={{ gap: 8, marginTop: 6 }}>
            {!cancelAsk ? <button type="button" className="kmx-btn ghost" style={{ color: '#B91C1C' }} onClick={() => setCancelAsk(true)}>Lấy nhầm? Hủy phiếu</button> : (
              <div className="kmx-card" style={{ borderColor: '#FECACA' }}>
                <input className="kmx-text" placeholder="Lý do hủy" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} aria-label="Lý do hủy" />
                <div className="kmx-grid2"><button type="button" className="kmx-btn red" disabled={busy === 'cancel'} onClick={() => run('cancel', () => mixService.ky(i.id, 'cancel', cancelReason.trim() || null), `Đã hủy, ${kgTxt(i.kg_out)} kg trả về tồn kho chèn`)}>Xác nhận hủy</button><button type="button" className="kmx-btn sec" onClick={() => setCancelAsk(false)}>Không</button></div>
              </div>
            )}
          </div>
        </div></div>
        <div className="kmx-foot">
          <button type="button" className="kmx-btn" disabled={!ready || busy === 'tra'} onClick={traVaKy}>{I.pen}{busy === 'tra' ? 'Đang ghi…' : dungHet ? `Dùng hết · ghi trả 0 kg và ký` : 'Ghi trả và ký bên giao'}</button>
          <span className="kmx-sm kmx-center">Một chạm = ghi {dungHet ? `tiêu hao ${kgTxt(kgOutNew)} kg (trả 0)` : kgRetN !== null && kgRetOk ? `${kgTxt(kgRetN)} kg trả` : 'kg trả'} + chữ ký 1/3 của bạn</span>
        </div>
      </div>
    )
  }

  // ── DÒNG THỜI GIAN phiếu ──
  const thumbs = (list: RawPhoto[]) => list.filter((p) => p.public_url).map((p) => (
    <button key={p.id} type="button" className="kmx-thumb" aria-label={`Xem ảnh ${p.kind}`} onClick={() => setBig({ src: p.public_url!, cap: `${p.kind === 'toan_canh' ? 'Toàn cảnh' : p.kind === 'man_hinh_can' ? 'Màn hình cân' : 'Bổ sung'} · ${fmtDt(p.taken_at)}${p.note ? ` · ${p.note}` : ''}` })}><img src={p.public_url!} alt="" /></button>
  ))
  const chip = STATUS_CHIP[st]
  const qsDot = st === 'cancelled' ? 'red' : i.qc_confirmed_at ? 'done' : st === 'submitted' ? 'now' : 'todo'
  const khoDot = st === 'cancelled' ? 'red' : i.received_at ? 'done' : st === 'qc_confirmed' ? 'now' : 'todo'

  return (
    <div className="kmx">
      <header className="kmx-hd">
        <button type="button" className="kmx-back" aria-label="Về trang chính" onClick={() => nav('/m/kho/chen')}>{I.back}</button>
        <div className="kmx-hd-txt"><span className="kmx-eyebrow">{lan ? `Lần ${lan} · ` : 'Phiếu chèn · '}{caTo}</span><span className="kmx-title kmx-mono" style={{ fontSize: 19 }}>{i.code}</span></div>
        <span className={`kmx-chip ${chip.cls}`} style={{ flex: '0 0 auto' }}>{chip.text}</span>
      </header>
      <div className="kmx-body"><div className="kmx-inner">
        {msg && <div className={`kmx-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</div>}
        <section className="kmx-card" aria-label="Số liệu" style={{ gap: 10 }}>
          <div className="kmx-grid3">
            <div className="kmx-col kmx-center"><span className="kmx-lbl">Lấy</span><span className="kmx-num md">{kgTxt(i.kg_out)}</span></div>
            <div className="kmx-col kmx-center"><span className="kmx-lbl">Trả</span><span className="kmx-num md">{i.kg_return === null ? '—' : kgTxt(i.kg_return)}</span></div>
            <div className="kmx-col kmx-center kmx-stat ok"><span className="kmx-lbl ok">Tiêu hao</span><span className="kmx-num md ok">{i.kg_used === null ? '—' : kgTxt(i.kg_used)}</span></div>
          </div>
          {i.kg_used !== null && <div className="kmx-bar" style={{ height: 10 }}><span style={{ width: `${Math.min(pct, 100)}%` }} /></div>}
          <span className="kmx-md">Lô <span className="kmx-mono" style={{ fontWeight: 700, color: '#0D2E25' }}>{i.lot_so_lo || i.lot_code}</span>{i.lot_so_lo ? <span className="kmx-sm kmx-mono"> {i.lot_code}</span> : null} · {MIX_SOURCE_LABELS[i.source_type].toLowerCase()}{i.lot_grade ? ` · ${i.lot_grade}` : ''}{i.po !== null ? ` · Po ${i.po}` : ''} · {MIX_PURPOSE_LABELS[i.purpose].toLowerCase()}{i.target_index ? ` ${i.target_index}${i.target_value !== null ? ' → ' + i.target_value : ''}` : ''}</span>
          <div className="kmx-row" style={{ alignItems: 'center' }}>
            <span className="kmx-md">{i.vi_tri ? <>Chèn <b>{MIX_VI_TRI_LABELS[i.vi_tri]}</b> · </> : null}Chèn vào mã: {i.ma_goc_all ? <b className="kmx-mono" style={{ color: '#0D2E25' }}>{i.ma_goc_all}</b> : <span style={{ color: '#B45309' }}>chưa gắn · lấy theo phiếu ca khi thủ kho nhận</span>}{i.so_banh !== null ? ` · ${i.so_banh} bành` : ''}{i.gross_kg !== null ? (i.pallet_kg !== null ? ` · cả pallet ${kgTxt(i.gross_kg)} − bì ${kgTxt(i.pallet_kg)}` : ` · cả pallet ${kgTxt(i.gross_kg)}, bì trừ lúc trả`) : ''}{i.so_banh_tra !== null ? ` · còn ${i.so_banh_tra} bành` : ''}</span>
            {!['received', 'cancelled'].includes(st) && (role.khaiBao || role.duyetQc || role.nhanKho) && <button type="button" className="kmx-pill sm" onClick={moDoiMa}>{doiMa ? 'Đóng' : 'Đổi mã'}</button>}
          </div>
          {doiMa && (
            <div className="kmx-col" style={{ gap: 8 }}>
              <div className="kmx-seg">
                <button type="button" className={viTriChon === 'be_slap' ? 'on' : ''} onClick={() => setViTriChon('be_slap')}>Chèn bể Slap</button>
                <button type="button" className={viTriChon === 'may_mix' ? 'on' : ''} onClick={() => setViTriChon('may_mix')}>Chèn máy Mix</button>
                <button type="button" className={viTriChon === 'bang_tai' ? 'on' : ''} onClick={() => setViTriChon('bang_tai')}>Chèn băng tải</button>
              </div>
              {maList === null ? <div className="kmx-skel" /> : maList.length ? <div className="kmx-seg">{maList.map((m) => <button key={m.raw_lot_id} type="button" className={maChon.includes(m.raw_lot_id) ? 'on' : ''} onClick={() => setMaChon((c) => (c.includes(m.raw_lot_id) ? c.filter((x) => x !== m.raw_lot_id) : [...c, m.raw_lot_id]))}>{m.ma}{m.trang_thai === 'dang_chay' ? ' · đang chạy' : ''}</button>)}</div> : <span className="kmx-sm">Kho NVL không có mã nào đang mở.</span>}
              <span className="kmx-sm">Chọn nhiều mã nếu ca chèn chung (kg chia đều). Bỏ hết = máy lấy theo phiếu ca.</span>
              <button type="button" className="kmx-btn sec" style={{ background: '#1B4D3E', color: '#fff' }} disabled={busy === 'ma'} onClick={async () => { await run('ma', () => mixService.doiMaGoc(i.id, maChon, viTriChon), maChon.length ? 'Đã đổi mã gốc' : 'Đã bỏ mã gốc, máy sẽ lấy theo phiếu ca'); setDoiMa(false) }}>Lưu</button>
            </div>
          )}
          {i.out_edit_at && <span className="kmx-sm" style={{ color: '#B45309', fontWeight: 600 }}>Đã sửa cân lúc lấy: {kgTxt(i.out_kg_truoc)} → {kgTxt(i.kg_out)} kg · {i.out_edit_name || ''} · {fmtDt(i.out_edit_at)}</span>}
          {i.note && <span className="kmx-sm">Ghi chú: {i.note}</span>}
        </section>
        {suaLayBox()}

        <section className="kmx-card" aria-label="Dòng thời gian" style={{ gap: 0 }}>
          <div className="kmx-tl"><span className="kmx-tl-dot done">{I.checkSm}</span><div className="kmx-tl-body">
            <span className="kmx-row"><span className="kmx-strong">Lấy đầu ca · {kgTxt(i.kg_out)} kg</span><span className="kmx-sm">{hm(i.out_at)}</span></span>
            <span className="kmx-sm">{i.out_name || ''}{i.team ? ` · Ca ${i.team}` : ''}{missOut.length ? ` · thiếu ${missOut.length} ảnh` : ''}</span>
            {pOut.length > 0 && <div className="kmx-thumbs">{thumbs(pOut)}</div>}
          </div></div>
          <div className={`kmx-tl${i.return_at ? '' : ' todo'}`}><span className={`kmx-tl-dot ${i.return_at ? 'done' : 'todo'}`}>{i.return_at ? I.checkSm : '·'}</span><div className="kmx-tl-body">
            <span className="kmx-row"><span className="kmx-strong" style={i.return_at ? undefined : { color: '#6B7280' }}>Trả cuối ca{i.return_at ? ` · ${kgTxt(i.kg_return)} kg` : ''}</span><span className="kmx-sm">{hm(i.return_at)}</span></span>
            {i.return_at && <span className="kmx-sm">{i.return_name || ''} · {i.handover_to_next ? 'để lại dây chuyền, bàn giao ca sau' : i.dung_het || (i.kg_return ?? 0) <= 0.005 ? (i.pallet_code ? `dùng hết · pallet ${i.pallet_code} rỗng, không cân` : `dùng hết · cân pallet rỗng${i.return_pallet_kg !== null ? ` ${kgTxt(i.return_pallet_kg)} kg` : ''}`) : 'về kho, không bàn giao'}{missRet.length ? ` · thiếu ${missRet.length} ảnh` : ''}</span>}
            {pRet.length > 0 && <div className="kmx-thumbs">{thumbs(pRet)}</div>}
          </div></div>
          <div className={`kmx-tl${i.submitted_at ? '' : ' todo'}`}><span className={`kmx-tl-dot ${i.submitted_at ? 'done' : st === 'returned' ? 'now' : 'todo'}`}>{i.submitted_at ? I.checkSm : '1'}</span><div className="kmx-tl-body">
            <span className="kmx-row"><span className="kmx-strong" style={i.submitted_at ? undefined : { color: st === 'returned' ? '#B45309' : '#6B7280' }}>QS ký khai báo{!i.submitted_at && st === 'returned' ? ' · đang chờ' : ''}</span><span className="kmx-sm">{hm(i.submitted_at)}</span></span>
            <span className="kmx-sm">{i.submitted_name || (st === 'returned' ? 'QS được phân công' : '')}</span>
          </div></div>
          <div className={`kmx-tl${i.qc_confirmed_at ? '' : ' todo'}`}><span className={`kmx-tl-dot ${qsDot}`}>{i.qc_confirmed_at ? I.checkSm : '2'}</span><div className="kmx-tl-body">
            <span className="kmx-row"><span className="kmx-strong" style={i.qc_confirmed_at ? undefined : { color: st === 'submitted' ? '#B45309' : '#6B7280' }}>QC duyệt{st === 'submitted' ? ' · đang chờ' : ''}</span><span className="kmx-sm">{hm(i.qc_confirmed_at)}</span></span>
            <span className="kmx-sm">{i.qc_confirmed_name || 'QC được phân công'}</span>
          </div></div>
          <div className="kmx-tl last todo"><span className={`kmx-tl-dot ${khoDot}`}>{i.received_at ? I.checkSm : '3'}</span><div className="kmx-tl-body">
            <span className="kmx-row"><span className="kmx-strong" style={i.received_at ? undefined : { color: st === 'qc_confirmed' ? '#B45309' : '#6B7280' }}>Thủ kho nhận · trừ kho chèn{st === 'qc_confirmed' ? ' · đang chờ' : ''}</span><span className="kmx-sm">{hm(i.received_at)}</span></span>
            <span className="kmx-sm">{i.received_name || (st === 'received' ? '' : 'Chưa đến lượt')}</span>
          </div></div>
          {st === 'cancelled' && <div className="kmx-note red" style={{ marginTop: 8 }}>{I.info}<span>Đã hủy{i.cancel_reason ? `: ${i.cancel_reason}` : ''}. Kg lấy đã trả về tồn kho chèn.</span></div>}
        </section>

        {st === 'returned' && (
          <section className="kmx-card" aria-label="Ký khai báo" style={{ gap: 10 }}>
            <h2 className="kmx-h2">Bước 1/3 · QS ký khai báo</h2>
            {(missOut.length > 0 || missRet.length > 0) && <div className="kmx-note red" style={{ padding: '8px 10px' }}>{I.info}<span>Thiếu ảnh bắt buộc{missOut.length ? ` lúc lấy (${missOut.length})` : ''}{missRet.length ? ` lúc trả (${missRet.length})` : ''}. Chụp đủ rồi mới ký được.</span></div>}
            {missOut.length > 0 && <KmxPhotoTiles refType="mix_issue_out" refId={i.id} photos={pOut} required={required} facilityCode={i.facility_code || undefined} onChange={load} onError={(t) => setMsg({ ok: false, text: t })} />}
            {missRet.length > 0 && <KmxPhotoTiles refType="mix_issue_return" refId={i.id} photos={pRet} required={required} facilityCode={i.facility_code || undefined} labels={{ toan_canh: 'Toàn cảnh phần trả', man_hinh_can: 'Màn hình cân' }} onChange={load} onError={(t) => setMsg({ ok: false, text: t })} />}
            <button type="button" className="kmx-btn md" disabled={!canSubmit || missOut.length > 0 || missRet.length > 0 || busy === 'submit'} onClick={() => ky('submit')}>{I.pen}Ký khai báo (QS)</button>
            {!editRet ? <button type="button" className="kmx-btn sec" onClick={() => { setKgRet(String(i.kg_return ?? '')); setHandover(i.handover_to_next); setEditRet(true) }}>Sửa kg trả</button> : (
              <div className="kmx-col" style={{ gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><input className="kmx-input" type="number" inputMode="decimal" value={kgRet} onChange={(e) => { setKgRet(e.target.value); setRetSoBanh('') }} aria-label="Kg trả" /><span style={{ fontSize: 18, fontWeight: 700, color: '#6B7280' }}>kg</span></div>
                {settings.chen_ban_giao_ca && <label className="kmx-check-row" htmlFor="kmx-handover2"><input id="kmx-handover2" type="checkbox" checked={handover} onChange={(e) => setHandover(e.target.checked)} /><span>Để lại dây chuyền cho ca sau</span></label>}
                <div className="kmx-grid2">
                  <button type="button" className="kmx-btn sec" style={{ background: '#1B4D3E', color: '#fff' }} disabled={!kgRetOk || busy === 'sua'} onClick={async () => { await run('sua', () => mixService.tra(i.id, kgRetN!, handover, null, null, null, null, { palletKg: i.return_pallet_kg ?? i.pallet_kg ?? null }), 'Đã sửa kg trả'); setEditRet(false) }}>Lưu</button>
                  <button type="button" className="kmx-btn sec" onClick={() => setEditRet(false)}>Thôi</button>
                </div>
              </div>
            )}
          </section>
        )}
        {st === 'submitted' && (
          <section className="kmx-card" aria-label="QC duyệt" style={{ gap: 8 }}>
            <h2 className="kmx-h2">Bước 2/3 · QC duyệt</h2>
            {canQc ? <button type="button" className="kmx-btn md" disabled={busy === 'qc_confirm'} onClick={() => ky('qc_confirm')}>{I.check}Duyệt QC</button> : <span className="kmx-md">Chờ QC được phân công duyệt.</span>}
          </section>
        )}
        {st === 'qc_confirmed' && (
          <section className="kmx-card" aria-label="Thủ kho nhận" style={{ gap: 8 }}>
            <h2 className="kmx-h2">Bước 3/3 · thủ kho nhận</h2>
            {canReceive ? <button type="button" className="kmx-btn md" disabled={busy === 'receive'} onClick={() => ky('receive')}>{I.intake}Nhận · trừ kho chèn {kgTxt(i.kg_used)} kg</button> : <span className="kmx-md">Chờ thủ kho được phân công nhận. Sau bước này kho chèn mới trừ và sổ ca tự điền dòng CHÈN.</span>}
          </section>
        )}

        {st !== 'received' && st !== 'cancelled' && (
          <div className="kmx-col" style={{ gap: 8 }}>
            {!cancelAsk ? <button type="button" className="kmx-btn danger" onClick={() => setCancelAsk(true)}>Hủy phiếu</button> : (
              <div className="kmx-card" style={{ borderColor: '#FECACA' }}>
                <input className="kmx-text" placeholder="Lý do hủy" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} aria-label="Lý do hủy" />
                <div className="kmx-grid2"><button type="button" className="kmx-btn red" disabled={busy === 'cancel'} onClick={() => run('cancel', () => mixService.ky(i.id, 'cancel', cancelReason.trim() || null), 'Đã hủy phiếu, kg trả về tồn kho chèn')}>Xác nhận hủy</button><button type="button" className="kmx-btn sec" onClick={() => setCancelAsk(false)}>Không</button></div>
              </div>
            )}
            <span className="kmx-sm kmx-center">Hủy thì {kgTxt(i.kg_out)} kg trả về tồn kho chèn. Sửa kg trả chỉ được trước khi QS ký.</span>
          </div>
        )}
      </div></div>
      {big && <Lightbox src={big.src} caption={big.cap} onClose={() => setBig(null)} />}
    </div>
  )
}
