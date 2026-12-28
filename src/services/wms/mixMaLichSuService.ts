// ============================================================================
// HÀNG CHÈN — Lịch sử chèn theo MÃ nguyên liệu (điện thoại: /m/kho/chen/phieu?view=ma, và trên màn Lấy)
// File: src/services/wms/mixMaLichSuService.ts · CHỈ ĐỌC, không ghi gì.
// Cách tính (cùng luật fn_nvl_tong_ket_ma): kg một lần = lấy − trả (chưa trả thì theo kg lấy), bỏ phiếu huỷ;
// phiếu chèn chung n mã chia đều kg ÷ n. Tính theo SỐ CÂN, không quy ra bành (chủ DN 25/11/2026).
// ============================================================================
import { supabase } from '../../lib/supabase'
import type { MixIssueStatus, MixViTri } from './mixService'
import type { RawLotTrangThai } from './rawLotService'

export interface MixLanChen {
  id: string; status: MixIssueStatus
  shift_date: string; shift_id: string | null; shift_name: string | null; team: string | null
  out_at: string; out_name: string | null
  kg_out: number; kg_return: number | null
  vi_tri: MixViTri | null; pallet_code: string | null; lot_so_lo: string | null; lot_code: string
  so_anh: number
  /** các mã của phiếu (chèn chung nhiều mã → kg chia đều) */
  ma_ids: string[]
}
export interface MaCoChen { raw_lot_id: string; ma: string; trang_thai: RawLotTrangThai | null; so_lan: number; kg: number; lan_cuoi: string | null }
export interface TomTatMa {
  kg: number; so_lan: number; so_ngay: number; kg_lay: number; kg_tra: number
  theo_vi_tri: Record<MixViTri, number>
  day_chuyen: { so_lan: number; kg: number }
  cho_ky: number
  lan_cuoi: string | null
}
export interface NhomCa { key: string; shift_date: string; shift_name: string | null; team: string | null; kg: number; items: { lan: MixLanChen; so: number }[] }

const num = (v: unknown): number => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0 }
const r2 = (n: number) => Math.round(n * 100) / 100
const maIds = (r: any): string[] => (Array.isArray(r.raw_lot_ids) && r.raw_lot_ids.length ? r.raw_lot_ids : r.raw_lot_id ? [r.raw_lot_id] : [])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Đọc hết kết quả (PostgREST cắt 1000 dòng một lần). `taoQuery` phải có thứ tự sắp xếp ổn định. */
async function docHet(taoQuery: () => any): Promise<any[]> {
  const out: any[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await taoQuery().range(from, from + 999)
    if (error) throw error
    out.push(...(data ?? []))
    if (!data || data.length < 1000) return out
  }
}

/** kg tính cho MỘT mã của một lần chèn */
export const kgCuaMa = (x: MixLanChen): number => (x.kg_out - (x.kg_return ?? 0)) / Math.max(x.ma_ids.length, 1)

export function tomTatMa(ds: MixLanChen[]): TomTatMa {
  const ngay = new Set<string>()
  const t: TomTatMa = { kg: 0, so_lan: ds.length, so_ngay: 0, kg_lay: 0, kg_tra: 0, theo_vi_tri: { be_slap: 0, may_mix: 0, bang_tai: 0 }, day_chuyen: { so_lan: 0, kg: 0 }, cho_ky: 0, lan_cuoi: null }
  for (const x of ds) {
    const chia = Math.max(x.ma_ids.length, 1)
    const kg = kgCuaMa(x)
    ngay.add(x.shift_date)
    t.kg += kg; t.kg_lay += x.kg_out / chia; t.kg_tra += (x.kg_return ?? 0) / chia
    if (x.vi_tri) t.theo_vi_tri[x.vi_tri] += kg
    if (x.status === 'issued') { t.day_chuyen.so_lan += 1; t.day_chuyen.kg += kg }
    else if (x.status !== 'received') t.cho_ky += 1
    if (!t.lan_cuoi || x.out_at > t.lan_cuoi) t.lan_cuoi = x.out_at
  }
  t.so_ngay = ngay.size
  t.kg = r2(t.kg); t.kg_lay = r2(t.kg_lay); t.kg_tra = r2(t.kg_tra); t.day_chuyen.kg = r2(t.day_chuyen.kg)
  for (const k of Object.keys(t.theo_vi_tri) as MixViTri[]) t.theo_vi_tri[k] = r2(t.theo_vi_tri[k])
  return t
}

/** Gom theo ca, ca mới nhất đứng đầu; trong ca số lần đếm theo thứ tự lấy (L1 là lần sớm nhất của mã trong ca đó) */
export function theoCa(ds: MixLanChen[]): NhomCa[] {
  const m = new Map<string, MixLanChen[]>()
  for (const x of [...ds].sort((a, b) => b.out_at.localeCompare(a.out_at))) {
    const key = `${x.shift_date}|${x.shift_id ?? ''}`
    const list = m.get(key)
    if (list) list.push(x); else m.set(key, [x])
  }
  return [...m.entries()].map(([key, list]) => ({
    key, shift_date: list[0].shift_date, shift_name: list[0].shift_name, team: list.find((x) => x.team)?.team ?? null,
    kg: r2(list.reduce((s, x) => s + kgCuaMa(x), 0)),
    items: list.map((lan, i) => ({ lan, so: list.length - i })),
  }))
}

// ---- Lọc theo HÀNG CHÈN (điện thoại, 28/12/2026) — lọc phía máy trên các lần chèn đã nạp của MỘT mã ----
/** Tên hàng chèn của một lần chèn = số lô thủ kho ghi (BAO TRONG, DKL, SVR, STD…), chưa ghi thì mã lô — đúng chữ in trên dòng
 *  lịch sử. Cùng tên ở nhiều lô thật (vd BAO TRONG ở 2 lô) gộp làm một: xưởng gọi theo loại hàng, không theo mã lô. */
export const hangChenCua = (x: MixLanChen): string => x.lot_so_lo || x.lot_code
/** Không chọn hàng nào = không lọc; chọn nhiều = lấy cả các hàng đó */
export const khopHangChen = (x: MixLanChen, chon: readonly string[]): boolean => !chon.length || chon.includes(hangChenCua(x))
export interface HangChenMuc { ten: string; kg: number; so_lan: number; on: boolean }

/** Các hàng chèn đã chèn vào mã, nhiều kg trước; thêm hàng đang chọn mà mã này không có (0 kg — đổi mã vẫn bỏ chọn được) */
export function hangChenCuaMa(ds: MixLanChen[], chon: readonly string[]): HangChenMuc[] {
  const m = new Map<string, { kg: number; so_lan: number }>()
  for (const x of ds) {
    const ten = hangChenCua(x)
    const a = m.get(ten) ?? { kg: 0, so_lan: 0 }
    a.kg += kgCuaMa(x); a.so_lan += 1
    m.set(ten, a)
  }
  for (const ten of chon) if (!m.has(ten)) m.set(ten, { kg: 0, so_lan: 0 })
  return [...m.entries()]
    .map(([ten, a]) => ({ ten, kg: r2(a.kg), so_lan: a.so_lan, on: chon.includes(ten) }))
    .sort((p, q) => q.kg - p.kg || p.ten.localeCompare(q.ten, 'vi'))
}

/** Lọc các nhóm ca đã đánh số theo hàng chèn: GIỮ số L của lần chèn trong ca như lúc không lọc, bỏ nhóm rỗng, tính lại kg nhóm */
export function locNhomCa(nhom: NhomCa[], chon: readonly string[]): NhomCa[] {
  if (!chon.length) return nhom
  return nhom.map((g) => {
    const items = g.items.filter((i) => khopHangChen(i.lan, chon))
    return { ...g, items, kg: r2(items.reduce((s, i) => s + kgCuaMa(i.lan), 0)) }
  }).filter((g) => g.items.length)
}

export const mixMaLichSuService = {
  /** Mọi lần chèn (chưa huỷ) vào một mã — gồm cả lần chèn chung nhiều mã */
  async lichSu(facilityId: string, rawLotId: string): Promise<MixLanChen[]> {
    if (!UUID.test(rawLotId)) throw new Error('Mã không hợp lệ')
    const rows = await docHet(() => supabase.from('v_mix_issues')
      .select('id,status,shift_date,shift_id,shift_name,team,out_at,out_name,kg_out,kg_return,vi_tri,pallet_code,lot_so_lo,lot_code,so_anh_lay,so_anh_tra,raw_lot_id,raw_lot_ids')
      .eq('facility_id', facilityId).neq('status', 'cancelled')
      .or(`raw_lot_ids.cs.{${rawLotId}},and(raw_lot_ids.is.null,raw_lot_id.eq.${rawLotId})`)
      .order('out_at', { ascending: false }).order('id', { ascending: false }))
    return rows.map((r) => ({
      id: r.id, status: r.status, shift_date: r.shift_date, shift_id: r.shift_id, shift_name: r.shift_name, team: r.team,
      out_at: r.out_at, out_name: r.out_name, kg_out: num(r.kg_out), kg_return: r.kg_return === null ? null : num(r.kg_return),
      vi_tri: r.vi_tri, pallet_code: r.pallet_code, lot_so_lo: r.lot_so_lo, lot_code: r.lot_code,
      so_anh: num(r.so_anh_lay) + num(r.so_anh_tra), ma_ids: maIds(r),
    }))
  },

  /** Danh sách mã để chọn: mã đang chạy (kể cả chưa chèn) + mã từng được chèn; đang chạy trước, rồi theo lần chèn cuối */
  async maCoChen(facilityId: string): Promise<MaCoChen[]> {
    const rows = await docHet(() => supabase.from('mix_issues')
      .select('id,kg_out,kg_return,out_at,raw_lot_id,raw_lot_ids')
      .eq('facility_id', facilityId).neq('status', 'cancelled')
      .order('out_at', { ascending: false }).order('id', { ascending: false }))
    const acc = new Map<string, { so_lan: number; kg: number; lan_cuoi: string | null }>()
    for (const r of rows) {
      const ids = maIds(r)
      const kg = (num(r.kg_out) - num(r.kg_return)) / Math.max(ids.length, 1)
      for (const id of ids) {
        const a = acc.get(id) ?? { so_lan: 0, kg: 0, lan_cuoi: null }
        a.so_lan += 1; a.kg += kg
        if (!a.lan_cuoi || r.out_at > a.lan_cuoi) a.lan_cuoi = r.out_at
        acc.set(id, a)
      }
    }

    const ten = new Map<string, { ma: string; trang_thai: RawLotTrangThai | null }>()
    const COT = 'raw_lot_id,ma,trang_thai'
    const nap = (data: any[] | null) => { for (const r of data ?? []) ten.set(r.raw_lot_id, { ma: r.ma, trang_thai: r.trang_thai ?? null }) }
    const dc = await supabase.from('v_raw_lot_balance').select(COT).eq('facility_id', facilityId).eq('trang_thai', 'dang_chay')
    if (dc.error) throw dc.error
    nap(dc.data)
    const thieu = [...acc.keys()].filter((id) => !ten.has(id))
    for (let i = 0; i < thieu.length; i += 100) {
      const { data, error } = await supabase.from('v_raw_lot_balance').select(COT).in('raw_lot_id', thieu.slice(i, i + 100))
      if (error) throw error
      nap(data)
    }

    return [...ten.entries()].map(([raw_lot_id, t]) => {
      const a = acc.get(raw_lot_id)
      return { raw_lot_id, ma: t.ma, trang_thai: t.trang_thai, so_lan: a?.so_lan ?? 0, kg: r2(a?.kg ?? 0), lan_cuoi: a?.lan_cuoi ?? null }
    }).sort((x, y) => Number(y.trang_thai === 'dang_chay') - Number(x.trang_thai === 'dang_chay') || (y.lan_cuoi ?? '').localeCompare(x.lan_cuoi ?? '') || x.ma.localeCompare(y.ma))
  },
}
