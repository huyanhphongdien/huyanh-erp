// Đọc tệp xuất từ Google My Maps (KML / KMZ) và ghép ghim vào sổ điểm tuần tra.
import PizZip from 'pizzip'
import type { Checkpoint } from '../services/patrolService'

export interface Ghim { ten: string; lat: number; lng: number }
export interface TepBanDo { tenBanDo: string; ghim: Ghim[] }
/** `cu` = điểm trùng tên đã có trong sổ (chỉ cập nhật vị trí); không có = điểm mới */
export interface DongNhap extends Ghim { code: string; sort_order: number; cu?: Checkpoint }

/** Số lớn nhất trong các mã D01, D02… (không đếm số dòng — xoá điểm giữa chừng là trùng mã) */
const soLonNhat = (rows: Checkpoint[]) => Math.max(0, ...rows.map(c => +(c.code.match(/^D(\d+)$/)?.[1] ?? 0)))
const ma = (so: number) => `D${String(so).padStart(2, '0')}`
export const maTiepTheo = (rows: Checkpoint[]) => ma(soLonNhat(rows) + 1)
export const thuTuTiepTheo = (rows: Checkpoint[]) => Math.max(0, ...rows.map(c => c.sort_order)) + 1

const chu = (el: Element | undefined, tag: string) => el?.getElementsByTagName(tag)[0]?.textContent?.trim() ?? ''

export function docKml(xml: string): TepBanDo {
  const d = new DOMParser().parseFromString(xml, 'application/xml')
  if (d.getElementsByTagName('parsererror').length || !d.getElementsByTagName('kml').length) throw new Error('Tệp không phải KML/KMZ')
  const ghim = Array.from(d.getElementsByTagName('Placemark')).flatMap(p => {
    const diem = p.getElementsByTagName('Point')[0]   // bỏ qua đường vẽ, vùng vẽ
    if (!diem) return []
    const [lng, lat] = chu(diem, 'coordinates').split(',').map(Number)   // KML ghi kinh độ trước
    const hopLe = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    return hopLe ? [{ ten: chu(p, 'name').normalize('NFC'), lat, lng }] : []
  })
  const goc = d.getElementsByTagName('Document')[0]
  const tenBanDo = Array.from(goc?.children ?? []).find(x => x.tagName === 'name')?.textContent?.trim() ?? ''
  return { tenBanDo, ghim }
}

export async function docTepBanDo(file: File): Promise<TepBanDo> {
  const buf = await file.arrayBuffer()
  const [a, b] = new Uint8Array(buf.slice(0, 2))
  if (a !== 0x50 || b !== 0x4b) return docKml(new TextDecoder().decode(buf))
  const kml = new PizZip(buf).file(/\.kml$/i)[0]   // KMZ = tệp nén chứa doc.kml
  if (!kml) throw new Error('Trong tệp KMZ không có bản đồ')
  return docKml(kml.asText())
}

/** Ghép theo TÊN nên nhập lại cùng bản đồ không sinh điểm đúp; mỗi điểm cũ chỉ khớp một ghim */
export function ghepDiem(ghim: Ghim[], daCo: Checkpoint[]): DongNhap[] {
  const dung = new Set<string>()
  let so = soLonNhat(daCo)
  let thuTu = thuTuTiepTheo(daCo) - 1
  return ghim.map((g, i) => {
    const ten = g.ten || `Điểm ${i + 1}`
    const cu = daCo.find(c => !dung.has(c.id) && c.name.trim().normalize('NFC').toLowerCase() === ten.toLowerCase())
    if (cu) { dung.add(cu.id); return { ...g, ten, cu, code: cu.code, sort_order: cu.sort_order } }
    return { ...g, ten, code: ma(++so), sort_order: ++thuTu }
  })
}
