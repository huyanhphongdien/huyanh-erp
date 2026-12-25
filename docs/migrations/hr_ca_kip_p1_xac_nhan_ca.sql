-- ============================================================================
-- CA KÍP THEO NGÀY — p1: hệ thống SUY ca của kíp, người được cấp quyền XÁC NHẬN (owner chốt 25/12/2026)
-- Bộ phận chấm công bằng máy chấm công khuôn mặt (hiện: Bộ phận Sản xuất HAP-SX) KHÔNG phân ca trước. Cả kíp
-- đổi ca cùng lúc, không theo quy luật cố định → bộ nạp máy chấm công (máy tính nhà máy, src/lib/suyCaKip.ts)
-- SUY ca của từng kíp theo lượt quẹt; người được cấp quyền XÁC NHẬN lại trong ngày hoặc hôm sau theo ca kíp báo.
-- Ca đã xác nhận = mốc cho lần suy sau + ca dùng để chốt công của cả kíp (bộ nạp áp ở lần nạp kế tiếp).
--   shift_team_days     1 dòng = 1 kíp × 1 ngày. Phần GỢI Ý (suggested_*) do bộ nạp ghi bằng service role, ghi đè
--                       mỗi lần chạy, KHÔNG đụng phần XÁC NHẬN (confirmed_*) — phần này chỉ ghi qua hàm bên dưới.
--   shift_team_day_log  nhật ký mỗi lần xác nhận / bỏ xác nhận (kèm gợi ý lúc bấm: theo hay sửa gợi ý).
--   shift_confirmers    người được xác nhận; minhld luôn được (giống fn_lo_is_admin). Danh sách nạp riêng —
--                       không để tên người trong repo.
-- Màn: /attendance/crew-shifts (src/features/attendance/CrewShiftConfirmPage.tsx, service caKipService.ts).
-- ⚠ Chạy qua RPC agent_sql: KHÔNG BEGIN/COMMIT. Chạy lại được.
-- ============================================================================

create table if not exists public.shift_team_days (
  team_id            uuid not null references public.shift_teams(id) on delete cascade,
  work_date          date not null,
  -- GỢI Ý của hệ thống (suggested_sure: true = chắc · false = chưa chắc · null = chưa rõ / chưa có)
  suggested_shift_id uuid references public.shifts(id),
  suggested_off      boolean not null default false,
  suggested_sure     boolean,
  suggested_reason   text,
  suggested_detail   jsonb,
  suggested_at       timestamptz,
  -- XÁC NHẬN của người được cấp quyền
  confirmed_shift_id uuid references public.shifts(id),
  confirmed_off      boolean not null default false,
  confirmed_by       uuid references public.employees(id),
  confirmed_by_name  text,
  confirmed_at       timestamptz,
  confirm_note       text,
  updated_at         timestamptz not null default now(),
  primary key (team_id, work_date),
  constraint shift_team_days_suggest_chk check (not (suggested_off and suggested_shift_id is not null)),
  -- đã xác nhận ⇔ có đúng MỘT trong hai: một ca, hoặc "nghỉ"; chưa xác nhận ⇔ trống cả hai
  constraint shift_team_days_confirm_chk check (
    (confirmed_at is null and confirmed_shift_id is null and not confirmed_off)
    or (confirmed_at is not null and confirmed_off <> (confirmed_shift_id is not null))
  )
);

create table if not exists public.shift_team_day_log (
  id                 bigint generated always as identity primary key,
  team_id            uuid not null,
  work_date          date not null,
  action             text not null check (action in ('xac_nhan', 'bo_xac_nhan')),
  shift_id           uuid,
  is_off             boolean,
  note               text,
  suggested_shift_id uuid,
  suggested_off      boolean,
  by_employee_id     uuid,
  by_name            text,
  by_email           text,
  at                 timestamptz not null default now()
);
create index if not exists shift_team_day_log_team_date_idx on public.shift_team_day_log (team_id, work_date);

create table if not exists public.shift_confirmers (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  added_by    text not null,
  added_at    timestamptz not null default now()
);

-- Không ai đọc/ghi thẳng bảng: mọi đường đi qua hàm security definer có kiểm quyền (bộ nạp dùng service role).
alter table public.shift_team_days enable row level security;
alter table public.shift_team_day_log enable row level security;
alter table public.shift_confirmers enable row level security;
revoke all on public.shift_team_days, public.shift_team_day_log, public.shift_confirmers from anon, authenticated;

-- ── Quyền ────────────────────────────────────────────────────────────────────
create or replace function public.fn_ca_kip_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'email', '') = 'minhld@huyanhrubber.com'
$$;

create or replace function public.fn_ca_kip_duoc_xac_nhan() returns boolean
language sql stable security definer set search_path = public as $$
  select public.fn_ca_kip_is_admin()
      or exists (
        select 1 from shift_confirmers c
        join employees e on e.id = c.employee_id
        where e.user_id = auth.uid() and e.status = 'active'
      )
$$;

create or replace function public.fn_ca_kip_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('xac_nhan', public.fn_ca_kip_duoc_xac_nhan(), 'admin', public.fn_ca_kip_is_admin())
$$;

-- ── Bảng xem: ca của bộ phận + kíp + thành viên + ca kíp theo ngày + dòng công của thành viên ─────────
-- Lấy thêm 1 ngày trước p_tu (ca đêm hôm trước) để màn so được với hôm trước.
create or replace function public.fn_ca_kip_bang(p_bo_phan text, p_tu date, p_den date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_dept uuid;
begin
  if not public.fn_ca_kip_duoc_xac_nhan() then raise exception 'CA_KIP_KHONG_CO_QUYEN'; end if;
  if p_tu is null or p_den is null or p_den < p_tu or p_den - p_tu > 62 then raise exception 'CA_KIP_KHOANG_NGAY'; end if;
  select id into v_dept from departments where code = p_bo_phan;
  if v_dept is null then raise exception 'CA_KIP_KHONG_CO_BO_PHAN'; end if;

  return (
    with kip as (
      select t.id, t.code, t.name, t.sort_order from shift_teams t where t.department_id = v_dept and t.is_active
    ), tv as (
      select m.team_id, m.employee_id, m.effective_from, m.effective_to, e.full_name, e.code
      from shift_team_members m
      join kip on kip.id = m.team_id
      join employees e on e.id = m.employee_id
      where m.effective_from <= p_den and (m.effective_to is null or m.effective_to >= p_tu - 1)
    )
    select jsonb_build_object(
      'ca', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id', s.id, 'code', s.code, 'name', s.name, 'start_time', s.start_time, 'end_time', s.end_time,
                 'crosses_midnight', coalesce(s.crosses_midnight, false), 'work_units', s.work_units
               ) order by s.start_time, s.name), '[]'::jsonb)
        from department_shift_config c join shifts s on s.id = c.shift_id
        where c.department_id = v_dept
      ),
      'kip', (
        select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'code', k.code, 'name', k.name, 'sort_order', k.sort_order)
               order by k.sort_order nulls last, k.name), '[]'::jsonb)
        from kip k
      ),
      'thanh_vien', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'team_id', tv.team_id, 'employee_id', tv.employee_id, 'full_name', tv.full_name, 'code', tv.code,
                 'tu', tv.effective_from, 'den', tv.effective_to
               ) order by tv.full_name), '[]'::jsonb)
        from tv
      ),
      'ngay', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'team_id', d.team_id, 'work_date', d.work_date,
                 'suggested_shift_id', d.suggested_shift_id, 'suggested_off', d.suggested_off,
                 'suggested_sure', d.suggested_sure, 'suggested_reason', d.suggested_reason,
                 'suggested_detail', d.suggested_detail, 'suggested_at', d.suggested_at,
                 'confirmed_shift_id', d.confirmed_shift_id, 'confirmed_off', d.confirmed_off,
                 'confirmed_by_name', d.confirmed_by_name, 'confirmed_at', d.confirmed_at, 'confirm_note', d.confirm_note
               ) order by d.work_date), '[]'::jsonb)
        from shift_team_days d
        where d.team_id in (select id from kip) and d.work_date between p_tu - 1 and p_den
      ),
      'phien', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'employee_id', a.employee_id, 'date', a.date,
                 'check_in_time', a.check_in_time, 'check_out_time', a.check_out_time,
                 'shift_id', a.shift_id, 'status', a.status, 'work_units', a.work_units,
                 'late_minutes', a.late_minutes, 'early_leave_minutes', a.early_leave_minutes,
                 'may', coalesce(a.check_in_device, '') like 'mcc|%', 'ghi_chu', a.notes
               ) order by a.date, coalesce(a.check_in_time, a.check_out_time)), '[]'::jsonb)
        from attendance a
        where a.employee_id in (select distinct employee_id from tv) and a.date between p_tu - 1 and p_den
      ),
      'nguoi_xac_nhan', (
        select coalesce(jsonb_agg(e.full_name order by e.full_name), '[]'::jsonb)
        from shift_confirmers c join employees e on e.id = c.employee_id
        where e.status = 'active'
      )
    )
  );
end $$;

-- ── Xác nhận / bỏ xác nhận ca của MỘT kíp trong MỘT ngày ───────────────────────
-- p_nghi = true: cả kíp nghỉ hôm đó (p_shift_id bỏ qua). Không xác nhận trước cho ngày chưa tới (không phân ca trước).
create or replace function public.fn_ca_kip_xac_nhan(
  p_team_id uuid, p_ngay date, p_shift_id uuid, p_nghi boolean default false, p_ghi_chu text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email    text := coalesce(auth.jwt() ->> 'email', '');
  v_nghi     boolean := coalesce(p_nghi, false);
  v_shift    uuid := case when coalesce(p_nghi, false) then null else p_shift_id end;
  v_note     text := nullif(btrim(coalesce(p_ghi_chu, '')), '');
  v_dept     uuid;
  v_emp_id   uuid;
  v_emp_name text;
  v_old      shift_team_days%rowtype;
begin
  if not public.fn_ca_kip_duoc_xac_nhan() then raise exception 'CA_KIP_KHONG_CO_QUYEN'; end if;
  select department_id into v_dept from shift_teams where id = p_team_id and is_active;
  if v_dept is null then raise exception 'CA_KIP_KHONG_CO_KIP'; end if;
  if p_ngay is null or p_ngay > (now() at time zone 'Asia/Ho_Chi_Minh')::date then raise exception 'CA_KIP_NGAY_TUONG_LAI'; end if;
  if not v_nghi then
    if v_shift is null then raise exception 'CA_KIP_THIEU_CA'; end if;
    if not exists (select 1 from department_shift_config c where c.department_id = v_dept and c.shift_id = v_shift) then
      raise exception 'CA_KIP_CA_KHONG_THUOC_BO_PHAN';
    end if;
  end if;

  select id, full_name into v_emp_id, v_emp_name
  from employees where user_id = auth.uid() order by (status = 'active') desc limit 1;
  select * into v_old from shift_team_days where team_id = p_team_id and work_date = p_ngay;

  insert into shift_team_days as d (
    team_id, work_date, confirmed_shift_id, confirmed_off, confirmed_by, confirmed_by_name, confirmed_at, confirm_note, updated_at
  ) values (
    p_team_id, p_ngay, v_shift, v_nghi, v_emp_id, coalesce(v_emp_name, v_email), now(), v_note, now()
  )
  on conflict (team_id, work_date) do update set
    confirmed_shift_id = excluded.confirmed_shift_id,
    confirmed_off      = excluded.confirmed_off,
    confirmed_by       = excluded.confirmed_by,
    confirmed_by_name  = excluded.confirmed_by_name,
    confirmed_at       = excluded.confirmed_at,
    confirm_note       = excluded.confirm_note,
    updated_at         = now();

  insert into shift_team_day_log (
    team_id, work_date, action, shift_id, is_off, note, suggested_shift_id, suggested_off, by_employee_id, by_name, by_email
  ) values (
    p_team_id, p_ngay, 'xac_nhan', v_shift, v_nghi, v_note, v_old.suggested_shift_id, v_old.suggested_off, v_emp_id, v_emp_name, v_email
  );
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.fn_ca_kip_bo_xac_nhan(p_team_id uuid, p_ngay date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email    text := coalesce(auth.jwt() ->> 'email', '');
  v_emp_id   uuid;
  v_emp_name text;
  v_old      shift_team_days%rowtype;
begin
  if not public.fn_ca_kip_duoc_xac_nhan() then raise exception 'CA_KIP_KHONG_CO_QUYEN'; end if;
  select * into v_old from shift_team_days where team_id = p_team_id and work_date = p_ngay;
  if v_old.confirmed_at is null then return jsonb_build_object('ok', true, 'changed', false); end if;

  select id, full_name into v_emp_id, v_emp_name
  from employees where user_id = auth.uid() order by (status = 'active') desc limit 1;
  update shift_team_days set
    confirmed_shift_id = null, confirmed_off = false, confirmed_by = null, confirmed_by_name = null,
    confirmed_at = null, confirm_note = null, updated_at = now()
  where team_id = p_team_id and work_date = p_ngay;

  insert into shift_team_day_log (
    team_id, work_date, action, shift_id, is_off, note, suggested_shift_id, suggested_off, by_employee_id, by_name, by_email
  ) values (
    p_team_id, p_ngay, 'bo_xac_nhan', v_old.confirmed_shift_id, v_old.confirmed_off, null,
    v_old.suggested_shift_id, v_old.suggested_off, v_emp_id, v_emp_name, v_email
  );
  return jsonb_build_object('ok', true, 'changed', true);
end $$;

create or replace function public.fn_ca_kip_nhat_ky(p_team_id uuid, p_ngay date) returns table (
  action text, shift_id uuid, is_off boolean, note text, suggested_shift_id uuid, suggested_off boolean, by_name text, at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.fn_ca_kip_duoc_xac_nhan() then raise exception 'CA_KIP_KHONG_CO_QUYEN'; end if;
  return query
  select l.action, l.shift_id, l.is_off, l.note, l.suggested_shift_id, l.suggested_off, coalesce(l.by_name, l.by_email), l.at
  from shift_team_day_log l
  where l.team_id = p_team_id and l.work_date = p_ngay
  order by l.at desc
  limit 50;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'fn_ca_kip_is_admin()', 'fn_ca_kip_duoc_xac_nhan()', 'fn_ca_kip_me()', 'fn_ca_kip_bang(text, date, date)',
    'fn_ca_kip_xac_nhan(uuid, date, uuid, boolean, text)', 'fn_ca_kip_bo_xac_nhan(uuid, date)', 'fn_ca_kip_nhat_ky(uuid, date)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
