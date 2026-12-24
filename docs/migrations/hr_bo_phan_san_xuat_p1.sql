-- ============================================================================
-- Bộ phận Sản xuất — công nhân chấm công bằng MÁY CHẤM CÔNG khuôn mặt (25/12/2026)
-- ----------------------------------------------------------------------------
-- Trang "Bảng chấm công tháng" lọc theo phòng ban → tạo một bộ phận thật để có
-- danh sách riêng cho người chấm bằng máy (không dùng app ERP).
--   · Trực thuộc Phòng Quản lý sản xuất (parent_id), mã HAP-SX.
--   · Ca được phép chép y hệt Phòng QLSX (kể cả ca mặc định) — chuyển bộ phận
--     không đổi hành vi chấm công/sửa công của ai.
--   · Chuyển 4 người đang thử máy từ QLSX sang: Lê Vang, Phạm Bá Lượng,
--     Trần Văn Hiền, Hoàng Văn Anh. Hồ sơ công nhân tạo mới sau này chọn bộ phận này.
--   · Lê Duy Minh ở lại QLSX (vẫn ẩn trên bảng công QLSX như cũ).
-- Chạy lại an toàn (idempotent). Không có BEGIN/COMMIT (agent_sql đã bọc transaction).
-- ============================================================================

insert into departments (code, name, parent_id, description, status)
select 'HAP-SX', 'Bộ phận Sản xuất', 'd0000000-0000-0000-0000-000000000002',
       'Công nhân sản xuất — chấm công bằng máy chấm công khuôn mặt', 'active'
where not exists (select 1 from departments where code = 'HAP-SX');

insert into department_shift_config (department_id, shift_id, is_default)
select sx.id, c.shift_id, c.is_default
from department_shift_config c
cross join (select id from departments where code = 'HAP-SX') sx
where c.department_id = 'd0000000-0000-0000-0000-000000000002'
  and not exists (
    select 1 from department_shift_config x
    where x.department_id = sx.id and x.shift_id = c.shift_id
  );

update employees
set department_id = (select id from departments where code = 'HAP-SX')
where code in (
    '8999300000181',  -- Lê Vang
    '8999300000570',  -- Phạm Bá Lượng
    '8999300000563',  -- Trần Văn Hiền
    '8999300000099'   -- Hoàng Văn Anh
  )
  and department_id = 'd0000000-0000-0000-0000-000000000002';

-- ----------------------------------------------------------------------------
-- Hoàn tác (nếu cần) — chạy 3 câu dưới theo thứ tự:
-- update employees set department_id = 'd0000000-0000-0000-0000-000000000002'
--   where department_id = (select id from departments where code = 'HAP-SX');
-- delete from department_shift_config
--   where department_id = (select id from departments where code = 'HAP-SX');
-- delete from departments where code = 'HAP-SX';
-- ----------------------------------------------------------------------------
