// ============================================================================
// KhoMixMaLichSu — lịch sử chèn của MỘT MÃ nguyên liệu trên điện thoại.
//   · LichSuTheoMa  : chọn mã + lọc theo hàng chèn + lịch sử (tab "Theo mã" của màn Phiếu chèn; hàng đang lọc nằm trên
//                     địa chỉ trang ?hc=…, mở một phiếu rồi quay lại vẫn giữ)
//   · MaLichSuTomTat: một dòng "đã chèn … lần · … kg" trên màn Lấy
//   · MaLichSuSheet : lịch sử mở CHỒNG lên màn Lấy (không rời màn, không mất số cân / ảnh đang nhập) — không có ô lọc
// File: src/pages/mobile/kho/KhoMixMaLichSu.tsx
// ============================================================================
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { MIX_VI_TRI_LABELS, type MixViTri } from '../../../services/wms/mixService'
import {
  mixMaLichSuService, hangChenCua, hangChenCuaMa, kgCuaMa, khopHangChen, locNhomCa, theoCa, tomTatMa,
  type MaCoChen, type MixLanChen,
} from '../../../services/wms/mixMaLichSuService'
import { rawLotService, RAW_LOT_TRANG_THAI_CHIP, RAW_LOT_TRANG_THAI_LABELS, type RawLotTrangThai } from '../../../services/wms/rawLotService'
import { dichLoiHeThong } from '../../../utils/dichLoiHeThong'
import { firstName } from '../opsUtil'
import { fmtD, fmtDt, fmtKg, todayLocal } from './khoCommon'
import { I, MIX_CHIP_NGAN } from './khoMixUtil'
import './khoMix.css'

const hm = (iso: string) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
const homQua = () => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toLocaleDateString('sv-SE') }
const nhanNgay = (d: string) => (d === todayLocal() ? `Hôm nay ${fmtD(d)}` : d === homQua() ? `Hôm qua ${fmtD(d)}` : fmtD(d))

/** Nạp lịch sử một mã; tải lại khi đổi mã / nhà máy */
function useLichSu(facilityId: string, rawLotId: string) {
  const [rows, setRows] = useState<MixLanChen[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [lan, setLan] = useState(0)
  useEffect(() => {
    let alive = true
    setRows(null); setErr(null)
    mixMaLichSuService.lichSu(facilityId, rawLotId)
      .then((r) => { if (alive) setRows(r) })
      .catch((e) => { if (alive) setErr(dichLoiHeThong(e, 'Không tải được lịch sử chèn')) })
    return () => { alive = false }
  }, [facilityId, rawLotId, lan])
  return { rows, err, taiLai: useCallback(() => setLan((n) => n + 1), []) }
}

/** Lọc theo hàng chèn: mỗi hàng đã chèn vào mã một chip, ghi sẵn kg + số lần; chọn nhiều được (cộng lại).
 *  Mã chỉ có một hàng chèn thì không có gì để lọc → ẩn (trừ khi đang chọn một hàng mà mã này không có). */
function LocHangChen({ rows, chon, onChon }: { rows: MixLanChen[]; chon: string[]; onChon: (hc: string[]) => void }) {
  const muc = useMemo(() => hangChenCuaMa(rows, chon), [rows, chon])
  if (muc.length < 2 && !chon.length) return null
  const bat = (ten: string) => onChon(chon.includes(ten) ? chon.filter((v) => v !== ten) : [...chon, ten])
  return (
    <section className="kmx-card" aria-label="Lọc theo hàng chèn" style={{ gap: 8, padding: '10px 12px' }}>
      <div className="kmx-row" style={{ minHeight: 36 }}>
        <span className="kmx-lbl">Lọc theo hàng chèn</span>
        {chon.length
          ? <button type="button" className="kmx-pill sm" style={{ height: 36 }} onClick={() => onChon([])}>Bỏ lọc</button>
          : <span className="kmx-sm">chạm để lọc, chọn nhiều được</span>}
      </div>
      <div className="kmx-loc" role="group" aria-label="Hàng chèn">
        {muc.map((m) => (
          <button key={m.ten} type="button" className={[m.on ? 'on' : '', m.so_lan ? '' : 'nil'].filter(Boolean).join(' ')} aria-pressed={m.on} onClick={() => bat(m.ten)}>
            {m.ten}<small>{fmtKg(m.kg)} kg · {m.so_lan} lần</small>
          </button>
        ))}
      </div>
    </section>
  )
}

/** Thân lịch sử: (ô lọc hàng chèn) + tổng + từng lần chèn gom theo ca. `moPhieu` = chạm dòng thì mở phiếu (tắt khi đang chồng
 *  trên màn Lấy). Có `onHcChon` thì hiện ô lọc; đang lọc thì ô tổng là của các hàng đã chọn, kèm tổng cả mã. */
function MaLichSu({ facilityId, rawLotId, trangThai, moPhieu, hcChon, onHcChon }: {
  facilityId: string; rawLotId: string; trangThai?: RawLotTrangThai | null; moPhieu: boolean
  hcChon?: string[]; onHcChon?: (hc: string[]) => void
}) {
  const { rows, err, taiLai } = useLichSu(facilityId, rawLotId)
  const hc = onHcChon && hcChon?.length ? hcChon : null   // đang lọc thật
  const rowsLoc = useMemo(() => (hc ? (rows ?? []).filter((x) => khopHangChen(x, hc)) : rows ?? []), [rows, hc])
  const tCaMa = useMemo(() => tomTatMa(rows ?? []), [rows])
  const t = useMemo(() => (hc ? tomTatMa(rowsLoc) : tCaMa), [hc, rowsLoc, tCaMa])
  const nhom = useMemo(() => locNhomCa(theoCa(rows ?? []), hc ?? []), [rows, hc])

  if (err) return <div className="kmx-msg err" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}><span>{err}</span><button type="button" className="kmx-pill sm" onClick={taiLai}>Thử lại</button></div>
  if (!rows) return <><div className="kmx-skel" /><div className="kmx-skel" /></>
  if (!rows.length) return <div className="kmx-card muted kmx-center" style={{ fontSize: 13 }}>Mã này chưa chèn lần nào.</div>

  const dong = (x: MixLanChen, so: number) => {
    const chung = x.ma_ids.length > 1
    const than = (
      <>
        <span className="kmx-col" style={{ flex: 1, gap: 3 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span className="kmx-mono" style={{ fontSize: 13, fontWeight: 800, color: '#0D2E25', background: '#E8F5F0', borderRadius: 8, padding: '1px 6px', flex: '0 0 auto' }}>L{so}</span>
            <span className="kmx-mono" style={{ fontSize: 13, fontWeight: 700, flex: '0 0 auto' }}>{hm(x.out_at)}</span>
            {x.pallet_code && <span className="kmx-hc">{x.pallet_code}</span>}
            <span style={{ fontSize: 13, fontWeight: 600, color: '#0D2E25', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{hangChenCua(x)}</span>
          </span>
          <span className="kmx-sm">{[x.vi_tri ? MIX_VI_TRI_LABELS[x.vi_tri] : '', x.kg_return !== null && x.kg_return > 0 ? `lấy ${fmtKg(x.kg_out)} − trả ${fmtKg(x.kg_return)}` : '', chung ? `chung ${x.ma_ids.length} mã` : '', x.out_name ? firstName(x.out_name) : '', x.so_anh ? `${x.so_anh} ảnh` : ''].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="kmx-col" style={{ alignItems: 'flex-end', flex: '0 0 auto', gap: 3 }}>
          <span className="kmx-num sm">{fmtKg(Math.round(kgCuaMa(x) * 100) / 100)} <span className="kmx-sm">kg</span></span>
          {x.status !== 'received' && <span className={`kmx-chip ${MIX_CHIP_NGAN[x.status].cls}`} style={{ fontSize: 11, padding: '1px 7px' }}>{MIX_CHIP_NGAN[x.status].text}</span>}
        </span>
      </>
    )
    return moPhieu
      ? <Link key={x.id} to={`/m/kho/chen/phieu/${x.id}`} className="kmx-li" style={{ textDecoration: 'none', color: 'inherit' }}>{than}</Link>
      : <div key={x.id} className="kmx-li">{than}</div>
  }

  const tenLoc = !hc ? '' : hc.length === 1 ? hc[0] : `${hc.length} hàng đã chọn`

  return (
    <>
      {onHcChon && <LocHangChen rows={rows} chon={hcChon ?? []} onChon={onHcChon} />}

      {hc && !rowsLoc.length ? (
        <div className="kmx-card muted kmx-center" style={{ fontSize: 13, alignItems: 'center' }}>
          <span>{hc.length === 1 ? `Mã này chưa chèn ${hc[0]}.` : 'Mã này chưa chèn hàng nào trong các hàng đã chọn.'}</span>
          <button type="button" className="kmx-pill sm" onClick={() => onHcChon?.([])}>Bỏ lọc</button>
        </div>
      ) : (
        <section className="kmx-card hero" aria-label={hc ? `Đã chèn ${tenLoc}` : 'Tổng đã chèn'} style={{ gap: 6 }}>
          <div className="kmx-row">
            <span className="kmx-lbl">{hc ? `Đã chèn ${tenLoc} vào mã` : 'Tổng đã chèn vào mã'}</span>
            {/* "trong" (Chưa có hàng) là tồn mủ của mã — đặt cạnh tổng đã chèn thì đọc nhầm là chưa chèn gì */}
            {trangThai && trangThai !== 'trong' && <span className={`kmx-chip ${RAW_LOT_TRANG_THAI_CHIP[trangThai]}`}>{RAW_LOT_TRANG_THAI_LABELS[trangThai]}</span>}
          </div>
          <span className="kmx-num xl" style={{ color: '#1B4D3E' }}>{fmtKg(t.kg)} <span className="kmx-unit">kg</span></span>
          <span className="kmx-md">{t.so_lan} lần · {t.so_ngay} ngày{t.kg_tra > 0 ? ` · lấy ${fmtKg(t.kg_lay)} − trả ${fmtKg(t.kg_tra)} kg` : ''}{t.lan_cuoi ? ` · lần cuối ${fmtDt(t.lan_cuoi)}` : ''}</span>
          {hc && <span className="kmx-sm">Cả mã: {fmtKg(tCaMa.kg)} kg · {tCaMa.so_lan} lần.</span>}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(Object.keys(MIX_VI_TRI_LABELS) as MixViTri[]).filter((v) => t.theo_vi_tri[v] > 0).map((v) => <span key={v} className="kmx-chip mut">{MIX_VI_TRI_LABELS[v]} {fmtKg(t.theo_vi_tri[v])} kg</span>)}
          </div>
          {t.day_chuyen.so_lan > 0 && <span className="kmx-sm" style={{ color: '#B45309', fontWeight: 600 }}>{t.day_chuyen.so_lan} lần còn ở dây chuyền ({fmtKg(t.day_chuyen.kg)} kg, chưa trả) — đang tính theo kg lấy.</span>}
          {t.cho_ky > 0 && <span className="kmx-sm">{t.cho_ky} lần đã trả nhưng chưa ký xong.</span>}
        </section>
      )}

      {nhom.map((g) => (
        <section key={g.key} aria-label={`${nhanNgay(g.shift_date)} ${g.shift_name ?? ''}`} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, padding: '0 2px' }}>
            <h2 className="kmx-h2" style={{ fontSize: 12 }}>{nhanNgay(g.shift_date)} · {g.shift_name || 'Chưa gắn ca'}</h2>
            <span className="kmx-sm">{g.team ? `Ca ${g.team} · ` : ''}{g.items.length} lần · <b className="kmx-mono" style={{ color: '#0D2E25' }}>{fmtKg(g.kg)}</b> kg</span>
          </div>
          <div className="kmx-list">{g.items.map(({ lan, so }) => dong(lan, so))}</div>
        </section>
      ))}

      <span className="kmx-sm kmx-center" style={{ color: '#9CA3AF' }}>Tính theo số cân (kg): lấy − trả của mọi lần chưa huỷ. Chèn chung nhiều mã thì chia đều.</span>
      <button type="button" className="kmx-btn ghost" onClick={taiLai}>Làm mới</button>
    </>
  )
}

/** Tab "Theo mã": chạm chọn mã (đang chạy đứng đầu) rồi xem lịch sử. Hàng chèn đang lọc giữ nguyên khi đổi mã
 *  (so một loại hàng qua nhiều mã). */
export function LichSuTheoMa({ facilityId, maChon, hcChon, onDoi }: { facilityId: string; maChon: string | null; hcChon: string[]; onDoi: (ma: string, hc: string[]) => void }) {
  const [ds, setDs] = useState<MaCoChen[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [tim, setTim] = useState('')
  const [moHet, setMoHet] = useState(false)   // mở hết danh sách mã

  const tai = useCallback(() => {
    setErr(null)
    mixMaLichSuService.maCoChen(facilityId).then(setDs).catch((e) => setErr(dichLoiHeThong(e, 'Không tải được danh sách mã')))
  }, [facilityId])
  useEffect(() => { setDs(null); tai() }, [tai])

  if (err) return <div className="kmx-msg err" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}><span>{err}</span><button type="button" className="kmx-pill sm" onClick={tai}>Thử lại</button></div>
  if (!ds) return <><div className="kmx-skel" /><div className="kmx-skel" /></>
  if (!ds.length) return <div className="kmx-card muted kmx-center" style={{ fontSize: 13 }}>Chưa có mã nào được chèn ở nhà máy này.</div>

  const chon = ds.find((x) => x.raw_lot_id === maChon) ?? ds[0]
  const q = tim.trim().toUpperCase()
  const loc = q ? ds.filter((x) => x.ma.toUpperCase().includes(q)) : moHet ? ds : ds.slice(0, 6)
  const hien = !q && !loc.some((x) => x.raw_lot_id === chon.raw_lot_id) ? [...loc, chon] : loc

  return (
    <>
      <section className="kmx-card" aria-label="Chọn mã" style={{ gap: 8 }}>
        {ds.length > 6 && <input className="kmx-text kmx-mono" style={{ textTransform: 'uppercase' }} placeholder="Tìm mã…" value={tim} onChange={(e) => setTim(e.target.value)} aria-label="Tìm mã" />}
        <div className="kmx-seg">
          {hien.map((x) => (
            <button key={x.raw_lot_id} type="button" className={x.raw_lot_id === chon.raw_lot_id ? 'on' : ''} style={{ height: 'auto', minHeight: 48, padding: '5px 10px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0 }} onClick={() => { onDoi(x.raw_lot_id, hcChon); setTim('') }}>
              <span className="kmx-mono" style={{ fontWeight: 800 }}>{x.trang_thai === 'dang_chay' ? '● ' : ''}{x.ma}</span>
              <span style={{ fontSize: 11, fontWeight: 500, opacity: 0.8 }}>{x.so_lan ? `${fmtKg(x.kg)} kg` : 'chưa chèn'}</span>
            </button>
          ))}
        </div>
        {!hien.length && <span className="kmx-sm">Không có mã khớp "{tim}".</span>}
        <div className="kmx-row">
          <span className="kmx-sm">● đang chạy</span>
          {!q && ds.length > 6 && <button type="button" className="kmx-pill sm" onClick={() => setMoHet((v) => !v)}>{moHet ? 'Thu gọn' : `Xem cả ${ds.length} mã`}</button>}
        </div>
      </section>
      <MaLichSu key={chon.raw_lot_id} facilityId={facilityId} rawLotId={chon.raw_lot_id} trangThai={chon.trang_thai} moPhieu hcChon={hcChon} onHcChon={(hc) => onDoi(chon.raw_lot_id, hc)} />
    </>
  )
}

/** Dòng tóm tắt trên màn Lấy: mã sắp chèn đã chèn bao nhiêu; chạm để xem lịch sử */
export function MaLichSuTomTat({ facilityId, rawLotId, ma, onMo }: { facilityId: string; rawLotId: string; ma: string; onMo: () => void }) {
  const { rows, err } = useLichSu(facilityId, rawLotId)
  const t = tomTatMa(rows ?? [])
  return (
    <button type="button" className="kmx-link" style={{ width: '100%', font: 'inherit', textAlign: 'left', cursor: 'pointer', boxSizing: 'border-box' }} onClick={onMo}>
      <span className="kmx-col" style={{ flex: 1 }}>
        <span className="kmx-strong" style={{ fontSize: 13 }}>Lịch sử chèn <span className="kmx-mono">{ma}</span></span>
        <span className="kmx-sm">{err ? err : !rows ? 'Đang tải…' : !rows.length ? 'Mã này chưa chèn lần nào' : `${t.so_lan} lần · ${fmtKg(t.kg)} kg · lần cuối ${fmtDt(t.lan_cuoi)}`}</span>
      </span>
      {I.chev}
    </button>
  )
}

/** Lịch sử mở chồng toàn màn (dùng trên màn Lấy) */
export function MaLichSuSheet({ facilityId, rawLotId, ma, onDong }: { facilityId: string; rawLotId: string; ma: string; onDong: () => void }) {
  const [trangThai, setTrangThai] = useState<RawLotTrangThai | null>(null)
  useEffect(() => { rawLotService.get(rawLotId).then((x) => setTrangThai(x?.trang_thai ?? null)).catch(() => { /* chỉ để hiện nhãn */ }) }, [rawLotId])
  return (
    <div className="kmx-sheet" role="dialog" aria-modal="true" aria-label={`Lịch sử chèn ${ma}`}>
      <div className="kmx">
        <header className="kmx-hd">
          <button type="button" className="kmx-back" aria-label="Đóng, quay lại phiếu đang lấy" onClick={onDong}>{I.back}</button>
          <div className="kmx-hd-txt"><span className="kmx-eyebrow">Lịch sử chèn</span><span className="kmx-title">{ma}</span></div>
        </header>
        <div className="kmx-body"><div className="kmx-inner">
          <MaLichSu facilityId={facilityId} rawLotId={rawLotId} trangThai={trangThai} moPhieu={false} />
          <button type="button" className="kmx-btn" onClick={onDong}>Quay lại phiếu đang lấy</button>
        </div></div>
      </div>
    </div>
  )
}
