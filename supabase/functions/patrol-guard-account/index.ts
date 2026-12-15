// ============================================================================
// patrol-guard-account — tạo / cấp lại mật khẩu / khoá tài khoản BẢO VỆ
// Chỉ người quản lý tuần tra gọi được (kiểm bằng fn_patrol_is_manager với chính phiên của người gọi).
// Chỉ đụng tới tài khoản nằm trong patrol_guards — không dùng để đổi mật khẩu người khác.
// Deploy: npx supabase functions deploy patrol-guard-account
// ============================================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
// Bản sao của src/lib/guardLogin.ts — sửa một nơi sửa cả hai
const GUARD_EMAIL_DOMAIN = 'baove.huyanhrubber.vn'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const tra = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const loi = (error: string, status = 400) => tra({ error }, status)

/** 8 chữ số, bỏ 0 và 1 cho dễ đọc */
const matKhau = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => '23456789'[b % 8]).join('')

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return loi('Method not allowed', 405)

  try {
    const auth = req.headers.get('Authorization') || ''
    const caller = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
    const { data: isMgr, error: mgrErr } = await caller.rpc('fn_patrol_is_manager')
    if (mgrErr || isMgr !== true) return loi('Bạn không có quyền quản lý tuần tra', 403)

    const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
    const body = await req.json().catch(() => ({}))

    if (body.action === 'create') {
      const fullName = String(body.full_name || '').trim()
      const phone = String(body.phone || '').replace(/\D/g, '')
      if (!fullName) return loi('Thiếu họ tên')
      if (!/^0\d{8,10}$/.test(phone)) return loi('Số điện thoại không hợp lệ')
      const email = `${phone}@${GUARD_EMAIL_DOMAIN}`

      const [{ data: fac }, { data: dept }, { data: pos }, { data: trung }] = await Promise.all([
        sb.from('facilities').select('id').eq('id', body.facility_id).maybeSingle(),
        sb.from('departments').select('id').eq('code', 'HAP-BV').maybeSingle(),
        sb.from('positions').select('id').eq('code', 'BV').maybeSingle(),
        sb.from('patrol_guards').select('employee_id').eq('login_email', email).maybeSingle(),
      ])
      if (!fac) return loi('Chưa chọn nhà máy')
      if (!dept || !pos) return loi('Thiếu phòng "Tổ Bảo vệ" hoặc chức danh "Bảo vệ" — chạy migration patrol_p1.sql')
      if (trung) return loi('Số điện thoại này đã có tài khoản bảo vệ', 409)

      const password = matKhau()
      const { data: made, error: cErr } = await sb.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { full_name: fullName, role: 'employee', created_via: 'patrol' },
      })
      if (cErr || !made.user) {
        return loi(/already/i.test(cErr?.message || '') ? 'Số điện thoại này đã có tài khoản đăng nhập' : `Tạo tài khoản thất bại: ${cErr?.message}`, 409)
      }

      const homNay = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
      const { data: emp, error: eErr } = await sb.from('employees')
        .insert({ full_name: fullName, email, phone, department_id: dept.id, position_id: pos.id, status: 'active', hire_date: homNay, user_id: made.user.id })
        .select('id').single()
      if (eErr) {
        await sb.auth.admin.deleteUser(made.user.id)
        return loi(`Tạo hồ sơ nhân viên thất bại: ${eErr.message}`, 500)
      }
      const { error: gErr } = await sb.from('patrol_guards').insert({ employee_id: emp.id, facility_id: fac.id, phone, login_email: email })
      if (gErr) {
        await sb.from('employees').delete().eq('id', emp.id)
        await sb.auth.admin.deleteUser(made.user.id)
        return loi(`Khai bảo vệ thất bại: ${gErr.message}`, 500)
      }
      return tra({ login: phone, password, employee_id: emp.id })
    }

    // Các việc còn lại: chỉ trên người đã khai là bảo vệ
    const { data: g } = await sb.from('patrol_guards').select('employee_id, phone, login_email').eq('employee_id', body.employee_id).maybeSingle()
    if (!g) return loi('Không tìm thấy bảo vệ này', 404)
    const { data: emp } = await sb.from('employees').select('user_id, department:departments!employees_department_id_fkey(code)').eq('id', g.employee_id).maybeSingle()
    if (!emp?.user_id) return loi('Bảo vệ này chưa có tài khoản đăng nhập', 404)
    // Người được khai thêm làm bảo vệ nhưng là nhân viên phòng khác → không đổi mật khẩu / khoá ở đây
    if ((emp.department as { code?: string } | null)?.code !== 'HAP-BV') return loi('Tài khoản này không phải tài khoản bảo vệ — quản lý ở màn Nhân sự', 403)

    if (body.action === 'reset') {
      const password = matKhau()
      const { error } = await sb.auth.admin.updateUserById(emp.user_id, { password })
      if (error) return loi(error.message, 500)
      // Tài khoản email công ty (không tạo từ đây) đăng nhập bằng email, không phải số điện thoại
      return tra({ login: g.login_email && !g.login_email.endsWith(`@${GUARD_EMAIL_DOMAIN}`) ? g.login_email : g.phone, password })
    }

    if (body.action === 'set_active') {
      const active = body.active === true
      const { error } = await sb.auth.admin.updateUserById(emp.user_id, { ban_duration: active ? 'none' : '876000h' })
      if (error) return loi(error.message, 500)
      await sb.from('patrol_guards').update({ is_active: active }).eq('employee_id', g.employee_id)
      await sb.from('employees').update({ status: active ? 'active' : 'inactive' }).eq('id', g.employee_id)
      return tra({ ok: true })
    }

    return loi('Thao tác không hợp lệ')
  } catch (e) {
    console.error('patrol-guard-account:', e)
    return loi((e as Error).message, 500)
  }
})
