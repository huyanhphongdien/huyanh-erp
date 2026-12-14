-- ============================================================
-- MÃ NVL — p15: NGUỒN CÓ CHỮ SỐ TRONG TÊN ("LAS1-32") BỊ ĐỌC THÀNH "LAS-1 xe 32" (14/12/2026)
--   Người dùng báo "không tạo được mã hàng chèn LAS1-32": regex '^chữ\s*số(\s+số xe)?' lấy "1" của LAS1 làm số lô,
--   "32" làm số xe → mã trả về là LAS-1 (đã có sẵn) nên bấm Tạo mã / nhận phiếu cân đều rơi vào LAS-1.
--   Sửa: nếu chuỗi bắt đầu bằng <chữ+1 số> <cách> <số lô> VÀ <chữ+1 số> là nguồn đã khai trong raw_lot_aliases
--   (cột tu hoặc thanh) thì đó là TÊN NGUỒN. Chỉ áp cho nguồn đã khai — "TMHG4 07" lạ vẫn đọc như cũ.
--   Tên chuẩn của nguồn này đổi từ LASI → LAS1 (người dùng gọi LAS1-32; trong sổ chưa có mã LASI-nào nên đổi
--   không tách dữ liệu): "LASI 32", "LA SI-32", "LASL 32" đều về LAS1-32.
-- ⚠ agent_sql: KHÔNG BEGIN/COMMIT; DELETE phải có WHERE. Idempotent.
-- ============================================================

DELETE FROM public.raw_lot_aliases WHERE tu = 'LAS1';
INSERT INTO public.raw_lot_aliases (tu, thanh, note)
VALUES ('LASI', 'LAS1', 'p15 14/12/2026: tên chuẩn là LAS1'), ('LASL', 'LAS1', 'p15 14/12/2026: tên chuẩn là LAS1')
ON CONFLICT (tu) DO UPDATE SET thanh = EXCLUDED.thanh, note = EXCLUDED.note;

CREATE OR REPLACE FUNCTION public.fn_chuan_hoa_ma_nvl(p_text text)
RETURNS TABLE (ma text, nguon text, so int, xe text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v text; m text[]; v_nguon text; v_so int; v_xe text; v_alias text;
BEGIN
  IF p_text IS NULL OR btrim(p_text) = '' THEN RETURN; END IF;
  v := upper(p_text);
  v := translate(v, 'ÁÀẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬÉÈẺẼẸÊẾỀỂỄỆÍÌỈĨỊÓÒỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÚÙỦŨỤƯỨỪỬỮỰÝỲỶỸỴĐ',
                     'AAAAAAAAAAAAAAAAAAEEEEEEEEEEEIIIIIOOOOOOOOOOOOOOOOOUUUUUUUUUUUYYYYYD');
  v := btrim(regexp_replace(v, '[^A-Z0-9]+', ' ', 'g'));
  -- bỏ cụm loại mủ đứng đầu (MU TAP, MU TO, HU TO, MH TO, MU NUOC, MU DONG…)
  v := regexp_replace(v, '^(MU|HU|MH|MUI)\s+(TAP|TO|NUOC|DONG|CHEN|DA|TO SO)\s+', '');
  v := regexp_replace(v, '^(MU|MUI)\s+', '');
  -- XE n
  v_xe := substring(v from '\mXE\s*(\d+)');
  v := regexp_replace(v, '\s*\mXE\s*\d*.*$', '');
  -- p15: nguồn đã khai có 1 chữ số ở cuối (LAS1) rồi mới tới số lô (rồi tuỳ chọn số xe)
  m := regexp_match(v, '^([A-Z]+\d)\s+(\d{1,4})(?:\s+(\d{1,3}))?');
  IF m IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.raw_lot_aliases a WHERE a.tu = m[1] OR a.thanh = m[1]) THEN
    m := NULL;
  END IF;
  -- chữ (cho phép khoảng trắng giữa các chữ) rồi số 1–4 chữ số, rồi (tuỳ chọn) số thứ hai = xe
  -- ⚠ KHÔNG dùng quantifier lười (*?) ở đây: Postgres lấy ưu tiên của quantifier đầu tiên cho cả biểu thức → số bị cắt còn 1 chữ số
  IF m IS NULL THEN
    m := regexp_match(v, '^([A-Z]+(?: [A-Z]+)*)\s*(\d{1,4})(?:\s+(\d{1,3}))?');
  END IF;
  IF m IS NULL THEN RETURN; END IF;
  v_nguon := regexp_replace(m[1], '\s+', '', 'g');
  v_so := m[2]::int;
  IF v_xe IS NULL AND m[3] IS NOT NULL THEN v_xe := m[3]; END IF;
  SELECT a.thanh INTO v_alias FROM public.raw_lot_aliases a WHERE a.tu = v_nguon;
  IF v_alias IS NOT NULL THEN v_nguon := v_alias; END IF;
  ma := v_nguon || '-' || v_so; nguon := v_nguon; so := v_so; xe := v_xe;
  RETURN NEXT;
END $$;

NOTIFY pgrst, 'reload schema';

-- ─── KIỂM CHỨNG ────────────────────────────────────────────────────────────
SELECT t.vao, p.ma, p.xe
  FROM (VALUES ('LAS1-32'), ('LAS1-32 XE1'), ('LAS1 -30- XE 2'), ('LASI 28 XE 1'), ('LA SI-24'), ('LASL 32'), ('LAS-1'),
               ('TMHG-15'), ('TMHG 40'), ('SBR-1502'), ('KH MN 15 07'), ('Mủ tạp TMHG 40 xe 3'), ('TMHG4 07'), ('TMGH-31')) AS t(vao)
  LEFT JOIN LATERAL public.fn_chuan_hoa_ma_nvl(t.vao) p ON true;
