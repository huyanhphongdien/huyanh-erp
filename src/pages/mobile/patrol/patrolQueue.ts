// ============================================================================
// Hàng đợi tuần tra trên điện thoại (IndexedDB) — ghi vào máy trước, gửi sau.
// Mất sóng ở góc nhà máy vẫn quét được; có mạng thì tự gửi theo đúng thứ tự (lượt quét trước, sự cố sau).
// Mỗi mục gắn `owner` (mã nhân viên): máy dùng chung không gửi lượt của người này dưới tên người khác.
// ============================================================================
import {
  patrolService, laLoiVinhVien, dichLoiTuanTra,
  type ScanPayload, type IncidentPayload, type ScanResult,
} from '../../../services/patrolService'

export interface QueueItem {
  key: string
  type: 'scan' | 'incident'
  owner: string
  facility_id: string
  createdAt: number
  payload: ScanPayload | IncidentPayload
  photos: Blob[]
  uploaded: string[]
  /** để vẽ "chờ gửi" trên danh sách điểm */
  checkpoint_id?: string | null
  label: string
  /** lỗi gửi lại cũng không qua — chờ người dùng xoá */
  error?: string
}

const DB_NAME = 'huyanh-patrol'
const STORE = 'queue'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: 'key' }) }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const req = op(tx.objectStore(STORE))
    tx.oncomplete = () => { resolve(req.result); db.close() }
    tx.onerror = () => { reject(tx.error); db.close() }
    tx.onabort = () => { reject(tx.error); db.close() }
  })
}

export async function queueList(owner: string): Promise<QueueItem[]> {
  const all = await run<QueueItem[]>('readonly', s => s.getAll() as IDBRequest<QueueItem[]>)
  return all.filter(i => i.owner === owner).sort((a, b) => a.createdAt - b.createdAt)
}
export const queuePut = (item: QueueItem) => run('readwrite', s => s.put(item))
export const queueRemove = (key: string) => run('readwrite', s => s.delete(key))

export interface FlushOutcome { sent: ScanResult[]; incidents: number; error?: string }

let dangGui: Promise<FlushOutcome> | null = null

async function gui(owner: string): Promise<FlushOutcome> {
  const out: FlushOutcome = { sent: [], incidents: 0 }
  for (const item of await queueList(owner)) {
    if (item.error) continue
    try {
      const thang = new Date(item.createdAt).toLocaleDateString('sv-SE').slice(0, 7)
      for (let i = item.uploaded.length; i < item.photos.length; i++) {
        const url = await patrolService.uploadPhoto(item.photos[i], `patrol/${item.facility_id}/${thang}/${item.key}/${i}.jpg`)
        item.uploaded.push(url)
        await queuePut(item)
      }
      const payload = { ...item.payload, photos: item.uploaded }
      if (item.type === 'scan') out.sent.push(await patrolService.submitScan(payload as ScanPayload))
      else { await patrolService.reportIncident(payload as IncidentPayload); out.incidents++ }
      await queueRemove(item.key)
    } catch (e) {
      if (laLoiVinhVien(e)) {
        item.error = dichLoiTuanTra(e)
        await queuePut(item)
        out.error = item.error
        continue
      }
      // mạng / phiên đăng nhập: dừng, giữ nguyên thứ tự để lần sau gửi tiếp
      out.error = dichLoiTuanTra(e, 'Chưa gửi được')
      break
    }
  }
  return out
}

/** Gửi hết hàng đợi. Đang gửi dở thì chờ lượt đó rồi gửi tiếp phần mới xếp vào. */
export async function queueFlush(owner: string): Promise<FlushOutcome> {
  while (dangGui) await dangGui.catch(() => undefined)
  dangGui = gui(owner)
  try { return await dangGui } finally { dangGui = null }
}
