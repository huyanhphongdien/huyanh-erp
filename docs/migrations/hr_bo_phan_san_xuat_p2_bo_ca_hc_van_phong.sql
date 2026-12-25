-- ============================================================================
-- BỘ PHẬN SẢN XUẤT (HAP-SX) — p2: gỡ ca "HC Văn phòng" (ADMIN_OFFICE) khỏi danh sách ca của bộ phận
-- Owner 25/12/2026: Bộ phận Sản xuất KHÔNG có ca HC Văn phòng — chỉ 5 ca sản xuất + HC Sản xuất. p1
-- (hr_bo_phan_san_xuat_p1.sql) chép nguyên 7 ca của QLSX nên gắn nhầm ca này.
-- An toàn: chạy lại được; DỪNG (không xoá) nếu đã có dòng công / phân ca của người HAP-SX dùng ca này.
-- ⚠ Chạy qua RPC agent_sql: KHÔNG BEGIN/COMMIT.
-- ============================================================================

do $$
declare
  v_dept  uuid;
  v_shift uuid;
  v_cong  int;
  v_phan  int;
begin
  select id into v_dept from departments where code = 'HAP-SX';
  select id into v_shift from shifts where code = 'ADMIN_OFFICE';
  if v_dept is null or v_shift is null then
    raise notice 'Không có HAP-SX hoặc ca ADMIN_OFFICE — bỏ qua';
    return;
  end if;

  select count(*) into v_cong
  from attendance a join employees e on e.id = a.employee_id
  where e.department_id = v_dept and a.shift_id = v_shift;
  select count(*) into v_phan
  from shift_assignments x join employees e on e.id = x.employee_id
  where e.department_id = v_dept and x.shift_id = v_shift;
  if v_cong > 0 or v_phan > 0 then
    raise exception 'HAP-SX đang có % dòng công và % phân ca dùng HC Văn phòng — xử lý trước rồi mới gỡ', v_cong, v_phan;
  end if;

  delete from department_shift_config where department_id = v_dept and shift_id = v_shift;
end $$;
