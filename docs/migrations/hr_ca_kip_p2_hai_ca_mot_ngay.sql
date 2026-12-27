-- ============================================================================
-- CA KÍP THEO NGÀY — p2: MỘT NGÀY KÍP LÀM 2 CA (owner báo 27/12/2026)
-- Ngày đổi kíp: kíp làm Ca 1 (06–14) rồi tối quay lại Ca 3 (22–06). Trước đây một ngày-kíp chỉ giữ MỘT ca → phiên ca sau
-- bị coi là "lệch lịch kíp" (chờ xác nhận, 0 công) và bảng công không ra "2ca" như các phòng ban khác.
--   shift_team_days.suggested_shift2_id / confirmed_shift2_id = ca THỨ 2 của ngày (ca sớm luôn ở cột cũ). Bộ nạp
--   (supabase/functions/mcc-nap + src/lib/suyCaKip.ts) suy được ngày 2 ca và ghi gợi ý; người được quyền xác nhận chọn
--   thêm "Ca thứ 2" ở màn /attendance/crew-shifts. Mỗi phiên của người trong kíp khớp ca nào của ngày thì chốt theo ca đó →
--   2 dòng công cùng ngày (khác ca — đúng khoá duy nhất employee_id + date + shift_id của attendance) → bảng công "2ca".
--   Luật cặp (giống capHaiCa trong suyCaKip.ts — sửa một nơi sửa cả hai): ca sớm KHÔNG qua đêm, ca sau vào cách giờ hết
--   ca sớm ÍT NHẤT 4 giờ. Hai ca liền nhau (Ca 1 + Ca 2) không phải ngày 2 ca của kíp — đó là phiên dài, xử lý từng người.
-- Chỉ THÊM cột / hàm — không đổi dữ liệu cũ. fn_ca_kip_xac_nhan thêm tham số cuối p_shift2_id (mặc định null) → màn cũ
-- gọi 5 tham số vẫn chạy. Bộ nạp đọc cột mới qua to_jsonb nên chạy được cả trước khi áp file này.
-- ⚠ Chạy qua RPC agent_sql: KHÔNG BEGIN/COMMIT. Chạy lại được.
-- ============================================================================

alter table public.shift_team_days add column if not exists suggested_shift2_id uuid references public.shifts(id);
alter table public.shift_team_days add column if not exists confirmed_shift2_id uuid references public.shifts(id);
alter table public.shift_team_day_log add column if not exists shift2_id uuid;
alter table public.shift_team_day_log add column if not exists suggested_shift2_id uuid;

-- Ca thứ 2 chỉ có khi đã có ca thứ nhất, và khác ca thứ nhất (gợi ý lẫn xác nhận)
alter table public.shift_team_days drop constraint if exists shift_team_days_shift2_chk;
alter table public.shift_team_days add constraint shift_team_days_shift2_chk check (
  (suggested_shift2_id is null or (suggested_shift_id is not null and suggested_shift2_id <> suggested_shift_id))
  and (confirmed_shift2_id is null or (confirmed_shift_id is not null and confirmed_shift2_id <> confirmed_shift_id))
);

-- ── Bảng xem: thêm ca thứ 2 (gợi ý + xác nhận) ──────────────────────────────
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
                 'suggested_shift_id', d.suggested_shift_id, 'suggested_shift2_id', d.suggested_shift2_id,
                 'suggested_off', d.suggested_off,
                 'suggested_sure', d.suggested_sure, 'suggested_reason', d.suggested_reason,
                 'suggested_detail', d.suggested_detail, 'suggested_at', d.suggested_at,
                 'confirmed_shift_id', d.confirmed_shift_id, 'confirmed_shift2_id', d.confirmed_shift2_id,
                 'confirmed_off', d.confirmed_off,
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

-- ── Xác nhận: thêm p_shift2_id (ca thứ 2 của ngày, tuỳ chọn) ────────────────
-- Đổi danh sách tham số → phải DROP bản cũ (để lại thì PostgREST không biết chọn bản nào khi gọi 5 tham số).
drop function if exists public.fn_ca_kip_xac_nhan(uuid, date, uuid, boolean, text);
create or replace function public.fn_ca_kip_xac_nhan(
  p_team_id uuid, p_ngay date, p_shift_id uuid, p_nghi boolean default false, p_ghi_chu text default null,
  p_shift2_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email    text := coalesce(auth.jwt() ->> 'email', '');
  v_nghi     boolean := coalesce(p_nghi, false);
  v_shift    uuid := case when coalesce(p_nghi, false) then null else p_shift_id end;
  v_shift2   uuid := case when coalesce(p_nghi, false) then null else p_shift2_id end;
  v_note     text := nullif(btrim(coalesce(p_ghi_chu, '')), '');
  v_dept     uuid;
  v_emp_id   uuid;
  v_emp_name text;
  v_old      shift_team_days%rowtype;
  v_a        shifts%rowtype;  -- ca sớm
  v_b        shifts%rowtype;  -- ca sau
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
  if v_shift2 is not null then
    if v_shift2 = v_shift then raise exception 'CA_KIP_HAI_CA_TRUNG'; end if;
    if not exists (select 1 from department_shift_config c where c.department_id = v_dept and c.shift_id = v_shift2) then
      raise exception 'CA_KIP_CA_KHONG_THUOC_BO_PHAN';
    end if;
    -- Ca sớm trước; luật cặp: ca sớm không qua đêm, ca sau vào cách giờ hết ca sớm ≥ 4 giờ (giống capHaiCa)
    select * into v_a from shifts where id in (v_shift, v_shift2) order by start_time, id limit 1;
    select * into v_b from shifts where id in (v_shift, v_shift2) and id <> v_a.id;
    if coalesce(v_a.crosses_midnight, false) or v_b.start_time - v_a.end_time < interval '4 hours' then
      raise exception 'CA_KIP_HAI_CA_CHONG_GIO';
    end if;
    v_shift := v_a.id;
    v_shift2 := v_b.id;
  end if;

  select id, full_name into v_emp_id, v_emp_name
  from employees where user_id = auth.uid() order by (status = 'active') desc limit 1;
  select * into v_old from shift_team_days where team_id = p_team_id and work_date = p_ngay;

  insert into shift_team_days as d (
    team_id, work_date, confirmed_shift_id, confirmed_shift2_id, confirmed_off, confirmed_by, confirmed_by_name, confirmed_at,
    confirm_note, updated_at
  ) values (
    p_team_id, p_ngay, v_shift, v_shift2, v_nghi, v_emp_id, coalesce(v_emp_name, v_email), now(), v_note, now()
  )
  on conflict (team_id, work_date) do update set
    confirmed_shift_id  = excluded.confirmed_shift_id,
    confirmed_shift2_id = excluded.confirmed_shift2_id,
    confirmed_off       = excluded.confirmed_off,
    confirmed_by        = excluded.confirmed_by,
    confirmed_by_name   = excluded.confirmed_by_name,
    confirmed_at        = excluded.confirmed_at,
    confirm_note        = excluded.confirm_note,
    updated_at          = now();

  insert into shift_team_day_log (
    team_id, work_date, action, shift_id, shift2_id, is_off, note, suggested_shift_id, suggested_shift2_id, suggested_off,
    by_employee_id, by_name, by_email
  ) values (
    p_team_id, p_ngay, 'xac_nhan', v_shift, v_shift2, v_nghi, v_note, v_old.suggested_shift_id, v_old.suggested_shift2_id,
    v_old.suggested_off, v_emp_id, v_emp_name, v_email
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
    confirmed_shift_id = null, confirmed_shift2_id = null, confirmed_off = false, confirmed_by = null, confirmed_by_name = null,
    confirmed_at = null, confirm_note = null, updated_at = now()
  where team_id = p_team_id and work_date = p_ngay;

  insert into shift_team_day_log (
    team_id, work_date, action, shift_id, shift2_id, is_off, note, suggested_shift_id, suggested_shift2_id, suggested_off,
    by_employee_id, by_name, by_email
  ) values (
    p_team_id, p_ngay, 'bo_xac_nhan', v_old.confirmed_shift_id, v_old.confirmed_shift2_id, v_old.confirmed_off, null,
    v_old.suggested_shift_id, v_old.suggested_shift2_id, v_old.suggested_off, v_emp_id, v_emp_name, v_email
  );
  return jsonb_build_object('ok', true, 'changed', true);
end $$;

-- Thêm cột vào kết quả → đổi kiểu trả về → DROP rồi tạo lại
drop function if exists public.fn_ca_kip_nhat_ky(uuid, date);
create or replace function public.fn_ca_kip_nhat_ky(p_team_id uuid, p_ngay date) returns table (
  action text, shift_id uuid, is_off boolean, note text, suggested_shift_id uuid, suggested_off boolean, by_name text, at timestamptz,
  shift2_id uuid, suggested_shift2_id uuid
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.fn_ca_kip_duoc_xac_nhan() then raise exception 'CA_KIP_KHONG_CO_QUYEN'; end if;
  return query
  select l.action, l.shift_id, l.is_off, l.note, l.suggested_shift_id, l.suggested_off, coalesce(l.by_name, l.by_email), l.at,
         l.shift2_id, l.suggested_shift2_id
  from shift_team_day_log l
  where l.team_id = p_team_id and l.work_date = p_ngay
  order by l.at desc
  limit 50;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'fn_ca_kip_bang(text, date, date)', 'fn_ca_kip_xac_nhan(uuid, date, uuid, boolean, text, uuid)',
    'fn_ca_kip_bo_xac_nhan(uuid, date)', 'fn_ca_kip_nhat_ky(uuid, date)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
