-- ============================================================================
-- TUẦN TRA BẢO VỆ — Đợt 1
-- Bảo vệ đi tuần, quét tem QR tại từng điểm (kèm giờ, GPS, ảnh), báo sự cố; lãnh đạo xem theo dõi.
-- Luật chính:
--   • Bảo vệ KHÔNG đọc/ghi bảng trực tiếp — chỉ qua RPC (fn_patrol_guard_state / submit_scan / report_incident).
--   • Mã trong tem (qr_token) chỉ quản lý đọc được; điện thoại bảo vệ chỉ nhận mã băm để khớp khi mất sóng,
--     còn khi gửi phải kèm mã thật vừa quét.
--   • Vòng tuần tra sinh sẵn từ lịch (pg_cron 10 phút); quá hạn chưa đủ điểm → chuông; hết 60 phút ân hạn → chốt
--     'partial' / 'missed'.
-- ⚠ Chạy qua RPC agent_sql: KHÔNG BEGIN/COMMIT. Chạy lại nhiều lần được.
-- ============================================================================

-- 1) Phòng + chức danh riêng cho bảo vệ (KHÔNG để trong HC-TH: người HC-TH được mở menu Nhân sự, Vận tải)
insert into public.departments (code, name, parent_id, description, status)
select 'HAP-BV', 'Tổ Bảo vệ', (select id from public.departments where code = 'HAP-HCTH'),
       'Bảo vệ đi tuần — tài khoản tạo từ màn Tuần tra bảo vệ', 'active'
where not exists (select 1 from public.departments where code = 'HAP-BV');

insert into public.positions (code, name, level, description, status)
select 'BV', 'Bảo vệ', 6, 'Nhân viên bảo vệ đi tuần tra', 'active'
where not exists (select 1 from public.positions where code = 'BV' or name = 'Bảo vệ');

-- 2) Mã trong tem: 10 ký tự, bỏ 0/O/1/I dễ đọc nhầm (lấy byte ngẫu nhiên của uuid, tránh byte version)
create or replace function public.fn_patrol_new_token() returns text
language sql volatile set search_path = public as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + (get_byte(u.b, (array[0,1,2,3,4,5,10,11,12,13])[i]) % 32), 1), '' order by i)
  from (select decode(replace(gen_random_uuid()::text, '-', ''), 'hex') as b) u, generate_series(1, 10) as i
$$;

-- 3) Bảng
create table if not exists public.patrol_checkpoints (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facilities(id),
  code text not null,
  name text not null,
  instructions text,
  qr_token text not null unique default public.fn_patrol_new_token(),
  latitude double precision,
  longitude double precision,
  radius_m int not null default 100 check (radius_m between 10 and 5000),
  require_photo boolean not null default false,
  is_active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (facility_id, code)
);

create table if not exists public.patrol_routes (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facilities(id),
  name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.patrol_route_points (
  route_id uuid not null references public.patrol_routes(id) on delete cascade,
  checkpoint_id uuid not null references public.patrol_checkpoints(id) on delete cascade,
  seq int not null default 0,
  primary key (route_id, checkpoint_id)
);

create table if not exists public.patrol_schedules (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facilities(id),
  route_id uuid not null references public.patrol_routes(id) on delete cascade,
  name text not null,
  start_times time[] not null,
  window_minutes int not null default 60 check (window_minutes between 5 and 720),
  days_of_week int[] not null default '{1,2,3,4,5,6,7}',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.patrol_rounds (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facilities(id),
  schedule_id uuid references public.patrol_schedules(id) on delete set null,
  route_id uuid references public.patrol_routes(id) on delete set null,
  name text not null,
  due_at timestamptz not null,
  deadline_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','in_progress','done','partial','missed','cancelled')),
  guard_id uuid references public.employees(id),
  started_at timestamptz,
  finished_at timestamptz,
  total_points int not null default 0,
  done_points int not null default 0,
  issue_points int not null default 0,
  alerted_at timestamptz,
  pushed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (schedule_id, due_at)
);
create index if not exists patrol_rounds_fac_due on public.patrol_rounds (facility_id, due_at desc);

create table if not exists public.patrol_round_points (
  round_id uuid not null references public.patrol_rounds(id) on delete cascade,
  checkpoint_id uuid not null references public.patrol_checkpoints(id),
  seq int not null default 0,
  primary key (round_id, checkpoint_id)
);

create table if not exists public.patrol_scans (
  id uuid primary key,
  facility_id uuid not null references public.facilities(id),
  checkpoint_id uuid not null references public.patrol_checkpoints(id),
  round_id uuid references public.patrol_rounds(id) on delete set null,
  guard_id uuid not null references public.employees(id),
  scanned_at timestamptz not null,
  received_at timestamptz not null default now(),
  lat double precision,
  lng double precision,
  accuracy_m real,
  distance_m int,
  out_of_range boolean not null default false,
  status text not null default 'ok' check (status in ('ok','issue')),
  note text,
  photos text[] not null default '{}',
  method text not null default 'scan' check (method in ('scan','link','manual'))
);
create index if not exists patrol_scans_round on public.patrol_scans (round_id);
create index if not exists patrol_scans_fac_time on public.patrol_scans (facility_id, scanned_at desc);
create index if not exists patrol_scans_guard_time on public.patrol_scans (guard_id, scanned_at desc);

create table if not exists public.patrol_incidents (
  id uuid primary key,
  so bigint generated always as identity,
  facility_id uuid not null references public.facilities(id),
  checkpoint_id uuid references public.patrol_checkpoints(id),
  round_id uuid references public.patrol_rounds(id) on delete set null,
  scan_id uuid references public.patrol_scans(id) on delete set null,
  kind text not null check (kind in ('cua_mo','chay_no','nguoi_la','mat_tai_san','thiet_bi_hong','khac')),
  severity text not null default 'trung_binh' check (severity in ('thap','trung_binh','nghiem_trong')),
  description text,
  photos text[] not null default '{}',
  lat double precision,
  lng double precision,
  reported_by uuid not null references public.employees(id),
  reported_at timestamptz not null,
  received_at timestamptz not null default now(),
  status text not null default 'moi' check (status in ('moi','dang_xu_ly','da_xu_ly')),
  handled_by uuid references public.employees(id),
  handled_at timestamptz,
  handle_note text,
  emailed_at timestamptz,
  pushed_at timestamptz
);
create index if not exists patrol_incidents_fac_time on public.patrol_incidents (facility_id, reported_at desc);

create table if not exists public.patrol_guards (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  facility_id uuid not null references public.facilities(id),
  phone text,
  login_email text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.patrol_alert_recipients (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  facility_id uuid references public.facilities(id),
  send_email boolean not null default true,
  created_at timestamptz not null default now()
);

-- 4) Ai là quản lý / bảo vệ
create or replace function public.fn_patrol_is_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'email', '') = 'minhld@huyanhrubber.com'
      or exists (
        select 1 from employees e
        join departments d on d.id = e.department_id
        where e.user_id = auth.uid() and e.status = 'active'
          and d.code in ('HAP-BGD','HAP-HCTH')
      )
$$;

create or replace function public.fn_patrol_emp() returns uuid
language sql stable security definer set search_path = public as $$
  select id from employees where user_id = auth.uid() and status = 'active' limit 1
$$;

create or replace function public.fn_patrol_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'is_manager', public.fn_patrol_is_manager(),
    'employee_id', public.fn_patrol_emp(),
    'is_guard', exists (select 1 from patrol_guards g where g.employee_id = public.fn_patrol_emp() and g.is_active))
$$;

-- 5) Người nhận = người đã chọn (trong nhóm được xem); chưa chọn ai thì chuông về BGĐ + trưởng/phó phòng HC-TH, không email
create or replace function public.fn_patrol_recipients(p_facility uuid)
returns table(employee_id uuid, send_email boolean)
language sql stable security definer set search_path = public as $$
  with duoc_xem as (
    select e.id, e.user_id, p.level, d.code
    from employees e
    left join positions p on p.id = e.position_id
    left join departments d on d.id = e.department_id
    where e.status = 'active'
      and (d.code in ('HAP-BGD','HAP-HCTH') or lower(e.email) = 'minhld@huyanhrubber.com')
  ), chon as (
    select r.employee_id, r.send_email
    from patrol_alert_recipients r
    join duoc_xem x on x.id = r.employee_id
    where r.facility_id is null or r.facility_id = p_facility
  )
  select * from chon
  union all
  select x.id, false
  from duoc_xem x
  where x.user_id is not null and (x.code = 'HAP-BGD' or (x.code = 'HAP-HCTH' and x.level <= 5))
    and not exists (select 1 from chon)
$$;

create or replace function public.fn_patrol_bell(p_facility uuid, p_title text, p_content text, p_link text, p_type text, p_meta jsonb)
returns void language sql security definer set search_path = public as $$
  insert into notifications (employee_id, title, content, type, is_read, link, metadata)
  select distinct r.employee_id, p_title, p_content, 'system', false, p_link,
         p_meta || jsonb_build_object('notification_type', p_type, 'priority', 'high')
  from public.fn_patrol_recipients(p_facility) r
$$;

-- Nhãn phải khớp PATROL_KIND_LABELS trong src/services/patrolService.ts
create or replace function public.fn_patrol_kind_label(k text) returns text
language sql immutable as $$
  select case k
    when 'cua_mo' then 'Cửa mở / khoá hỏng'
    when 'chay_no' then 'Cháy, khói, chập điện'
    when 'nguoi_la' then 'Người lạ / xe lạ'
    when 'mat_tai_san' then 'Mất / nghi mất tài sản'
    when 'thiet_bi_hong' then 'Thiết bị hư hỏng'
    else 'Sự cố khác' end
$$;

-- 6) Sinh vòng tuần tra từ lịch cho một ngày (giờ VN). Chạy lại không sinh đúp.
create or replace function public.fn_patrol_gen_rounds(p_day date) returns int
language plpgsql security definer set search_path = public as $$
declare
  s record;
  t time;
  v_due timestamptz;
  v_end timestamptz;
  v_id uuid;
  n int := 0;
begin
  for s in
    select sc.* from patrol_schedules sc
    join patrol_routes r on r.id = sc.route_id and r.is_active
    where sc.is_active and extract(isodow from p_day)::int = any (sc.days_of_week)
      and exists (select 1 from patrol_route_points rp join patrol_checkpoints c on c.id = rp.checkpoint_id and c.is_active
                  where rp.route_id = sc.route_id)
  loop
    foreach t in array s.start_times loop
      v_due := (p_day + t) at time zone 'Asia/Ho_Chi_Minh';
      v_end := v_due + make_interval(mins => s.window_minutes);
      -- Đã hết giờ mà lịch mới tạo/sửa sau giờ đó thì không sinh (kẻo báo bỏ tuần oan)
      continue when v_end <= now() and s.updated_at > v_due;
      v_id := null;
      insert into patrol_rounds (facility_id, schedule_id, route_id, name, due_at, deadline_at)
      values (s.facility_id, s.id, s.route_id, s.name, v_due, v_end)
      on conflict (schedule_id, due_at) do nothing
      returning id into v_id;
      continue when v_id is null;
      insert into patrol_round_points (round_id, checkpoint_id, seq)
      select v_id, rp.checkpoint_id, rp.seq
      from patrol_route_points rp join patrol_checkpoints c on c.id = rp.checkpoint_id and c.is_active
      where rp.route_id = s.route_id;
      update patrol_rounds set total_points = (select count(*) from patrol_round_points where round_id = v_id) where id = v_id;
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

-- Đổi lịch / lộ trình / tắt điểm → bỏ các vòng CHƯA TỚI GIỜ, chưa quét (lần sinh sau dựng lại theo cấu hình mới)
create or replace function public.fn_patrol_drop_future(p_schedule uuid) returns void
language sql security definer set search_path = public as $$
  delete from patrol_rounds where schedule_id = p_schedule and due_at > now() and status = 'pending' and done_points = 0
$$;

create or replace function public.fn_patrol_trg_schedule() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    perform public.fn_patrol_drop_future(old.id);
    return old;
  end if;
  new.updated_at := now();
  perform public.fn_patrol_drop_future(old.id);
  return new;
end $$;
drop trigger if exists trg_patrol_schedule on public.patrol_schedules;
create trigger trg_patrol_schedule before update or delete on public.patrol_schedules
  for each row execute function public.fn_patrol_trg_schedule();

create or replace function public.fn_patrol_trg_config() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_row jsonb;
begin
  if tg_op = 'DELETE' then v_row := to_jsonb(old); else v_row := to_jsonb(new); end if;
  if tg_table_name = 'patrol_route_points' then
    perform public.fn_patrol_drop_future(s.id) from patrol_schedules s where s.route_id = (v_row ->> 'route_id')::uuid;
  elsif tg_table_name = 'patrol_routes' then
    perform public.fn_patrol_drop_future(s.id) from patrol_schedules s where s.route_id = (v_row ->> 'id')::uuid;
  else
    perform public.fn_patrol_drop_future(s.id) from patrol_schedules s
      where s.route_id in (select rp.route_id from patrol_route_points rp where rp.checkpoint_id = (v_row ->> 'id')::uuid);
  end if;
  return null;
end $$;
drop trigger if exists trg_patrol_route_points on public.patrol_route_points;
create trigger trg_patrol_route_points after insert or update or delete on public.patrol_route_points
  for each row execute function public.fn_patrol_trg_config();
drop trigger if exists trg_patrol_route_active on public.patrol_routes;
create trigger trg_patrol_route_active after update of is_active on public.patrol_routes
  for each row execute function public.fn_patrol_trg_config();
drop trigger if exists trg_patrol_checkpoint_active on public.patrol_checkpoints;
create trigger trg_patrol_checkpoint_active after update of is_active on public.patrol_checkpoints
  for each row execute function public.fn_patrol_trg_config();

-- 7) Đếm lại một vòng từ các lượt quét
create or replace function public.fn_patrol_recount(p_round uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_total int; v_done int; v_issue int; v_first timestamptz; v_last timestamptz; v_guard uuid;
begin
  select count(*) into v_total from patrol_round_points where round_id = p_round;
  select count(*), count(*) filter (where x.has_issue), min(x.first_at), max(x.first_at)
    into v_done, v_issue, v_first, v_last
  from (
    select s.checkpoint_id, min(s.scanned_at) as first_at, bool_or(s.status = 'issue') as has_issue
    from patrol_scans s
    join patrol_round_points rp on rp.round_id = s.round_id and rp.checkpoint_id = s.checkpoint_id
    where s.round_id = p_round
    group by s.checkpoint_id
  ) x;
  select guard_id into v_guard from patrol_scans where round_id = p_round order by scanned_at limit 1;
  update patrol_rounds r set
    total_points = v_total, done_points = v_done, issue_points = v_issue, guard_id = v_guard, started_at = v_first,
    finished_at = case when v_total > 0 and v_done >= v_total then v_last end,
    status = case
      when v_total > 0 and v_done >= v_total then 'done'
      when r.deadline_at + interval '60 minutes' < now() then case when v_done = 0 then 'missed' else 'partial' end
      when v_done > 0 then 'in_progress'
      else 'pending' end
  where r.id = p_round and r.status <> 'cancelled';
end $$;

-- 8) Bảo vệ: trạng thái để điện thoại hiển thị + giữ sẵn khi mất sóng
create or replace function public.fn_patrol_guard_state() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_g patrol_guards;
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  select g.* into v_g from patrol_guards g join employees e on e.id = g.employee_id
   where e.user_id = auth.uid() and g.is_active and e.status = 'active';
  if not found then raise exception 'PATROL_NOT_GUARD'; end if;

  perform public.fn_patrol_gen_rounds(v_today - 1);
  perform public.fn_patrol_gen_rounds(v_today);
  perform public.fn_patrol_gen_rounds(v_today + 1);

  return jsonb_build_object(
    'now', now(),
    'guard', (select jsonb_build_object('employee_id', e.id, 'full_name', e.full_name,
                                        'facility_id', v_g.facility_id, 'facility_name', f.name)
              from employees e, facilities f where e.id = v_g.employee_id and f.id = v_g.facility_id),
    'checkpoints', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'code', c.code, 'name', c.name, 'instructions', c.instructions,
               'require_photo', c.require_photo, 'token_hash', encode(sha256(convert_to(c.qr_token, 'UTF8')), 'hex'))
             order by c.sort_order, c.code)
      from patrol_checkpoints c where c.facility_id = v_g.facility_id and c.is_active), '[]'::jsonb),
    'rounds', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', r.id, 'name', r.name, 'due_at', r.due_at, 'deadline_at', r.deadline_at, 'status', r.status,
               'points', coalesce((
                  select jsonb_agg(jsonb_build_object('checkpoint_id', rp.checkpoint_id,
                           'scanned_at', (select min(s.scanned_at) from patrol_scans s
                                          where s.round_id = r.id and s.checkpoint_id = rp.checkpoint_id))
                         order by rp.seq)
                  from patrol_round_points rp where rp.round_id = r.id), '[]'::jsonb))
             order by r.due_at)
      from patrol_rounds r
      where r.facility_id = v_g.facility_id and r.status <> 'cancelled'
        and r.deadline_at > now() - interval '12 hours' and r.due_at < now() + interval '18 hours'), '[]'::jsonb),
    'my_scans', coalesce((
      select jsonb_agg(x.j order by x.at desc) from (
        select s.scanned_at as at, jsonb_build_object('id', s.id, 'checkpoint_id', s.checkpoint_id, 'scanned_at', s.scanned_at,
                 'status', s.status, 'out_of_range', s.out_of_range, 'distance_m', s.distance_m) as j
        from patrol_scans s where s.guard_id = v_g.employee_id and s.scanned_at > now() - interval '36 hours'
        order by s.scanned_at desc limit 100) x), '[]'::jsonb),
    'my_incidents', coalesce((
      select jsonb_agg(x.j order by x.at desc) from (
        select i.reported_at as at, jsonb_build_object('id', i.id, 'so', i.so, 'kind', i.kind, 'severity', i.severity,
                 'status', i.status, 'reported_at', i.reported_at, 'handle_note', i.handle_note) as j
        from patrol_incidents i where i.reported_by = v_g.employee_id and i.reported_at > now() - interval '7 days'
        order by i.reported_at desc limit 30) x), '[]'::jsonb)
  );
end $$;

-- 9) Bảo vệ: ghi một lượt quét điểm
create or replace function public.fn_patrol_scan_result(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', s.id, 'checkpoint_name', c.name, 'distance_m', s.distance_m, 'out_of_range', s.out_of_range,
    'round_id', s.round_id, 'round_name', r.name, 'due_at', r.due_at,
    'done_points', r.done_points, 'total_points', r.total_points, 'round_status', r.status)
  from patrol_scans s
  join patrol_checkpoints c on c.id = s.checkpoint_id
  left join patrol_rounds r on r.id = s.round_id
  where s.id = p_id
$$;

create or replace function public.fn_patrol_submit_scan(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_g patrol_guards;
  v_cp patrol_checkpoints;
  v_id uuid := (p ->> 'id')::uuid;
  v_at timestamptz;
  v_lat double precision := (p ->> 'lat')::double precision;
  v_lng double precision := (p ->> 'lng')::double precision;
  v_acc real := (p ->> 'accuracy')::real;
  v_dist int;
  v_round uuid;
  v_day date;
begin
  select g.* into v_g from patrol_guards g join employees e on e.id = g.employee_id
   where e.user_id = auth.uid() and g.is_active and e.status = 'active';
  if not found then raise exception 'PATROL_NOT_GUARD'; end if;
  -- Gửi lại (mất sóng giữa chừng) → trả kết quả cũ
  if exists (select 1 from patrol_scans where id = v_id and guard_id = v_g.employee_id) then
    return public.fn_patrol_scan_result(v_id);
  end if;

  select * into v_cp from patrol_checkpoints where qr_token = upper(btrim(coalesce(p ->> 'token', '')));
  if not found then raise exception 'PATROL_TEM_SAI'; end if;
  if v_cp.facility_id <> v_g.facility_id then raise exception 'PATROL_KHAC_NHA_MAY'; end if;

  v_at := coalesce((p ->> 'scanned_at')::timestamptz, now());
  if v_at > now() + interval '5 minutes' then v_at := now(); end if;

  if v_lat is not null and v_lng is not null and v_cp.latitude is not null and v_cp.longitude is not null then
    v_dist := round(2 * 6371000 * asin(least(1, sqrt(
      power(sin(radians(v_lat - v_cp.latitude) / 2), 2)
      + cos(radians(v_cp.latitude)) * cos(radians(v_lat)) * power(sin(radians(v_lng - v_cp.longitude) / 2), 2)))))::int;
  end if;

  -- Ghép vào vòng: ưu tiên vòng chưa quét điểm này, vòng còn trong hạn, rồi vòng sớm hơn.
  -- Dữ liệu gửi trễ quá 24 giờ thì chỉ lưu, không ghép (chống lùi giờ máy để "bù" vòng).
  if now() - v_at <= interval '24 hours' then
    v_day := (v_at at time zone 'Asia/Ho_Chi_Minh')::date;
    perform public.fn_patrol_gen_rounds(v_day - 1);
    perform public.fn_patrol_gen_rounds(v_day);
    select r.id into v_round
    from patrol_rounds r
    join patrol_round_points rp on rp.round_id = r.id and rp.checkpoint_id = v_cp.id
    where r.facility_id = v_cp.facility_id and r.status <> 'cancelled'
      and v_at between r.due_at - interval '30 minutes' and r.deadline_at + interval '60 minutes'
    order by exists (select 1 from patrol_scans s where s.round_id = r.id and s.checkpoint_id = v_cp.id),
             (v_at > r.deadline_at), r.due_at
    limit 1;
  end if;

  insert into patrol_scans (id, facility_id, checkpoint_id, round_id, guard_id, scanned_at, lat, lng, accuracy_m,
                            distance_m, out_of_range, status, note, photos, method)
  values (v_id, v_cp.facility_id, v_cp.id, v_round, v_g.employee_id, v_at, v_lat, v_lng, v_acc, v_dist,
          coalesce(v_dist > v_cp.radius_m + least(coalesce(v_acc, 0), 100), false),
          case when p ->> 'status' = 'issue' then 'issue' else 'ok' end,
          nullif(btrim(coalesce(p ->> 'note', '')), ''),
          coalesce(array(select jsonb_array_elements_text(p -> 'photos')), '{}'),
          case when p ->> 'method' in ('scan','link','manual') then p ->> 'method' else 'scan' end)
  on conflict (id) do nothing;

  if v_round is not null then perform public.fn_patrol_recount(v_round); end if;
  return public.fn_patrol_scan_result(v_id);
end $$;

-- 10) Bảo vệ: báo sự cố
create or replace function public.fn_patrol_report_incident(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_g patrol_guards;
  v_id uuid := (p ->> 'id')::uuid;
  v_cp uuid := nullif(p ->> 'checkpoint_id', '')::uuid;
  v_scan uuid := nullif(p ->> 'scan_id', '')::uuid;
  v_round uuid;
  v_at timestamptz;
begin
  select g.* into v_g from patrol_guards g join employees e on e.id = g.employee_id
   where e.user_id = auth.uid() and g.is_active and e.status = 'active';
  if not found then raise exception 'PATROL_NOT_GUARD'; end if;
  if exists (select 1 from patrol_incidents where id = v_id and reported_by = v_g.employee_id) then
    return (select jsonb_build_object('id', id, 'so', so) from patrol_incidents where id = v_id);
  end if;

  select id into v_cp from patrol_checkpoints where id = v_cp and facility_id = v_g.facility_id;
  select id, round_id into v_scan, v_round from patrol_scans where id = v_scan and guard_id = v_g.employee_id;
  v_at := coalesce((p ->> 'reported_at')::timestamptz, now());
  if v_at > now() + interval '5 minutes' then v_at := now(); end if;

  insert into patrol_incidents (id, facility_id, checkpoint_id, round_id, scan_id, kind, severity, description, photos,
                                lat, lng, reported_by, reported_at)
  values (v_id, v_g.facility_id, v_cp, v_round, v_scan,
          coalesce(nullif(p ->> 'kind', ''), 'khac'), coalesce(nullif(p ->> 'severity', ''), 'trung_binh'),
          nullif(btrim(coalesce(p ->> 'description', '')), ''),
          coalesce(array(select jsonb_array_elements_text(p -> 'photos')), '{}'),
          (p ->> 'lat')::double precision, (p ->> 'lng')::double precision, v_g.employee_id, v_at)
  on conflict (id) do nothing;
  return (select jsonb_build_object('id', id, 'so', so) from patrol_incidents where id = v_id);
end $$;

-- 11) Cảnh báo khi có sự cố: chuông ERP + gọi edge function (đẩy điện thoại; email nếu nghiêm trọng)
create or replace function public.fn_patrol_incident_alert() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_where text; v_who text;
begin
  select c.code || ' · ' || c.name into v_where from patrol_checkpoints c where c.id = new.checkpoint_id;
  select full_name into v_who from employees where id = new.reported_by;
  perform public.fn_patrol_bell(
    new.facility_id,
    case when new.severity = 'nghiem_trong' then '🚨 Sự cố NGHIÊM TRỌNG: ' else '⚠ Sự cố: ' end || public.fn_patrol_kind_label(new.kind),
    concat_ws(' · ', coalesce(v_where, 'Ngoài điểm tuần tra'), v_who,
              to_char(new.reported_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM'), left(new.description, 120)),
    '/security/patrol?tab=su-co&id=' || new.id, 'patrol_incident', jsonb_build_object('incident_id', new.id));
  perform net.http_post(
    url := 'https://dygveetaatqllhjusyzz.supabase.co/functions/v1/patrol-alert',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := jsonb_build_object('incident_id', new.id));
  return new;
exception when others then
  -- Cảnh báo lỗi KHÔNG được làm mất báo cáo sự cố
  raise warning 'patrol alert: %', sqlerrm;
  return new;
end $$;
drop trigger if exists trg_patrol_incident_alert on public.patrol_incidents;
create trigger trg_patrol_incident_alert after insert on public.patrol_incidents
  for each row execute function public.fn_patrol_incident_alert();

create or replace function public.fn_patrol_incident_handle() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status or new.handle_note is distinct from old.handle_note then
    new.handled_by := public.fn_patrol_emp();
    new.handled_at := now();
  end if;
  return new;
end $$;
drop trigger if exists trg_patrol_incident_handle on public.patrol_incidents;
create trigger trg_patrol_incident_handle before update of status, handle_note on public.patrol_incidents
  for each row execute function public.fn_patrol_incident_handle();

-- 12) Nhịp 10 phút: sinh vòng, báo vòng quá hạn (một lần), chốt vòng hết giờ ân hạn
create or replace function public.fn_patrol_tick() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  r record;
begin
  perform public.fn_patrol_gen_rounds(v_today - 1);
  perform public.fn_patrol_gen_rounds(v_today);
  perform public.fn_patrol_gen_rounds(v_today + 1);

  for r in
    update patrol_rounds set alerted_at = now()
    where alerted_at is null and status in ('pending','in_progress')
      and deadline_at < now() and deadline_at > now() - interval '6 hours'
    returning *
  loop
    perform public.fn_patrol_bell(
      r.facility_id,
      'Vòng tuần tra ' || to_char(r.due_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI') || ' chưa hoàn thành',
      r.name || ' · đã quét ' || r.done_points || '/' || r.total_points || ' điểm',
      '/security/patrol', 'patrol_missed', jsonb_build_object('round_id', r.id));
    perform net.http_post(
      url := 'https://dygveetaatqllhjusyzz.supabase.co/functions/v1/patrol-alert',
      headers := '{"Content-Type": "application/json"}'::jsonb,
      body := jsonb_build_object('round_id', r.id));
  end loop;

  update patrol_rounds set status = case when done_points = 0 then 'missed' else 'partial' end
  where status in ('pending','in_progress') and deadline_at + interval '60 minutes' < now();
end $$;

-- Quản lý mở màn theo dõi → sinh ngay, không đợi nhịp
create or replace function public.fn_patrol_refresh() returns void
language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  if not public.fn_patrol_is_manager() then raise exception 'PATROL_NOT_MANAGER'; end if;
  perform public.fn_patrol_gen_rounds(v_today);
  perform public.fn_patrol_gen_rounds(v_today + 1);
end $$;

-- 13) Quyền
do $$
declare t text;
begin
  foreach t in array array['patrol_checkpoints','patrol_routes','patrol_route_points','patrol_schedules',
                           'patrol_guards','patrol_alert_recipients'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists patrol_mgr_all on public.%I', t);
    execute format('create policy patrol_mgr_all on public.%I for all to authenticated using (public.fn_patrol_is_manager()) with check (public.fn_patrol_is_manager())', t);
  end loop;
  foreach t in array array['patrol_rounds','patrol_round_points','patrol_scans','patrol_incidents'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists patrol_mgr_read on public.%I', t);
    execute format('create policy patrol_mgr_read on public.%I for select to authenticated using (public.fn_patrol_is_manager())', t);
  end loop;
end $$;

drop policy if exists patrol_mgr_update on public.patrol_incidents;
create policy patrol_mgr_update on public.patrol_incidents for update to authenticated
  using (public.fn_patrol_is_manager()) with check (public.fn_patrol_is_manager());

do $$
declare f text;
begin
  -- Hàm nội bộ: không ai gọi thẳng qua API
  foreach f in array array[
    'fn_patrol_recipients(uuid)', 'fn_patrol_bell(uuid,text,text,text,text,jsonb)', 'fn_patrol_gen_rounds(date)',
    'fn_patrol_drop_future(uuid)', 'fn_patrol_recount(uuid)', 'fn_patrol_scan_result(uuid)', 'fn_patrol_tick()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  grant execute on function public.fn_patrol_recipients(uuid) to service_role;   -- edge function patrol-alert
  -- Hàm cho người đăng nhập (mỗi hàm tự kiểm quyền bên trong)
  foreach f in array array[
    'fn_patrol_is_manager()', 'fn_patrol_emp()', 'fn_patrol_me()', 'fn_patrol_guard_state()',
    'fn_patrol_submit_scan(jsonb)', 'fn_patrol_report_incident(jsonb)', 'fn_patrol_refresh()'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- 14) Lịch chạy nền (pg_cron ghi đè theo tên, chạy lại không đúp)
select cron.schedule('patrol-tick', '*/10 * * * *', 'select public.fn_patrol_tick()');
