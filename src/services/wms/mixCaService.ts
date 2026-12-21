// ============================================================================
// mixCaService — dữ liệu để đoán ca cho màn hàng chèn trên điện thoại (khoMixUtil.detectShift). Chỉ đọc.
// Luật đoán ca nằm ở src/utils/ngayCa.ts.
// ============================================================================
import { supabase } from '../../lib/supabase'
import type { ChamCongMo, PhieuGanDay } from '../../utils/ngayCa'

/** Lượt chấm công CHƯA ra ca từ ngày `tuNgay` (ca đêm: sau 0 giờ, bản ghi vẫn mang ngày hôm trước). */
export async function chamCongDangMo(employeeId: string, tuNgay: string): Promise<ChamCongMo[]> {
  const { data, error } = await supabase
    .from('attendance')
    .select('shift_id, check_in_time')
    .eq('employee_id', employeeId).gte('date', tuNgay)
    .not('check_in_time', 'is', null).is('check_out_time', null)
  if (error) throw error
  return (data as ChamCongMo[]) || []
}

/** Phiếu chèn (chưa hủy, đã gắn ca) của nhà máy, lấy từ mốc `tu` (ISO) trở đi, mới nhất trước. */
export async function phieuChenGanDay(facilityId: string, tu: string): Promise<PhieuGanDay[]> {
  const { data, error } = await supabase
    .from('v_mix_issues')
    .select('shift_id, out_at, out_by')
    .eq('facility_id', facilityId).neq('status', 'cancelled').not('shift_id', 'is', null)
    .gte('out_at', tu)
    .order('out_at', { ascending: false }).limit(100)
  if (error) throw error
  return (data as PhieuGanDay[]) || []
}
