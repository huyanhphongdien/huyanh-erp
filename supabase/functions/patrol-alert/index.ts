// ============================================================================
// patrol-alert — báo ra ngoài ERP khi có sự cố / vòng tuần tra chưa xong
// Gọi từ DB (pg_net): POST { incident_id } | { round_id }. Chuông trong ERP do DB tự ghi; hàm này lo:
//   • đẩy lên điện thoại của người nhận đã bật thông báo
//   • email kèm ảnh khi sự cố NGHIÊM TRỌNG (người nhận có bật Email)
// Mỗi sự cố / vòng chỉ gửi MỘT lần (giành cờ pushed_at / emailed_at trước khi gửi) nên gọi lại vô hại.
// Deploy: npx supabase functions deploy patrol-alert --no-verify-jwt
// Secrets dùng lại: FCM_PROJECT_ID / FCM_CLIENT_EMAIL / FCM_PRIVATE_KEY_B64 · AZURE_* / EMAIL_FROM
// ============================================================================
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { encodeBase64 } from 'https://deno.land/std@0.224.0/encoding/base64.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const APP_URL = 'https://huyanhrubber.vn'

const FCM_PROJECT_ID = Deno.env.get('FCM_PROJECT_ID') || 'huyanh-b2b'
const FCM_CLIENT_EMAIL = Deno.env.get('FCM_CLIENT_EMAIL') || ''
const FCM_KEY_B64 = Deno.env.get('FCM_PRIVATE_KEY_B64') || ''
const FCM_PRIVATE_KEY = FCM_KEY_B64 ? atob(FCM_KEY_B64) : (Deno.env.get('FCM_PRIVATE_KEY') || '').replace(/\\n/g, '\n')

const TENANT_ID = Deno.env.get('AZURE_TENANT_ID') || ''
const CLIENT_ID = Deno.env.get('AZURE_CLIENT_ID') || ''
const CLIENT_SECRET = Deno.env.get('AZURE_CLIENT_SECRET') || Deno.env.get('MICROSOFT_CLIENT_SECRET') || ''
const SENDER_EMAIL = Deno.env.get('EMAIL_FROM') || 'huyanhphongdien@huyanhrubber.com'

// Khớp nhãn trong src/services/patrolService.ts
const KIND: Record<string, string> = {
  cua_mo: 'Cửa mở / khoá hỏng', chay_no: 'Cháy, khói, chập điện', nguoi_la: 'Người lạ / xe lạ',
  mat_tai_san: 'Mất / nghi mất tài sản', thiet_bi_hong: 'Thiết bị hư hỏng', khac: 'Sự cố khác',
}
const SEV: Record<string, string> = { thap: 'Thấp', trung_binh: 'Trung bình', nghiem_trong: 'NGHIÊM TRỌNG' }
const gio = (s: string) => new Date(s).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

// ── FCM V1 (như machine-issue-notify) ──
async function fcmToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const b64 = (s: string) => s.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  const enc = (o: unknown) => b64(btoa(JSON.stringify(o)))
  const input = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iss: FCM_CLIENT_EMAIL, sub: FCM_CLIENT_EMAIL, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600, scope: 'https://www.googleapis.com/auth/firebase.messaging' })}`
  const pem = FCM_PRIVATE_KEY.replace('-----BEGIN PRIVATE KEY-----', '').replace('-----END PRIVATE KEY-----', '').replace(/\s/g, '')
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input))
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${input}.${b64(encodeBase64(new Uint8Array(sig)))}`,
  })
  const d = await res.json()
  if (!d.access_token) throw new Error('OAuth2 FCM failed')
  return d.access_token
}

async function push(sb: SupabaseClient, employeeIds: string[], title: string, body: string, url: string, tag: string) {
  if (!employeeIds.length || !FCM_CLIENT_EMAIL) return 0
  const { data: toks } = await sb.from('device_tokens').select('token, platform').in('employee_id', employeeIds)
  if (!toks?.length) return 0
  const at = await fcmToken()
  let ok = 0
  for (const t of toks as { token: string; platform: string }[]) {
    // Web: chỉ gửi data để service worker tự dựng (kèm khối notification là Chrome hiện hai lần)
    const message = t.platform === 'android'
      ? { token: t.token, notification: { title, body }, data: { url }, android: { priority: 'high', notification: { channel_id: 'machine_alerts', sound: 'default' } } }
      : { token: t.token, data: { title, body, url, tag }, webpush: { headers: { Urgency: 'high', TTL: '3600' } } }
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${FCM_PROJECT_ID}/messages:send`, {
      method: 'POST', headers: { Authorization: `Bearer ${at}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ message }),
    })
    if (res.ok) ok++
    else if ((await res.text()).includes('UNREGISTERED')) await sb.from('device_tokens').delete().eq('token', t.token)
  }
  return ok
}

// ── Email qua Microsoft Graph, ảnh đính kèm hiện ngay trong thư ──
async function email(to: { name: string; email: string }[], subject: string, html: string, photos: string[]) {
  const tok = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
  })
  if (!tok.ok) throw new Error(`Graph token: ${tok.status}`)
  const attachments = []
  for (const [i, url] of photos.slice(0, 4).entries()) {
    // Chỉ lấy ảnh từ kho ảnh của mình — không tải địa chỉ lạ
    if (!url.startsWith(`${SUPABASE_URL}/storage/v1/object/public/raw-photos/patrol/`)) continue
    const r = await fetch(url)
    if (!r.ok) continue
    const bytes = new Uint8Array(await r.arrayBuffer())
    if (bytes.length > 700_000) continue   // giữ thư dưới giới hạn của Graph
    attachments.push({ '@odata.type': '#microsoft.graph.fileAttachment', name: `anh-${i + 1}.jpg`, contentType: 'image/jpeg', contentId: `anh${i}`, isInline: true, contentBytes: encodeBase64(bytes) })
  }
  const anh = attachments.map(a => `<img src="cid:${a.contentId}" alt="" style="max-width:100%;border-radius:8px;margin-top:10px">`).join('')
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${SENDER_EMAIL}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${(await tok.json()).access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject, importance: 'high',
        body: { contentType: 'HTML', content: html.replace('<!--ANH-->', anh) },
        toRecipients: to.map(r => ({ emailAddress: { address: r.email, name: r.name } })),
        attachments,
      },
      saveToSentItems: true,
    }),
  })
  if (!res.ok) throw new Error(`Graph sendMail: ${res.status} ${await res.text()}`)
}

Deno.serve(async (req) => {
  const tra = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
  if (req.method !== 'POST') return tra({ error: 'Method not allowed' }, 405)
  const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
  const uuid = /^[0-9a-f-]{36}$/i

  try {
    const body = await req.json().catch(() => ({}))
    const now = new Date().toISOString()
    const nguoiNhan = async (facility: string) => {
      const { data, error } = await sb.rpc('fn_patrol_recipients', { p_facility: facility })
      if (error) throw error
      return (data || []) as { employee_id: string; send_email: boolean }[]
    }

    if (uuid.test(body.round_id || '')) {
      const { data: r } = await sb.from('patrol_rounds').update({ pushed_at: now })
        .eq('id', body.round_id).is('pushed_at', null).not('alerted_at', 'is', null)
        .select('id, facility_id, name, due_at, done_points, total_points').maybeSingle()
      if (!r) return tra({ skipped: true })
      const nhan = await nguoiNhan(r.facility_id)
      const sent = await push(sb, nhan.map(x => x.employee_id), `Vòng tuần tra ${gio(r.due_at)} chưa hoàn thành`,
        `${r.name} · đã quét ${r.done_points}/${r.total_points} điểm`, '/security/patrol', `round-${r.id}`)
      return tra({ pushed: sent })
    }

    if (!uuid.test(body.incident_id || '')) return tra({ error: 'thiếu incident_id / round_id' }, 400)
    const id = body.incident_id as string
    const { data: inc } = await sb.from('patrol_incidents')
      .select('id, so, facility_id, kind, severity, description, photos, lat, lng, reported_at, checkpoint:patrol_checkpoints(code, name), facility:facilities(name), reporter:employees!patrol_incidents_reported_by_fkey(full_name)')
      .eq('id', id).maybeSingle()
    if (!inc) return tra({ skipped: 'không tìm thấy' })
    const cp = inc.checkpoint as unknown as { code: string; name: string } | null
    const facility = (inc.facility as unknown as { name: string } | null)?.name || ''
    const who = (inc.reporter as unknown as { full_name: string } | null)?.full_name || ''
    const where = cp ? `${cp.code} · ${cp.name}` : 'Ngoài điểm tuần tra'
    const url = `/security/patrol?tab=su-co&id=${inc.id}`
    const nhan = await nguoiNhan(inc.facility_id)
    const out: Record<string, unknown> = {}

    const { data: claimPush } = await sb.from('patrol_incidents').update({ pushed_at: now }).eq('id', id).is('pushed_at', null).select('id').maybeSingle()
    if (claimPush) {
      out.pushed = await push(sb, nhan.map(x => x.employee_id),
        `${inc.severity === 'nghiem_trong' ? '🚨' : '⚠'} ${KIND[inc.kind] || 'Sự cố'} — ${facility}`,
        `${where} · ${who} · ${gio(inc.reported_at)}`, url, `incident-${inc.id}`)
    }

    const emailIds = nhan.filter(x => x.send_email).map(x => x.employee_id)
    if (inc.severity === 'nghiem_trong' && emailIds.length) {
      const { data: claimMail } = await sb.from('patrol_incidents').update({ emailed_at: now }).eq('id', id).is('emailed_at', null).select('id').maybeSingle()
      if (claimMail) {
        const { data: emps } = await sb.from('employees').select('full_name, email').in('id', emailIds)
        const to = (emps || []).filter(e => e.email).map(e => ({ name: e.full_name as string, email: e.email as string }))
        if (to.length) {
          const row = (k: string, v: string) => `<tr><td style="padding:4px 12px 4px 0;color:#6B7280">${k}</td><td style="padding:4px 0"><b>${esc(v)}</b></td></tr>`
          const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px">
<div style="background:#B91C1C;color:#fff;padding:14px 18px;border-radius:10px 10px 0 0;font-size:18px;font-weight:700">Sự cố nghiêm trọng — ${esc(facility)}</div>
<div style="border:1px solid #E5E7EB;border-top:0;padding:16px 18px;border-radius:0 0 10px 10px">
<table style="border-collapse:collapse;font-size:14px">${row('Số', `#${inc.so}`)}${row('Loại', KIND[inc.kind] || inc.kind)}${row('Mức độ', SEV[inc.severity] || inc.severity)}${row('Ở đâu', where)}${row('Lúc', gio(inc.reported_at))}${row('Người báo', who)}</table>
<p style="white-space:pre-line">${esc(inc.description || '')}</p>
${inc.lat != null ? `<p><a href="https://maps.google.com/?q=${inc.lat},${inc.lng}">Xem vị trí báo trên bản đồ</a></p>` : ''}
<p><a href="${APP_URL}${url}" style="display:inline-block;background:#1B4D3E;color:#fff;padding:9px 16px;border-radius:8px;text-decoration:none">Mở trong ERP</a></p>
<!--ANH-->
</div></div>`
          try {
            await email(to, `Sự cố nghiêm trọng #${inc.so}: ${KIND[inc.kind] || ''} — ${where} (${facility})`, html, inc.photos || [])
            out.emailed = to.length
          } catch (e) {
            // gửi hỏng → nhả cờ để gọi lại được
            await sb.from('patrol_incidents').update({ emailed_at: null }).eq('id', id)
            throw e
          }
        }
      }
    }
    return tra(out)
  } catch (e) {
    console.error('patrol-alert:', e)
    return tra({ error: (e as Error).message }, 500)
  }
})
