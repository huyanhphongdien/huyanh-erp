-- ============================================================================
-- GIÁM SÁT LÒ ĐỐT / APRON trên ERP — p1 (22/12/2026)
-- Máy đọc PLC trong mạng nội bộ (apps/lo-monitor) ĐẨY số lên qua fn_lo_push — một chiều.
-- ERP chỉ ĐỌC (bảng lo_monitor_live + fn_lo_history). Không có đường nào từ ERP/Internet đi xuống PLC.
-- Người xem: Ban Giám đốc (phòng HAP-BGD) + minhld (admin) — owner chốt 22/12/2026.
--   ⚠ Cố ý KHÔNG dựa user_metadata.role: người dùng tự sửa được user_metadata của chính mình.
-- Lịch sử: 10 giây/lần, giữ 90 ngày. Lưu GỌN: mỗi dòng = một mảng real[] theo bộ khoá (lo_monitor_keysets);
--   máy đọc không gửi khi số không đổi (chỉ một mốc mỗi 5 phút) → ~50–150 MB / 90 ngày thay vì ~700 MB jsonb.
-- ⚠ Chạy qua RPC agent_sql: KHÔNG BEGIN/COMMIT. Chạy lại được.
-- Token máy đọc: KHÔNG nằm trong file này. Đặt riêng:
--   insert into lo_monitor_agents(site, token_sha256) values ('lo-pd', encode(sha256(convert_to('<token>','UTF8')),'hex'))
--   on conflict (site) do update set token_sha256 = excluded.token_sha256;
-- ============================================================================

create table if not exists public.lo_monitor_agents (
  site text primary key,
  token_sha256 text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.lo_monitor_live (
  site text primary key,
  ten text,
  vals jsonb not null default '{}'::jsonb,       -- { key: số | true/false | null }
  devices jsonb not null default '{}'::jsonb,    -- { plc: {ten, ok, lastOk, error}, dien: {...} }
  meta jsonb,                                    -- danh mục thẻ (tên, nhóm, đơn vị…) — gửi lúc khởi động + mỗi 10 phút
  read_at timestamptz,                           -- giờ máy đọc lấy số (đồng hồ máy đọc)
  received_at timestamptz not null default now() -- giờ máy chủ nhận → đo "mất tín hiệu"
);

create table if not exists public.lo_monitor_keysets (
  id smallint generated always as identity primary key,
  site text not null,
  keys text[] not null,
  unique (site, keys)
);

create table if not exists public.lo_monitor_history (
  site text not null,
  ts timestamptz not null,
  ks smallint not null references public.lo_monitor_keysets(id),
  v real[] not null,
  primary key (site, ts)
);

-- ── Quyền xem ──
create or replace function public.fn_lo_is_viewer() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'email', '') = 'minhld@huyanhrubber.com'
      or exists (
        select 1 from employees e
        join departments d on d.id = e.department_id
        where e.user_id = auth.uid() and e.status = 'active' and d.code = 'HAP-BGD'
      )
$$;

create or replace function public.fn_lo_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('viewer', public.fn_lo_is_viewer())
$$;

-- ── Máy đọc đẩy số lên (gọi bằng khoá anon + token riêng của máy đọc) ──
create or replace function public.fn_lo_push(
  p_site text, p_token text, p_vals jsonb, p_devices jsonb, p_read_at timestamptz,
  p_meta jsonb default null, p_ten text default null, p_hist_keys text[] default null, p_hist real[] default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_ks smallint;
begin
  if p_site is null or p_token is null or not exists (
    select 1 from lo_monitor_agents a
    where a.site = p_site and a.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
  ) then
    raise exception 'LO_TOKEN_SAI';
  end if;
  if octet_length(coalesce(p_vals::text, '')) > 20000 or octet_length(coalesce(p_devices::text, '')) > 5000
     or octet_length(coalesce(p_meta::text, '')) > 60000 or coalesce(array_length(p_hist, 1), 0) > 300 then
    raise exception 'LO_QUA_LON';
  end if;

  insert into lo_monitor_live as l (site, ten, vals, devices, meta, read_at, received_at)
  values (p_site, p_ten, coalesce(p_vals, '{}'), coalesce(p_devices, '{}'), p_meta, p_read_at, now())
  on conflict (site) do update set
    vals = excluded.vals, devices = excluded.devices, read_at = excluded.read_at, received_at = now(),
    meta = coalesce(excluded.meta, l.meta), ten = coalesce(excluded.ten, l.ten);

  if p_hist is not null and p_hist_keys is not null and array_length(p_hist, 1) = array_length(p_hist_keys, 1) then
    select id into v_ks from lo_monitor_keysets where site = p_site and keys = p_hist_keys;
    if v_ks is null then
      insert into lo_monitor_keysets (site, keys) values (p_site, p_hist_keys)
      on conflict (site, keys) do nothing returning id into v_ks;
      if v_ks is null then select id into v_ks from lo_monitor_keysets where site = p_site and keys = p_hist_keys; end if;
    end if;
    insert into lo_monitor_history (site, ts, ks, v) values (p_site, now(), v_ks, p_hist)
    on conflict do nothing;
    -- dọn > 90 ngày, thỉnh thoảng (~1/100 lần ghi ≈ mỗi 15–20 phút khi lò chạy)
    if random() < 0.01 then
      delete from lo_monitor_history where site = p_site and ts < now() - interval '90 days';
    end if;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ── Lịch sử cho biểu đồ: gom theo khoảng p_bucket_sec, trung bình từng thẻ ──
create or replace function public.fn_lo_history(
  p_site text, p_from timestamptz, p_to timestamptz, p_keys text[], p_bucket_sec int
) returns table (t timestamptz, v jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.fn_lo_is_viewer() then raise exception 'LO_KHONG_CO_QUYEN'; end if;
  if p_to - p_from > interval '32 days' then raise exception 'LO_KHOANG_QUA_DAI'; end if;
  return query
  with x as (
    select date_bin(make_interval(secs => greatest(coalesce(p_bucket_sec, 10), 10)), h.ts, timestamptz '2000-01-01') as b,
           u.k, avg(u.val) as a
    from lo_monitor_history h
    join lo_monitor_keysets s on s.id = h.ks
    cross join lateral unnest(s.keys, h.v) as u(k, val)
    where h.site = p_site and h.ts >= p_from and h.ts < p_to
      and u.k = any(p_keys) and u.val is not null and u.val <> 'NaN'::real
    group by 1, 2
  )
  select x.b, jsonb_object_agg(x.k, round(x.a::numeric, 2)) from x group by x.b order by x.b;
end $$;

-- ── RLS + quyền ──
alter table public.lo_monitor_agents enable row level security;   -- không policy nào: chỉ hàm security definer chạm được
alter table public.lo_monitor_live enable row level security;
alter table public.lo_monitor_keysets enable row level security;
alter table public.lo_monitor_history enable row level security;

drop policy if exists lo_live_read on public.lo_monitor_live;
create policy lo_live_read on public.lo_monitor_live for select to authenticated using (public.fn_lo_is_viewer());
drop policy if exists lo_keysets_read on public.lo_monitor_keysets;
create policy lo_keysets_read on public.lo_monitor_keysets for select to authenticated using (public.fn_lo_is_viewer());
drop policy if exists lo_history_read on public.lo_monitor_history;
create policy lo_history_read on public.lo_monitor_history for select to authenticated using (public.fn_lo_is_viewer());

revoke all on public.lo_monitor_agents, public.lo_monitor_live, public.lo_monitor_keysets, public.lo_monitor_history from anon, authenticated;
grant select on public.lo_monitor_live, public.lo_monitor_keysets, public.lo_monitor_history to authenticated;

revoke all on function public.fn_lo_push(text, text, jsonb, jsonb, timestamptz, jsonb, text, text[], real[]) from public;
grant execute on function public.fn_lo_push(text, text, jsonb, jsonb, timestamptz, jsonb, text, text[], real[]) to anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['fn_lo_is_viewer()', 'fn_lo_me()', 'fn_lo_history(text, timestamptz, timestamptz, text[], int)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
