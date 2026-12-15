// ============================================================================
// Hai màn nhập của app bảo vệ: xác nhận tại điểm tuần tra và báo sự cố.
// Ảnh CHỈ chụp tại chỗ (không lấy từ thư viện) — ảnh tuần tra là bằng chứng đã có mặt.
// ============================================================================
import { useEffect, useRef, useState } from 'react'
import {
  PATROL_KIND_LABELS, SEVERITY_LABELS,
  type GuardCheckpoint, type IncidentKind, type Severity,
} from '../../../services/patrolService'

export interface Pos { lat: number; lng: number; accuracy: number }

/** Bắt GPS suốt lúc màn đang mở, giữ vị trí chính xác nhất. */
export function useGps() {
  const [pos, setPos] = useState<Pos | null>(null)
  const [loi, setLoi] = useState<string | null>(null)
  useEffect(() => {
    if (!navigator.geolocation) { setLoi('Máy không hỗ trợ định vị'); return }
    const id = navigator.geolocation.watchPosition(
      p => {
        setLoi(null)
        setPos(cu => (!cu || p.coords.accuracy <= cu.accuracy)
          ? { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }
          : cu)
      },
      e => setLoi(e.code === 1 ? 'Chưa cho phép định vị — bật quyền vị trí cho trình duyệt' : 'Chưa bắt được vị trí'),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 15000 },
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [])
  return { pos, loi }
}

function GpsLine({ pos, loi }: { pos: Pos | null; loi: string | null }) {
  if (pos) return <div className="ops-sm">📍 Đã có vị trí (sai số ±{Math.round(pos.accuracy)} m)</div>
  return <div className={`ops-sm${loi ? ' pt-warn' : ''}`}>📍 {loi || 'Đang lấy vị trí…'}</div>
}

function PhotoRow({ photos, onChange, max = 4 }: { photos: File[]; onChange: (p: File[]) => void; max?: number }) {
  const ref = useRef<HTMLInputElement>(null)
  const [urls, setUrls] = useState<string[]>([])
  useEffect(() => {
    const u = photos.map(f => URL.createObjectURL(f))
    setUrls(u)
    return () => u.forEach(x => URL.revokeObjectURL(x))
  }, [photos])
  return (
    <div className="pt-photos">
      {urls.map((u, i) => (
        <div key={u} className="pt-thumb">
          <img src={u} alt={`Ảnh ${i + 1}`} />
          <button type="button" aria-label={`Bỏ ảnh ${i + 1}`} onClick={() => onChange(photos.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      {photos.length < max && (
        <button type="button" className="pt-add" onClick={() => ref.current?.click()}>
          <span>📷</span>Chụp ảnh
        </button>
      )}
      <input ref={ref} type="file" accept="image/*" capture="environment" hidden
        onChange={e => {
          const f = e.target.files?.[0]
          if (f) onChange([...photos, f])
          e.target.value = ''
        }} />
    </div>
  )
}

export function PointForm({ checkpoint, roundName, busy, onOk, onIssue }: {
  checkpoint: GuardCheckpoint
  roundName: string | null
  busy: boolean
  onOk: (v: { note: string; photos: File[]; pos: Pos | null }) => void
  onIssue: (v: { photos: File[]; pos: Pos | null }) => void
}) {
  const { pos, loi } = useGps()
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<File[]>([])
  const thieuAnh = checkpoint.require_photo && photos.length === 0
  return (
    <>
      <div className="ops-card tint">
        <div className="ops-lbl">{roundName || 'Ngoài lịch tuần tra'}</div>
        <div className="ops-mid">{checkpoint.code} · {checkpoint.name}</div>
        {checkpoint.instructions && <div className="pt-instr">{checkpoint.instructions}</div>}
        <GpsLine pos={pos} loi={loi} />
      </div>
      <div className="ops-card">
        <div className="ops-lbl">Ảnh tại điểm {checkpoint.require_photo ? '(bắt buộc)' : '(không bắt buộc)'}</div>
        <PhotoRow photos={photos} onChange={setPhotos} />
        <label className="ops-lbl" htmlFor="pt-note">Ghi chú</label>
        <textarea id="pt-note" className="pt-input" rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Không bắt buộc" />
      </div>
      <button type="button" className="ops-btn l pt-big" disabled={busy || thieuAnh} onClick={() => onOk({ note, photos, pos })}>
        {thieuAnh ? 'Chụp ảnh để xác nhận' : busy ? 'Đang ghi…' : '✓ Bình thường'}
      </button>
      <button type="button" className="ops-btn o pt-danger" disabled={busy} onClick={() => onIssue({ photos, pos })}>
        ⚠ Có bất thường — báo sự cố
      </button>
    </>
  )
}

export function IncidentForm({ checkpoint, checkpoints, initialPhotos, busy, onSubmit }: {
  /** điểm đang đứng; null = báo từ màn chính (cho chọn điểm) */
  checkpoint: GuardCheckpoint | null
  checkpoints: GuardCheckpoint[]
  initialPhotos: File[]
  busy: boolean
  onSubmit: (v: { kind: IncidentKind; severity: Severity; description: string; photos: File[]; checkpoint_id: string | null; pos: Pos | null }) => void
}) {
  const { pos, loi } = useGps()
  const [kind, setKind] = useState<IncidentKind | null>(null)
  const [severity, setSeverity] = useState<Severity>('trung_binh')
  const [description, setDescription] = useState('')
  const [photos, setPhotos] = useState<File[]>(initialPhotos)
  const [cpId, setCpId] = useState('')
  const thieu = !kind ? 'Chọn loại sự cố' : photos.length === 0 && !description.trim() ? 'Chụp ảnh hoặc mô tả' : null
  return (
    <>
      <div className="ops-card">
        {checkpoint
          ? <><div className="ops-lbl">Tại điểm</div><div className="ops-mid">{checkpoint.code} · {checkpoint.name}</div></>
          : <>
              <label className="ops-lbl" htmlFor="pt-cp">Ở đâu</label>
              <select id="pt-cp" className="pt-input" value={cpId} onChange={e => setCpId(e.target.value)}>
                <option value="">Chỗ khác (ghi trong mô tả)</option>
                {checkpoints.map(c => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
              </select>
            </>}
        <GpsLine pos={pos} loi={loi} />
      </div>
      <div className="ops-card">
        <div className="ops-lbl">Loại sự cố</div>
        <div className="pt-chips">
          {(Object.keys(PATROL_KIND_LABELS) as IncidentKind[]).map(k => (
            <button key={k} type="button" aria-pressed={kind === k} className={`pt-chip${kind === k ? ' on' : ''}`} onClick={() => setKind(k)}>
              {PATROL_KIND_LABELS[k]}
            </button>
          ))}
        </div>
        <div className="ops-lbl">Mức độ</div>
        <div className="pt-seg">
          {(Object.keys(SEVERITY_LABELS) as Severity[]).map(s => (
            <button key={s} type="button" aria-pressed={severity === s} className={`${severity === s ? 'on ' : ''}${s}`} onClick={() => setSeverity(s)}>
              {SEVERITY_LABELS[s]}
            </button>
          ))}
        </div>
        <label className="ops-lbl" htmlFor="pt-desc">Mô tả</label>
        <textarea id="pt-desc" className="pt-input" rows={3} value={description} onChange={e => setDescription(e.target.value)} placeholder="Thấy gì, đã làm gì" />
        <div className="ops-lbl">Ảnh hiện trường</div>
        <PhotoRow photos={photos} onChange={setPhotos} />
      </div>
      <button type="button" className="ops-btn r pt-big" disabled={busy || !!thieu}
        onClick={() => kind && onSubmit({ kind, severity, description, photos, checkpoint_id: checkpoint?.id ?? (cpId || null), pos })}>
        {thieu || (busy ? 'Đang gửi…' : 'Gửi báo cáo sự cố')}
      </button>
    </>
  )
}
