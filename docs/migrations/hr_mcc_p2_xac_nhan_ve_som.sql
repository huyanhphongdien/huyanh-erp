-- ============================================================================
-- Máy chấm công — kiểu xác nhận "Về sớm thật" (ve_som) cho TỪNG NGƯỜI (owner chốt 27/12/2026, ban hành 01/2027)
-- File: docs/migrations/hr_mcc_p2_xac_nhan_ve_som.sql   (chạy sau hr_mcc_p1_tram_cham_cong.sql)
-- ============================================================================
-- Luật mới ở src/lib/xepCaMayChamCong.ts: ra trước giờ hết ca hơn 60' (KỂ CẢ khi kíp đã có ca ngày đó) và phiên có quẹt
-- thêm mà thiếu lượt ra → không tự chốt, chờ ca trưởng / Hành chính xác nhận ở trang Máy chấm công.
--   · "Hoàn thành ca" (du_ca)  → chốt ca đã chọn, ĐỦ công, không ghi trễ / về sớm (như cũ).
--   · "Về sớm thật"  (ve_som)  → chốt ca đã chọn theo GIỜ MÁY: ghi phút về sớm (và trễ) để HCNS quyết ở bảng công;
--                                thiếu lượt ra thì lấy lần quẹt thêm cuối làm giờ ra (bộ nạp mcc-nap › chotTheoGioMay).
-- Mỗi người mỗi ngày chỉ MỘT lời chốt ca đang dùng (hoàn thành ca HOẶC về sớm thật); đổi ý = huỷ lời cũ rồi thêm lời mới.
-- An toàn chạy lại: chỉ nới CHECK, thêm index, thay hàm trigger — không đụng dòng nào (lúc viết: 4 du_ca + 2 gio_vao).
-- Chạy qua agent_sql: KHÔNG có BEGIN/COMMIT.

alter table public.mcc_xac_nhan drop constraint if exists mcc_xac_nhan_kieu_check;
alter table public.mcc_xac_nhan add constraint mcc_xac_nhan_kieu_check
  check (kieu in ('du_ca', 've_som', 'gio_vao'));

alter table public.mcc_xac_nhan drop constraint if exists mcc_xac_nhan_check;
alter table public.mcc_xac_nhan add constraint mcc_xac_nhan_check
  check ((kieu in ('du_ca', 've_som') and ca_code is not null) or (kieu = 'gio_vao' and gio is not null));

create unique index if not exists ux_mcc_xac_nhan_chot_ca
  on public.mcc_xac_nhan (device_code, employee_id, ngay) where huy_luc is null and kieu in ('du_ca', 've_som');

comment on column public.mcc_xac_nhan.ca_code is
  'du_ca: ca được chốt ĐỦ công (không trễ / về sớm) · ve_som: ca được chốt theo giờ máy (giữ phút về sớm / trễ)';

-- Lời xác nhận tự sinh: thêm nhánh "về sớm thật" (phần còn lại giữ y bản p1)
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
        case new.kieu when 'du_ca' then 'hoàn thành ca' when 've_som' then 'về sớm thật' else 'làm từ ' || new.gio end,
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
