-- ============================================================================
-- QUẢN LÝ MÃ TRÊN MÁY CHẤM CÔNG TỪ ERP — hàng lệnh, trạm làm (28/12/2026, owner chốt 4 câu)
-- File: docs/migrations/hr_mcc_p4_lenh_may.sql · dựa trên hr_mcc_p1_tram_cham_cong.sql (thân fn_mcc_push đã soát khớp DB)
-- ============================================================================
-- ERP KHÔNG nói chuyện thẳng với máy chấm công. Người có quyền máy chấm công (fn_mcc_quyen) xếp LỆNH vào mcc_lenh;
-- trạm ở nhà máy (cùng mạng với máy) lấy lệnh ở mỗi lượt (5 phút), SAU khi đọc máy xong + đã đóng kết nối đọc + đã gửi
-- lượt quẹt; mở MỘT kết nối riêng để làm lệnh (không bao giờ 2 kết nối cùng lúc), đọc lại máy để kiểm, rồi báo kết quả. 5 loại lệnh:
--   them     ERP cấp MÃ MỚI (chưa từng có trên máy) + tên. Hành chính đăng ký khuôn mặt TẠI MÁY vào đúng mã đó → lượt
--            trạm kế tiếp thấy mã → đẩy tên lên máy + ghép mã ↔ nhân viên. Chưa thấy mã trên máy: trạng thái 'cho_may'.
--   doi_ten  đổi tên hiện trên máy
--   khoa     khoá mã (nghỉ việc): máy không nhận mặt / thẻ / mật mã của mã này; mã + lượt cũ giữ nguyên
--   mo       mở khoá
--   xoa      xoá mã khỏi máy — CHỈ mã ĐÃ KHOÁ ("khoá trước, xoá sau"); dòng mcc_people giữ (lượt cũ vẫn về đúng người)
-- Chặn ở DB: mã quản trị máy · mã đã có lệnh đang chờ · "them" chỉ mã CHƯA TỪNG có (mã cũ = lượt cũ về nhầm người) ·
--   xoá khi chưa khoá. Trạm chặn thêm: tên trên máy phải còn khớp lúc tạo lệnh; đọc lại máy sau mỗi lệnh; mã khác đổi = dừng
--   + tự tắt lệnh (tệp TAT_LENH.txt ở trạm). Trạm (tram-1.1) làm lệnh SAU khi đã gửi lượt quẹt — lệnh treo không làm chậm công.
--   Lệnh làm lại không hại (trạm so trạng thái máy trước khi ghi) → trạm chưa làm kịp / chưa kiểm được thì trả lệnh về hàng ('cho').
-- Tên trên máy: chữ không dấu, số, dấu cách . - ; tối đa 15 ký tự (tên dài nhất đang có trên máy = 15).
-- Không đọc / gửi khuôn mặt, vân tay. Chỉ THÊM (cột khoa, bảng mcc_lenh, 5 hàm) + thay fn_mcc_push / fn_mcc_ten_toi /
--   v_mcc_ma (hành vi cũ giữ nguyên; trạm cũ không gửi "khoa" thì cột giữ giá trị cũ).
-- Chạy qua agent_sql: KHÔNG BEGIN/COMMIT. Chạy lại được.
-- ============================================================================

-- ── 1) Cờ "đã khoá trên máy" (trạm báo: MỌI bản ghi của mã đều tắt) ──────────
alter table public.mcc_people add column if not exists khoa boolean;

-- ── 2) fn_mcc_push: thêm khoa (còn lại y nguyên p1) ─────────────────────────
create or replace function public.fn_mcc_push(p_device text, p_token text, p_doc jsonb, p_people jsonb, p_punches jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_dev mcc_devices%rowtype;
  v_ok boolean := coalesce((p_doc ->> 'ok')::boolean, false);
  v_bat_dau timestamptz := nullif(p_doc ->> 'bat_dau', '')::timestamptz;
  v_ds_du boolean := coalesce((p_doc ->> 'ds_ma_du')::boolean, false);
  v_moi int := 0;
  v_ma_moi text[];
  v_ma_mat text[];
  v_ma_lai text[];
  v_tong int;
begin
  select * into v_dev from mcc_devices where code = p_device and active;
  if not found or p_token is null
     or v_dev.token_sha256 <> encode(sha256(convert_to(p_token, 'UTF8')), 'hex') then
    raise exception 'MCC_TOKEN_SAI';
  end if;
  if jsonb_array_length(coalesce(p_people, '[]')) > 3000 or jsonb_array_length(coalesce(p_punches, '[]')) > 5000 then
    raise exception 'MCC_QUA_LON';
  end if;

  -- 1) danh sách mã (mã mới = lần đầu thấy; mã đã xoá rồi xuất hiện lại → đánh dấu để Hành chính kiểm)
  with vao as (
    select distinct on (btrim(x.ma)) btrim(x.ma) as ma, nullif(btrim(x.ten), '') as ten,
           x.quan_tri, x.khuon_mat, x.the_tu, x.mat_ma, x.van_tay, x.khoa
    from jsonb_to_recordset(coalesce(p_people, '[]'))
      as x(ma text, ten text, quan_tri boolean, khuon_mat boolean, the_tu boolean, mat_ma boolean, van_tay int, khoa boolean)
    where btrim(coalesce(x.ma, '')) <> ''
  ), ghi as (
    insert into mcc_people as p (device_code, ma, ten_may, quan_tri, khuon_mat, the_tu, mat_ma, van_tay, khoa, tren_may, thay_luc)
    select p_device, v.ma, v.ten, v.quan_tri, v.khuon_mat, v.the_tu, v.mat_ma, v.van_tay, v.khoa, true, coalesce(v_bat_dau, now())
    from vao v
    on conflict (device_code, ma) do update set
      ten_may = coalesce(excluded.ten_may, p.ten_may),
      quan_tri = coalesce(excluded.quan_tri, p.quan_tri),
      khuon_mat = coalesce(excluded.khuon_mat, p.khuon_mat),
      the_tu = coalesce(excluded.the_tu, p.the_tu),
      mat_ma = coalesce(excluded.mat_ma, p.mat_ma),
      van_tay = coalesce(excluded.van_tay, p.van_tay),
      khoa = coalesce(excluded.khoa, p.khoa),
      tren_may = true,
      xuat_hien_lai_luc = case when p.mat_luc is not null and not p.tren_may then coalesce(v_bat_dau, now()) else p.xuat_hien_lai_luc end
    returning p.ma, (p.xmax = 0) as la_moi, p.xuat_hien_lai_luc
  )
  select array_agg(ma) filter (where la_moi),
         array_agg(ma) filter (where not la_moi and xuat_hien_lai_luc = coalesce(v_bat_dau, now()))
    into v_ma_moi, v_ma_lai from ghi;

  -- danh sách đọc trọn vẹn → mã không còn trên máy = đã xoá trên máy (giữ dòng: lượt cũ vẫn phải về đúng người)
  if v_ok and v_ds_du and jsonb_array_length(coalesce(p_people, '[]')) > 0 then
    with mat as (
      update mcc_people p set tren_may = false, mat_luc = coalesce(v_bat_dau, now())
      where p.device_code = p_device and p.tren_may
        and p.ma not in (select btrim(x.ma) from jsonb_to_recordset(coalesce(p_people, '[]')) as x(ma text)
                         where btrim(coalesce(x.ma, '')) <> '')
      returning p.ma
    ) select array_agg(ma) into v_ma_mat from mat;
  end if;

  -- 2) lượt quẹt (mã chỉ có trong lượt — đã xoá khỏi máy — vẫn có dòng mã, không còn trên máy)
  insert into mcc_people (device_code, ma, tren_may, thay_luc)
  select distinct p_device, btrim(x.ma), false, coalesce(v_bat_dau, now())
  from jsonb_to_recordset(coalesce(p_punches, '[]')) as x(ma text)
  where btrim(coalesce(x.ma, '')) <> ''
  on conflict do nothing;

  insert into mcc_punches (device_code, ma, punch_at, verify_mode)
  select p_device, btrim(x.ma), x.t, x.v
  from jsonb_to_recordset(coalesce(p_punches, '[]')) as x(ma text, t timestamptz, v int)
  where btrim(coalesce(x.ma, '')) <> '' and x.t is not null
  on conflict do nothing;
  get diagnostics v_moi = row_count;

  -- 3) trạng thái đọc máy; nhật ký chỉ khi đổi ok ↔ lỗi hoặc có mã mới / mất / xuất hiện lại.
  --    p_doc = null: đợt gửi lượt ở giữa (gửi bù nhiều lượt) — chỉ thêm lượt, không đổi trạng thái
  if p_doc is not null then
  update mcc_devices set
    doc_thu_luc = now(),
    doc_ket_qua = case when v_ok then 'ok' else 'loi' end,
    doc_thong_diep = left(p_doc ->> 'thong_diep', 4000),
    doc_luc = case when v_ok and v_bat_dau is not null then greatest(coalesce(doc_luc, v_bat_dau), v_bat_dau) else doc_luc end,
    so_ma_tren_may = case when v_ok and v_ds_du then nullif(p_doc ->> 'so_ma', '')::int else so_ma_tren_may end,
    so_luot_tren_may = case when v_ok then coalesce(nullif(p_doc ->> 'so_luot', '')::int, so_luot_tren_may) else so_luot_tren_may end,
    gio_may = coalesce(nullif(p_doc ->> 'gio_may', ''), gio_may),
    tram_phien_ban = coalesce(nullif(p_doc ->> 'phien_ban', ''), tram_phien_ban),
    tram_may_tinh = coalesce(nullif(p_doc ->> 'may_tinh', ''), tram_may_tinh)
  where code = p_device;

  if (case when v_ok then 'ok' else 'loi' end) is distinct from v_dev.doc_ket_qua
     or v_ma_moi is not null or v_ma_mat is not null or v_ma_lai is not null then
    insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
    values (p_device, 'doc', case when v_ok then 'ok' else 'loi' end,
      concat_ws(' · ',
        case when v_ok then 'Đọc máy được' else 'KHÔNG đọc được máy chấm công' end,
        nullif(left(p_doc ->> 'thong_diep', 300), ''),
        case when v_ma_moi is not null then 'mã mới trên máy: ' || array_to_string(v_ma_moi, ', ') end,
        case when v_ma_mat is not null then 'mã đã xoá khỏi máy: ' || array_to_string(v_ma_mat, ', ') end,
        case when v_ma_lai is not null then 'mã đã xoá nay có lại trên máy (kiểm tra người): ' || array_to_string(v_ma_lai, ', ') end),
      jsonb_build_object('ma_moi', v_ma_moi, 'ma_mat', v_ma_mat, 'ma_lai', v_ma_lai, 'luot_moi', v_moi));
  end if;
  end if;

  select count(*) into v_tong from mcc_punches where device_code = p_device;
  return jsonb_build_object('ok', true, 'luot_moi', v_moi, 'tong_luot', v_tong,
    'ma_moi', coalesce(to_jsonb(v_ma_moi), '[]'), 'ma_mat', coalesce(to_jsonb(v_ma_mat), '[]'));
end $$;

-- ── 3) Tên người thao tác: lệnh do trạm báo xong → tên NGƯỜI TẠO LỆNH (không phải "Hệ thống") ──
create or replace function public.fn_mcc_ten_toi() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    nullif(current_setting('mcc.ten_nguoi', true), ''),
    (select e.full_name from employees e where e.user_id = auth.uid() order by (e.status = 'active') desc limit 1),
    auth.jwt() ->> 'email',
    'Hệ thống')
$$;

-- ── 4) Hàng lệnh ────────────────────────────────────────────────────────────
create table if not exists public.mcc_lenh (
  id bigint generated always as identity primary key,
  device_code text not null references public.mcc_devices(code) on delete cascade,
  ma text not null check (ma ~ '^[1-9][0-9]{0,7}$'),
  loai text not null check (loai in ('them', 'doi_ten', 'khoa', 'mo', 'xoa')),
  ten text check (ten is null or ten ~ '^[A-Za-z0-9][A-Za-z0-9 .-]{0,14}$'),   -- them / doi_ten: tên đẩy lên máy (≤ 15)
  ten_truoc text,                                  -- tên trên máy lúc tạo lệnh — trạm chỉ làm khi máy còn đúng tên này
  employee_id uuid references public.employees(id) on delete set null,   -- them: nhân viên sẽ ghép khi mã lên máy
  ly_do text,
  trang_thai text not null default 'cho'
    check (trang_thai in ('cho', 'dang_lam', 'cho_may', 'xong', 'loi', 'huy')),
  ket_qua text,                                    -- câu trạm báo
  chi_tiet jsonb,
  so_lan int not null default 0,                   -- số lượt trạm đã cầm lệnh
  tao_boi uuid,
  tao_boi_ten text,
  tao_luc timestamptz not null default now(),
  lam_luc timestamptz,                             -- lần trạm cầm lệnh gần nhất
  xong_luc timestamptz,
  huy_boi_ten text,
  huy_luc timestamptz,
  check (loai not in ('them', 'doi_ten') or ten is not null)
);
create unique index if not exists ux_mcc_lenh_mot_ma_dang_cho
  on public.mcc_lenh (device_code, ma) where trang_thai in ('cho', 'dang_lam', 'cho_may');
create index if not exists ix_mcc_lenh_luc on public.mcc_lenh (device_code, tao_luc desc);

alter table public.mcc_lenh enable row level security;
drop policy if exists mcc_lenh_doc on public.mcc_lenh;
create policy mcc_lenh_doc on public.mcc_lenh for select to authenticated using (public.fn_mcc_quyen());
revoke all on public.mcc_lenh from anon, authenticated;
grant select on public.mcc_lenh to authenticated;          -- ghi CHỈ qua hàm bên dưới
grant all on public.mcc_lenh to service_role;

-- ── 5) Mã mới gợi ý: số kế tiếp sau mã lớn nhất từng có (dưới 9000 — dải 9xxx để thử), bỏ mã đang có lệnh ──
create or replace function public.fn_mcc_ma_goi_y(p_device text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v int;
begin
  if not public.fn_mcc_quyen() then raise exception 'MCC_KHONG_CO_QUYEN'; end if;
  -- ép kiểu trong CASE: điều kiện WHERE không bảo đảm thứ tự tính, mã chữ sẽ làm hỏng ::int
  select greatest(
    coalesce((select max(n) from (select case when ma ~ '^[0-9]{1,8}$' then ma::int end as n
                                  from mcc_people where device_code = p_device) x where n < 9000), 0),
    coalesce((select max(ma::int) from mcc_lenh where device_code = p_device and loai = 'them'
              and trang_thai in ('cho', 'dang_lam', 'cho_may')), 0)) + 1 into v;
  if v >= 9000 then raise exception 'MCC_HET_MA'; end if;
  return v::text;
end $$;

-- ── 6) ERP tạo / huỷ lệnh ───────────────────────────────────────────────────
create or replace function public.fn_mcc_lenh_tao(p_device text, p_loai text, p_ma text, p_ten text default null,
  p_employee uuid default null, p_ly_do text default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_p mcc_people%rowtype;
  v_co boolean;
  v_ma text := btrim(coalesce(p_ma, ''));
  v_ten text := nullif(btrim(regexp_replace(coalesce(p_ten, ''), '\s+', ' ', 'g')), '');
  v_id bigint;
begin
  if not public.fn_mcc_quyen() then raise exception 'MCC_KHONG_CO_QUYEN'; end if;
  if not exists (select 1 from mcc_devices where code = p_device and active) then raise exception 'MCC_MAY_KHONG_CO'; end if;
  if p_loai is null or p_loai not in ('them', 'doi_ten', 'khoa', 'mo', 'xoa') then raise exception 'MCC_LENH_SAI'; end if;
  if v_ma !~ '^[1-9][0-9]{0,7}$' then raise exception 'MCC_MA_SAI'; end if;
  if p_loai in ('them', 'doi_ten') and (v_ten is null or v_ten !~ '^[A-Za-z0-9][A-Za-z0-9 .-]{0,14}$') then
    raise exception 'MCC_TEN_SAI';
  end if;
  if exists (select 1 from mcc_lenh where device_code = p_device and ma = v_ma and trang_thai in ('cho', 'dang_lam', 'cho_may')) then
    raise exception 'MCC_MA_DANG_CO_LENH';
  end if;

  select * into v_p from mcc_people where device_code = p_device and ma = v_ma;
  v_co := found;
  if p_loai = 'them' then
    if v_co then raise exception 'MCC_MA_DA_DUNG'; end if;           -- mã từng có trên máy: lượt cũ sẽ về nhầm người mới
    if v_ma::int >= 9000 then raise exception 'MCC_MA_THU'; end if;  -- dải 9xxx để thử
    if p_employee is null or not exists (select 1 from employees where id = p_employee and status = 'active') then
      raise exception 'MCC_THIEU_NHAN_VIEN';
    end if;
    if exists (select 1 from mcc_lenh where device_code = p_device and loai = 'them' and employee_id = p_employee
               and trang_thai in ('cho', 'dang_lam', 'cho_may')) then
      raise exception 'MCC_NHAN_VIEN_DANG_CHO_MA';
    end if;
  else
    if not v_co or not v_p.tren_may then raise exception 'MCC_MA_KHONG_TREN_MAY'; end if;
    if coalesce(v_p.quan_tri, false) then raise exception 'MCC_MA_QUAN_TRI'; end if;
    if p_loai = 'khoa' and coalesce(v_p.khoa, false) then raise exception 'MCC_DA_KHOA'; end if;
    if p_loai in ('mo', 'xoa') and not coalesce(v_p.khoa, false) then
      raise exception '%', case when p_loai = 'xoa' then 'MCC_XOA_PHAI_KHOA' else 'MCC_CHUA_KHOA' end;
    end if;
    if p_loai = 'doi_ten' and v_ten = coalesce(v_p.ten_may, '') then raise exception 'MCC_TEN_KHONG_DOI'; end if;
  end if;

  insert into mcc_lenh (device_code, ma, loai, ten, ten_truoc, employee_id, ly_do, trang_thai, tao_boi, tao_boi_ten)
  values (p_device, v_ma, p_loai,
    case when p_loai in ('them', 'doi_ten') then v_ten end,
    case when p_loai <> 'them' then v_p.ten_may end,
    case when p_loai = 'them' then p_employee end,
    nullif(btrim(coalesce(p_ly_do, '')), ''),
    case when p_loai = 'them' then 'cho_may' else 'cho' end,
    auth.uid(), public.fn_mcc_ten_toi())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.fn_mcc_lenh_huy(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if not public.fn_mcc_quyen() then raise exception 'MCC_KHONG_CO_QUYEN'; end if;
  update mcc_lenh set trang_thai = 'huy', huy_luc = now(), huy_boi_ten = public.fn_mcc_ten_toi()
  where id = p_id and trang_thai in ('cho', 'cho_may');       -- trạm đang cầm lệnh (dang_lam) thì không huỷ được
  get diagnostics v = row_count;
  if v = 0 then raise exception 'MCC_LENH_KHONG_HUY_DUOC'; end if;
end $$;

-- ── 7) Trạm lấy lệnh (token của máy) ────────────────────────────────────────
-- 'cho' → 'dang_lam' (tối đa p_toi_da lệnh / lượt, cũ trước); 'cho_may' giữ nguyên, lấy hết (trạm xem mã đã lên máy chưa — không
-- tính lần cầm); 'dang_lam' quá 10 phút = lượt trước bị cắt giữa chừng → cầm lại. so_lan = số lượt trạm đã cầm lệnh.
drop function if exists public.fn_mcc_lenh_lay(text, text);
create or replace function public.fn_mcc_lenh_lay(p_device text, p_token text, p_toi_da int default 5) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_dev mcc_devices%rowtype; v jsonb;
begin
  select * into v_dev from mcc_devices where code = p_device and active;
  if not found or p_token is null
     or v_dev.token_sha256 <> encode(sha256(convert_to(p_token, 'UTF8')), 'hex') then
    raise exception 'MCC_TOKEN_SAI';
  end if;
  with cho_may as (
    select l.id from mcc_lenh l
    where l.device_code = p_device and l.trang_thai = 'cho_may'
    order by l.id limit 50
    for update skip locked
  ), cho as (
    select l.id from mcc_lenh l
    where l.device_code = p_device
      and (l.trang_thai = 'cho' or (l.trang_thai = 'dang_lam' and l.lam_luc < now() - interval '10 minutes'))
    order by l.id limit greatest(1, least(coalesce(p_toi_da, 5), 20))
    for update skip locked
  ), lay as (
    update mcc_lenh l set
      trang_thai = case when l.trang_thai = 'cho_may' then 'cho_may' else 'dang_lam' end,
      lam_luc = now(),
      so_lan = l.so_lan + case when l.trang_thai = 'cho_may' then 0 else 1 end
    where l.id in (select id from cho_may union all select id from cho)
    returning l.id, l.ma, l.loai, l.ten, l.ten_truoc, l.trang_thai, l.so_lan, l.ket_qua, l.chi_tiet
  ) select coalesce(jsonb_agg(to_jsonb(lay) order by lay.id), '[]'::jsonb) into v from lay;
  return v;
end $$;

-- ── 8) Trạm báo kết quả ─────────────────────────────────────────────────────
-- p_trang_thai: 'xong' | 'loi' (hết) · 'cho' (trạm trả lệnh về hàng: chưa làm kịp / chưa kiểm được — lượt sau làm lại;
--   lệnh them về 'cho_may') · 'cho_may' (them: chưa thấy mã trên máy — chờ đăng ký mặt). chi_tiet: trạm gửi trọn (thay cái cũ).
create or replace function public.fn_mcc_lenh_bao(p_device text, p_token text, p_id bigint, p_trang_thai text,
  p_thong_diep text, p_chi_tiet jsonb default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_dev mcc_devices%rowtype;
  v_l mcc_lenh%rowtype;
  v_viec text;
begin
  select * into v_dev from mcc_devices where code = p_device and active;
  if not found or p_token is null
     or v_dev.token_sha256 <> encode(sha256(convert_to(p_token, 'UTF8')), 'hex') then
    raise exception 'MCC_TOKEN_SAI';
  end if;
  if p_trang_thai is null or p_trang_thai not in ('xong', 'loi', 'cho', 'cho_may') then raise exception 'MCC_LENH_SAI'; end if;
  select * into v_l from mcc_lenh where id = p_id and device_code = p_device and trang_thai in ('dang_lam', 'cho_may') for update;
  if not found then return; end if;                            -- đã huỷ / đã báo — bỏ qua
  if p_trang_thai = 'cho_may' and v_l.loai <> 'them' then raise exception 'MCC_LENH_SAI'; end if;

  if p_trang_thai in ('cho', 'cho_may') then                   -- về hàng, không nhật ký
    update mcc_lenh set trang_thai = case when v_l.loai = 'them' then 'cho_may' else 'cho' end,
      ket_qua = left(p_thong_diep, 1000), chi_tiet = coalesce(p_chi_tiet, chi_tiet)
    where id = v_l.id;
    return;
  end if;

  update mcc_lenh set trang_thai = p_trang_thai, ket_qua = left(p_thong_diep, 1000),
    chi_tiet = coalesce(p_chi_tiet, chi_tiet), xong_luc = now()
  where id = v_l.id;

  -- người sửa trên các dòng bị đụng = người tạo lệnh (fn_mcc_ten_toi đọc biến này)
  perform set_config('mcc.ten_nguoi', coalesce(v_l.tao_boi_ten, 'Hệ thống'), true);
  v_viec := case v_l.loai when 'them' then 'thêm mã lên máy, tên ' || v_l.ten
                          when 'doi_ten' then 'đổi tên trên máy → ' || v_l.ten
                          when 'khoa' then 'khoá trên máy' when 'mo' then 'mở khoá trên máy' else 'xoá khỏi máy' end;

  if p_trang_thai = 'xong' then
    if v_l.loai = 'them' then
      insert into mcc_people (device_code, ma, ten_may, tren_may, thay_luc, khoa)
      values (p_device, v_l.ma, v_l.ten, true, now(), false)
      on conflict (device_code, ma) do update set ten_may = excluded.ten_may, tren_may = true;
      update mcc_people set employee_id = v_l.employee_id
        where device_code = p_device and ma = v_l.ma and employee_id is null and not bo_qua;   -- trigger ghi nhật ký ghép mã
    elsif v_l.loai = 'doi_ten' then
      update mcc_people set ten_may = v_l.ten where device_code = p_device and ma = v_l.ma;
    elsif v_l.loai in ('khoa', 'mo') then
      update mcc_people set khoa = (v_l.loai = 'khoa') where device_code = p_device and ma = v_l.ma;
    else
      update mcc_people set tren_may = false, mat_luc = now() where device_code = p_device and ma = v_l.ma;
    end if;
  end if;

  insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
  values (p_device, 'sua', case when p_trang_thai = 'xong' then 'lenh_' || v_l.loai else 'lenh_loi' end,
    format('%s: mã %s%s — %s%s', coalesce(v_l.tao_boi_ten, 'Hệ thống'), v_l.ma, coalesce(' (' || v_l.ten_truoc || ')', ''), v_viec,
      case when p_trang_thai = 'xong' then '' else ' — KHÔNG làm được: ' || coalesce(left(p_thong_diep, 300), '?') end),
    jsonb_build_object('lenh_id', v_l.id, 'loai', v_l.loai, 'ma', v_l.ma, 'trang_thai', p_trang_thai, 'chi_tiet', p_chi_tiet));
end $$;

-- ── 9) View mã: thêm cờ khoá (cột mới ở CUỐI — create or replace view chỉ cho thêm cuối) ──
create or replace view public.v_mcc_ma with (security_invoker = true) as
select p.device_code, p.ma, p.ten_may, p.quan_tri, p.khuon_mat, p.the_tu, p.mat_ma, p.van_tay,
       p.tren_may, p.thay_luc, p.mat_luc, p.xuat_hien_lai_luc, p.employee_id, p.bo_qua, p.ma_cu, p.ghi_chu,
       p.sua_boi_ten, p.sua_luc,
       e.full_name as nv_ten, e.code as nv_ma, e.status as nv_trang_thai, d.code as nv_bo_phan, d.name as nv_ten_bo_phan,
       l.luot_cuoi, coalesce(l.so_luot_30n, 0) as so_luot_30n,
       p.khoa
from public.mcc_people p
left join public.employees e on e.id = p.employee_id
left join public.departments d on d.id = e.department_id
left join lateral (
  select max(c.punch_at) filter (where not c.bo_qua) as luot_cuoi,
         count(*) filter (where c.punch_at > now() - interval '30 days')::int as so_luot_30n
  from public.mcc_punches c where c.device_code = p.device_code and c.ma = p.ma
) l on true;
grant select on public.v_mcc_ma to authenticated;
grant all on public.v_mcc_ma to service_role;

-- ── 10) Quyền gọi hàm ───────────────────────────────────────────────────────
revoke all on function public.fn_mcc_ma_goi_y(text), public.fn_mcc_lenh_tao(text, text, text, text, uuid, text),
  public.fn_mcc_lenh_huy(bigint) from public, anon;
grant execute on function public.fn_mcc_ma_goi_y(text), public.fn_mcc_lenh_tao(text, text, text, text, uuid, text),
  public.fn_mcc_lenh_huy(bigint) to authenticated;
revoke all on function public.fn_mcc_lenh_lay(text, text, int), public.fn_mcc_lenh_bao(text, text, bigint, text, text, jsonb) from public;
grant execute on function public.fn_mcc_lenh_lay(text, text, int), public.fn_mcc_lenh_bao(text, text, bigint, text, text, jsonb)
  to anon, authenticated;                                   -- trạm gọi bằng khoá công khai + token máy (kiểm trong hàm)
grant execute on function public.fn_mcc_ma_goi_y(text), public.fn_mcc_lenh_tao(text, text, text, text, uuid, text),
  public.fn_mcc_lenh_huy(bigint), public.fn_mcc_lenh_lay(text, text, int),
  public.fn_mcc_lenh_bao(text, text, bigint, text, text, jsonb) to service_role;
