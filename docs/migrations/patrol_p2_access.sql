-- ============================================================================
-- TUẦN TRA BẢO VỆ — p2: thu hẹp người được xem (owner chốt 15/12/2026)
-- Chỉ Ban Giám đốc (HAP-BGD), phòng HC-TH (HAP-HCTH — KHÔNG gồm Tổ Bảo vệ trực thuộc) và minhld@huyanhrubber.com.
-- Bỏ luật cũ "cấp ≤ 3 ở phòng nào cũng xem". Chuông/email cũng chỉ đi tới nhóm này.
-- ⚠ Chạy qua RPC agent_sql: KHÔNG BEGIN/COMMIT. Chạy lại được.
-- ============================================================================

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

-- Người nhận = người đã chọn (trong nhóm được xem); chưa chọn ai thì chuông về BGĐ + trưởng/phó phòng HC-TH, không email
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
