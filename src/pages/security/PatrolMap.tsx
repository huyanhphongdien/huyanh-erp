// Sơ đồ điểm tuần tra: xanh = đã quét trong khoảng đang xem · đỏ = có bất thường · xám = chưa quét
import { useEffect } from 'react'
import { MapContainer, TileLayer, CircleMarker, Marker, Polyline, Popup, Tooltip, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { Checkpoint, Facility, Scan } from '../../services/patrolService'
import { fmtDateTime, fmtNum } from '../../utils/format'

const TILE = { attribution: '&copy; OpenStreetMap', url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19 }

export interface DiemDuong { so: number; ten: string; lat: number; lng: number }

const soIcon = (so: number) => L.divIcon({
  className: '', iconSize: [26, 26], iconAnchor: [13, 13],
  html: `<div style="width:26px;height:26px;box-sizing:border-box;border-radius:50%;background:#1B4D3E;color:#fff;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;font:700 12px/1 system-ui">${so}</div>`,
})

/** Bản đồ nằm trong Modal: phải đo lại khung sau khi Modal mở xong rồi mới canh vừa các điểm */
function CanhVua({ ll }: { ll: [number, number][] }) {
  const map = useMap()
  const khoa = JSON.stringify(ll)
  useEffect(() => {
    const t = setTimeout(() => { map.invalidateSize(); map.fitBounds(L.latLngBounds(ll).pad(0.2), { maxZoom: 18 }) }, 250)
    return () => clearTimeout(t)
  }, [map, khoa])   // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

/** Lộ trình trên bản đồ: ghim đánh số theo thứ tự đi, nối thẳng từng cặp */
export function RouteMap({ points, height = 260 }: { points: DiemDuong[]; height?: number }) {
  if (!points.length) return null
  const ll = points.map(p => [p.lat, p.lng] as [number, number])
  const dai = ll.slice(1).reduce((s, p, i) => s + L.latLng(ll[i]).distanceTo(p), 0)
  return (
    <div>
      <MapContainer center={ll[0]} zoom={17} style={{ height, borderRadius: 10 }} scrollWheelZoom={false}>
        <TileLayer {...TILE} />
        <CanhVua ll={ll} />
        {ll.length > 1 && <Polyline positions={ll} pathOptions={{ color: '#1B4D3E', weight: 3, dashArray: '6 6' }} />}
        {points.map((p, i) => (
          <Marker key={`${p.so}-${p.lat}-${p.lng}`} position={ll[i]} icon={soIcon(p.so)}>
            <Tooltip direction="top" offset={[0, -12]}>{p.so}. {p.ten}</Tooltip>
          </Marker>
        ))}
      </MapContainer>
      {ll.length > 1 && <div style={{ marginTop: 4, fontSize: 12, color: '#6B7280' }}>Khoảng {fmtNum(Math.round(dai))} m nối thẳng các điểm (đường đi thật dài hơn).</div>}
    </div>
  )
}

export default function PatrolMap({ facility, checkpoints, scans }: { facility: Facility | undefined; checkpoints: Checkpoint[]; scans: Scan[] }) {
  const coToaDo = checkpoints.filter(c => c.is_active && c.latitude != null && c.longitude != null)
  if (!coToaDo.length) return <div style={{ padding: 32, textAlign: 'center', color: '#6B7280' }}>Chưa điểm nào có toạ độ — nhập ở tab Thiết lập để hiện trên sơ đồ.</div>
  const lat = coToaDo.reduce((s, c) => s + c.latitude!, 0) / coToaDo.length
  const lng = coToaDo.reduce((s, c) => s + c.longitude!, 0) / coToaDo.length
  return (
    <>
      <MapContainer key={facility?.id} center={[lat, lng]} zoom={17} style={{ height: 460, borderRadius: 12 }} scrollWheelZoom>
        <TileLayer {...TILE} />
        {coToaDo.map(c => {
          const cua = scans.filter(s => s.checkpoint_id === c.id)   // scans xếp mới nhất trước
          const bat = cua.some(s => s.status === 'issue')
          const mau = bat ? '#B91C1C' : cua.length ? '#15803D' : '#6B7280'
          return (
            <CircleMarker key={c.id} center={[c.latitude!, c.longitude!]} radius={11} pathOptions={{ color: '#fff', weight: 2, fillColor: mau, fillOpacity: 1 }}>
              <Tooltip direction="top" offset={[0, -8]}>{c.code} · {c.name}</Tooltip>
              <Popup>
                <b>{c.code} · {c.name}</b><br />
                {cua.length ? <>{cua.length} lượt quét · gần nhất {fmtDateTime(cua[0].scanned_at)} ({cua[0].guard?.full_name})</> : 'Chưa quét trong khoảng này'}
              </Popup>
            </CircleMarker>
          )
        })}
      </MapContainer>
      <div style={{ marginTop: 8, fontSize: 13, color: '#4B5563', display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <span>🟢 Đã quét</span><span>🔴 Có bất thường</span><span>⚪ Chưa quét</span>
      </div>
    </>
  )
}
