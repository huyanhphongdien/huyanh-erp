-- ============================================================================
-- Máy chấm công — LUẬT 7 "thiếu lượt quẹt" (owner chốt 27/12/2026, áp cho ngày công từ 01/01/2027)
-- File: docs/migrations/hr_mcc_p3_thieu_luot.sql   (chạy sau hr_mcc_p1_tram_cham_cong.sql + hr_mcc_p2_xac_nhan_ve_som.sql)
-- ============================================================================
-- Một LẦN thiếu lượt = quên quẹt vào · quên quẹt ra · ngày kíp đi làm mà người đó không quẹt lượt nào. Ba kiểu đếm CHUNG
-- theo tháng của ngày công (luật ở src/lib/xepCaMayChamCong.ts › apLuatThieuLuot, bộ nạp mcc-nap áp). Phiên thiếu lượt
-- KHÔNG tự tính công theo ca kíp:
--   · lần 1–2: Hành chính đánh dấu "đã nhắc nhở" + xác nhận ca (mcc_xac_nhan "Hoàn thành ca" / "Về sớm thật");
--   · từ lần 3: "đã nhắc nhở" + quyết định Giám đốc DUYỆT kèm ảnh phiếu đã ký (phiếu in ra giấy cuối tháng).
--   · Giám đốc không duyệt → ngày đó 0 công. Ngày không quẹt mà Hành chính ghi "không đi làm" (bắt buộc lý do) → không tính
--     lần. Ngày có đơn nghỉ / công tác đã duyệt thì bộ nạp tự bỏ, không thành một lần.
-- Bảng:
--   mcc_thieu_luot  các lần thiếu lượt — bộ nạp GHI (service_role), mỗi lần tính công ghi lại phần đổi; Hành chính chỉ đọc
--   mcc_nhac_nho    "đã nhắc nhở" (da_nhac) · "không đi làm" (nghi, bắt buộc lý do) — mỗi người × ngày công một lời đang dùng
--   mcc_giam_doc    quyết định Giám đốc trên phiếu giấy: duyệt / không duyệt + ca được tính + đường dẫn ảnh phiếu
-- Ảnh phiếu nằm ở kho mcc-giay-to RIÊNG TƯ và cố ý KHÔNG có policy: chỉ hàm mcc-nap (service_role) cấp link tải lên / xem có
-- hạn, sau khi kiểm fn_mcc_quyen của người gọi (agent_sql không tạo được policy trên storage.objects; ảnh có tên + chữ ký
-- người lao động nên không để kho công khai).
-- An toàn chạy lại: if not exists / or replace / on conflict do nothing — không đụng dòng nào đang có.
-- Chạy qua agent_sql: KHÔNG có BEGIN/COMMIT.

-- ── Các lần thiếu lượt (bộ nạp ghi) ─────────────────────────────────────────
create table if not exists public.mcc_thieu_luot (
  device_code text not null references public.mcc_devices(code) on delete cascade,
  employee_id uuid not null references public.employees(id),
  moc timestamptz not null,                        -- giờ vào / giờ ra của phiên; ngày không quẹt = giờ bắt đầu ca của kíp
  ngay date not null,                              -- ngày công
  loai text not null check (loai in ('khong_quet', 'quen_vao', 'quen_ra')),
  lan int check (lan > 0),                         -- lần thứ mấy trong tháng; NULL = ngày không đi làm (không tính lần)
  can_giam_doc boolean not null default false,     -- lần > 2 trong tháng
  ca_goi_y text,                                   -- mã ca gợi ý để xác nhận một chạm (lịch kíp / phương án đầu / ca đã chọn)
  gio_may text not null,                           -- 'vào 05:50, không có lượt ra' …
  da_tinh_cong boolean not null default false,
  ca_tinh text,                                    -- ca đã tính công
  cong numeric not null default 0,
  vuong text[] not null default '{}',              -- còn thiếu: chua_nhac · chua_xac_nhan · cho_giam_doc · giam_doc_khong_duyet
  ly_do text not null default '',
  cap_nhat timestamptz not null default now(),
  primary key (device_code, employee_id, moc)
);
create index if not exists ix_mcc_thieu_luot_ngay on public.mcc_thieu_luot (device_code, ngay);

-- ── Hành chính: đã nhắc nhở / không đi làm ──────────────────────────────────
create table if not exists public.mcc_nhac_nho (
  id bigint generated always as identity primary key,
  device_code text not null references public.mcc_devices(code) on delete cascade,
  employee_id uuid not null references public.employees(id),
  ngay date not null,                              -- ngày công của lần thiếu lượt
  kieu text not null check (kieu in ('da_nhac', 'nghi')),
  ghi_chu text,                                    -- nghi: lý do (bắt buộc) · da_nhac: nhắc thế nào (tuỳ)
  loi text not null,                               -- câu tự sinh: "<người>, DD/MM HH:MM — <ghi chú>"
  tao_boi uuid,
  tao_boi_ten text,
  tao_luc timestamptz not null default now(),
  huy_luc timestamptz,
  huy_boi_ten text
);
create unique index if not exists ux_mcc_nhac_nho_dang_dung
  on public.mcc_nhac_nho (device_code, employee_id, ngay, kieu) where huy_luc is null;

-- ── Quyết định Giám đốc (ảnh phiếu ký tay) ─────────────────────────────────
create table if not exists public.mcc_giam_doc (
  id bigint generated always as identity primary key,
  device_code text not null references public.mcc_devices(code) on delete cascade,
  lo uuid not null,                                -- một lần tải ảnh phiếu = một lô (nhiều dòng dùng chung ảnh)
  employee_id uuid not null references public.employees(id),
  ngay date not null,
  ket_qua text not null check (ket_qua in ('duyet', 'khong_duyet')),
  ca_code text,                                    -- duyệt: ca được tính (NULL = ca gợi ý theo lịch kíp)
  anh text[] not null check (cardinality(anh) between 1 and 10),   -- đường dẫn trong kho mcc-giay-to: <máy>/giam-doc/<YYYY-MM>/<uuid>.<đuôi>
  ghi_chu text,
  loi text not null,                               -- câu tự sinh: "ảnh phiếu ký, <người> tải lên DD/MM — <ghi chú>"
  tao_boi uuid,
  tao_boi_ten text,
  tao_luc timestamptz not null default now(),
  huy_luc timestamptz,
  huy_boi_ten text
);
create unique index if not exists ux_mcc_giam_doc_dang_dung
  on public.mcc_giam_doc (device_code, employee_id, ngay) where huy_luc is null;
create index if not exists ix_mcc_giam_doc_lo on public.mcc_giam_doc (lo);

-- ── Trigger: người tạo / huỷ, câu tự sinh, nhật ký (giống mcc_xac_nhan) ─────
create or replace function public.fn_mcc_nhac_nho_sua() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_nv text;
begin
  select full_name into v_nv from employees where id = new.employee_id;
  if tg_op = 'INSERT' then
    new.ghi_chu := nullif(btrim(new.ghi_chu), '');
    if new.kieu = 'nghi' and new.ghi_chu is null then
      raise exception 'MCC_NGHI_THIEU_LY_DO';
    end if;
    if exists (select 1 from mcc_nhac_nho x
               where x.device_code = new.device_code and x.employee_id = new.employee_id and x.ngay = new.ngay
                 and x.huy_luc is null and x.kieu <> new.kieu) then
      raise exception '%', case new.kieu when 'nghi' then 'MCC_NGHI_DA_NHAC' else 'MCC_NHAC_DA_GHI_NGHI' end;
    end if;
    new.tao_boi := coalesce(new.tao_boi, auth.uid());
    new.tao_boi_ten := coalesce(new.tao_boi_ten, public.fn_mcc_ten_toi());
    new.tao_luc := now();
    new.huy_luc := null;
    new.huy_boi_ten := null;
    new.loi := format('%s, %s%s', new.tao_boi_ten, to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'DD/MM HH24:MI'),
      case when new.ghi_chu is null then '' when new.kieu = 'nghi' then ': ' || new.ghi_chu else ' — ' || new.ghi_chu end);
    insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
    values (new.device_code, 'sua', case new.kieu when 'nghi' then 'ghi_nghi' else 'nhac_nho' end,
      format('%s — %s ngày %s (%s)', case new.kieu when 'nghi' then 'Ghi không đi làm' else 'Đã nhắc nhở' end,
        coalesce(v_nv, '?'), to_char(new.ngay, 'DD/MM'), new.loi),
      jsonb_build_object('employee_id', new.employee_id, 'ngay', new.ngay, 'kieu', new.kieu));
  elsif new.huy_luc is not null and old.huy_luc is null then
    new.huy_luc := now();
    new.huy_boi_ten := public.fn_mcc_ten_toi();
    insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
    values (new.device_code, 'sua', 'huy_nhac_nho',
      format('%s huỷ "%s" (%s) — %s ngày %s', new.huy_boi_ten,
        case old.kieu when 'nghi' then 'không đi làm' else 'đã nhắc nhở' end, old.loi, coalesce(v_nv, '?'), to_char(new.ngay, 'DD/MM')),
      jsonb_build_object('id', new.id, 'employee_id', new.employee_id, 'ngay', new.ngay, 'kieu', new.kieu));
  elsif new.huy_luc is null and old.huy_luc is not null then
    raise exception 'MCC_KHONG_MO_LAI_XAC_NHAN';    -- huỷ rồi thì thêm lời mới, không mở lại
  end if;
  return new;
end $$;
drop trigger if exists trg_mcc_nhac_nho_sua on public.mcc_nhac_nho;
create trigger trg_mcc_nhac_nho_sua before insert or update on public.mcc_nhac_nho
  for each row execute function public.fn_mcc_nhac_nho_sua();

create or replace function public.fn_mcc_giam_doc_sua() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_nv text; v_tien_to text;
begin
  select full_name into v_nv from employees where id = new.employee_id;
  if tg_op = 'INSERT' then
    -- ảnh chỉ được nằm trong thư mục của chính máy đó (link tải lên do mcc-nap cấp đúng thư mục này)
    v_tien_to := new.device_code || '/giam-doc/';
    if exists (select 1 from unnest(new.anh) a
               where a is null or left(a, length(v_tien_to)) <> v_tien_to or a like '%..%' or a like '%//%') then
      raise exception 'MCC_ANH_SAI_CHO';
    end if;
    new.ghi_chu := nullif(btrim(new.ghi_chu), '');
    new.ca_code := case when new.ket_qua = 'duyet' then nullif(btrim(new.ca_code), '') end;
    new.tao_boi := coalesce(new.tao_boi, auth.uid());
    new.tao_boi_ten := coalesce(new.tao_boi_ten, public.fn_mcc_ten_toi());
    new.tao_luc := now();
    new.huy_luc := null;
    new.huy_boi_ten := null;
    new.loi := format('ảnh phiếu ký, %s tải lên %s%s', new.tao_boi_ten,
      to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'DD/MM'), coalesce(' — ' || new.ghi_chu, ''));
    insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
    values (new.device_code, 'sua', 'giam_doc',
      format('Giám đốc %s — %s ngày %s (%s)', case new.ket_qua when 'duyet' then 'DUYỆT' else 'KHÔNG duyệt' end,
        coalesce(v_nv, '?'), to_char(new.ngay, 'DD/MM'), new.loi),
      jsonb_build_object('employee_id', new.employee_id, 'ngay', new.ngay, 'ket_qua', new.ket_qua, 'ca', new.ca_code,
        'lo', new.lo, 'so_anh', cardinality(new.anh)));
  elsif new.huy_luc is not null and old.huy_luc is null then
    new.huy_luc := now();
    new.huy_boi_ten := public.fn_mcc_ten_toi();
    insert into mcc_nap_nhat_ky (device_code, loai, ket_qua, thong_diep, chi_tiet)
    values (new.device_code, 'sua', 'huy_giam_doc',
      format('%s huỷ quyết định Giám đốc (%s, %s) — %s ngày %s', new.huy_boi_ten,
        case old.ket_qua when 'duyet' then 'duyệt' else 'không duyệt' end, old.loi, coalesce(v_nv, '?'), to_char(new.ngay, 'DD/MM')),
      jsonb_build_object('id', new.id, 'employee_id', new.employee_id, 'ngay', new.ngay, 'ket_qua', old.ket_qua));
  elsif new.huy_luc is null and old.huy_luc is not null then
    raise exception 'MCC_KHONG_MO_LAI_XAC_NHAN';
  end if;
  return new;
end $$;
drop trigger if exists trg_mcc_giam_doc_sua on public.mcc_giam_doc;
create trigger trg_mcc_giam_doc_sua before insert or update on public.mcc_giam_doc
  for each row execute function public.fn_mcc_giam_doc_sua();

-- ── Kho ảnh phiếu Giám đốc: riêng tư, không policy (chỉ service_role của mcc-nap đụng được) ─
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('mcc-giay-to', 'mcc-giay-to', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- ── RLS + quyền: người xác nhận ca kíp (fn_mcc_quyen) đọc / thêm / huỷ; bộ nạp dùng service_role ─
alter table public.mcc_thieu_luot enable row level security;
alter table public.mcc_nhac_nho enable row level security;
alter table public.mcc_giam_doc enable row level security;

drop policy if exists mcc_thieu_luot_doc on public.mcc_thieu_luot;
create policy mcc_thieu_luot_doc on public.mcc_thieu_luot for select to authenticated using (public.fn_mcc_quyen());
drop policy if exists mcc_nhac_nho_doc on public.mcc_nhac_nho;
create policy mcc_nhac_nho_doc on public.mcc_nhac_nho for select to authenticated using (public.fn_mcc_quyen());
drop policy if exists mcc_nhac_nho_them on public.mcc_nhac_nho;
create policy mcc_nhac_nho_them on public.mcc_nhac_nho for insert to authenticated with check (public.fn_mcc_quyen());
drop policy if exists mcc_nhac_nho_huy on public.mcc_nhac_nho;
create policy mcc_nhac_nho_huy on public.mcc_nhac_nho for update to authenticated
  using (public.fn_mcc_quyen()) with check (public.fn_mcc_quyen());
drop policy if exists mcc_giam_doc_doc on public.mcc_giam_doc;
create policy mcc_giam_doc_doc on public.mcc_giam_doc for select to authenticated using (public.fn_mcc_quyen());
drop policy if exists mcc_giam_doc_them on public.mcc_giam_doc;
create policy mcc_giam_doc_them on public.mcc_giam_doc for insert to authenticated with check (public.fn_mcc_quyen());
drop policy if exists mcc_giam_doc_huy on public.mcc_giam_doc;
create policy mcc_giam_doc_huy on public.mcc_giam_doc for update to authenticated
  using (public.fn_mcc_quyen()) with check (public.fn_mcc_quyen());

revoke all on public.mcc_thieu_luot, public.mcc_nhac_nho, public.mcc_giam_doc from anon, authenticated;
grant select on public.mcc_thieu_luot, public.mcc_nhac_nho, public.mcc_giam_doc to authenticated;
grant insert (device_code, employee_id, ngay, kieu, ghi_chu) on public.mcc_nhac_nho to authenticated;
grant update (huy_luc) on public.mcc_nhac_nho to authenticated;
grant insert (device_code, lo, employee_id, ngay, ket_qua, ca_code, anh, ghi_chu) on public.mcc_giam_doc to authenticated;
grant update (huy_luc) on public.mcc_giam_doc to authenticated;
do $$ begin
  execute format('grant usage on sequence %s to authenticated', pg_get_serial_sequence('public.mcc_nhac_nho', 'id'));
  execute format('grant usage on sequence %s to authenticated', pg_get_serial_sequence('public.mcc_giam_doc', 'id'));
end $$;
revoke all on function public.fn_mcc_nhac_nho_sua(), public.fn_mcc_giam_doc_sua() from public, anon, authenticated;
grant all on public.mcc_thieu_luot, public.mcc_nhac_nho, public.mcc_giam_doc to service_role;

comment on table public.mcc_thieu_luot is
  'Luật 7 máy chấm công: các lần thiếu lượt quẹt (quên vào / quên ra / không quẹt) — mcc-nap ghi, Hành chính chỉ đọc';
comment on table public.mcc_nhac_nho is
  'Luật 7: Hành chính đánh dấu đã nhắc nhở (da_nhac) / ngày không đi làm (nghi, bắt buộc lý do) — mỗi người × ngày công';
comment on table public.mcc_giam_doc is
  'Luật 7: quyết định Giám đốc trên phiếu giấy (từ lần thiếu lượt thứ 3 trong tháng) + ảnh phiếu ký ở kho riêng tư mcc-giay-to';
