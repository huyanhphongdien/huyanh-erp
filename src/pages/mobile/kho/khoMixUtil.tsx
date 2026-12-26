// ============================================================================
// Hàng chèn mobile — tiện ích dùng chung: uuid phiếu sinh trước (để chụp ảnh trước khi ghi),
// tự nhận ca theo chấm công / giờ, ô ảnh kiểu mockup, hộp xem ảnh to, icon.
// File: src/pages/mobile/kho/khoMixUtil.tsx
// ============================================================================
import { Fragment, useMemo, useRef, useState, type ReactNode } from 'react'
import { rawPhotoService, laAnhThuVien, coCameraTaiCho, type RawPhoto, type RawPhotoKind, type RawPhotoRefType } from '../../../services/wms/rawPhotoService'
import type { RawLotBalance } from '../../../services/wms/rawLotService'
import { getActiveShifts, type OpsShiftOption } from '../../../services/opsService'
import { chamCongDangMo, phieuChenGanDay } from '../../../services/wms/mixCaService'
import type { MixIssueStatus } from '../../../services/wms/mixService'
import { addDaysStr, toDateStrVN, todayVN } from '../../../utils/dateVN'
import { caConHieuLuc, chonCaTuDong, hetHanChonTay, ngayCa, type NguonCa, type TuyChonDoan } from '../../../utils/ngayCa'

export function newUuid(): string {
  const c: any = typeof crypto !== 'undefined' ? crypto : null
  if (c?.randomUUID) return c.randomUUID()
  const b = new Uint8Array(16); (c?.getRandomValues ? c.getRandomValues(b) : b.forEach((_, i) => { b[i] = Math.floor(Math.random() * 256) }))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export interface ShiftPick { id: string; name: string; code: string | null; start_time: string | null; end_time: string | null; crosses_midnight: boolean | null; nguon: NguonCa | 'tay'; hetHan?: number }

const thanhPick = (s: OpsShiftOption, nguon: ShiftPick['nguon']): ShiftPick => ({ id: s.id, name: s.name, code: s.code, start_time: s.start_time, end_time: s.end_time, crosses_midnight: s.crosses_midnight, nguon })

/** Ca người dùng bấm "Đổi ca" chọn tay. */
export const chonTay = (s: OpsShiftOption): ShiftPick => ({ ...thanhPick(s, 'tay'), hetHan: hetHanChonTay(s) })

/** Ca gợi ý (thứ tự đoán: xem chonCaTuDong ở utils/ngayCa). Ngày ghi phiếu = ngayCa(ca), KHÔNG phải ngày lịch. */
export async function detectShift(employeeId: string | null, facilityId: string | null, opts?: TuyChonDoan): Promise<{ pick: ShiftPick | null; shifts: OpsShiftOption[] }> {
  const shifts = (await getActiveShifts().catch(() => [])).filter((s) => !(s.code || '').toUpperCase().startsWith('ADMIN'))
  const luc = new Date()
  const [chamCong, phieu] = await Promise.all([
    employeeId ? chamCongDangMo(employeeId, addDaysStr(toDateStrVN(luc), -1)).catch(() => []) : Promise.resolve([]),
    facilityId ? phieuChenGanDay(facilityId, new Date(luc.getTime() - 7 * 86400000).toISOString()).catch(() => []) : Promise.resolve([]),
  ])
  const r = chonCaTuDong(shifts, { chamCong, phieu, toi: employeeId }, luc, opts)
  return { pick: r ? thanhPick(r.ca, r.nguon) : null, shifts }
}

/** Nhận ca tự đoán về muộn (đang tải trong nền) mà KHÔNG đè ca người dùng vừa chọn tay còn hạn. */
export const giuCaTay = (cur: ShiftPick | null, moi: ShiftPick | null): ShiftPick | null => (cur?.nguon === 'tay' && caConHieuLuc(cur) ? cur : moi)

/** Trước khi ghi: ca trên màn đã hết giờ (máy mở sẵn qua đổi ca) thì nhận lại; trả ca mới nếu khác để người dùng xem rồi bấm ghi lại. `opts` phải giống lúc đoán ca. */
export async function caMoiNeuHetGio(cur: ShiftPick, employeeId: string | null, facilityId: string | null, opts?: TuyChonDoan): Promise<ShiftPick | null> {
  if (caConHieuLuc(cur)) return null
  const d = await detectShift(employeeId, facilityId, opts)
  return d.pick && d.pick.id !== cur.id ? d.pick : null
}

/** Dòng "vì sao là ca này" dưới tên ca; kèm ngày ca khi khác ngày lịch (ca đêm sau 0 giờ). null = chưa chọn ca. */
export function nhanNguonCa(p: ShiftPick | null): string | null {
  if (!p) return null
  const nguon = p.nguon === 'cham_cong' ? 'tự nhận theo chấm công của bạn' : p.nguon === 'phieu' ? 'tự nhận theo phiếu chèn trước của bạn' : p.nguon === 'gio' ? 'tự nhận theo giờ hiện tại' : 'bạn chọn'
  const ngay = ngayCa(p)
  return ngay === todayVN() ? nguon : `${nguon} · tính cho ngày ca ${ngay.slice(8, 10)}/${ngay.slice(5, 7)}`
}

export const hhmm = (t: string | null) => (t ? t.slice(0, 5) : '')

/** Nhãn ngắn trạng thái phiếu chèn cho thẻ / dòng trên điện thoại (nhãn đầy đủ: MIX_ISSUE_STATUS_LABELS) */
export const MIX_CHIP_NGAN: Record<MixIssueStatus, { cls: string; text: string }> = {
  issued: { cls: 'ok', text: 'Ở dây chuyền' }, returned: { cls: 'amb', text: 'Đã trả · chờ QS ký' }, submitted: { cls: 'gold', text: 'QS đã ký' },
  qc_confirmed: { cls: 'blue', text: 'QC đã duyệt' }, received: { cls: 'ok', text: 'Đã nhận' }, cancelled: { cls: 'red', text: 'Đã hủy' },
}

export const I = {
  back: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>,
  next: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>,
  check: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>,
  checkSm: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>,
  plus: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>,
  qr: <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 7h4v4H7zM13 7h4v4h-4zM7 13h4v4H7zM13 13h2M17 13v4h-4" /></svg>,
  camera: <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></svg>,
  pen: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>,
  clock: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5l3 2" /></svg>,
  info: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>,
  lines: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12h18M3 6h18M3 18h18" /></svg>,
  doc: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></svg>,
  intake: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16v13H4z" /><path d="M12 3v9M8 8l4 4 4-4" /></svg>,
  image: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></svg>,
  chev: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>,
}

export function Lightbox({ src, caption, onClose }: { src: string; caption?: string; onClose: () => void }) {
  return <button type="button" className="kmx-lightbox" onClick={onClose} aria-label="Đóng ảnh"><img src={src} alt={caption || 'Ảnh'} />{caption && <span>{caption}</span>}</button>
}

/** 4 ảnh thu nhỏ của một phiếu (lấy: toàn cảnh + cân; trả: toàn cảnh + cân), chạm xem to */
export function PhotoStrip({ out, ret, onOpen }: { out: RawPhoto[]; ret: RawPhoto[]; onOpen: (p: RawPhoto, cap: string) => void }) {
  const pick = (list: RawPhoto[], kind: RawPhotoKind) => list.filter((p) => p.kind === kind).slice(-1)[0]
  const cells: { p?: RawPhoto; cap: string }[] = [
    { p: pick(out, 'toan_canh'), cap: 'Lấy · toàn cảnh' }, { p: pick(out, 'man_hinh_can'), cap: 'Lấy · màn hình cân' },
    { p: pick(ret, 'toan_canh'), cap: 'Trả · toàn cảnh' }, { p: pick(ret, 'man_hinh_can'), cap: 'Trả · màn hình cân' },
  ]
  return (
    <div className="kmx-grid4">
      {cells.map((c, i) => c.p?.public_url
        ? <button key={i} type="button" className="kmx-thumb lg" aria-label={c.cap} onClick={() => onOpen(c.p!, c.cap)}><img src={c.p.public_url} alt="" /></button>
        : <span key={i} className="kmx-thumb lg empty">{c.cap.replace(' · ', '\n')}</span>)}
    </div>
  )
}

export interface KmxPhotoTilesProps {
  refType: RawPhotoRefType
  refId: string
  photos: RawPhoto[]
  facilityCode?: string
  disabled?: boolean
  required?: string[]
  labels?: { toan_canh: string; man_hinh_can: string }
  onChange: () => void
  onError?: (msg: string) => void
}

/** 2 ô ảnh to (toàn cảnh, màn hình cân) + nút ảnh bổ sung — theo mockup; chạm ô = mở camera, nút "Thư viện" = chọn ảnh có sẵn */
export function KmxPhotoTiles({ refType, refId, photos, facilityCode, disabled, required = ['toan_canh', 'man_hinh_can'], labels, onChange, onError }: KmxPhotoTilesProps) {
  const inputs = useRef<Record<string, HTMLInputElement | null>>({})
  const [busy, setBusy] = useState<RawPhotoKind | null>(null)
  const kinds: ('toan_canh' | 'man_hinh_can')[] = ['toan_canh', 'man_hinh_can']
  const all: RawPhotoKind[] = [...kinds, 'bo_sung']
  const lab = { toan_canh: labels?.toan_canh || 'Toàn cảnh đống hàng', man_hinh_can: labels?.man_hinh_can || 'Màn hình cân' }
  const extra = photos.filter((p) => p.kind === 'bo_sung')

  const pick = async (kind: RawPhotoKind, el: HTMLInputElement, fromLibrary: boolean) => {
    const f = el.files?.[0]; if (!f) return
    setBusy(kind)
    try { await rawPhotoService.upload(f, { refType, refId, kind, facilityCode, fromLibrary }); onChange() }
    catch (e: any) { onError?.(e?.message || 'Tải ảnh thất bại') }
    finally { setBusy(null); el.value = '' }
  }
  const open = (key: string) => inputs.current[key]?.click()
  const libBtn = (kind: RawPhotoKind, ten: string) => (
    <button type="button" className="kmx-ph-add" disabled={busy !== null} onClick={() => open(`lib_${kind}`)} aria-label={`Chọn ảnh ${ten} từ thư viện`}>{I.image}Thư viện</button>
  )

  return (
    <>
      <div className="kmx-grid2">
        {kinds.map((kind, idx) => {
          const mine = photos.filter((p) => p.kind === kind); const last = mine[mine.length - 1]
          const miss = required.includes(kind) && !last
          return (
            <div key={kind} className="kmx-ph-col">
              <button type="button" className={`kmx-ph${last ? ' done' : miss ? ' miss' : ''}`} disabled={disabled || busy !== null} onClick={() => open(`cam_${kind}`)}
                aria-label={`Ảnh ${idx + 1} ${lab[kind]}${last ? ', đã có, bấm để chụp lại' : ', chưa có, bấm để chụp'}`}>
                <span className="img" style={{ color: miss ? '#B91C1C' : '#6B7280' }}>{last?.public_url ? <img src={last.public_url} alt="" /> : I.camera}</span>
                <span className="cap">{idx + 1} · {lab[kind]}<small>{last ? `${new Date(last.taken_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} · ${laAnhThuVien(last) ? 'từ thư viện' : 'đã chụp'}` : miss ? 'Chạm để chụp' : 'tùy chọn'}</small></span>
                {busy === kind && <span className="busy">đang tải…</span>}
              </button>
              {!disabled && libBtn(kind, lab[kind])}
            </div>
          )
        })}
      </div>
      {!disabled && (
        <div className="kmx-ph-row">
          <button type="button" className="kmx-ph-add" disabled={busy !== null} onClick={() => open('cam_bo_sung')}>{I.plus}{busy === 'bo_sung' ? 'đang tải…' : `Thêm ảnh bổ sung${extra.length ? ` · đã có ${extra.length}` : ''}`}</button>
          {libBtn('bo_sung', 'bổ sung')}
        </div>
      )}
      {disabled && extra.length > 0 && <span className="kmx-sm">{extra.length} ảnh bổ sung</span>}
      {!disabled && all.map((kind) => (
        <Fragment key={kind}>
          <input ref={(el) => { inputs.current[`cam_${kind}`] = el }} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={(e) => pick(kind, e.currentTarget, !coCameraTaiCho())} />
          <input ref={(el) => { inputs.current[`lib_${kind}`] = el }} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => pick(kind, e.currentTarget, true)} />
        </Fragment>
      ))}
    </>
  )
}

// p22 UX (17/11): gộp màn "Xác nhận" vào màn Cân — còn 2 bước, bớt 1 chạm + 1 lần chuyển màn mỗi lần lấy
export function Steps({ cur }: { cur: 1 | 2 }) {
  const items: [number, ReactNode][] = [[1, 'Chọn lô'], [2, <>Cân · chụp · ghi</>]]
  return (
    <nav className="kmx-steps" aria-label="Các bước">
      {items.map(([n, t]) => <div key={n} className={`kmx-step${n < cur ? ' done' : n === cur ? ' now' : ''}`}><b /><span>{n} · {t}</span></div>)}
    </nav>
  )
}

// 26/12: ô chọn mã cũ cắt im lặng 8 mã (Bắt đầu lệnh) / 12 mã (Đổi mã) và xếp theo ngày có hàng → mã tạo trước khi hàng về
// (chưa có ngày) rơi xuống cuối, bị cắt mất (TMHG-41/42/43 không chọn được). Giờ mã mới tạo / mới có xe về lên đầu.
/** Mốc "mới" của mã = lúc tạo mã hoặc ngày có xe về gần nhất, lấy cái sau (giờ VN, so như chuỗi được) */
export function mocMoiMa(m: Pick<RawLotBalance, 'created_at' | 'ngay_cuoi'>): string {
  const tao = m.created_at ? new Date(m.created_at).toLocaleString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }) : ''
  const hang = m.ngay_cuoi ? `${m.ngay_cuoi} 23:59:59` : ''
  return hang > tao ? hang : tao
}

/** Chip chọn mã NVL (chọn nhiều được): mã đang chạy → mã mới nhất lên đầu; quá `gioiHan` mã thì có ô tìm + "Xem thêm",
 *  mã đang chọn luôn hiện — KHÔNG cắt im lặng. */
export function MaChipPicker({ list, chon, onToggle, gioiHan = 8, nhan }: {
  list: RawLotBalance[]; chon: string[]; onToggle: (id: string) => void; gioiHan?: number; nhan?: (m: RawLotBalance) => ReactNode
}) {
  const [tim, setTim] = useState('')
  const [het, setHet] = useState(false)
  const gon = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')   // "tmhg 43" = "TMHG-43"
  const xep = useMemo(() => [...list].sort((a, b) => Number(b.trang_thai === 'dang_chay') - Number(a.trang_thai === 'dang_chay') || mocMoiMa(b).localeCompare(mocMoiMa(a))), [list])
  const q = gon(tim)
  const loc = q ? xep.filter((m) => gon(m.ma).includes(q)) : xep
  const hien = q || het ? loc : loc.filter((m, i) => i < gioiHan || chon.includes(m.raw_lot_id))
  const an = loc.length - hien.length
  return (
    <div className="kmx-col" style={{ gap: 6 }}>
      {xep.length > gioiHan && <input className="kmx-text" placeholder="Tìm mã: 43, TMHG-43…" value={tim} onChange={(e) => setTim(e.target.value)} aria-label="Tìm mã" />}
      {hien.length
        ? <div className="kmx-seg">{hien.map((m) => { const on = chon.includes(m.raw_lot_id); return <button key={m.raw_lot_id} type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => onToggle(m.raw_lot_id)}>{nhan ? nhan(m) : m.ma}</button> })}</div>
        : <span className="kmx-sm">Không có mã nào khớp “{tim.trim()}”.</span>}
      {!q && (het || an > 0) && <button type="button" className="kmx-pill sm" onClick={() => setHet((v) => !v)}>{het ? 'Thu gọn' : `Xem thêm ${an} mã`}</button>}
    </div>
  )
}
