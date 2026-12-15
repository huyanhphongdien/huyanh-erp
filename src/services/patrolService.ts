// ============================================================================
// TUẦN TRA BẢO VỆ — mọi truy vấn + nhãn dùng chung cho app bảo vệ (/m/bao-ve) và trang quản lý (/security/patrol)
// Bảng patrol_* và các hàm fn_patrol_*: docs/migrations/patrol_p1.sql
// File: src/services/patrolService.ts
// ============================================================================
import { supabase } from '../lib/supabase'
import { ADMIN_EMAILS } from '../lib/adminAccess'
import { compressImage } from '../lib/imageCompress'
import { vnDayStartTs, vnDayEndTs } from '../utils/dateVN'
import { dichLoiHeThong } from '../utils/dichLoiHeThong'

// ── Nhãn + màu (màu theo quy ước: gold chờ · blue đang làm · green xong · red hỏng) ──
export type RoundStatus = 'pending' | 'in_progress' | 'done' | 'partial' | 'missed' | 'cancelled'
export const PATROL_ROUND_LABELS: Record<RoundStatus, string> = {
  pending: 'Chưa quét', in_progress: 'Đang đi', done: 'Đủ điểm', partial: 'Thiếu điểm', missed: 'Bỏ vòng', cancelled: 'Đã huỷ',
}
export const PATROL_ROUND_COLORS: Record<RoundStatus, string> = {
  pending: 'default', in_progress: 'blue', done: 'green', partial: 'orange', missed: 'red', cancelled: 'default',
}

export type IncidentKind = 'cua_mo' | 'chay_no' | 'nguoi_la' | 'mat_tai_san' | 'thiet_bi_hong' | 'khac'
// Khớp fn_patrol_kind_label trong patrol_p1.sql (chuông + email)
export const PATROL_KIND_LABELS: Record<IncidentKind, string> = {
  cua_mo: 'Cửa mở / khoá hỏng', chay_no: 'Cháy, khói, chập điện', nguoi_la: 'Người lạ / xe lạ',
  mat_tai_san: 'Mất / nghi mất tài sản', thiet_bi_hong: 'Thiết bị hư hỏng', khac: 'Sự cố khác',
}
export type Severity = 'thap' | 'trung_binh' | 'nghiem_trong'
export const SEVERITY_LABELS: Record<Severity, string> = { thap: 'Thấp', trung_binh: 'Trung bình', nghiem_trong: 'Nghiêm trọng' }
export const SEVERITY_COLORS: Record<Severity, string> = { thap: 'default', trung_binh: 'gold', nghiem_trong: 'red' }
export type IncidentStatus = 'moi' | 'dang_xu_ly' | 'da_xu_ly'
export const INCIDENT_STATUS_LABELS: Record<IncidentStatus, string> = { moi: 'Chờ xử lý', dang_xu_ly: 'Đang xử lý', da_xu_ly: 'Đã xử lý' }
export const INCIDENT_STATUS_COLORS: Record<IncidentStatus, string> = { moi: 'gold', dang_xu_ly: 'blue', da_xu_ly: 'green' }
export const DOW_LABELS: Record<number, string> = { 1: 'T2', 2: 'T3', 3: 'T4', 4: 'T5', 5: 'T6', 6: 'T7', 7: 'CN' }

/** Chênh giữa giờ quét (đồng hồ điện thoại) và giờ máy chủ nhận — quá ngưỡng thì đánh dấu "gửi trễ" */
export const GUI_TRE_PHUT = 10
export const guiTre = (s: { scanned_at: string; received_at: string }) =>
  new Date(s.received_at).getTime() - new Date(s.scanned_at).getTime() > GUI_TRE_PHUT * 60_000
export const xongTre = (r: { finished_at: string | null; deadline_at: string }) => !!r.finished_at && r.finished_at > r.deadline_at

const PATROL_ERRORS: Record<string, string> = {
  PATROL_NOT_GUARD: 'Tài khoản này chưa được khai là bảo vệ (hoặc đã tắt). Báo quản lý.',
  PATROL_TEM_SAI: 'Tem này không phải tem tuần tra, hoặc đã được đổi mã.',
  PATROL_KHAC_NHA_MAY: 'Tem này thuộc nhà máy khác.',
  PATROL_NOT_MANAGER: 'Bạn không có quyền quản lý tuần tra.',
}
export function dichLoiTuanTra(e: unknown, fallback = 'Thao tác thất bại'): string {
  const m = (e as { message?: string })?.message || String(e ?? '')
  const code = Object.keys(PATROL_ERRORS).find(k => m.includes(k))
  return code ? PATROL_ERRORS[code] : dichLoiHeThong(e, fallback)
}
/** Lỗi mà gửi lại cũng không qua — không để hàng đợi thử mãi */
export const laLoiVinhVien = (e: unknown) => {
  const m = (e as { message?: string })?.message || String(e ?? '')
  return ['PATROL_TEM_SAI', 'PATROL_KHAC_NHA_MAY'].some(k => m.includes(k))
}

// ── Kiểu ──
export interface Facility { id: string; code: string; name: string; gps_lat: number | null; gps_lng: number | null }
export interface Checkpoint {
  id: string; facility_id: string; code: string; name: string; instructions: string | null; qr_token: string
  latitude: number | null; longitude: number | null; radius_m: number; require_photo: boolean; is_active: boolean; sort_order: number
}
export interface PatrolRoute { id: string; facility_id: string; name: string; is_active: boolean; points: { checkpoint_id: string; seq: number }[] }
export interface Schedule {
  id: string; facility_id: string; route_id: string; name: string
  start_times: string[]; window_minutes: number; days_of_week: number[]; is_active: boolean
}
export interface Round {
  id: string; facility_id: string; name: string; due_at: string; deadline_at: string; status: RoundStatus
  guard_id: string | null; started_at: string | null; finished_at: string | null
  total_points: number; done_points: number; issue_points: number; guard?: { full_name: string } | null
}
export interface Scan {
  id: string; checkpoint_id: string; round_id: string | null; guard_id: string
  scanned_at: string; received_at: string; lat: number | null; lng: number | null; accuracy_m: number | null
  distance_m: number | null; out_of_range: boolean; status: 'ok' | 'issue'; note: string | null; photos: string[]
  method: 'scan' | 'link' | 'manual'
  guard?: { full_name: string } | null; checkpoint?: { code: string; name: string } | null
}
export interface Incident {
  id: string; so: number; facility_id: string; checkpoint_id: string | null; round_id: string | null; scan_id: string | null
  kind: IncidentKind; severity: Severity
  description: string | null; photos: string[]; lat: number | null; lng: number | null
  reported_by: string; reported_at: string; status: IncidentStatus; handled_at: string | null; handle_note: string | null
  checkpoint?: { code: string; name: string } | null; reporter?: { full_name: string } | null; handler?: { full_name: string } | null
}
export interface Guard {
  employee_id: string; facility_id: string; phone: string | null; login_email: string | null; is_active: boolean
  employee?: { full_name: string; status: string } | null
}
export interface Recipient { employee_id: string; facility_id: string | null; send_email: boolean; employee?: { full_name: string; email: string | null } | null }

// ── Điện thoại bảo vệ ──
export interface GuardCheckpoint { id: string; code: string; name: string; instructions: string | null; require_photo: boolean; token_hash: string }
export interface GuardRound {
  id: string; name: string; due_at: string; deadline_at: string; status: RoundStatus
  points: { checkpoint_id: string; scanned_at: string | null }[]
}
export interface GuardState {
  now: string
  guard: { employee_id: string; full_name: string; facility_id: string; facility_name: string }
  checkpoints: GuardCheckpoint[]
  rounds: GuardRound[]
  my_scans: { id: string; checkpoint_id: string; scanned_at: string; status: 'ok' | 'issue'; out_of_range: boolean; distance_m: number | null }[]
  my_incidents: { id: string; so: number; kind: IncidentKind; severity: Severity; status: IncidentStatus; reported_at: string; handle_note: string | null }[]
}
export interface ScanPayload {
  id: string; token: string; scanned_at: string; lat?: number; lng?: number; accuracy?: number
  status: 'ok' | 'issue'; note?: string; photos: string[]; method: 'scan' | 'link' | 'manual'
}
export interface IncidentPayload {
  id: string; checkpoint_id?: string | null; scan_id?: string | null; kind: IncidentKind; severity: Severity
  description?: string; photos: string[]; reported_at: string; lat?: number; lng?: number
}
export interface ScanResult {
  id: string; checkpoint_name: string; distance_m: number | null; out_of_range: boolean
  round_id: string | null; round_name: string | null; done_points: number | null; total_points: number | null
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}

function must<T>(r: { data: T | null; error: unknown }): T {
  if (r.error) throw r.error
  return r.data as T
}

export const patrolService = {
  // ── Chung ──
  me: () => rpc<{ is_manager: boolean; is_guard: boolean; employee_id: string | null }>('fn_patrol_me'),

  /** Ảnh tuần tra: bucket raw-photos (đã mở quyền tải lên cho người đăng nhập), thư mục patrol/. Gửi lại = bỏ qua ảnh đã có. */
  async uploadPhoto(file: Blob, path: string): Promise<string> {
    const nen = await compressImage(new File([file], 'p.jpg', { type: file.type || 'image/jpeg' }), { maxDim: 1280, quality: 0.7 })
    const { error } = await supabase.storage.from('raw-photos').upload(path, nen, { contentType: 'image/jpeg', upsert: false })
    if (error && !/exist|duplicate/i.test(error.message)) throw error
    return supabase.storage.from('raw-photos').getPublicUrl(path).data.publicUrl
  },

  // ── Bảo vệ ──
  guardState: () => rpc<GuardState>('fn_patrol_guard_state'),
  submitScan: (p: ScanPayload) => rpc<ScanResult>('fn_patrol_submit_scan', { p }),
  reportIncident: (p: IncidentPayload) => rpc<{ id: string; so: number }>('fn_patrol_report_incident', { p }),

  // ── Quản lý: theo dõi ──
  refreshRounds: () => rpc<void>('fn_patrol_refresh'),
  async facilities(): Promise<Facility[]> {
    return must(await supabase.from('facilities').select('id, code, name, gps_lat, gps_lng').eq('is_active', true).order('code')) as Facility[]
  },
  async rounds(facilityId: string, from: string, to: string): Promise<Round[]> {
    return must(await supabase.from('patrol_rounds')
      .select('*, guard:employees!patrol_rounds_guard_id_fkey(full_name)')
      .eq('facility_id', facilityId).gte('due_at', vnDayStartTs(from)).lte('due_at', vnDayEndTs(to))
      .order('due_at', { ascending: false }).limit(1000)) as Round[]
  },
  async roundDetail(roundId: string) {
    const [points, scans] = await Promise.all([
      supabase.from('patrol_round_points').select('checkpoint_id, seq, checkpoint:patrol_checkpoints(code, name)').eq('round_id', roundId).order('seq'),
      supabase.from('patrol_scans').select('*, guard:employees!patrol_scans_guard_id_fkey(full_name)').eq('round_id', roundId).order('scanned_at'),
    ])
    return {
      points: must(points) as unknown as { checkpoint_id: string; seq: number; checkpoint: { code: string; name: string } | null }[],
      scans: must(scans) as Scan[],
    }
  },
  /** Lượt quét trong khoảng ngày — cả lượt ngoài lịch */
  async scans(facilityId: string, from: string, to: string): Promise<Scan[]> {
    return must(await supabase.from('patrol_scans')
      .select('*, guard:employees!patrol_scans_guard_id_fkey(full_name), checkpoint:patrol_checkpoints(code, name)')
      .eq('facility_id', facilityId).gte('scanned_at', vnDayStartTs(from)).lte('scanned_at', vnDayEndTs(to))
      .order('scanned_at', { ascending: false }).limit(2000)) as Scan[]
  },
  async incidents(facilityId: string, from: string, to: string): Promise<Incident[]> {
    // Sự cố chưa xử lý luôn hiện dù cũ hơn khoảng ngày đang lọc
    return must(await supabase.from('patrol_incidents')
      .select('*, checkpoint:patrol_checkpoints(code, name), reporter:employees!patrol_incidents_reported_by_fkey(full_name), handler:employees!patrol_incidents_handled_by_fkey(full_name)')
      .eq('facility_id', facilityId)
      .or(`status.neq.da_xu_ly,and(reported_at.gte.${vnDayStartTs(from)},reported_at.lte.${vnDayEndTs(to)})`)
      .order('reported_at', { ascending: false }).limit(500)) as Incident[]
  },
  async incident(id: string): Promise<Incident | null> {
    return must(await supabase.from('patrol_incidents')
      .select('*, checkpoint:patrol_checkpoints(code, name), reporter:employees!patrol_incidents_reported_by_fkey(full_name), handler:employees!patrol_incidents_handled_by_fkey(full_name)')
      .eq('id', id).maybeSingle()) as Incident | null
  },
  async handleIncident(id: string, patch: { status: IncidentStatus; handle_note: string | null }): Promise<void> {
    must(await supabase.from('patrol_incidents').update(patch).eq('id', id).select('id').single())
  },

  // ── Quản lý: thiết lập ──
  async checkpoints(facilityId: string): Promise<Checkpoint[]> {
    return must(await supabase.from('patrol_checkpoints').select('*').eq('facility_id', facilityId).order('sort_order').order('code')) as Checkpoint[]
  },
  async saveCheckpoint(cp: Partial<Checkpoint>): Promise<string> {
    const { id, qr_token: _bo, ...body } = cp
    const r = must(id
      ? await supabase.from('patrol_checkpoints').update(body).eq('id', id).select('id').single()
      : await supabase.from('patrol_checkpoints').insert(body).select('id').single()) as { id: string }
    return r.id
  },
  async deleteCheckpoint(id: string): Promise<void> {
    must(await supabase.from('patrol_checkpoints').delete().eq('id', id))
  },
  async routes(facilityId: string): Promise<PatrolRoute[]> {
    const rows = must(await supabase.from('patrol_routes')
      .select('id, facility_id, name, is_active, points:patrol_route_points(checkpoint_id, seq)')
      .eq('facility_id', facilityId).order('name')) as PatrolRoute[]
    return rows.map(r => ({ ...r, points: [...r.points].sort((a, b) => a.seq - b.seq) }))
  },
  async saveRoute(route: { id?: string; facility_id: string; name: string; is_active: boolean }, checkpointIds: string[]): Promise<void> {
    const { id, ...body } = route
    const saved = must(id
      ? await supabase.from('patrol_routes').update(body).eq('id', id).select('id').single()
      : await supabase.from('patrol_routes').insert(body).select('id').single()) as { id: string }
    // Ghi danh sách mới TRƯỚC rồi mới gỡ điểm thừa: đứt mạng giữa chừng không làm lộ trình trống trơn
    if (checkpointIds.length) {
      must(await supabase.from('patrol_route_points').upsert(checkpointIds.map((c, i) => ({ route_id: saved.id, checkpoint_id: c, seq: i + 1 })), { onConflict: 'route_id,checkpoint_id' }))
    }
    let thua = supabase.from('patrol_route_points').delete().eq('route_id', saved.id)
    if (checkpointIds.length) thua = thua.not('checkpoint_id', 'in', `(${checkpointIds.join(',')})`)
    must(await thua)
  },
  async deleteRoute(id: string): Promise<void> {
    must(await supabase.from('patrol_routes').delete().eq('id', id))
  },
  async schedules(facilityId: string): Promise<Schedule[]> {
    return must(await supabase.from('patrol_schedules').select('*').eq('facility_id', facilityId).order('name')) as Schedule[]
  },
  async saveSchedule(s: Partial<Schedule>): Promise<void> {
    const { id, ...body } = s
    must(id
      ? await supabase.from('patrol_schedules').update(body).eq('id', id).select('id').single()
      : await supabase.from('patrol_schedules').insert(body).select('id').single())
  },
  async deleteSchedule(id: string): Promise<void> {
    must(await supabase.from('patrol_schedules').delete().eq('id', id))
  },

  // ── Quản lý: bảo vệ + người nhận cảnh báo ──
  async guards(): Promise<Guard[]> {
    return must(await supabase.from('patrol_guards').select('*, employee:employees(full_name, status)').order('created_at')) as Guard[]
  },
  async guardAccount(body: {
    action: 'create' | 'reset' | 'set_active'
    full_name?: string; phone?: string; facility_id?: string; employee_id?: string; active?: boolean
  }): Promise<{ login?: string; password?: string; employee_id?: string }> {
    const { data, error } = await supabase.functions.invoke('patrol-guard-account', { body })
    if (error) {
      // Lỗi nghiệp vụ nằm trong thân phản hồi của hàm
      const ctx = (error as { context?: Response }).context
      const msg = ctx ? await ctx.json().then(j => j?.error as string).catch(() => null) : null
      throw new Error(msg || error.message)
    }
    return data
  },
  async setGuardFacility(employeeId: string, facilityId: string): Promise<void> {
    must(await supabase.from('patrol_guards').update({ facility_id: facilityId }).eq('employee_id', employeeId).select('employee_id').single())
  },
  async recipients(): Promise<Recipient[]> {
    return must(await supabase.from('patrol_alert_recipients').select('*, employee:employees(full_name, email)').order('created_at')) as Recipient[]
  },
  async saveRecipient(r: { employee_id: string; facility_id: string | null; send_email: boolean }): Promise<void> {
    must(await supabase.from('patrol_alert_recipients').upsert(r, { onConflict: 'employee_id' }))
  },
  async removeRecipient(employeeId: string): Promise<void> {
    must(await supabase.from('patrol_alert_recipients').delete().eq('employee_id', employeeId))
  },
  /** Chọn người nhận cảnh báo: chỉ người được xem phần quản lý (khớp fn_patrol_recipients: BGĐ, phòng HC-TH, admin) */
  async staff(): Promise<{ id: string; full_name: string; email: string | null }[]> {
    const rows = must(await supabase.from('employees')
      .select('id, full_name, email, department:departments!employees_department_id_fkey(code)')
      .eq('status', 'active').not('user_id', 'is', null).order('full_name')) as unknown as
      { id: string; full_name: string; email: string | null; department: { code: string } | null }[]
    return rows
      .filter(r => ['HAP-BGD', 'HAP-HCTH'].includes(r.department?.code || '') || ADMIN_EMAILS.includes((r.email || '').toLowerCase()))
      .map(({ id, full_name, email }) => ({ id, full_name, email }))
  },
}

export default patrolService
