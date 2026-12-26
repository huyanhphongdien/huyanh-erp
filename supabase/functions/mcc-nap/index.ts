// ============================================================================
// HÀM MÁY CHỦ mcc-nap — tính công từ máy chấm công khuôn mặt vào bảng attendance
// File: supabase/functions/mcc-nap/index.ts · lõi: ./nap.ts · DB: docs/migrations/hr_mcc_p1_tram_cham_cong.sql
// ============================================================================
// Hai cách gọi (đều qua cổng Supabase — Authorization = khoá anon hoặc phiên đăng nhập):
//  1) TRẠM ở nhà máy, ngay sau mỗi lần đọc máy: body { may, token, chay_kho? } — token riêng của máy (mcc_devices.token_sha256).
//  2) NGƯỜI trên ERP, nút "Tính công ngay" ở trang Máy chấm công: body { may, chay_kho? } + phiên đăng nhập của người có
//     quyền (fn_mcc_quyen = người xác nhận ca kíp). Không đọc máy — tính lại từ lượt quẹt đã có trên ERP.
// Lõi dùng service_role của chính hàm (không bao giờ rời máy chủ). chay_kho = true → chỉ tính + trả kế hoạch, không ghi.
// Deploy: nap.ts kéo theo src/lib/xepCaMayChamCong.ts + suyCaKip.ts (ngoài thư mục functions) → bundle một tệp bằng
// esbuild rồi deploy bản bundle (cách làm ghi ở đầu nap.ts / ghi chú dự án).
// ============================================================================

import { napMayChamCong } from './nap.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const traVe = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } })

async function sha256Hex(s: string): Promise<string> {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return traVe({ loi: 'Chỉ nhận POST' }, 405)
  const url = Deno.env.get('SUPABASE_URL')
  const khoa = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const anon = Deno.env.get('SUPABASE_ANON_KEY')
  if (!url || !khoa) return traVe({ loi: 'Hàm thiếu cấu hình máy chủ' }, 500)

  let body: { may?: string; token?: string; chay_kho?: boolean; cho_xoa?: boolean }
  try { body = await req.json() } catch { return traVe({ loi: 'Thân yêu cầu không phải JSON' }, 400) }
  const may = String(body.may ?? '').trim()
  if (!may) return traVe({ loi: 'Thiếu mã máy (may)' }, 400)

  let nguon: 'tram' | 'nguoi'
  if (body.token) {
    const r = await fetch(`${url}/rest/v1/mcc_devices?code=eq.${encodeURIComponent(may)}&active=eq.true&select=token_sha256`, {
      headers: { apikey: khoa, Authorization: `Bearer ${khoa}` },
    })
    const ds = r.ok ? await r.json() as { token_sha256: string }[] : []
    if (!ds[0] || ds[0].token_sha256 !== await sha256Hex(String(body.token))) return traVe({ loi: 'MCC_TOKEN_SAI' }, 403)
    nguon = 'tram'
  } else {
    // Hỏi DB bằng chính phiên của người gọi: có phải người xác nhận ca kíp không
    const r = await fetch(`${url}/rest/v1/rpc/fn_mcc_quyen`, {
      method: 'POST',
      headers: { apikey: anon ?? req.headers.get('apikey') ?? '', Authorization: req.headers.get('Authorization') ?? '', 'Content-Type': 'application/json' },
      body: '{}',
    })
    const coQuyen = r.ok ? await r.json() : false
    if (coQuyen !== true) return traVe({ loi: 'MCC_KHONG_CO_QUYEN' }, 403)
    nguon = 'nguoi'
  }

  // Chạy thử song song: máy chưa có lần ghi thật nào (nap_luc trống) = bộ nạp khác vẫn đang là người ghi công → NGƯỜI chỉ được
  // xem trước. Hai người ghi cùng lúc với hai sổ khác nhau là thêm trùng / khoá nhầm dòng. Lần ghi đầu của TRẠM = chuyển chính thức.
  if (nguon === 'nguoi' && body.chay_kho !== true) {
    const r = await fetch(`${url}/rest/v1/mcc_devices?code=eq.${encodeURIComponent(may)}&select=nap_luc`, {
      headers: { apikey: khoa, Authorization: `Bearer ${khoa}` },
    })
    const ds = r.ok ? await r.json() as { nap_luc: string | null }[] : []
    if (!ds[0]?.nap_luc) return traVe({ loi: 'MCC_CHUA_CHINH_THUC' }, 409)
  }

  try {
    // cho_xoa (đồng ý xoá dòng máy không có dòng thay) chỉ nhận từ NGƯỜI có quyền, không nhận từ trạm
    const kq = await napMayChamCong({ url, khoa }, { may, thucHien: body.chay_kho !== true, choXoa: nguon === 'nguoi' && body.cho_xoa === true })
    return traVe({ ket_qua: kq.ketQua, thong_diep: kq.thongDiep, chi_tiet: kq.chiTiet, dong: kq.dong, nguon })
  } catch (e) {
    return traVe({ loi: e instanceof Error ? e.message : String(e) }, 500)
  }
})
