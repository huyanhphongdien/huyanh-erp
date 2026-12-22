-- ============================================================================
-- GIÁM SÁT LÒ ĐỐT — p2: phân quyền người xem do minhld cấp (owner chốt 22/12/2026)
-- Người xem = minhld (luôn xem + là người DUY NHẤT được cấp/thu quyền) + danh sách lo_monitor_viewers.
-- Danh sách khởi đầu = nhân viên đang làm ở Ban Giám đốc (HAP-BGD) — p1 cấp tự động theo phòng, nay chuyển sang danh sách
-- để minhld bớt được người. Mọi lần cấp/thu ghi lo_monitor_viewer_log.
-- ⚠ Chạy qua RPC agent_sql: KHÔNG BEGIN/COMMIT. Chạy lại được (seed chỉ chèn khi bảng còn trống).
-- ============================================================================

create table if not exists public.lo_monitor_viewers (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  added_by text not null,
  added_at timestamptz not null default now()
);

create table if not exists public.lo_monitor_viewer_log (
  id bigint generated always as identity primary key,
  action text not null check (action in ('cap', 'thu')),
  employee_id uuid not null,
  employee_name text,
  by_email text not null,
  at timestamptz not null default now()
);

alter table public.lo_monitor_viewers enable row level security;
alter table public.lo_monitor_viewer_log enable row level security;
revoke all on public.lo_monitor_viewers, public.lo_monitor_viewer_log from anon, authenticated;

-- Danh sách khởi đầu: Ban Giám đốc hiện tại (chỉ khi bảng còn trống — chạy lại không chèn lại người minhld đã thu quyền)
insert into public.lo_monitor_viewers (employee_id, added_by)
select e.id, 'khoi-tao-bgd'
from employees e join departments d on d.id = e.department_id
where d.code = 'HAP-BGD' and e.status = 'active'
  and not exists (select 1 from public.lo_monitor_viewers)
on conflict do nothing;

create or replace function public.fn_lo_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'email', '') = 'minhld@huyanhrubber.com'
$$;

create or replace function public.fn_lo_is_viewer() returns boolean
language sql stable security definer set search_path = public as $$
  select public.fn_lo_is_admin()
      or exists (
        select 1 from lo_monitor_viewers v
        join employees e on e.id = v.employee_id
        where e.user_id = auth.uid() and e.status = 'active'
      )
$$;

create or replace function public.fn_lo_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('viewer', public.fn_lo_is_viewer(), 'admin', public.fn_lo_is_admin())
$$;

create or replace function public.fn_lo_viewers() returns table (
  employee_id uuid, full_name text, department text, chuc_vu text, has_login boolean, active boolean, added_by text, added_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.fn_lo_is_admin() then raise exception 'LO_KHONG_CO_QUYEN'; end if;
  return query
  select e.id, e.full_name::text, d.name::text, p.name::text, e.user_id is not null, e.status = 'active', v.added_by, v.added_at
  from lo_monitor_viewers v
  join employees e on e.id = v.employee_id
  left join departments d on d.id = e.department_id
  left join positions p on p.id = e.position_id
  order by e.full_name;
end $$;

create or replace function public.fn_lo_viewer_log(p_limit int default 100) returns table (
  action text, employee_name text, by_email text, at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.fn_lo_is_admin() then raise exception 'LO_KHONG_CO_QUYEN'; end if;
  return query select l.action, l.employee_name, l.by_email, l.at from lo_monitor_viewer_log l order by l.at desc limit least(coalesce(p_limit, 100), 500);
end $$;

create or replace function public.fn_lo_viewer_set(p_employee_id uuid, p_allow boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_name text; v_email text := coalesce(auth.jwt() ->> 'email', '');
begin
  if not public.fn_lo_is_admin() then raise exception 'LO_KHONG_CO_QUYEN'; end if;
  select full_name into v_name from employees where id = p_employee_id;
  if v_name is null then raise exception 'LO_KHONG_CO_NHAN_VIEN'; end if;
  if p_allow then
    insert into lo_monitor_viewers (employee_id, added_by) values (p_employee_id, v_email) on conflict do nothing;
    if found then insert into lo_monitor_viewer_log (action, employee_id, employee_name, by_email) values ('cap', p_employee_id, v_name, v_email); end if;
  else
    delete from lo_monitor_viewers where employee_id = p_employee_id;
    if found then insert into lo_monitor_viewer_log (action, employee_id, employee_name, by_email) values ('thu', p_employee_id, v_name, v_email); end if;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Tìm nhân viên để cấp quyền (chỉ minhld)
create or replace function public.fn_lo_employee_search(p_q text) returns table (
  employee_id uuid, full_name text, department text, chuc_vu text, has_login boolean
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.fn_lo_is_admin() then raise exception 'LO_KHONG_CO_QUYEN'; end if;
  return query
  select e.id, e.full_name::text, d.name::text, p.name::text, e.user_id is not null
  from employees e
  left join departments d on d.id = e.department_id
  left join positions p on p.id = e.position_id
  where e.status = 'active' and length(trim(coalesce(p_q, ''))) >= 2
    and (e.full_name ilike '%' || trim(p_q) || '%' or e.email ilike '%' || trim(p_q) || '%' or e.code ilike '%' || trim(p_q) || '%')
  order by e.user_id is null, e.full_name
  limit 20;
end $$;

do $$
declare f text;
begin
  foreach f in array array['fn_lo_is_admin()', 'fn_lo_viewers()', 'fn_lo_viewer_log(int)', 'fn_lo_viewer_set(uuid, boolean)', 'fn_lo_employee_search(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
