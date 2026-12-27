// ============================================================================
// GIÁM SÁT LÒ ĐỐT / APRON — đọc số do máy đọc PLC trong mạng nội bộ (apps/lo-monitor) đẩy lên.
// ERP CHỈ ĐỌC: cố ý không có hàm nào gửi lệnh xuống PLC — điều khiển (nếu có) chỉ làm tại chỗ, trong mạng nhà máy.
// Bảng + hàm: docs/migrations/lo_monitor_p1.sql. Quyền xem: fn_lo_is_viewer (BGĐ + minhld) — luật ở DB.
// File: src/services/loMonitorService.ts
// ============================================================================
import { supabase } from '../lib/supabase'

export const LO_SITE = 'lo-pd'
/** Quá số giây này không nhận số mới → coi là mất tín hiệu (máy đọc tắt / mất mạng / mất Internet) */
export const LO_STALE_SEC = 20

export interface LoTag {
  key: string
  ten: string
  nhom: string
  dv: string
  chuaRo: boolean
  quat?: string
  vai?: 'do' | 'cai' | 'onoff'
  bool: boolean
  thietBi: 'plc' | 'dien'
  /** chỉ số trực tiếp, máy đọc không ghi lịch sử (cos φ từng pha, số giờ đã đếm…) → không đưa vào biểu đồ */
  khongLuu?: boolean
  /** số chữ số lẻ khi hiện (máy đọc gửi kèm; thiếu thì 1) */
  tp?: number
}
export interface LoQuat { id: string; nhan: string; chac: boolean }
export interface LoDevice { ten: string; ok: boolean; lastOk: string | null; error: string | null }

/** Địa chỉ IPv4 (kèm cổng nếu có) — trang ERP nằm trên Internet nên KHÔNG được in địa chỉ mạng nội bộ nhà máy. */
const IP_RE = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g

/**
 * Lỗi thô máy đọc gửi lên (vd "connect ECONNREFUSED <địa chỉ>:502", "quá thời gian kết nối") → câu tiếng Việt cho người xem.
 * Không bao giờ trả về địa chỉ IP / cổng / tên biến cấu hình. Dùng chung cho PLC lò và đồng hồ điện nên không gọi tên thiết bị.
 */
export function loiThietBi(raw: string | null | undefined): string {
  if (!raw) return 'không rõ nguyên nhân'
  const s = raw.toLowerCase()
  if (s.includes('econnrefused')) return 'thiết bị từ chối kết nối (cổng đọc số đang đóng, hoặc địa chỉ của thiết bị đang bị máy khác chiếm)'
  if (s.includes('etimedout') || s.includes('quá thời gian')) return 'thiết bị không phản hồi (mất mạng, mất nguồn tủ điện hoặc lỏng dây mạng)'
  if (s.includes('ehostunreach') || s.includes('enetunreach') || s.includes('enotfound')) return 'không tới được mạng của thiết bị'
  if (s.includes('econnreset') || s.includes('epipe') || s.includes('mất kết nối') || s.includes('đã đóng kết nối')) return 'kết nối bị ngắt giữa chừng'
  if (s.includes('không trả lời')) return 'thiết bị không trả lời lệnh đọc'
  if (s.includes('chưa khai địa chỉ')) return 'máy đọc chưa được khai địa chỉ thiết bị'
  if (s.includes('khung trả lời hỏng') || s.includes('lệch mã')) return 'dữ liệu trả về bị lỗi'
  const sach = raw.replace(IP_RE, '').replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').replace(/[\s:,-]+$/, '').trim()
  return sach || 'không rõ nguyên nhân'
}
export interface LoLive {
  site: string
  ten: string | null
  vals: Record<string, number | boolean | null>
  devices: Record<string, LoDevice>
  meta: { tags: LoTag[]; quat: LoQuat[] } | null
  read_at: string | null
  received_at: string
}
export interface LoHistPoint { t: string; v: Record<string, number> }

export interface LoViewer {
  employee_id: string
  full_name: string
  department: string | null
  chuc_vu: string | null
  has_login: boolean
  active?: boolean
  added_by?: string
  added_at?: string
}
export interface LoViewerLog { action: 'cap' | 'thu'; employee_name: string | null; by_email: string; at: string }

export const loMonitorService = {
  /** viewer = được xem; admin = được cấp/thu quyền (chỉ minhld — luật ở fn_lo_is_admin) */
  async me(): Promise<{ viewer: boolean; admin: boolean }> {
    const { data, error } = await supabase.rpc('fn_lo_me')
    if (error) throw error
    const d = (data ?? {}) as { viewer?: boolean; admin?: boolean }
    return { viewer: !!d.viewer, admin: !!d.admin }
  },

  // ── Phân quyền (chỉ minhld; DB tự chặn người khác) ──
  async viewers(): Promise<LoViewer[]> {
    const { data, error } = await supabase.rpc('fn_lo_viewers')
    if (error) throw error
    return (data ?? []) as LoViewer[]
  },
  async viewerLog(limit = 50): Promise<LoViewerLog[]> {
    const { data, error } = await supabase.rpc('fn_lo_viewer_log', { p_limit: limit })
    if (error) throw error
    return (data ?? []) as LoViewerLog[]
  },
  async setViewer(employeeId: string, allow: boolean): Promise<void> {
    const { error } = await supabase.rpc('fn_lo_viewer_set', { p_employee_id: employeeId, p_allow: allow })
    if (error) throw error
  },
  async searchEmployees(q: string): Promise<LoViewer[]> {
    const { data, error } = await supabase.rpc('fn_lo_employee_search', { p_q: q })
    if (error) throw error
    return (data ?? []) as LoViewer[]
  },

  async live(site = LO_SITE): Promise<LoLive | null> {
    const { data, error } = await supabase
      .from('lo_monitor_live')
      .select('site, ten, vals, devices, meta, read_at, received_at')
      .eq('site', site)
      .maybeSingle()
    if (error) throw error
    return data as LoLive | null
  },

  /** Lịch sử gom theo khoảng bucketSec (trung bình), chỉ các thẻ keys. Tối đa 32 ngày một lần hỏi. */
  async history(fromIso: string, toIso: string, keys: string[], bucketSec: number, site = LO_SITE): Promise<LoHistPoint[]> {
    const { data, error } = await supabase.rpc('fn_lo_history', {
      p_site: site, p_from: fromIso, p_to: toIso, p_keys: keys, p_bucket_sec: bucketSec,
    })
    if (error) throw error
    return (data ?? []) as LoHistPoint[]
  },
}

/** Nhóm thẻ → tiêu đề khối trên màn */
export const LO_NHOM_LABELS: Record<string, string> = {
  lo: 'Lò đốt', van1: 'Van F1', van2: 'Van F2', van3: 'Van F3', van4: 'Van F4', apron: 'Apron (băng tải)',
  dao: 'Dao bay', mix: 'Máy Mix', dien: 'Trạm điện', quat: 'Quạt', tt: 'Trạng thái', dien3pha: 'Điện 3 pha',
}
