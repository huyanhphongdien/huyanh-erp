// ============================================================================
// HÀM MÁY CHỦ mcc-nap — tính công từ máy chấm công khuôn mặt vào bảng attendance
// File: supabase/functions/mcc-nap/index.ts · lõi: ./nap.ts · DB: docs/migrations/hr_mcc_p1_tram_cham_cong.sql
// ============================================================================
// Hai cách gọi (đều qua cổng Supabase — Authorization = khoá anon hoặc phiên đăng nhập):
//  1) TRẠM ở nhà máy, ngay sau mỗi lần đọc máy: body { may, token, chay_kho? } — token riêng của máy (mcc_devices.token_sha256).
//  2) NGƯỜI trên ERP, nút "Tính công ngay" ở trang Máy chấm công: body { may, chay_kho? } + phiên đăng nhập của người có
//     quyền (fn_mcc_quyen = người xác nhận ca kíp). Không đọc máy — tính lại từ lượt quẹt đã có trên ERP.
//  3) NGƯỜI trên ERP, ảnh phiếu Giám đốc ký (luật 7 — hr_mcc_p3_thieu_luot.sql): body { may, anh: { viec, … } }, KHÔNG chạy
//     bộ nạp. Kho ảnh 'mcc-giay-to' riêng tư, không có policy → chỉ đi qua đây bằng đường dẫn ký sẵn:
//       viec 'tai_len' { kieu: 'image/jpeg' | 'image/png' | 'image/webp' } → { duong_dan, token } (client: uploadToSignedUrl)
//       viec 'xem' { duong_dan: string[] } → { anh: [{ duong_dan, url }] } (url hết hạn sau 1 giờ)
//     Đường dẫn luôn nằm dưới "<may>/giam-doc/" — trùng luật trigger fn_mcc_giam_doc_sua.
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

// ── Ảnh phiếu Giám đốc ký (luật 7) ──────────────────────────────────────────────────────────────────────────────────
const KHO_ANH = 'mcc-giay-to'
const DUOI_ANH: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const XEM_TOI_DA = 60

async function xuLyAnh(url: string, khoa: string, may: string, anh: { viec?: string; kieu?: string; duong_dan?: unknown }) {
  const goc = { apikey: khoa, Authorization: `Bearer ${khoa}`, 'Content-Type': 'application/json' }
  // Máy phải có thật — đường dẫn ảnh mang mã máy, đừng để chuỗi tuỳ ý thành thư mục
  const r = await fetch(`${url}/rest/v1/mcc_devices?code=eq.${encodeURIComponent(may)}&select=code`, { headers: goc })
  const ds = r.ok ? await r.json() as { code: string }[] : []
  if (!ds[0]) return traVe({ loi: 'MCC_MAY_KHONG_CO' }, 404)
  const dau = `${may}/giam-doc/`
  const hopLe = (d: unknown): d is string => typeof d === 'string' && d.startsWith(dau) && !d.includes('..')
    && !d.includes('//') && d.length <= 200

  if (anh.viec === 'tai_len') {
    const duoi = DUOI_ANH[String(anh.kieu ?? 'image/jpeg')]
    if (!duoi) return traVe({ loi: 'MCC_ANH_SAI_KIEU' }, 400)
    const thang = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 7)
    const duongDan = `${dau}${thang}/${crypto.randomUUID()}.${duoi}`
    const k = await fetch(`${url}/storage/v1/object/upload/sign/${KHO_ANH}/${duongDan}`, { method: 'POST', headers: goc, body: '{}' })
    if (!k.ok) return traVe({ loi: `Không mở được chỗ tải ảnh (${k.status})` }, 502)
    const j = await k.json() as { url?: string }
    const token = j.url ? new URL(j.url, 'http://x').searchParams.get('token') : null
    if (!token) return traVe({ loi: 'Kho ảnh không trả mã tải lên' }, 502)
    return traVe({ duong_dan: duongDan, token })
  }

  if (anh.viec === 'xem') {
    const dd = Array.isArray(anh.duong_dan) ? anh.duong_dan : []
    if (!dd.length || dd.length > XEM_TOI_DA || !dd.every(hopLe)) return traVe({ loi: 'MCC_ANH_SAI_CHO' }, 400)
    const k = await fetch(`${url}/storage/v1/object/sign/${KHO_ANH}`, {
      method: 'POST', headers: goc, body: JSON.stringify({ expiresIn: 3600, paths: dd }),
    })
    if (!k.ok) return traVe({ loi: `Không mở được ảnh (${k.status})` }, 502)
    const j = await k.json() as { path?: string; signedURL?: string | null; error?: string | null }[]
    return traVe({
      anh: j.map((x, i) => ({ duong_dan: x.path ?? dd[i], url: x.signedURL ? encodeURI(`${url}/storage/v1${x.signedURL}`) : null })),
    })
  }

  return traVe({ loi: 'MCC_ANH_SAI_VIEC' }, 400)
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return traVe({ loi: 'Chỉ nhận POST' }, 405)
  const url = Deno.env.get('SUPABASE_URL')
  const khoa = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const anon = Deno.env.get('SUPABASE_ANON_KEY')
  if (!url || !khoa) return traVe({ loi: 'Hàm thiếu cấu hình máy chủ' }, 500)

  let body: { may?: string; token?: string; chay_kho?: boolean; cho_xoa?: boolean; anh?: { viec?: string; kieu?: string; duong_dan?: unknown } }
  try { body = await req.json() } catch { return traVe({ loi: 'Thân yêu cầu không phải JSON' }, 400) }
  const may = String(body.may ?? '').trim()
  if (!may) return traVe({ loi: 'Thiếu mã máy (may)' }, 400)
  if (body.anh && body.token) return traVe({ loi: 'MCC_ANH_CHI_NGUOI' }, 403)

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

  if (body.anh) return xuLyAnh(url, khoa, may, body.anh)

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
