-- ============================================================================
-- TRẠM CHẤM CÔNG — máy chấm công khuôn mặt → ERP TỰ CHẠY (26/12/2026, owner duyệt "đồng ý cả gói")
-- File: docs/migrations/hr_mcc_p1_tram_cham_cong.sql
-- ============================================================================
-- Máy tính ở nhà máy (TRẠM — chương trình đọc máy, không nằm trong repo) đọc máy chấm công 5 phút/lần, đẩy danh sách
-- mã + lượt quẹt + trạng thái đọc lên qua fn_mcc_push (token riêng của máy, chỉ lưu sha256), rồi gọi hàm máy chủ
-- mcc-nap (supabase/functions/mcc-nap) tính công vào bảng attendance. Những thứ trước đây gõ cứng trong bộ nạp trên
-- máy tính nay là DỮ LIỆU, Hành chính tự sửa ở trang Chấm công → Máy chấm công (/attendance/mcc):
--   mcc_devices     1 dòng = 1 máy: bộ phận được nạp, ngày bắt đầu, dấu dòng công, trạng thái đọc máy / tính công
--   mcc_people      mã trên máy ↔ nhân viên ERP · bỏ qua (quản trị, chấm app, đã nghỉ) · mã cũ của cùng người
--   mcc_punches     lượt quẹt — bo_qua = quẹt thử, không tính
--   mcc_xac_nhan    xác nhận TỪNG NGƯỜI: "hoàn thành ca" (đủ công ca đó) / "giờ vào thật" (đăng ký mặt giữa ca)
--   mcc_so_dong     sổ dòng máy đã ghi + dấu kiểm ┐ dòng máy bị người sửa / xoá trên ERP → khoá người × ngày
--   mcc_khoa_tay    người × ngày máy KHÔNG đụng  ┘ VĨNH VIỄN (tay thắng máy)
--   mcc_nap_nhat_ky nhật ký: đọc máy (khi đổi trạng thái / có mã mới), tính công (khi có ghi / dừng / lỗi), người sửa
-- Quyền xem + ghép + xác nhận = người xác nhận ca kíp (fn_ca_kip_duoc_xac_nhan: minhld + bảng shift_confirmers).
-- KHÔNG lưu ảnh khuôn mặt / vân tay — chỉ cờ "có khuôn mặt / thẻ / mật mã / số vân tay".
-- Chỉ THÊM bảng / hàm mới, không sửa bảng cũ. Chạy qua agent_sql: KHÔNG BEGIN/COMMIT. Chạy lại được.
-- Dòng máy (dấu, toạ độ) + token: nạp riêng, KHÔNG nằm trong file này.
-- ============================================================================

create table if not exists public.mcc_devices (
  code text primary key,                           -- vd 'pd-ronald'
  ten text not null,
  marker text not null unique,                     -- attendance.check_in_device của mọi dòng máy này ghi
  department_code text not null,                   -- bộ phận được nạp công (departments.code)
  ngay_bat_dau date not null,                      -- trước ngày này không ghi công (bảng công để trống)
  diem_lat double precision not null,              -- toạ độ nhà máy đặt máy (tìm điểm trong attendance_settings.gps_config)
  diem_lng double precision not null,
  token_sha256 text not null,
  active boolean not null default true,
  -- trạng thái ĐỌC MÁY (trạm gửi qua fn_mcc_push)
  doc_luc timestamptz,                             -- giờ BẮT ĐẦU lần đọc máy thành công gần nhất = lượt quẹt chắc đã về tới đây
  doc_thu_luc timestamptz,                         -- lần trạm gửi gần nhất (kể cả đọc lỗi)
  doc_ket_qua text check (doc_ket_qua in ('ok', 'loi')),
  doc_thong_diep text,
  so_ma_tren_may int,
  so_luot_tren_may int,
  gio_may text,
  tram_phien_ban text,
  tram_may_tinh text,
  -- trạng thái TÍNH CÔNG (hàm mcc-nap ghi)
  nap_luc timestamptz,
  nap_ket_qua text check (nap_ket_qua in ('da_ghi', 'khong_doi', 'dung', 'bo_luot', 'loi')),
  nap_thong_diep text,
  nap_chi_tiet jsonb,
  may_cham boolean not null default false,         -- lần tính gần nhất: máy chấm công đã quá 20 phút chưa đọc được
  bay_gio_ghi timestamptz,                         -- giờ tính của lần ghi gần nhất — lần sau không lùi về trước
  so_luot_kho int,                                 -- số lượt của máy trên ERP lúc ghi gần nhất (kho chỉ thêm, ít đi = lạ)
  khoa_den timestamptz,                            -- khoá chạy: chỉ một lần tính công ghi tại một lúc
  created_at timestamptz not null default now()
);

create table if not exists public.mcc_people (
  device_code text not null references public.mcc_devices(code) on delete cascade,
  ma text not null,                                -- mã trên máy chấm công
  ten_may text,                                    -- tên gõ trên máy (không dấu)
  quan_tri boolean,                                -- quyền quản trị máy
  khuon_mat boolean,
  the_tu boolean,
  mat_ma boolean,
  van_tay int,                                     -- số vân tay đã đăng ký
  tren_may boolean not null default true,          -- còn trong danh sách mã ở lần đọc gần nhất
  thay_luc timestamptz not null default now(),     -- lần đầu thấy mã
  mat_luc timestamptz,                             -- lần đọc đầu tiên không còn mã (đã xoá trên máy)
  xuat_hien_lai_luc timestamptz,                   -- mã đã xoá rồi lại có trên máy → kiểm tra lại người
  employee_id uuid references public.employees(id) on delete set null,
  bo_qua boolean not null default false,           -- không tính công (quản trị, chấm app, đã nghỉ, mã thử)
  ma_cu boolean not null default false,            -- mã cũ của người này (đăng ký lại bằng mã khác) — lượt vẫn tính cho người đó
  ghi_chu text,
  sua_boi uuid,
  sua_boi_ten text,
  sua_luc timestamptz,
  primary key (device_code, ma)
);
create index if not exists ix_mcc_people_employee on public.mcc_people (employee_id);

create table if not exists public.mcc_punches (
  device_code text not null references public.mcc_devices(code) on delete cascade,
  ma text not null,
  punch_at timestamptz not null,
  verify_mode int,                                 -- kiểu xác thực máy báo (khuôn mặt / thẻ / …)
  received_at timestamptz not null default now(),
  bo_qua boolean not null default false,           -- quẹt thử — không tính
  bo_qua_ly_do text,
  bo_qua_boi_ten text,
  bo_qua_luc timestamptz,
  primary key (device_code, ma, punch_at)          -- trạm gửi lại không bị trùng
);
create index if not exists ix_mcc_punches_luc on public.mcc_punches (device_code, punch_at);

create table if not exists public.mcc_xac_nhan (
  id bigint generated always as identity primary key,
  device_code text not null references public.mcc_devices(code) on delete cascade,
  employee_id uuid not null references public.employees(id),
  ngay date not null,                              -- ngày ca
  kieu text not null check (kieu in ('du_ca', 'gio_vao')),
  ca_code text,                                    -- du_ca: ca được chốt (đủ công, không trừ trễ / về sớm)
  gio text check (gio ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),   -- gio_vao: giờ vào thật HH:MM (thuộc ngày ca)
  ghi_chu text,
  loi text not null,                               -- câu vào ghi chú dòng công, vd "… xác nhận 25/12: hoàn thành ca"
  tao_boi uuid,
  tao_boi_ten text,
  tao_luc timestamptz not null default now(),
  huy_luc timestamptz,
  huy_boi_ten text,
  check ((kieu = 'du_ca' and ca_code is not null) or (kieu = 'gio_vao' and gio is not null))
);
create unique index if not exists ux_mcc_xac_nhan_dang_dung
  on public.mcc_xac_nhan (device_code, employee_id, ngay, kieu) where huy_luc is null;

create table if not exists public.mcc_so_dong (
  attendance_id uuid primary key,
  device_code text not null references public.mcc_devices(code) on delete cascade,
  employee_id uuid not null,
  ngay date not null,
  dau text not null,                               -- giá trị các cột lúc máy ghi — lệch = có người sửa ngoài máy
  cap_nhat timestamptz not null default now()
);
create index if not exists ix_mcc_so_dong_may on public.mcc_so_dong (device_code);

create table if not exists public.mcc_khoa_tay (
  device_code text not null references public.mcc_devices(code) on delete cascade,
  employee_id uuid not null,
  ngay date not null,
  luc timestamptz not null default now(),
  ly_do text not null,
  primary key (device_code, employee_id, ngay)
);

create table if not exists public.mcc_nap_nhat_ky (
  id bigint generated always as identity primary key,
  device_code text not null references public.mcc_devices(code) on delete cascade,
  luc timestamptz not null default now(),
  loai text not null check (loai in ('doc', 'nap', 'sua')),
  ket_qua text not null,
  thong_diep text not null,
  chi_tiet jsonb
);
create index if not exists ix_mcc_nap_nhat_ky_luc on public.mcc_nap_nhat_ky (device_code, luc desc);

-- ── Quyền: người xác nhận ca kíp (minhld + shift_confirmers) ─────────────────
create or replace function public.fn_mcc_quyen() returns boolean
language sql stable security definer set search_path = public as $$
  select public.fn_ca_kip_duoc_xac_nhan()
$$;

-- Tên người đang thao tác (ghi vào nhật ký / ghi chú)
create or replace function public.fn_mcc_ten_toi() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select e.full_name from employees e where e.user_id = auth.uid() order by (e.status = 'active') desc limit 1),
    auth.jwt() ->> 'email',
    'Hệ thống')
$$;

-- ── Trạm đẩy lên: danh sách mã + lượt quẹt + trạng thái đọc máy ─────────────
-- p_doc: {"ok":true,"bat_dau":"2026-12-26T11:37:17+07:00","ds_ma_du":true,"thong_diep":"…","so_ma":123,"so_luot":123,
--         "gio_may":"2026-12-26 11:37","phien_ban":"…","may_tinh":"…"}
-- p_people: [{"ma":"2","ten":"…","quan_tri":true,"khuon_mat":true,"the_tu":false,"mat_ma":false,"van_tay":0}]
-- p_punches: [{"ma":"2","t":"2026-12-25T01:20:04+07:00","v":15}]
-- Gửi bù nhiều lượt: các đợt đầu p_doc = null + p_people = null (chỉ thêm lượt), đợt CUỐI mới kèm p_doc + p_people.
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
           x.quan_tri, x.khuon_mat, x.the_tu, x.mat_ma, x.van_tay
    from jsonb_to_recordset(coalesce(p_people, '[]'))
      as x(ma text, ten text, quan_tri boolean, khuon_mat boolean, the_tu boolean, mat_ma boolean, van_tay int)
    where btrim(coalesce(x.ma, '')) <> ''
  ), ghi as (
    insert into mcc_people as p (device_code, ma, ten_may, quan_tri, khuon_mat, the_tu, mat_ma, van_tay, tren_may, thay_luc)
    select p_device, v.ma, v.ten, v.quan_tri, v.khuon_mat, v.the_tu, v.mat_ma, v.van_tay, true, coalesce(v_bat_dau, now())
    from vao v
    on conflict (device_code, ma) do update set
      ten_may = coalesce(excluded.ten_may, p.ten_may),
      quan_tri = coalesce(excluded.quan_tri, p.quan_tri),
      khuon_mat = coalesce(excluded.khuon_mat, p.khuon_mat),
      the_tu = coalesce(excluded.the_tu, p.the_tu),
      mat_ma = coalesce(excluded.mat_ma, p.mat_ma),
      van_tay = coalesce(excluded.van_tay, p.van_tay),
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

-- ── Khoá chạy của hàm tính công (thuê 3 phút; xong thì nhả) ─────────────────
create or replace function public.fn_mcc_giu_khoa(p_device text, p_giay int default 180) returns boolean
language plpgsql security definer set search_path = public as $$
declare v int;
begin
  update mcc_devices set khoa_den = now() + make_interval(secs => greatest(30, least(p_giay, 600)))
  where code = p_device and (khoa_den is null or khoa_den < now());
  get diagnostics v = row_count;
  return v = 1;
end $$;

create or replace function public.fn_mcc_nha_khoa(p_device text) returns void
language sql security definer set search_path = public as $$
  update mcc_devices set khoa_den = null where code = p_device
$$;

-- ── Dấu vết người sửa (Hành chính) + nhật ký ────────────────────────────────
create or replace function public.fn_mcc_people_sua() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_ten text;
begin
  if new.employee_id is distinct from old.employee_id or new.bo_qua is distinct from old.bo_qua
     or new.ma_cu is distinct from old.ma_cu or new.ghi_chu is distinct from old.ghi_chu
     or old.xuat_hien_lai_luc is not null then
    new.xuat_hien_lai_luc := null;                  -- Hành chính đã xem lại mã này (mã xoá rồi có lại → hết cảnh báo)
    new.sua_boi := auth.uid();
    new.sua_boi_ten := public.fn_mcc_ten_toi();
    new.sua_luc := now();
    select full_name into v_ten from employees where id = new.employee_id;
    insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
    values (new.device_code, 'sua', 'ghep_ma',
      format('%s: mã %s%s → %s', new.sua_boi_ten, new.ma, coalesce(' (' || new.ten_may || ')', ''),
        case when new.bo_qua then 'bỏ qua, không tính công'
             when new.employee_id is null then 'chưa ghép'
             else coalesce(v_ten, '?') || case when new.ma_cu then ' (mã cũ)' else '' end end),
      jsonb_build_object('ma', new.ma, 'employee_id', new.employee_id, 'bo_qua', new.bo_qua, 'ma_cu', new.ma_cu,
        'ghi_chu', new.ghi_chu,
        'truoc', jsonb_build_object('employee_id', old.employee_id, 'bo_qua', old.bo_qua, 'ma_cu', old.ma_cu)));
  end if;
  return new;
end $$;
drop trigger if exists trg_mcc_people_sua on public.mcc_people;
create trigger trg_mcc_people_sua before update of employee_id, bo_qua, ma_cu, ghi_chu on public.mcc_people
  for each row execute function public.fn_mcc_people_sua();

create or replace function public.fn_mcc_punches_sua() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.bo_qua is distinct from old.bo_qua or new.bo_qua_ly_do is distinct from old.bo_qua_ly_do then
    new.bo_qua_boi_ten := public.fn_mcc_ten_toi();
    new.bo_qua_luc := now();
    insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
    values (new.device_code, 'sua', case when new.bo_qua then 'bo_luot' else 'tinh_lai_luot' end,
      format('%s: lượt mã %s lúc %s → %s%s', new.bo_qua_boi_ten, new.ma,
        to_char(new.punch_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS DD/MM'),
        case when new.bo_qua then 'không tính (quẹt thử)' else 'tính lại' end,
        coalesce(' — ' || nullif(btrim(new.bo_qua_ly_do), ''), '')),
      jsonb_build_object('ma', new.ma, 'punch_at', new.punch_at, 'bo_qua', new.bo_qua));
  end if;
  return new;
end $$;
drop trigger if exists trg_mcc_punches_sua on public.mcc_punches;
create trigger trg_mcc_punches_sua before update of bo_qua, bo_qua_ly_do on public.mcc_punches
  for each row execute function public.fn_mcc_punches_sua();

create or replace function public.fn_mcc_xac_nhan_sua() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_nv text;
begin
  select full_name into v_nv from employees where id = new.employee_id;
  if tg_op = 'INSERT' then
    new.tao_boi := coalesce(new.tao_boi, auth.uid());
    new.tao_boi_ten := coalesce(new.tao_boi_ten, public.fn_mcc_ten_toi());
    new.huy_luc := null;
    new.huy_boi_ten := null;
    if new.loi is null then
      new.loi := format('%s xác nhận %s: %s%s', new.tao_boi_ten,
        to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'DD/MM'),
        case when new.kieu = 'du_ca' then 'hoàn thành ca' else 'làm từ ' || new.gio end,
        coalesce(', ' || nullif(btrim(new.ghi_chu), ''), ''));
    end if;
    insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
    values (new.device_code, 'sua', 'xac_nhan', format('%s — %s ngày %s', new.loi, coalesce(v_nv, '?'), to_char(new.ngay, 'DD/MM')),
      jsonb_build_object('employee_id', new.employee_id, 'ngay', new.ngay, 'kieu', new.kieu, 'ca', new.ca_code, 'gio', new.gio));
  elsif new.huy_luc is not null and old.huy_luc is null then
    new.huy_luc := now();
    new.huy_boi_ten := public.fn_mcc_ten_toi();
    insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
    values (new.device_code, 'sua', 'huy_xac_nhan',
      format('%s huỷ xác nhận "%s" — %s ngày %s', new.huy_boi_ten, old.loi, coalesce(v_nv, '?'), to_char(new.ngay, 'DD/MM')),
      jsonb_build_object('id', new.id, 'employee_id', new.employee_id, 'ngay', new.ngay, 'kieu', new.kieu));
  elsif new.huy_luc is null and old.huy_luc is not null then
    raise exception 'MCC_KHONG_MO_LAI_XAC_NHAN';    -- huỷ rồi thì thêm xác nhận mới, không mở lại
  end if;
  return new;
end $$;
drop trigger if exists trg_mcc_xac_nhan_sua on public.mcc_xac_nhan;
create trigger trg_mcc_xac_nhan_sua before insert or update on public.mcc_xac_nhan
  for each row execute function public.fn_mcc_xac_nhan_sua();

-- ── Mã trên máy + nhân viên đã ghép + lượt gần nhất (trang Máy chấm công đọc) ─
create or replace view public.v_mcc_ma with (security_invoker = true) as
select p.device_code, p.ma, p.ten_may, p.quan_tri, p.khuon_mat, p.the_tu, p.mat_ma, p.van_tay,
       p.tren_may, p.thay_luc, p.mat_luc, p.xuat_hien_lai_luc, p.employee_id, p.bo_qua, p.ma_cu, p.ghi_chu,
       p.sua_boi_ten, p.sua_luc,
       e.full_name as nv_ten, e.code as nv_ma, e.status as nv_trang_thai, d.code as nv_bo_phan, d.name as nv_ten_bo_phan,
       l.luot_cuoi, coalesce(l.so_luot_30n, 0) as so_luot_30n
from public.mcc_people p
left join public.employees e on e.id = p.employee_id
left join public.departments d on d.id = e.department_id
left join lateral (
  select max(c.punch_at) filter (where not c.bo_qua) as luot_cuoi,
         count(*) filter (where c.punch_at > now() - interval '30 days')::int as so_luot_30n
  from public.mcc_punches c where c.device_code = p.device_code and c.ma = p.ma
) l on true;

-- ── RLS: chỉ người có quyền xem / sửa; hàm mcc-nap dùng service_role ─────────
alter table public.mcc_devices enable row level security;
alter table public.mcc_people enable row level security;
alter table public.mcc_punches enable row level security;
alter table public.mcc_xac_nhan enable row level security;
alter table public.mcc_so_dong enable row level security;
alter table public.mcc_khoa_tay enable row level security;
alter table public.mcc_nap_nhat_ky enable row level security;

drop policy if exists mcc_devices_doc on public.mcc_devices;
create policy mcc_devices_doc on public.mcc_devices for select to authenticated using (public.fn_mcc_quyen());
drop policy if exists mcc_people_doc on public.mcc_people;
create policy mcc_people_doc on public.mcc_people for select to authenticated using (public.fn_mcc_quyen());
drop policy if exists mcc_people_sua on public.mcc_people;
create policy mcc_people_sua on public.mcc_people for update to authenticated
  using (public.fn_mcc_quyen()) with check (public.fn_mcc_quyen());
drop policy if exists mcc_punches_doc on public.mcc_punches;
create policy mcc_punches_doc on public.mcc_punches for select to authenticated using (public.fn_mcc_quyen());
drop policy if exists mcc_punches_sua on public.mcc_punches;
create policy mcc_punches_sua on public.mcc_punches for update to authenticated
  using (public.fn_mcc_quyen()) with check (public.fn_mcc_quyen());
drop policy if exists mcc_xac_nhan_doc on public.mcc_xac_nhan;
create policy mcc_xac_nhan_doc on public.mcc_xac_nhan for select to authenticated using (public.fn_mcc_quyen());
drop policy if exists mcc_xac_nhan_them on public.mcc_xac_nhan;
create policy mcc_xac_nhan_them on public.mcc_xac_nhan for insert to authenticated with check (public.fn_mcc_quyen());
drop policy if exists mcc_xac_nhan_huy on public.mcc_xac_nhan;
create policy mcc_xac_nhan_huy on public.mcc_xac_nhan for update to authenticated
  using (public.fn_mcc_quyen()) with check (public.fn_mcc_quyen());
drop policy if exists mcc_so_dong_doc on public.mcc_so_dong;
create policy mcc_so_dong_doc on public.mcc_so_dong for select to authenticated using (public.fn_mcc_quyen());
drop policy if exists mcc_khoa_tay_doc on public.mcc_khoa_tay;
create policy mcc_khoa_tay_doc on public.mcc_khoa_tay for select to authenticated using (public.fn_mcc_quyen());
drop policy if exists mcc_nap_nhat_ky_doc on public.mcc_nap_nhat_ky;
create policy mcc_nap_nhat_ky_doc on public.mcc_nap_nhat_ky for select to authenticated using (public.fn_mcc_quyen());

revoke all on public.mcc_devices, public.mcc_people, public.mcc_punches, public.mcc_xac_nhan, public.mcc_so_dong,
  public.mcc_khoa_tay, public.mcc_nap_nhat_ky, public.v_mcc_ma from anon, authenticated;
-- token + khoá chạy KHÔNG cho client đọc
grant select (code, ten, department_code, ngay_bat_dau, active, doc_luc, doc_thu_luc, doc_ket_qua, doc_thong_diep,
  so_ma_tren_may, so_luot_tren_may, gio_may, tram_phien_ban, tram_may_tinh, nap_luc, nap_ket_qua, nap_thong_diep,
  nap_chi_tiet, may_cham, bay_gio_ghi, so_luot_kho, created_at) on public.mcc_devices to authenticated;
grant select on public.mcc_people, public.mcc_punches, public.mcc_xac_nhan, public.mcc_so_dong, public.mcc_khoa_tay,
  public.mcc_nap_nhat_ky, public.v_mcc_ma to authenticated;
grant update (employee_id, bo_qua, ma_cu, ghi_chu) on public.mcc_people to authenticated;
grant update (bo_qua, bo_qua_ly_do) on public.mcc_punches to authenticated;
grant insert (device_code, employee_id, ngay, kieu, ca_code, gio, ghi_chu) on public.mcc_xac_nhan to authenticated;
grant update (huy_luc) on public.mcc_xac_nhan to authenticated;
do $$ begin
  execute format('grant usage on sequence %s to authenticated', pg_get_serial_sequence('public.mcc_xac_nhan', 'id'));
end $$;

revoke all on function public.fn_mcc_push(text, text, jsonb, jsonb, jsonb) from public;
grant execute on function public.fn_mcc_push(text, text, jsonb, jsonb, jsonb) to anon, authenticated;
revoke all on function public.fn_mcc_giu_khoa(text, int), public.fn_mcc_nha_khoa(text) from public, anon, authenticated;
revoke all on function public.fn_mcc_quyen(), public.fn_mcc_ten_toi() from public, anon;
grant execute on function public.fn_mcc_quyen(), public.fn_mcc_ten_toi() to authenticated;
revoke all on function public.fn_mcc_people_sua(), public.fn_mcc_punches_sua(), public.fn_mcc_xac_nhan_sua()
  from public, anon, authenticated;
-- hàm máy chủ mcc-nap chạy bằng service_role — cấp tường minh, không trông vào quyền mặc định
grant all on public.mcc_devices, public.mcc_people, public.mcc_punches, public.mcc_xac_nhan, public.mcc_so_dong,
  public.mcc_khoa_tay, public.mcc_nap_nhat_ky, public.v_mcc_ma to service_role;
grant execute on function public.fn_mcc_push(text, text, jsonb, jsonb, jsonb), public.fn_mcc_giu_khoa(text, int),
  public.fn_mcc_nha_khoa(text), public.fn_mcc_quyen(), public.fn_mcc_ten_toi() to service_role;
