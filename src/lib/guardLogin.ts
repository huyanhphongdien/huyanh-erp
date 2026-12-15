// Tài khoản bảo vệ đăng nhập bằng SỐ ĐIỆN THOẠI: Supabase Auth cần email nên ghép đuôi này.
// Bản sao ở supabase/functions/patrol-guard-account — sửa một nơi sửa cả hai.
export const GUARD_EMAIL_DOMAIN = 'baove.huyanhrubber.vn'

/** Tên đăng nhập để hiện cho người đọc: tài khoản tạo bằng SĐT thì hiện SĐT, tài khoản email công ty thì hiện email. */
export const loginToDisplay = (g: { phone: string | null; login_email: string | null }) =>
  g.login_email && !g.login_email.endsWith(`@${GUARD_EMAIL_DOMAIN}`) ? g.login_email : g.phone || ''

/** Gõ email thì giữ nguyên; gõ số điện thoại (có thể có dấu cách, chấm) thì đổi ra email đăng nhập. */
export function loginToEmail(input: string): string {
  const v = input.trim()
  if (!v || v.includes('@')) return v
  return `${v.replace(/\D/g, '')}@${GUARD_EMAIL_DOMAIN}`
}
