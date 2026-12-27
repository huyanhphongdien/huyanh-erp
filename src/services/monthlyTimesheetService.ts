// ============================================================================
// MONTHLY TIMESHEET SERVICE
// File: src/services/monthlyTimesheetService.ts
// ============================================================================
// Lấy dữ liệu bảng chấm công tháng cho 1 phòng ban hoặc tất cả
// Output: mảng nhân viên, mỗi NV có mảng 31 ngày với ký hiệu + chi tiết
// ============================================================================

import { supabase } from '../lib/supabase'

// ============================================================================
// MÁY CHẤM CÔNG KHUÔN MẶT (25/12/2026)
// ============================================================================

/**
 * Bộ phận chấm công bằng MÁY CHẤM CÔNG → ngày bắt đầu có dữ liệu máy trên ERP.
 * Ngày TRƯỚC mốc: ERP chưa nối máy nên không có dữ liệu → ô trống, KHÔNG tính vắng (owner duyệt 25/12/2026).
 */
export const CHAM_MAY_BAT_DAU: Record<string, string> = {
  'HAP-SX': '2026-12-25',
}

/** Lượt do máy tính nhà máy nạp từ máy chấm công: attendance.check_in_device bắt đầu bằng 'mcc|'. */
export function laLuotMayChamCong(device: string | null | undefined): boolean {
  return (device || '').startsWith('mcc|')
}

// ============================================================================
// TYPES
// ============================================================================

/** Ký hiệu chấm công 1 ngày */
export type DaySymbol =
  | 'S'    // Ca sáng/ngày (SHORT_1, LONG_DAY)
  | 'Đ'    // Ca đêm (SHORT_3, LONG_NIGHT)
  | 'C2'   // Ca chiều (SHORT_2)
  | 'HC'   // Hành chính (ADMIN_PROD, ADMIN_OFFICE)
  | 'P'    // Nghỉ phép (approved leave)
  | 'CT'   // ★ Công tác (business_trip)
  | '2ca'  // ★ 2 ca trong ngày
  | 'L'    // ★ Nghỉ lễ (public holiday — 1 công, không đi làm)
  | 'X'    // Vắng không phép
  | 'V'    // ★ Máy chấm công: đã vào, CHƯA chốt ca (chờ lượt ra / ca trưởng xác nhận) — 0 công
  | '—'    // Chưa tới ngày / CN
  | ''     // Trống (không có data — gồm ngày trước khi bộ phận bắt đầu chấm bằng máy)

/** Chi tiết 1 ngày của 1 NV */
export interface DayDetail {
  date: string              // "2026-03-01"
  symbol: DaySymbol
  shiftCode: string | null  // "SHORT_1", "LONG_NIGHT"...
  shiftName: string | null
  checkIn: string | null    // ISO string
  checkOut: string | null
  workingMinutes: number
  overtimeMinutes: number
  lateMinutes: number
  earlyLeaveMinutes: number
  status: string            // "present", "late", "early_leave"...
  autoCheckout: boolean
  isWeekend: boolean        // CN
  isLeave: boolean          // Nghỉ phép
  isBusinessTrip: boolean   // ★ Công tác
  isHoliday: boolean        // ★ Ngày lễ VN (theo VN_PUBLIC_HOLIDAYS)
  holidayName: string | null  // VD: "Giải phóng miền Nam"
  leaveType: string | null  // "annual", "sick"...
  crossesMidnight: boolean
  // ★ Multi-shift support
  shiftCount: number        // Số ca trong ngày (1, 2...)
  dayWorkUnits: number      // Tổng công trong ngày (1.0, 2.0...)
  allShiftNames: string[]   // ["Ca sáng", "Ca đêm"]
  allShiftWorkUnits: number[]  // [1.0, 1.5] — work_units chuẩn của từng ca từ shifts table
  beforeDataStart?: boolean // ★ Ngày trước khi bộ phận bắt đầu chấm bằng máy (CHAM_MAY_BAT_DAU) — chưa có dữ liệu
  ghiChuMay?: string | null // ★ Lượt máy chấm công: lời giải thích của lớp xếp ca (attendance.notes) — vì sao chốt / vì sao chờ
}

/** Tổng hợp 1 NV trong tháng */
export interface EmployeeMonthlySummary {
  employeeId: string
  employeeCode: string
  fullName: string
  departmentName: string
  /** Kíp (shift_teams) người này thuộc trong tháng — vd 2 kíp ngày/đêm của Bộ phận Sản xuất. null = chưa xếp kíp. */
  kip: { id: string; code: string; name: string; sortOrder: number } | null
  days: DayDetail[]         // 28-31 phần tử
  // Tổng hợp
  totalWorkDays: number     // Số ngày đi làm (count)
  totalCong: number         // Tổng công = SUM(work_units), e.g. 28.5
  totalWorkingHours: number // Tổng giờ làm
  totalOvertimeHours: number
  totalLateDays: number     // Số lần trễ
  totalEarlyDays: number    // Số lần về sớm
  totalAbsentDays: number   // Vắng không phép
  totalLeaveDays: number    // Nghỉ phép
  totalBusinessTripDays: number  // ★ Công tác
  totalHolidayDays: number  // ★ Số ngày lễ trong tháng (chỉ tính ngày NV không đi làm; đi làm lễ vẫn count vào totalCong qua shift symbol)
}

/** Kết quả bảng chấm công tháng */
export interface MonthlyTimesheetData {
  month: number
  year: number
  departmentId: string | null
  departmentName: string
  daysInMonth: number
  employees: EmployeeMonthlySummary[]
  generatedAt: string
}

// ============================================================================
// SHIFT CODE → SYMBOL MAPPING
// ============================================================================

function shiftToSymbol(shiftCode: string | null): DaySymbol {
  if (!shiftCode) return 'HC'
  switch (shiftCode) {
    case 'SHORT_1':
    case 'LONG_DAY':
      return 'S'
    case 'SHORT_2':
      return 'C2'
    case 'SHORT_3':
    case 'LONG_NIGHT':
      return 'Đ'
    case 'ADMIN_PROD':
    case 'ADMIN_OFFICE':
      return 'HC'
    default:
      return 'HC'
  }
}

// ============================================================================
// VIP EMAILS — ẩn khỏi bảng chấm công (BGĐ)
// ============================================================================

const VIP_EMAILS = ['huylv@huyanhrubber.com', 'thuyht@huyanhrubber.com', 'trunglxh@huyanhrubber.com']

// ============================================================================
// NGÀY LỄ VN — quy tắc Huy Anh: lễ 1 công, đi làm lễ vẫn 1 công + được nghỉ bù
// ----------------------------------------------------------------------------
// Khi đổi năm: thêm entry mới ở đây. Nếu sau này muốn admin tự sửa → chuyển
// sang bảng `public_holidays` ở DB (Phương án 2/3 trong MULTITAB plan).
// ============================================================================

const VN_PUBLIC_HOLIDAYS: Record<string, string> = {
  // 2025
  '2025-01-01': 'Tết Dương lịch',
  '2025-01-28': 'Tết Âm lịch (29 tháng chạp)',
  '2025-01-29': 'Tết Âm lịch (mùng 1)',
  '2025-01-30': 'Tết Âm lịch (mùng 2)',
  '2025-01-31': 'Tết Âm lịch (mùng 3)',
  '2025-02-03': 'Tết Âm lịch (mùng 6 — bù)',
  '2025-04-07': 'Giỗ Tổ Hùng Vương',
  '2025-04-30': 'Giải phóng miền Nam',
  '2025-05-01': 'Quốc tế Lao động',
  '2025-09-01': 'Quốc khánh (bù)',
  '2025-09-02': 'Quốc khánh',
  // 2026 — kiểm tra lại theo nghị định trước Tết
  '2026-01-01': 'Tết Dương lịch',
  '2026-02-16': 'Tết Âm lịch (giao thừa)',
  '2026-02-17': 'Tết Âm lịch (mùng 1)',
  '2026-02-18': 'Tết Âm lịch (mùng 2)',
  '2026-02-19': 'Tết Âm lịch (mùng 3)',
  '2026-02-20': 'Tết Âm lịch (mùng 4)',
  '2026-04-26': 'Giỗ Tổ Hùng Vương',
  '2026-04-30': 'Giải phóng miền Nam',
  '2026-05-01': 'Quốc tế Lao động',
  '2026-09-02': 'Quốc khánh',
}

function getHolidayName(dateStr: string): string | null {
  return VN_PUBLIC_HOLIDAYS[dateStr] || null
}

// ============================================================================
// SERVICE
// ============================================================================

export const monthlyTimesheetService = {

  /**
   * Lấy bảng chấm công tháng
   */
  async getMonthlyTimesheet(
    year: number,
    month: number,
    departmentId?: string | null
  ): Promise<MonthlyTimesheetData> {
    const daysInMonth = new Date(year, month, 0).getDate()
    const startDate = `${year}-${String(month).padStart(2, '0')}-01`
    const endDate = `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`

    // ① Lấy danh sách nhân viên
    let empQuery = supabase
      .from('employees')
      .select('id, code, full_name, email, department_id, department:departments!employees_department_id_fkey(id, name, code)')
      .eq('status', 'active')
      .order('full_name')

    if (departmentId) {
      empQuery = empQuery.eq('department_id', departmentId)
    }

    const { data: rawEmployees, error: empError } = await empQuery
    if (empError) throw empError

    // Lọc bỏ BGĐ (VIP emails)
    const employees = (rawEmployees || []).filter(
      e => !VIP_EMAILS.includes((e.email || '').toLowerCase())
    )

    // ② Lấy attendance records trong tháng
    const empIds = employees.map(e => e.id)
    if (empIds.length === 0) {
      return {
        month, year,
        departmentId: departmentId || null,
        departmentName: 'Tất cả',
        daysInMonth,
        employees: [],
        generatedAt: new Date().toISOString(),
      }
    }

    const { data: attendances, error: attError } = await supabase
      .from('attendance')
      .select(`
        id, employee_id, date, check_in_time, check_out_time,
        working_minutes, overtime_minutes, late_minutes, early_leave_minutes,
        status, auto_checkout, shift_id, work_units, check_in_device, notes,
        shift:shifts!attendance_shift_id_fkey(code, name, crosses_midnight, work_units)
      `)
      .in('employee_id', empIds)
      .gte('date', startDate)
      .lte('date', endDate)
      .order('date')

    if (attError) throw attError

    // ③ Lấy nghỉ phép approved trong tháng
    // ATT-A2 fix: schema thật chỉ có leave_type_id (UUID FK), không phải leave_type (string)
    // Cần JOIN với leave_types để lấy tên loại phép
    let leaveRecords: any[] = []
    try {
      const { data: leaves } = await supabase
        .from('leave_requests')
        .select('employee_id, start_date, end_date, leave_type_id, status, leave_type:leave_types!leave_requests_leave_type_id_fkey(code, name)')
        .in('employee_id', empIds)
        .eq('status', 'approved')
        .lte('start_date', endDate)
        .gte('end_date', startDate)

      // Flatten leave_type để giữ shape cũ {leave_type: 'string'}
      leaveRecords = (leaves || []).map((l: any) => {
        const lt = Array.isArray(l.leave_type) ? l.leave_type[0] : l.leave_type
        return {
          ...l,
          leave_type: lt?.name || lt?.code || null,
          leave_type_obj: lt,
        }
      })
    } catch {
      // Table might not exist yet
    }

    // ③b Kíp của từng NV trong tháng (shift_team_members có hiệu lực giao với tháng; nhiều dòng → lấy dòng mới nhất).
    //     Chỉ để lọc / ghi tên kíp — lỗi thì bảng công vẫn hiện bình thường, chỉ không có kíp.
    const kipTheoNV = new Map<string, { id: string; code: string; name: string; sortOrder: number; tu: string }>()
    try {
      const { data: kipRows } = await supabase
        .from('shift_team_members')
        .select('employee_id, effective_from, team:shift_teams!shift_team_members_team_id_fkey(id, code, name, sort_order, is_active)')
        .in('employee_id', empIds)
        .lte('effective_from', endDate)
        .or(`effective_to.is.null,effective_to.gte.${startDate}`)
      for (const r of (kipRows || []) as any[]) {
        const t = Array.isArray(r.team) ? r.team[0] : r.team
        if (!t || t.is_active === false) continue
        const cu = kipTheoNV.get(r.employee_id)
        if (cu && cu.tu >= r.effective_from) continue
        kipTheoNV.set(r.employee_id, { id: t.id, code: t.code, name: t.name, sortOrder: t.sort_order ?? 0, tu: r.effective_from })
      }
    } catch {
      // bảng kíp lỗi → bỏ qua
    }

    // ④ Build data cho từng NV
    const result: EmployeeMonthlySummary[] = []

    for (const emp of employees || []) {
      const dept = Array.isArray(emp.department) ? emp.department[0] : emp.department
      // ★ Bộ phận chấm bằng máy: ngày trước mốc bắt đầu = chưa có dữ liệu (không tính vắng)
      const batDau = dept?.code ? CHAM_MAY_BAT_DAU[dept.code] : undefined
      const empAttendances = (attendances || []).filter(a => a.employee_id === emp.id)
      const empLeaves = leaveRecords.filter(l => l.employee_id === emp.id)

      // Build 1-31 days
      const days: DayDetail[] = []
      let totalWorkDays = 0
      let totalCong = 0       // SUM(work_units)
      let totalWorkingMins = 0
      let totalOTMins = 0
      let totalLateDays = 0
      let totalEarlyDays = 0
      let totalAbsentDays = 0
      let totalLeaveDays = 0
      let totalBusinessTripDays = 0
      let totalHolidayDays = 0

      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`
        const dateObj = new Date(dateStr + 'T00:00:00+07:00')
        const dayOfWeek = dateObj.getDay() // 0=CN
        const isWeekend = dayOfWeek === 0
        const isFuture = new Date(dateStr + 'T23:59:59+07:00') > new Date()
        const holidayName = getHolidayName(dateStr)
        const isHoliday = !!holidayName

        // Check nghỉ phép
        const leave = empLeaves.find(l =>
          dateStr >= l.start_date && dateStr <= l.end_date
        )
        const isLeave = !!leave

        // Tìm attendance records cho ngày này
        // ★ Hỗ trợ multi-shift: NV có thể đi 2 ca/ngày (VD: Ca 1 + Ca 3 = 2.0 công)
        const dayAtts = empAttendances.filter(a => a.date === dateStr)
        // ★ Lượt máy chấm công CHƯA chốt ca (shift_id NULL): đã vào chờ lượt ra, hoặc chỉ có lượt ra (thiếu lượt vào)
        //   chờ ca trưởng xác nhận → hiện 'V', 0 công, không tính vắng. Lượt app không ca giữ như cũ (HC).
        const laMay = (a: any) => laLuotMayChamCong(a.check_in_device)
        const chuaChot = dayAtts.filter(a => (a.check_in_time || a.check_out_time) && !a.shift_id && laMay(a))
        // Dòng máy đã có ca mà thiếu giờ vào (ca trưởng xác nhận ca theo lịch kíp) vẫn là một ca đi làm; dòng máy có ca mà
        // KHÔNG có giờ nào = ngày không quẹt lượt nào đã được xác nhận theo luật 7 (đã nhắc + xác nhận ca / ảnh phiếu Giám đốc)
        const validAtts = dayAtts.filter(a =>
          (a.check_in_time || (laMay(a) && a.shift_id)) && !chuaChot.includes(a))

        // Record chính (hiển thị) — ưu tiên record có check_in
        const att = validAtts[0] || chuaChot[0] || dayAtts[0] || null
        const shift = att ? (Array.isArray(att.shift) ? att.shift[0] : att.shift) : null
        const shiftCount = validAtts.length // Số ca thực tế

        // ★ Tính tổng SUM từ TẤT CẢ records trong ngày
        let dayWU = 0
        let dayWorkMins = 0
        let dayOTMins = 0
        let dayLateMins = 0
        let dayEarlyMins = 0
        let dayAutoCheckout = false
        let dayCrossesMidnight = false
        const allShiftNames: string[] = []
        const allShiftWorkUnits: number[] = []

        for (const a of validAtts) {
          const s = a.shift ? (Array.isArray(a.shift) ? a.shift[0] : a.shift) : null
          const shiftWU = s?.work_units != null ? Number(s.work_units) : 1.0
          const wu = (a.work_units != null && a.work_units >= 0) ? Number(a.work_units) : shiftWU
          dayWU += wu
          dayWorkMins += a.working_minutes || 0
          dayOTMins += a.overtime_minutes || 0
          dayLateMins += a.late_minutes || 0
          dayEarlyMins += a.early_leave_minutes || 0
          if (a.auto_checkout) dayAutoCheckout = true
          if (s?.crosses_midnight) dayCrossesMidnight = true
          if (s?.name) allShiftNames.push(s.name)
          allShiftWorkUnits.push(shiftWU)
        }

        // Nếu chỉ có 1 record không có check_in (VD: business_trip)
        if (validAtts.length === 0 && chuaChot.length === 0 && att) {
          const wu = (att.work_units != null && att.work_units >= 0) ? Number(att.work_units) : 1.0
          dayWU = wu
          dayWorkMins = att.working_minutes || 0
        }

        // Xác định symbol
        let symbol: DaySymbol = ''
        let beforeDataStart = false
        const isBusinessTrip = att?.status === 'business_trip'

        // ★ Check attendance status 'leave' (tạo khi duyệt phép)
        const isAttendanceLeave = att?.status === 'leave'

        if (isBusinessTrip) {
          symbol = 'CT'
          totalBusinessTripDays++
          totalWorkDays++
          totalCong += dayWU
          totalWorkingMins += dayWorkMins
        } else if (isLeave || isAttendanceLeave) {
          symbol = 'P'
          totalLeaveDays++
        } else if (shiftCount > 0) {
          // ★ Có ít nhất 1 ca check-in (kể cả ngày lễ → giữ shift symbol; nghỉ bù xử lý sau qua leave_request)
          symbol = shiftCount >= 2 ? '2ca' : shiftToSymbol(shift?.code || null)
          totalWorkDays++
          totalCong += dayWU
          totalWorkingMins += dayWorkMins
          totalOTMins += dayOTMins
          // R2-1 fix: count cả late_and_early khi đếm trễ (trước miss → thiếu late_days)
          // Trễ/về sớm: chỉ tính 1 lần nếu bất kỳ ca nào trễ
          if (validAtts.some(a => a.status === 'late' || a.status === 'late_and_early' || a.late_minutes > 0)) totalLateDays++
          if (validAtts.some(a => a.status === 'early_leave' || a.status === 'late_and_early' || a.early_leave_minutes > 15)) totalEarlyDays++
        } else if (chuaChot.length > 0) {
          // ★ Máy chấm công: đã vào, chưa chốt ca → chưa tính công, cũng không tính vắng
          symbol = 'V'
        } else if (isHoliday) {
          // ★ Ngày lễ + không đi làm → 'L' chỉ là NOTE đánh dấu ngày lễ, KHÔNG +1 công.
          // Quy tắc Huy Anh: lễ không tính công, người đi làm lễ → shift symbol + 1 công + nghỉ bù.
          // Áp dụng cho mọi ngày lễ, kể cả 30/4 thứ Năm hoặc 26/4 chủ nhật.
          symbol = 'L'
          totalHolidayDays++
        } else if (isFuture) {
          symbol = '—'
        } else if (batDau && dateStr < batDau) {
          // ★ Trước ngày bộ phận bắt đầu chấm bằng máy: chưa có dữ liệu — để trống, KHÔNG tính vắng
          symbol = ''
          beforeDataStart = true
        } else {
          symbol = 'X'
          totalAbsentDays++
        }

        days.push({
          date: dateStr,
          symbol,
          shiftCode: shift?.code || null,
          shiftName: shiftCount >= 2 ? allShiftNames.join(' + ') : (shift?.name || null),
          checkIn: att?.check_in_time || null,
          checkOut: validAtts.length > 0 ? (validAtts[validAtts.length - 1]?.check_out_time || null) : (att?.check_out_time || null),
          workingMinutes: dayWorkMins,
          overtimeMinutes: dayOTMins,
          lateMinutes: dayLateMins,
          earlyLeaveMinutes: dayEarlyMins,
          status: att?.status || '',
          autoCheckout: dayAutoCheckout,
          isWeekend,
          isLeave,
          isBusinessTrip,
          isHoliday,
          holidayName,
          leaveType: leave?.leave_type || null,
          crossesMidnight: dayCrossesMidnight,
          shiftCount,
          dayWorkUnits: Math.round(dayWU * 10) / 10,
          allShiftNames,
          allShiftWorkUnits,
          beforeDataStart,
          ghiChuMay: att && laLuotMayChamCong(att.check_in_device) ? (att.notes || null) : null,
        })
      }

      // ★ Tính lại totalCong từ SYMBOL (không dùng work_units từ DB)
      // Vì check-in/out chưa chính xác, ký hiệu đã được sửa theo thực tế.
      // Cũng ghi lại day.dayWorkUnits theo logic này để per-day display khớp với tổng.
      let recalcCong = 0
      let recalcWorkDays = 0
      for (const day of days) {
        const sym = day.symbol
        let dayCong = 0
        if (sym === 'HC' || sym === 'C2') {
          dayCong = 1.0
          recalcWorkDays++
        } else if (sym === 'S') {
          // Ca sáng ngắn (SHORT_1) = 1.0, ca ngày dài (LONG_DAY) = 1.5
          dayCong = day.shiftCode === 'LONG_DAY' ? 1.5 : 1.0
          recalcWorkDays++
        } else if (sym === 'Đ') {
          // Ca đêm ngắn (SHORT_3) = 1.0, ca đêm dài (LONG_NIGHT) = 1.5
          const isLong = day.shiftCode === 'LONG_NIGHT' || day.shiftCode === 'LONG_DAY'
          dayCong = isLong ? 1.5 : 1.0
          recalcWorkDays++
        } else if (sym === '2ca') {
          // Tính từ work_units chuẩn của từng ca trong shifts table
          // (SHORT_* = 1.0, LONG_* = 1.5, ADMIN_* = 1.0)
          // → 2 ca ngắn = 2.0; 1 ngắn + 1 dài = 2.5; 2 ca dài = 3.0
          const sumFromShifts = day.allShiftWorkUnits.reduce((acc, wu) => acc + wu, 0)
          dayCong = sumFromShifts > 0 ? sumFromShifts : 2.0
          recalcWorkDays++
        } else if (sym === 'CT') {
          dayCong = 1.0
          recalcWorkDays++
        }
        // L (Nghỉ lễ) = 0 công — chỉ là NOTE. Công ty Huy Anh không tính công ngày lễ.
        //   NV đi làm lễ → shift symbol + 1 công + được nghỉ bù qua leave_request riêng.
        // P, X, —, '' = 0 công
        day.dayWorkUnits = Math.round(dayCong * 10) / 10
        recalcCong += dayCong
      }

      const kip = kipTheoNV.get(emp.id)
      result.push({
        employeeId: emp.id,
        employeeCode: emp.code,
        fullName: emp.full_name,
        departmentName: dept?.name || '',
        kip: kip ? { id: kip.id, code: kip.code, name: kip.name, sortOrder: kip.sortOrder } : null,
        days,
        totalWorkDays: recalcWorkDays,
        totalCong: Math.round(recalcCong * 10) / 10,
        totalWorkingHours: Math.round(totalWorkingMins / 60 * 10) / 10,
        totalOvertimeHours: Math.round(totalOTMins / 60 * 10) / 10,
        totalLateDays,
        totalEarlyDays,
        totalAbsentDays,
        totalLeaveDays,
        totalBusinessTripDays,
        totalHolidayDays,
      })
    }

    // Department name
    let deptName = 'Tất cả phòng ban'
    if (departmentId && rawEmployees && rawEmployees.length > 0) {
      const dept = Array.isArray(rawEmployees[0].department) ? rawEmployees[0].department[0] : rawEmployees[0].department
      deptName = dept?.name || ''
    }

    return {
      month, year,
      departmentId: departmentId || null,
      departmentName: deptName,
      daysInMonth,
      employees: result,
      generatedAt: new Date().toISOString(),
    }
  },
}

export default monthlyTimesheetService