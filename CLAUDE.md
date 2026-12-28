# Huy Anh ERP System

## Project Overview
HRM & Task Management System for Huy Anh Rubber (Cao su Huy Anh).
Full-stack React + Supabase ERP covering: attendance, payroll, production, inventory, B2B portal, sales, accounting.

## Tech Stack
- **Frontend:** React 18 + TypeScript + Vite + Tailwind CSS + Ant Design (some pages)
- **Backend:** Supabase (PostgreSQL + Auth + Storage + RLS)
- **State:** Zustand (authStore, tabStore, facilityFilterStore…) + TanStack Query (server state). ⚠ KHÔNG có themeStore / dark mode
  cho ERP desktop (chỉ màn thợ `/m/*` tự tối theo máy qua opsTheme.css) — đừng hứa dark mode.
- **Routing:** React Router v6 (lazy-loaded pages)
- **Deploy:** Vercel (auto-deploy from GitHub `main` branch)

## Architecture
```
src/
  features/        # Feature modules (attendance/, production/, sales/...)
  pages/           # Route pages (wms/, b2b/, hr/...)
  services/        # Supabase service layers (*.ts)
  components/      # Shared components (common/, layout/)
  stores/          # Zustand stores
  lib/             # supabase.ts client init
  App.tsx          # Router definition
docs/              # Mockups, migration SQL, specs
apps/weighbridge/  # Sub-app: truck weighbridge (2-pass weighing, cameras)
apps/retail-scale/ # Sub-app: "Cân mủ lẻ" — smallholder walk-in purchase (bench scale, 1-pass)
```

Sub-apps have their OWN `node_modules` (no npm workspaces) and their own Vercel project.
They import ERP services via the `@erp` alias → `../../src`; dependency flow is one-way
(sub-app → ERP, never the reverse).

## Key Conventions
- Vietnamese UI labels, Vietnamese comments where helpful
- Service files: `src/services/<domain>Service.ts` — all Supabase queries go here, never in components
- Pages: `src/features/<module>/<PageName>.tsx` or `src/pages/<module>/<PageName>.tsx`
- Lazy imports in App.tsx for code splitting
- Tailwind utility classes preferred over inline styles (except legacy pages)
- TanStack Query keys: `['entity-name', ...params]`; `staleTime: 5 * 60 * 1000` for heavy queries
- Supabase joins: use `!fk_name` syntax for explicit FK references
- **Màu trạng thái DÒNG TIỀN (mọi luồng duyệt–chi: quyết toán B2B, ĐNTT mủ, ĐNTT đội xe…):** vàng/cam = chờ duyệt ·
  xanh **DƯƠNG** = đã duyệt CHỜ chi · xanh **LÁ** = đã chi/hoàn tất · đỏ = huỷ/từ chối. Đã đồng bộ 17/11/2026
  (settlementService + StatusTag đổi theo fleet/PaymentRequest); màn mới đừng tự chế bảng màu khác.
- **Nền móng UI dùng chung (Đợt 2 audit 17/11/2026) — màn mới PHẢI dùng, đừng tự chế bản riêng:**
  `src/components/common/PageState.tsx` (loading/lỗi+Thử lại/trống — lỗi xét TRƯỚC trống, cấm nuốt catch rồi hiện
  "Không có dữ liệu"); `src/utils/dichLoiHeThong.ts` (dịch lỗi Supabase/mạng sang tiếng Việt — bọc mọi e.message
  trước khi hiện); `src/hooks/useDebounce.ts` (ô tìm kiếm server-side bọc 400ms); `src/hooks/useUnsavedWarning.ts`
  (form tạo/sửa dài gọi với cờ dirty); `src/utils/dateVN.ts` (todayVN/addDaysStr/eachDayStr). ⚠ CẤM
  `toISOString().slice(0,10)`/`split('T')[0]` cho NGÀY (bug UTC lùi 1 ngày trước 7h sáng — codemod 17/11 đã quét
  `new Date().toISOString()…` → `toLocaleDateString('sv-SE')`) và CẤM `toLocaleString()` trần (phải 'vi-VN' — đã
  codemod 151 chỗ; USD dùng 'en-US' qua salesMoney).
  ⚠ **DB Supabase chạy giờ UTC** (`current_setting('TimeZone')` = UTC, kiểm 17/11/2026): lọc cột timestamptz theo NGÀY phải gửi
  mốc có offset — `vnDayStartTs(d)` / `vnDayEndTs(d)` (dateVN.ts → `${d}T00:00:00+07:00` / `T23:59:59.999+07:00`). Chuỗi
  `${d}T00:00:00` hay ngày trần bị hiểu là 0h UTC = 7h sáng VN (12% phiếu cân nhập cân trước 7h). Gom/so ngày của một timestamp
  thì quy về lịch VN (`toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })`), đừng cắt 10 ký tự chuỗi UTC.
  Cột kiểu DATE ghi `todayVN()`, đừng ghi ISO timestamp.
- **Hội tụ giao diện (Đợt 3 audit 17/11/2026) — màn MỚI phải theo, màn cũ quy về khi chạm file:**
  · Định dạng: `src/utils/format.ts` là nguồn DUY NHẤT (fmtNum/fmtKg/fmtVnd/fmtVndNum/fmtVndCompact/fmtTy/fmtUsd/fmtPct/fmtDate/
    fmtDateTime…; re-export fmtMoney/vndInputProps). Luật: null→'—', 0 in "0"; VND ' ₫' (không 'đ'/'VNĐ'); ngày 'DD/MM/YYYY',
    ngày-giờ 'DD/MM HH:mm'; USD bảng 0 số lẻ; kg không làm tròn. ⚠ 'đ' = ĐIỂM (chấm công việc) giữ nguyên. Trang in khớp mẫu giấy
    thì giữ định dạng riêng. Ô nhập tiền VND = `vndInputProps` (chấm ngăn nghìn), USD = `usdInputProps`.
  · Nhãn + màu trạng thái: MỘT map/thực thể ở service/types (`XXX_STATUS_LABELS/COLORS`), render qua
    `src/components/common/EnumTag.tsx`; cấm in mã enum tiếng Anh ra màn. Màu: default nháp · gold chờ · blue đang làm/đã duyệt
    chờ chi · green xong/đã chi · red huỷ/từ chối.
  · Bảng: sổ mới dùng `AdvancedDataTable` (lọc cột, Excel, ẩn/hiện cột nhớ theo máy, header dính, prop `error` + `loadLimit`) hoặc
    antd Table + `stdPagination(20|50)` + `<LimitNotice>` (src/components/common/tableDefaults.tsx) — cấm `.limit(N)` im lặng.
  · Màu: `src/theme/palette.js` là nguồn chung cho antd (antdTheme.ts) VÀ Tailwind (tailwind.config.js) — Tailwind `primary` nay là
    xanh thương hiệu #1B4D3E (trước là xanh dương #2E86AB lạc tông). Màu mới lấy từ palette, không gõ hex; KHÔNG codemod hex cũ.
  · Màn điện thoại kho `/m/kho/*`: hệ **kmx-*** (khoMix.css) là chuẩn duy nhất; ops-* chỉ còn cho vỏ app Ops.
  · Thuật ngữ đã thống nhất: 'Deal' giữ nguyên, số ít ('Số deal', không 'Deals'); 'Lô' thay Batch/Lot; bước xác nhận chất lượng ở
    xuất NVL là **QC** (riêng hàng chèn: QS = khai báo, QC = duyệt — hai vai khác nhau). Sổ cái đại lý B2B: **Nợ** = phát sinh nhà máy
    phải trả đại lý (quyết toán duyệt), **Có** = đã chi + tạm ứng, số dư > 0 = nhà máy còn nợ đại lý (nhãn cũ "phải thu" đọc ngược).
  · In từ trang nằm trong khung tab: dùng `src/pages/wms/PhieuKhoPrintPortal.tsx` (portal ra body, chỉ in khi trang đang hiện).
    CẤM `<style>` in toàn cục kiểu `body * {visibility:hidden}` / `@page` để sẵn trong trang — tab ẩn vẫn mounted, đè bản in tab khác.
- **Điểm công việc — MỘT nguồn `src/services/taskScoring.ts`** (Đợt 3, 17/11/2026): 3 cửa duyệt ("Cần anh xem", Duyệt hàng loạt,
  trang Phê duyệt) + mọi ô xem trước + câu hứa với NV đều đọc từ đây. Công thức đang chạy: Tự chấm × 40% + QL × 60% (chưa tự chấm →
  trọn điểm QL), × hệ số khó (khó 1,2 · rất khó 1,5, trần 100), − 2đ/ngày trễ (miễn trễ thì không trừ). Tự duyệt theo nguồn =
  tự chấm × AUTO_COEF (định kỳ 0,8 · tự giao 0,85 · dự án 0,9 · QL làm thay 1). ⚠ Owner CHƯA chốt công thức — đổi = sửa hằng ở
  taskScoring (SELF_WEIGHT=0 là quay về kiểu "bỏ qua tự chấm"). Duyệt luôn qua `approveTasksScored` (chèn task_approvals MỘT lô → trigger
  DB tự đổi trạng thái + lan điểm người cùng làm + báo NV — đừng notify thêm ở client kẻo đúp). `task_evaluations.rating` chỉ nhận
  excellent/good/fair/average/poor → ghi qua `evalTableRating`. due_date/completed_date là timestamptz (đa số nửa đêm UTC, một số giờ
  thật lúc bấm xong) → lấy ngày bằng `dayOf()` (quy về lịch VN). `subtaskService.recalculateParent` KHÔNG đụng việc cha đã
  xong/huỷ và KHÔNG tự đóng cha khi con xong hết (owner chưa chốt tự đóng).
- **Điện thoại (≤ 640px)**: hook `src/hooks/useIsPhone.ts`. Sổ đơn hàng bán (`SalesOrderListPage`) trên điện thoại vẽ THẺ
  (`components/SalesOrderPhoneList.tsx`) thay cho bảng 20 cột và giấu Bộ lọc đã lưu/độ dày/Chia đôi/ẩn cột/Excel/chọn nhiều dòng
  (04/11/2026, đo bằng Chrome DevTools MCP). Thêm cột mới cho Sổ đơn → cân nhắc thêm vào thẻ; chi tiết đơn mở bằng
  `SalesOrderDetailPanel` (drawer 100% trên điện thoại). Kiểm tra UI điện thoại: MCP `chrome-devtools` đã cài (user scope),
  `emulate viewport 390x844x3,mobile,touch` rồi `evaluate_script` đo `scrollWidth` + phần tử rộng hơn `innerWidth`.

## Deploy Targets (CRITICAL)
- **huyanhrubber.vn** = ERP (this project) → Vercel, auto-deploy from GitHub `main`
- **huyanhrubber.com.vn** = Company website (DIFFERENT project) → Netlify site `huyanh-rubber`
- **b2b.huyanhrubber.vn** = B2B Partner Portal → Vercel, repo `huyanh-b2b-portal`
- **can{,-tl,-lao}.huyanhrubber.vn** = App cân xe → Vercel, Root Dir `apps/weighbridge`
- **canle{,-tl,-lao}.huyanhrubber.vn** = App Cân mủ lẻ → Vercel, Root Dir `apps/retail-scale`
  (bật "Include source files outside of the Root Directory" — alias `@erp` trỏ ra `../../src`)
- **NEVER** deploy this ERP project to Netlify `huyanh-rubber` site — that's the company website

## Database
- Supabase project linked via `npx supabase` CLI
- Migrations in `docs/migrations/` (manual SQL, run via Supabase dashboard or CLI)
- RLS enabled on most tables — use service role key for admin operations
- Key tables: employees, attendance, shifts, departments, positions, leave_requests, b2b_demand_offers, b2b_chat_messages

## Lô hàng bán & thanh toán theo lô
1 hợp đồng có nhiều lô; khách trả tiền **theo từng lô**, mỗi lô một lần chuyển tiền + chứng từ riêng.
- **Lô = `sales_order_lots`**, khoá nhận dạng `(sales_order_id, lot_no)` — đúng khoá mà
  `sales_order_containers.lot_no` và `sales_order_payments.lot_no` đã dùng sẵn.
  Cố ý KHÔNG thêm `lot_id` vào 2 bảng đó (2 nguồn sự thật sẽ lệch nhau).
- **`value_usd` = trị giá lô đã CHỐT** — mẫu số để kết luận "đã thu đủ chưa". Sửa tay được,
  vì số trên chứng từ phát cho khách mới là số đúng.
- ⚠ **Không bao giờ chia prorata** `total_value_usd × net_lô / Σnet`. Đó là bug đã gỡ 26/08/2026:
  lệch 7/20 lô, nặng nhất HA20260059 lô 1 ($473.760 prorata vs $50.820 Invoice), và mẫu số còn
  cộng cả container chưa gán lô. Công thức đúng = `net_lô/1000 × unit_price` (số trên Commercial
  Invoice), và tốt nhất là đọc thẳng `sales_order_lots.value_usd`.
- ⚠ `sales_order_containers.net_weight_kg` là số **động** (`containerService._recalcContainerTotals`
  ghi đè mỗi lần gán cont) → tính trị giá lô sống sẽ đổi sau khi đã phát hoá đơn. Phải chốt vào
  `value_usd`.
- Views: `v_sales_order_lot_payments` (1 dòng = 1 lô + tiền), `v_sales_order_lot_summary`
  (cuộn lên mức hợp đồng, có `unassigned_paid_usd` = tiền thu chưa gắn lô).
- Service: `src/services/sales/salesLotService.ts`; tính tiền theo lô ở
  `salesOrderPaymentService.getLotBreakdown` / `getLotPaymentForOrders`.
- Trang: `/sales/lots` (Sổ lô — dạng xem duy nhất lấy LÔ làm dòng).
- **Ký hiệu dùng chung: "viên lô"** (`src/components/sales/LotChipStrip.tsx`). 1 viên = 1 lô,
  **thân viên = trục GIAO** (nét đứt/xanh dương/xanh lá, tính từ container thật),
  **máng dưới = trục TIỀN**. Thứ tự đó bất biến ở mọi màn, tooltip luôn đọc 📦 trước 💵 sau.
  Từ 27/08/2026 nó THAY hai badge cũ `📦 x/y lô` và `💵 x/y lô đã thu` trên thẻ Kanban và
  cột Lô ở Sổ đơn hàng. Chấm đỏ góc viên = `lot_status` trái chứng cứ giao.
- **"Container đã giao" có ĐÚNG MỘT định nghĩa**: view `v_sales_order_container_delivery`
  (`sales_lots_p8_one_delivery_definition.sql`). SQL và TypeScript đều đọc view đó —
  `dispatchService.getDeliveryStatus` chỉ select lại, không tự tính. Đừng gõ lại luật ở
  chỗ khác; hằng `DELIVERED_CONTAINER_STATUSES` giờ chỉ còn là đường lùi khi không hỏi
  được view, và cố ý HẸP hơn (đoán thiếu thì báo chưa giao, đừng báo đã giao).
  ⚠ Luật loại CẢ HAI: `d.status NOT IN ('draft','cancelled')`.
  · **nháp** — dòng lệnh điều động nháp VẪN có `actual_weight_kg`, bỏ vế đó là 8 container
    trên lệnh nháp bị tính là đã giao (SO-2026-0091 lô 1 từng hiện 5/5 trong khi thật ra 3/5).
  · **đã huỷ** — thêm 29/08/2026. `dispatch_orders.status` cho phép 5 giá trị, và huỷ lệnh là
    một cú bấm trên `DispatchDetailPage`; `setStatus` chỉ đổi cột status, không xoá dòng lệnh
    cũng không xoá `dispatch_date`. Chỉ viết `<> 'draft'` là lệnh ĐÃ HUỶ vẫn làm container
    thành `delivered` và vẫn cấp mốc tuổi nợ cho A/R. Lúc sửa, DB có 0 dòng `cancelled` nên
    không con số nào đổi — đó là lý do lỗi sống sót lâu, không phải bằng chứng luật đúng.
  Migration: `wms_m4_p2_lenh_huy_khong_phai_hang_da_di.sql`.
- Migrations: `docs/migrations/sales_lots_p{1,2,3}_*.sql` — chạy theo thứ tự (đã áp production 26/08/2026).

## Đồng tiền đơn hàng bán — USD / VNĐ (25/09/2026)
- `sales_orders.currency` ∈ USD (xuất khẩu, mặc định) | VND (bán nội địa). `unit_price` và `sales_order_items.unit_price`
  tính theo đồng tiền đó (/tấn). Chọn ở form tạo đơn (thẻ "Sản phẩm & Giá"); **không đổi đồng tiền khi sửa** — tạo đơn mới.
- **Đơn VND bắt buộc có `exchange_rate`** (service từ chối nếu thiếu): `total_value_vnd` = tấn × giá (số thật trên HĐ),
  `total_value_usd` = vnd ÷ tỷ giá = **số quy đổi** để công nợ (`v_ar_aging_rows`), sổ lô, dashboard, tab Tài chính cộng
  chung một đơn vị. Đơn USD giữ như cũ (`total_value_vnd` = usd × tỷ giá nếu có).
- **Tỷ giá đơn VND phải là số đồng của 1 USD** (10.000–50.000, `vndRateError` trong salesMoney — tạo/sửa đơn và tab Tài chính đều
  chặn). ⚠ 10/2026 hai đơn VND (SO-2026-0139 Sailun, SO-2026-0153 ASEAN Tire) được nhập tỷ giá **1** → USD quy đổi = nguyên số VNĐ,
  Công nợ khách/dashboard phình ~$2,08 tỷ. Tab Tài chính đơn VND GIỮ `total_value_vnd` (số trên HĐ), chỉ tính lại `total_value_usd`
  = vnd ÷ tỷ giá mới (bản cũ nhân ngược USD × tỷ giá → đổi tỷ giá là đổi trị giá HĐ, xoá tỷ giá là mất số VNĐ).
- Mọi nhãn/định dạng lấy từ `src/services/sales/salesMoney.ts` (`isVnd`, `priceUnitLabel` "$/tấn"|"₫/tấn", `fmtMoney`,
  `orderTotalInCurrency`, `toUsdEquivalent`, `orderTotals`, `vndInputProps`) — đừng gõ cứng "$" ở màn mới.
- Chưa phủ: sinh hợp đồng/Invoice .docx (mẫu xuất khẩu, chữ USD), hoa hồng & tab Tài chính vẫn tính bằng USD quy đổi,
  trang Công nợ khách hiện USD quy đổi cho đơn VND.

## Bành & container của đơn bán (10/11/2026)
- **Mọi chỗ tính số bành / số container đi qua `src/services/sales/baleMath.ts`** (`balesFromTons`, `containersFromBales`,
  `defaultBalesPerContainer`). ⚠ Đừng viết lại `round(kg / bale_weight_kg)`: 33,33 kg là cách ghi tròn của 100/3 kg
  (30 bành/tấn) → 210 t từng ra 6.301 bành và `ceil(6301/630)` = 11 cont thay vì 6.300 / 10 (8 đơn bị sai, sửa data
  bằng `docs/migrations/sales_fix_bales_3333_rounding.sql`). Container 20ft = 21 t (630 bành 33,33 kg | 600 bành 35 kg),
  40ft gấp đôi; `update()` cũng chia bành ÷ bành/cont, không chia tấn cho 20 nữa.

## Công nợ phải thu (A/R)
- **Mẫu số phải thu = `sales_orders.total_value_usd`** (trị giá hợp đồng). Trị giá lô chỉ
  dùng để PHÂN BỔ tiền vào lô, **không bao giờ** làm mẫu số công nợ.
- Hoà giải hai mức bằng **PHÉP TRỪ, không phải phép nhân**: `v_ar_aging_rows` sinh 3 loại
  dòng — `lot` (mỗi lô đã chốt) + `residual` (trị giá HĐ − Σ trị giá lô, MỘT dòng/đơn) +
  `order` (đơn chưa chia lô). Σ mọi dòng ≡ Σ `total_value_usd`, sai số 0.
  Mọi công thức dạng `total_value_usd × tỉ_lệ_của_lô` đều là prorata đội tên → cấm.
- ⚠ `residual` **được phép ÂM** và phải để âm: hàng giao vượt khối lượng danh nghĩa lúc ký
  (2 đơn, −$234.057 hôm 27/08/2026). `Math.max(0, …)` ở đây là nuốt mất tiền khách nợ thêm.
- ⚠ Cột tuổi là **"tuổi kể từ ngày giao"**, KHÔNG phải "quá hạn" — hệ thống không lưu ngày
  đến hạn ở đâu (`fin_receivables` 0 dòng, `sales_invoices` 0 dòng, `payment_terms` 13/89 đơn).
- Mốc đếm = `dispatch_orders.dispatch_date` (lệnh đã phát hành). Lô đi trọn → chuyến CUỐI;
  lô đang đi dở → chuyến **ĐẦU**, nếu dùng `max` thì nợ tự trẻ lại mỗi lần thêm cont rời kho.
  Nợ không có mốc vào cột riêng **"Chưa có mốc"**, không nhét vào nhóm tuổi nào.
  ⚠ ĐỪNG lấy mốc từ `sales_order_lots.created_at`: NOT NULL 20/20 trông rất đầy đủ nhưng
  cả 20 đều là `2026-08-26`, ngày chạy backfill.
- `sales_order_payments.lot_no` được trigger `trg_sop_check_lot_no` chặn "lô ma" (cho phép
  NULL = cả đơn). Cố ý KHÔNG đặt NOT NULL/`required`: 80/89 đơn chưa chia lô, ép cứng là
  kế toán gán bừa một lô cho xong.
- Service `src/services/sales/arAgingService.ts`; trang `/sales/ar-aging`. Trang KHÔNG được
  tự viết công thức nào.
- Migrations: `sales_ar_p8_aging_rows.sql`, `sales_ar_p9_payment_lot_guard.sql`
  (đã áp production 27/08/2026).
- ⚠ Migration chạy qua RPC `agent_sql` **không được có `BEGIN`/`COMMIT`** (lỗi 0A000) — đã nằm sẵn
  trong transaction.

## Đơn mua tiếp theo HĐ đã ký + Các bên của đơn (owner duyệt 17/11/2026)
- **Ba vai, mỗi vai một chỗ lưu**: NGƯỜI MUA = `customer_id` (đứng tên HĐ, công nợ, thanh toán, hoa hồng) · NGƯỜI NHẬN HÀNG =
  `ship_to_customer_id` (theo TỪNG đơn; NULL = chính người mua) · CHỮ IN ô Consignee/Notify = 4 cột `consignee_name/address`,
  `notify_party/address` (ghi đè khi in). Harmonytide = trung gian (mua), Qingdao Jintong = người nhận; một công ty đóng được cả hai vai.
  ⚠ `ship_to_customer_id` CỐ Ý KHÔNG có FK (FK thứ 2 sang sales_customers làm embed `sales_customers(...)` không ghi khoá của app cân /
  phiếu xuất / chat báo PGRST201 IM LẶNG) — kiểm bằng trigger `fn_so_ship_to_guard`; đọc tên người nhận bằng `salesOrderService.attachShipTo`.
- **Đơn mua tiếp = ĐƠN MỚI móc đơn gốc** (không ký HĐ mới): `parent_order_id` (luôn trỏ GỐC) + `continuation_seq` (trigger
  `trg_so_family_guard` cấp, bắt cùng người mua + cùng đồng tiền + gốc chưa huỷ và có số HĐ, chặn huỷ/đổi người mua của gốc còn đợt) +
  `docs_cite_root`. Số đơn GỢI Ý `<số HĐ gốc>-D<n>` (`suggestContinuationNo`) — Sale xác nhận/sửa, DB không tự cấp số. Chứng từ: số
  PKL/WL/BC theo `soDisplayCode` (không đổi); ô CONTRACT NO./ngày HĐ theo `contractNoForDocs/contractDateForDocs` (số gốc khi
  `docs_cite_root`; đơn cũ nối vào họ đặt false để in lại y như đã phát). Cấm tự thêm "HĐ giả lập" để lách.
- **MỘT hàm suy Consignee/Notify/bankHint**: `services/sales/orderParties.ts › resolveOrderParties` (chữ ghi đè → ngân hàng L/C →
  người nhận [needsConfirm: XNK phải chốt] → hồ sơ người mua → trống). bankHint không bao giờ là tên người nhận. Hồ sơ người mua bật
  `hide_receiver_on_invoice` thì Invoice/PKL không in khối người nhận (WL/NW vẫn in). Đơn mua thẳng in y như trước.
- **Tiền/lô/công nợ KHÔNG đổi công thức**: mỗi đợt là một đơn (mẫu số công nợ `total_value_usd` riêng). `familyTotals` chỉ để xem
  ("cộng các đơn — không phải mẫu số công nợ"). Khách cuối: view `v_sales_order_end_customer` (KHÔNG cột tiền) + `receiverOf` (TS) là
  bản sao luật — sửa một nơi sửa cả hai. Đơn nhận qua trung gian không bao giờ cộng vào công nợ/hạn mức của người nhận.
- Embed đơn gốc viết `parent:parent_order_id(...)` (KHÔNG `sales_orders!parent_order_id` — trả MẢNG). Code chạy được cả trước/sau
  migration qua `salesOrderService.familyPartiesReady()`. Số HĐ duy nhất sau chuẩn hoá: index `ux_sales_orders_contract_no_norm_active`.
- Component dùng chung 3 dạng xem: `OrderFamilyChip`, `OrderFamilyBlock`, `OrderPartiesCard`, `PartyFields`, `RootContractPickerModal`.
  Mở tab mua tiếp: openTab key `sales-order-continue-<id>`, componentId `sales-order-continue`, props `{sourceOrderId}`, path
  `/sales/orders/<id>/continue`. ⚠ `getActiveForShipping` (app cân): `code` nay = SỐ ĐƠN, mã SO ở `so_code` — phải deploy lại can/can-tl/can-lao.
- Migration `sales_family_parties_p1.sql` + `p1b_sort_key.sql` + `p5_data.sql` (đã áp 17/11/2026: HA20260301 = đợt 2 của HA20260302, ATC LOT 4 =
  đợt 2 của LOT 3, 8 đơn Harmonytide đi Qingdao → người nhận Jintong). Chờ Sale: HA20260307, HA20260303 (YOUPU), HA20260310, giá HA20260301.
- Antd v6: `Form.useWatch` báo trễ một macrotask — chỗ cần khớp tức thời với store đọc `getFieldValue` trong `Form.Item shouldUpdate`;
  `Descriptions` `column` object phải khai ĐỦ mọi breakpoint (thiếu md+ thì rơi về 3 cột).

## Sales Contract Workflow
- Tab Hợp đồng bán: 3 actor
  - **Sale** lên HĐ (form Compose Studio, KHÔNG nhập bank)
  - **Kiểm tra** = `phulv@huyanhrubber.com` (default) **HOẶC** `minhld@huyanhrubber.com`
    → duyệt + nhập bank info. Cả 2 thấy chung queue, ai vào trước duyệt trước.
  - **Trung hoặc Huy** ký HĐ (upload PDF đã ký + đóng dấu)
- Bank info (5 field: account name/no/full_name/address/swift) chỉ Kiểm tra nhập
- Migration: `docs/migrations/sales_contract_workflow.sql` (V1)
  + `docs/migrations/sales_contract_workflow_v2_reviewers.sql` (mở rộng cho minhld)
  + `docs/migrations/sales_contract_workflow_v3_signers.sql` (Trung/Huy ký)
  + `docs/migrations/sales_contract_files_multi_v4.sql` (multi-file + delete)
  + `docs/migrations/sales_contract_workflow_v5_with_check.sql` (RLS hardening)
  + `docs/migrations/sales_contract_workflow_v6_auto_promote.sql` (HĐ signed → SO confirmed)
- Service: `src/services/sales/contractGeneratorService.ts` (sinh .docx)
  + `src/services/sales/salesContractWorkflowService.ts` (workflow CRUD)
- Page: `/sales/contracts/review` (queue Kiểm tra)
- Templates: `public/contract-templates/template_{SC,PI}_{CIF,FOB}.docx`
- **Cut-over (phương án A)**: HĐ trước 2026-05-14 không động vào, vẫn dùng `ContractFileSection` (upload PDF scan); HĐ mới (có row `sales_order_contracts`) dùng `ContractWorkflowSection`. `ContractTab.tsx` tự detect.

## Cân mủ lẻ (apps/retail-scale)
Hộ tiểu điền / khách vãng lai bán **mủ tạp** tại nhà máy — cân bàn RS232, **cân 1 lần**,
không bắt buộc CCCD, in phiếu nhiệt 80mm. Xem [docs/CAN_MU_LE_KE_HOACH.md](docs/CAN_MU_LE_KE_HOACH.md).
- **Quy trình (owner chốt 2026-09-08): cân → CHỜ cán bộ đo DRC → nhập DRC + giá → in.**
  Nhiều hộ chờ song song. Trạng thái phiếu: `pending_drc` (vừa cân, chưa in, KHÔNG lọt Đề nghị
  thanh toán) → `finalizeTicket` → `completed`. `createPendingTicket`/`finalizeTicket` +
  màn `/finalize/:id` + khối "Chờ DRC" ở Trang chủ. Migration `retail_scale_p4_pending_drc_status.sql`.
- **Không có bảng phiếu riêng**: phiếu = `weighbridge_tickets` với `ticket_type='retail'`,
  `has_items=false`; từng bao = `weighbridge_ticket_lots`.
  - Dùng `weighbridge_ticket_lots` **chứ không phải** `weighbridge_ticket_items`: bảng items có
    `chk_exactly_one_source` (bắt buộc deal/partner/supplier), trigger `allocate_ticket_item_weights()`
    ghi đè khối lượng theo prorata, và không có policy `anon`.
  - `has_items` phải là **false** — bật true là trigger phân bổ xoá mất số cân thật từng bao.
- **Tiền**: không chi tại cân. Phiếu chảy vào Đề nghị thanh toán (`payment_requests`) như mọi
  luồng mua mủ khác; `paymentRequestService.listAvailableTickets` lọc `ticket_type IN ('in','retail')`
  và lấy giá từ `weighbridge_tickets.unit_price` (`price_source='retail'`).
- **🔴 Giá mủ tạp lẻ = kg KHÔ** (`price_unit='dry'`): tiền = kg tươi × DRC% × đơn giá (owner chốt
  2026-09-08, ĐẢO bản đầu "kg tươi"). `priceUnitFor` trong `apps/retail-scale/src/lib/retail.ts`
  trả `'dry'`; ERP `paymentRequestService` bill theo `price_unit`+`qc_actual_drc` của phiếu nên số
  chi = số in. (`src/services/b2b/intakeWalkinService.ts` là flow CŨ hỏng — sẽ gỡ, đừng dùng.)
- **🔴 Đầu cân bàn = KELI XK3118T1: 9600 / 7 data bits / None / 1 stop** (7 data bits, KHÁC cân xe 8),
  xuất chuỗi `=NN.NNNN` nối liền. `ScaleProvider` truyền `defaultConfig` thông số này (commit 046eccbd).
- Migrations: `docs/migrations/retail_scale_p{1,2,3}_*.sql` — chạy theo thứ tự.
  Kiểm tra DB sẵn sàng: `powershell -File docs/retail_scale_preflight.ps1`.
- Phiếu retail **không** sinh `rubber_intake_batches` (bridge chỉ chạy cho `ticket_type='in'`) —
  cố ý, để hộ tiểu điền không lọt vào `compute_monthly_bonus` của đại lý B2B.
- `apps/weighbridge` và `apps/retail-scale` dùng chung hook `src/hooks/useKeliScale.ts` nhưng
  **khác namespace localStorage** (`keli_scale` vs `rs_scale`) — chung key là ghim sai baud cho nhau.
- **Báo cáo 21:00 cho BGĐ** (`supabase/functions/daily-rubber-report`) có mục riêng "🧺 Thu mua mủ lẻ" từ 05/10/2026: phiếu
  retail ĐÃ CHỐT trong kỳ (khách, kg tươi, DRC, kg khô, đơn giá, thành tiền) + lũy kế tháng + số phiếu đang chờ DRC.
  Cố ý **KHÔNG cộng** vào tổng mủ tươi / số xe / bảng đại lý (khách lẻ không phải đại lý; mủ tạp lẻ có DRC nên gộp là sai nhãn
  "KL khô — chỉ mủ nước"). Tiền tính bằng `retailCalc` — bản sao công thức `computeAmount` của app cân, sửa một nơi phải sửa cả hai.
  Query mủ lẻ lỗi thì mail ghi "không đọc được", phần chính vẫn gửi.

## App cân — Nhập thành phẩm / hàng thương mại, cân từng mã (30/09/2026)
- Phiếu NHẬP có **loại hàng** `weighbridge_tickets.cargo_kind`: `raw` (mủ, mặc định) | `finished` (thành phẩm mua của nhà máy
  khác, vd TPSVR 3L Ea H'Leo). Finished: `source_type='finished_goods'`, `supplier_name` = nhà máy bán, `manifest_no` = số Lý lịch
  mủ, KHÔNG rubber_type/DRC/đại lý → bridge `rubber_intake_batches` tự bỏ qua, không lọt thưởng đại lý.
- **Mỗi mã hàng cân riêng** = tách lô bậc thang có sẵn (`nhapLots` ở cân lần 2: tổng → dỡ mã 1 → cân → … → xe rỗng; mã i = hiệu
  2 lần cân), với finished thì bật luôn và cho **mọi nhà máy** (mủ thô chỉ PĐ). 1 mã = 1 lô.
- Lô thành phẩm (`weighbridge_ticket_lots`): `lot_code` = mã hàng, `grade`, `bale_count × bale_kg`, `declared_kg` (Lý lịch mủ),
  `weigh_after_kg` (số cân sau dỡ, truy vết). App đối chiếu 3 số: cân vs khai báo (cờ > 1%) vs bành×kg (cờ > 0,5%) — ngưỡng TẠM.
  Phiếu in có bảng "KL tại nhà máy" theo bố cục Lý lịch mủ. Migration `weighbridge_p9_finished_goods.sql` (đã áp 30/09).
- **Treo (owner chưa chốt):** nhập kho WMS nào sau cân; ai chịu chênh lệch cân vs khai báo / ngưỡng báo NCC. Chưa nối
  Đề nghị thanh toán theo từng mã.

## Chi phí đội xe qua Lệnh điều động (Đợt 1, 10/11/2026)
- Số hoá `docs/Form theo dõi chi phí tài xế.xlsx`: **1 chuyến = 1 `dispatch_orders`**, HC-TH nhập sau khi xe về (tài xế chưa có
  tài khoản). Mục tiêu đợt này là **quản lý chi phí**; KHÔNG tính lương chuyến (đơn giá, hỗ trợ vượt ngày, dầu/km, tấn) và chưa
  tính giá vốn vận chuyển theo đơn hàng — đừng tự thêm.
- Bảng: `fleet_routes` (hành trình, km ước, số ngày chuẩn), cột mới trên `dispatch_orders` (`return_date`, `odometer_start/end_km`,
  `route_id/route_name`, `standard_days`, `cost_status` open|reviewed), `dispatch_expenses` (1 khoản chi: `kind`, `amount`,
  `currency` VND|LAK, `fx_rate_vnd`, `amount_vnd` generated, `counted` = theo quy định/được tính; **`false` = CHƯA THÔNG QUA** —
  ngoài danh mục quy định hoặc chưa có quyết định, chờ BGĐ/kế toán, KHÔNG phải "tài xế chịu" (owner chỉnh 10/11/2026; nhãn
  dùng `COUNTED_*`/`UNCOUNTED_*` trong `fleetCostService.ts`, đừng gõ lại)), `dispatch_expense_files` (ảnh hoá đơn,
  bucket **`invoice-images`** thư mục `fleet-receipts/` — bucket riêng không tạo policy được qua agent_sql), `driver_advances`
  (mã `TU-YYMM-seq`, tạm ứng, gắn lệnh tuỳ chọn). Migration `docs/migrations/fleet_costs_p1.sql` (đã áp 10/11/2026).
- **Một nguồn số**: view `v_fleet_cost_trips` (1 dòng = 1 lệnh: km = đồng hồ về − đi, ngày = về − đi + 1, vượt = ngày − chuẩn,
  tổng chi theo đồng tiền GỐC + `*_vnd_equiv` quy đổi) và `v_fleet_cost_month` (tài xế × tháng × đồng tiền: tạm ứng − chi được
  tính = còn lại). Trang và Excel chỉ đọc view, không tự viết công thức.
- ⚠ **Cước thuê xe ngoài** (`dispatch_orders.hire_cost`) KHÔNG chép thành dòng `dispatch_expenses` — view cộng thẳng vào
  `counted_vnd`; UI hiện dòng chỉ-đọc. Nhập hai nơi là đếm đôi.
- Duyệt: `cost_status='reviewed'` → trigger `fn_dispatch_expense_guard` / `fn_dispatch_expense_file_guard` chặn mọi
  insert/update/delete khoản chi và chứng từ (mở lại mới sửa). Chứng từ không bắt buộc; sổ đánh dấu `n_missing_receipt`.
- Service `src/services/logistics/fleetCostService.ts`, Excel `fleetCostExcel.ts` (đúng 26 cột của form, cột lương U–Y để trống),
  khối `DispatchCostSection.tsx` trong chi tiết lệnh, trang `/logistics/costs` (`FleetCostPage.tsx`), menu VẬN TẢI → Sổ chi phí đội xe.
- **Đợt 2 — Đề nghị thanh toán chi phí xe (10/11/2026)**, áp mẫu thanh toán mủ: `fleet_payment_requests` (mã `TTDX-YYMM-seq`,
  1 phiếu = 1 tài xế × 1 kỳ, trạng thái draft→submitted→approved→paid/cancelled) + `fleet_payment_request_lines` (dòng chuyến
  = `counted_driver_vnd_equiv` KHÔNG gồm cước thuê; dòng tạm ứng = số ÂM khấu trừ; `net_amount` = thực chi). Gom chuyến/tạm ứng
  ghi `fleet_payment_request_id` lên `dispatch_orders`/`driver_advances` (chặn gom 2 lần; huỷ/xoá nháp thì nhả). Duyệt phiếu →
  khoá chi phí các chuyến; trigger `fn_dispatch_expense_guard` cũng chặn sửa khoản chi khi chuyến đang trong phiếu còn hiệu lực.
  Duyệt/Chi chỉ `isFinanceUser` (kế toán, BGĐ, admin). Service `fleetPaymentRequestService.ts`; trang chi tiết + in A4
  `FleetPaymentRequestDetailPage/PrintPage.tsx` (cùng mẫu in với `PaymentRequestPrintPage` mủ; hàm đọc số dùng chung
  `src/utils/readVietnameseNumber.ts`). Migration `fleet_costs_p2_payment_requests.sql` (đã áp). Mảnh UI chung: `fleetCostUi.tsx`.

## Phân loại Lệnh điều động — 2 trục Luồng × Chở gì (13/11/2026)
- Owner muốn phân loại chuyến chi tiết theo **Loại XE × Loại HÀNG**. Nhóm thẻ hiện có (owner chốt 13/11/2026): 🚛 Xe cont = Đi cảng
  (thành phẩm, `port/finished`) · Hàng thương mại (mua NM khác, `trading/finished`) · Đi lấy mủ NM khác (`fetch_mu/raw`) · Đi Lào
  (chở MỦ về từ Lào, `lao/raw`); 🚚 Xe tải = Chở mủ (`internal/raw`) · Chở hàng hoá (`internal/goods`); 🚗 Xe con = Chở CBNV
  (`internal/passenger`); 🗂️ Khác = Nội bộ (`internal/other`) · Khác (`other`). Cách làm: giữ `dispatch_orders.trip_type` làm **LUỒNG** (port/trading/fetch_mu/lao/internal/other —
  quyết định form: bảng container, pallet, điểm bốc) và **THÊM cột `cargo_kind`** = loại hàng (`raw`/`finished`/`goods`/`passenger`/
  `supplies`/`other`, NULL = lệnh cũ chưa phân loại — cố ý không backfill). `(trip_type, cargo_kind)` cùng nhau tái lập đủ các "loại"
  owner liệt kê; **Loại XE suy từ xe đã chọn + nhãn thẻ, KHÔNG lưu cột riêng** (tránh 2 nguồn sự thật).
- **Một nguồn thẻ**: `TRIP_CARDS` + `TRIP_GROUP_META` + `tripCardFor()` + `dispatchCategoryLabel()` trong `dispatchService.ts`. Mọi màn
  đọc nhãn/nhóm qua đó, ĐỪNG gõ lại map. Form tạo lệnh (`DispatchCreatePage`) bỏ dropdown "Loại chuyến", thay bằng **lưới thẻ gom theo
  nhóm xe** (chạm 1 thẻ = set cả `trip_type` + `cargo_kind`, lưu qua 2 Form.Item ẩn). Sổ lệnh (`DispatchListPage`) cột "Loại chuyến" +
  **lọc theo nhóm xe** (client-side). Detail/Print đọc `dispatchCategoryLabel` (Print bỏ emoji, ghi "Nhóm xe — Loại chở").
- `create()` gửi `cargo_kind` theo **safe-key** (chỉ khi có giá trị → an toàn PGRST204 nếu lỡ deploy trước migration); `update()` thêm
  `cargo_kind` vào mảng keys. Migration `docs/migrations/dispatch_cargo_kind.sql` — **CHẠY TRƯỚC khi deploy** (lệnh mới luôn kèm
  `cargo_kind` lúc lưu). `trip_type` KHÔNG đổi giá trị nào (vẫn 6 luồng cũ) nên không đụng CHECK cũ.

## Hàng chèn — Sổ pallet (owner chốt 10/11/2026; 5 loại pallet từ 18/11/2026)
- **Sổ pallet** = bảng `mix_pallets`, 3 cột như sổ giấy: `ten` (khai báo pallet) · `code` (chữ viết tắt: H1, H2, EJ, H3, H4 — hoặc HCn) · `bi_kg` (số kg =
  BÌ pallet rỗng). Khai 1 lần; cân lại / đổi chữ viết tắt / tắt-bật đều ghi `mix_pallet_logs`. Quyền ghi sổ = bước 3 nhận kho (thủ kho)
  hoặc BGĐ (`fn_mix_duoc_ky('nhan_kho')`). View `v_mix_pallets` (trạng thái trong | day_chuyen | chua_bi | tat + phiếu đang gắn) — UI chỉ đọc view.
- **MỖI PALLET MỘT SỐ KG — 5 loại mặc định (giấy cân tay của kho, 18/11/2026; migration `wms_mix_p22_loai_pallet_mac_dinh.sql` đã áp
  18/11): H1 11,5 · H2 14,5 · EJ 15 · H3 13,5 · H4 25 kg (H4 = pallet SẮT; chữ viết tay "(sắt)" từng bị đọc nhầm là "sai")** — THAY quyết
  định "bì chuẩn 27,5 kg cho mọi pallet HC" của 17/11 (p20; trước nữa là bì tạm 15/25 của p19). Phong Điền: HC1→HC30 đã XOÁ hết (0 phiếu dùng;
  user chốt 18/11 "Sổ còn 5 loại pallet thôi"), sổ chỉ còn 5 pallet trên.
  Danh sách 5 loại nằm ở `fn_mix_pallet_nap_mac_dinh_core` (DB) VÀ `MIX_PALLET_MAC_DINH` (`mixService.ts`) — sửa một nơi sửa cả hai;
  `palletBiMacDinh(code)` / `palletLechMacDinh(code, bi)` cho badge "lệch mặc định" (pallet tự thêm không bị gắn). Nút "Nạp 5 loại mặc định"
  (`mixService.napPalletMacDinh` → RPC `fn_mix_pallet_nap_mac_dinh`, idempotent) cho nhà máy chưa có sổ — TL / Lào KHÔNG tự nạp (vẫn đường cũ
  cho tới khi thủ kho bấm). Tạo dải HCn→HCm (`fn_mix_pallet_tao_bo`) nay BẮT BUỘC gõ số kg chung (hết mặc định 27,5). Cân lại chỉ khi sửa /
  thay pallet. `parseKhoScan` nhận cả 5 mã H1/H2/EJ/H3/H4 là tem pallet.
  ⚠ Hằng `MIX_PALLET_BI_CHUAN` ĐÃ ĐỔI TÊN → `MIX_BI_UOC_DUONG_CU` (27,5) và CHỈ còn cho ĐƯỜNG CŨ (phiếu không chọn pallet: ước số bành +
  điền sẵn ô cân pallet rỗng) — chép của `fn_mix_lay`/`fn_mix_sua_lay` (p20/p21), CHƯA đổi theo 5 loại (chờ owner có muốn ước theo bì
  trung bình ~16 kg không). Đừng dùng nó làm "bì của pallet" ở màn mới.
- **p21 — vá theo audit 17/11/2026** (`wms_mix_p21_va_audit_pallet.sql`, đã áp + smoke test rollback): ① `fn_mix_sua_lay` KHÔNG còn
  gỡ pallet âm thầm — phiếu có pallet mà "Gõ thẳng kg" thì GIỮ pallet + bì, `gross_kg`=NULL (trước đây pallet_id bị xoá → 2 phiếu có
  thể cùng giữ 1 pallet); thêm check pallet cùng nhà máy. ② `fn_mix_tra`: bật "bàn giao" phải giữ được pallet (bịt kẽ hở trả-lại-lần-2
  → vỡ unique index lúc nhận kho); `fn_mix_ky` receive có chốt chặn cuối báo tiếng Việt. ③ `fn_mix_pallet_tao_bo` DEFAULT 27.5 (p22: bỏ);
  `fn_mix_pallet_khai` tự dọn note chuẩn khi cân lệch (p22: bỏ nhánh "= 27,5 thì ghi Bì chuẩn", note "Số kg mặc định…" cũng tự xoá). ④ `dichLoiNhapKho` có đủ 8 mã lỗi
  PALLET_*/TRUNG_MA/THIEU_MA/BI_KHONG_HOP_LE/SO_KHONG_HOP_LE. ⑤ Bỏ nhắc "cân lại > 90 ngày" (hằng `MIX_PALLET_BI_CU_NGAY` đã xoá) —
  thay bằng badge "lệch chuẩn 27,5" (p22: đổi thành "lệch mặc định" theo từng loại — `palletLechMacDinh`). ⑥ Ước lệ đường cũ 15 kg → 27,5 ở CẢ DB (fn_mix_lay/sua_lay) lẫn UI
  (KhoMixOut/KhoMixIssue/MixShiftPage) — sửa một bên thì sửa cả hai. ⑦ `parseKhoScan` đọc được tem đệm 0 (HC07→HC7); tem in KHÔNG đệm.
  ⚠ **p24 (18/11/2026) — MỖI MÃ LÀ MỘT LOẠI pallet gồm NHIỀU pallet thật** (user báo "chỉ chèn được 5 lần" — sai thiết kế, 1 ca chèn tới 20 lần): đã BỎ khoá
  "một pallet chỉ ở một phiếu" — drop index `mix_issues_pallet_issued_uniq`, `fn_mix_pallet_phieu_dang_gan` luôn NULL (mọi nhánh PALLET_DANG_O_DAY_CHUYEN trong
  fn_mix_lay/sua_lay/tra/ky/pallet_khai/pallet_tat chết), `v_mix_pallets.trang_thai` chỉ còn tat|chua_bi|trong + cột `so_phieu_dang_dung` (chỉ để xem).
  ĐỪNG thêm lại ràng buộc 1-pallet-1-phiếu; bì vẫn chốt vào phiếu lúc lấy (`mix_issues.pallet_kg`). Migration `wms_mix_p24_loai_pallet_nhieu_pallet.sql`.
- **DKL (dính kim loại) mặc định ĐÃ xử lý** (user chốt 18/11/2026, migration `wms_mix_p23_dkl_mac_dinh_da_xu_ly.sql` đã áp): hàng phải xử lý kim loại TRƯỚC khi đem vào chèn,
  nên bỏ ô tick "Đã rà kim loại", nút "Đã xử lý kim loại, mở lấy" và mọi chặn "chưa xử lý, chưa lấy được". `mix_lots.metal_cleared` DEFAULT true + trigger
  `trg_mix_lots_metal_mac_dinh` ép true mọi INSERT/UPDATE (client cũ gửi false vẫn không bị khoá); cột + nhánh `DKL_CHUA_XU_LY` trong `fn_mix_lay` giữ nguyên nhưng chết.
  Đừng thêm lại bước chặn này ở màn mới.
- **Lúc lấy** (bể Slap / máy Mix): chạm pallet (hoặc quét tem `H1` / `HC7` / `HC-PD-7`, `parseKhoScan` kind `mix_pallet`) + gõ số trên cân →
  `fn_mix_lay(p_pallet_id)`: `kg_out = gross − bì` CHỐT NGAY, `mix_issues.pallet_kg` = bì chép từ sổ (cân lại sau KHÔNG đổi phiếu đang mở).
  (p24: KHÔNG còn khoá một pallet / một phiếu — xem trên.) Băng tải không pallet (p17). Nút "Không pallet · gõ kg" giữ làm đường lùi. Số bành ước trên kg hàng thật;
  đường cũ cân tổng chưa bì ước bớt 27,5 kg (p20, trước là 15).
- **Lúc trả** (phiếu có `pallet_id`): **Dùng hết** = 0 kg, không cân, ảnh trả chỉ cần `toan_canh` (`fn_mix_thieu_anh`); **Còn dư** = cân 1 lần
  (hàng + pallet) − bì. KHÔNG còn cân 3 pallet rỗng / ô gõ bì. Phiếu không pallet (băng tải, phiếu cũ) giữ đường v5 (bì khai lúc trả).
  Bàn giao ca sau: `fn_mix_ky` chép pallet_id + bì + vị trí + mã + lệnh sang phiếu mới.
- **Đợt UX 17/11/2026** (soát sống bằng Chrome DevTools trên dev, lô thử UI-TEST đã nhập→hủy): ① màn Lấy điện thoại còn **2 bước**
  ("Chọn lô" → "Cân · chụp · ghi" — bước soát lại cũ gộp vào bước cân, ghi chú dời lên bước 2); chạm chip số lô = DÙNG luôn;
  chạm pallet → autofocus ô cân; nút Ghi mờ thì nhãn nói thẳng thiếu gì (vị trí → pallet → lệnh → ảnh → kg). ② màn Trả: phiếu có
  pallet mặc định chọn sẵn **Dùng hết** (đa số ca dùng hết), chạm "Dùng hết" tự mở camera ảnh toàn cảnh nếu chưa chụp. ③ modal
  "Lấy đầu ca" máy tính có **lưới pallet** như điện thoại (p22: nút ghi sẵn số kg, vd "H2 · 14,5") (chạm → trừ bì chốt ngay, ô Kg hàng khoá, autofocus `#mix-gross-kg`
  qua setTimeout 60ms — antd tái dùng InputNumber nên `autoFocus` mount-only không đủ). ⚠ Nhãn bì luôn qua `fmtKg(...)` vi-VN
  ("14,5"), đừng nội suy số kg thẳng. ⚠ `KmxPhotoTiles.pick()` upload Storage NGAY khi chọn ảnh (không đợi Ghi) —
  đừng giả lập ảnh khi thử giao diện.
- Dữ liệu thử hàng chèn (10 phiếu, 10 lô, 38 ảnh, 30/10–10/11) đã xoá 10/11/2026 bằng `wms_don_du_lieu_hang_chen_261110.sql` + Storage API
  (giữ lệnh chạy, mã NVL, phân công). ⚠ `agent_sql` bắt `DELETE` phải có `WHERE` → viết `WHERE true`.
- Màn: điện thoại `/m/kho/chen/so-pallet` (`KhoMixPallet.tsx`), máy tính `/wms/chen/pallet` (`MixPalletPage.tsx`), lưới pallet CSS `.kmx-pal`.
  Migration `wms_mix_p19_so_pallet.sql` (đã áp 10/11/2026). Mock: `docs/MOCK_HANG_CHEN_PALLET_HC.html`. **Chưa làm:** in tem QR HC, cập nhật
  Hướng dẫn Hàng chèn mục 4–5 (ảnh màn mới), bước "Xếp pallet" (thủ kho cân sẵn hàng) nếu owner muốn.

## Chấm công — GPS (owner chốt 16/09/2026)
- **Điện thoại / tablet: BẮT BUỘC toạ độ và phải nằm trong bán kính nhà máy (3 km). Máy tính (PC/laptop): bỏ qua GPS.**
- Cấu hình ở `attendance_settings` (`setting_key='gps_config'`: `enabled`, `locations[{name,latitude,longitude,radius_meters}]`).
  ⚠ Bản cũ đọc bảng `app_settings` KHÔNG tồn tại → vòng kiểm chưa bao giờ chạy; đã sửa trong `attendanceService.getGPSConfig`.
- Loại thiết bị do client phát hiện (`src/utils/deviceDetect.ts` — Capacitor native, `userAgentData.mobile`, iPad giả Mac,
  Android "Desktop site") → truyền `deviceType`/`deviceInfo` vào `attendanceService.checkIn/checkOut`, ghi
  `attendance.check_in_device = "<mobile|tablet|desktop>|<userAgent>"`.
- Luật lặp lại ở DB: trigger `attendance_enforce_mobile_gps` (BEFORE INSERT) chỉ ép khi `check_in_device` bắt đầu bằng
  `mobile`/`tablet`; dòng không có device (HCNS nhập tay, backfill) không bị ép. Migration `attendance_gps_p1_mobile_3km.sql`.
- Chống giả UA: `(pointer: coarse) and (hover: none)` → coi là điện thoại/tablet bất kể UA ("Desktop site", extension đổi UA
  đều không qua). Máy tính thật vẫn bỏ qua GPS theo luật owner; IP client được ghi (`request_client_ip()` từ header PostgREST)
  vào `attendance.check_in_ip` để siết theo IP nhà máy sau nếu cần.
- Điểm cho phép hiện có: **Phong Điền** (16.5320, 107.2722) và **Tân Lâm / HAQT** (16.7896, 106.9556 — đo từ 30+ lượt chấm
  thật). **Lào (Savannakhet) CHƯA có toạ độ** — statement để sẵn cuối `attendance_gps_p2_locations_monitor.sql`.
- Lượt bị chặn ghi vào `attendance_gps_rejections` (client ghi; RLS insert = chính mình, select = mọi người đăng nhập).
  Theo dõi ở **`/attendance/gps-monitor`** (menu Chấm công → Giám sát GPS, managerOnly): theo điểm × thiết bị × xác minh,
  danh sách bị chặn, lượt thành công chưa xác minh (máy tính ở xa) — có link bản đồ.

## Chấm công — máy chấm công khuôn mặt + xác nhận ca kíp (owner chốt 25/12/2026)
- Chỉ **Bộ phận Sản xuất (HAP-SX)** chấm bằng máy khuôn mặt (công nhân không dùng app). Bộ nạp máy chấm công chạy tại nhà máy
  (KHÔNG nằm trong repo) đọc lượt quẹt → ghi `attendance` với `check_in_device` bắt đầu bằng `mcc|`; mốc bắt đầu
  `CHAM_MAY_BAT_DAU` (`monthlyTimesheetService`). Máy không biết vào hay ra: **lượt VÀO = đang làm (0 công), ca chỉ chốt khi có
  lượt RA**; phiên thiếu lượt vào = chờ xác nhận.
- **KHÔNG phân ca trước.** Hai kíp (`shift_teams` của HAP-SX) đổi ca không cố định, cả kíp đổi cùng lúc → hệ thống SUY ca của
  cả kíp theo ngày (`src/lib/suyCaKip.ts`; xếp ca từng người `src/lib/xepCaMayChamCong.ts`; cả kíp nghỉ ≥ 4 giờ giữa hai ca),
  người được cấp quyền XÁC NHẬN trong ngày hoặc hôm sau ở **`/attendance/crew-shifts`** (`CrewShiftConfirmPage`, menu Chấm công →
  Xác nhận ca kíp, cờ `caKipOnly`). Ca đã xác nhận = mốc cho lần suy sau + là ca bộ nạp dùng để chốt công cả kíp ở lần nạp kế tiếp.
- Bảng `shift_team_days` (1 dòng = kíp × ngày; `suggested_*` do bộ nạp ghi, `confirmed_*` do người xác nhận ghi) + nhật ký
  `shift_team_day_log` + `shift_confirmers` (ai được xác nhận; admin luôn được). RLS đóng hết, chỉ đi qua hàm security definer
  `fn_ca_kip_me/bang/xac_nhan/bo_xac_nhan/nhat_ky` — quyền + luật (không xác nhận ngày tương lai, ca phải thuộc bộ phận) nằm ở DB,
  client chỉ hiện (`caKipService.ts`, `useCaKipMe`). Thêm/bớt người xác nhận = INSERT/DELETE `shift_confirmers` (chưa có màn).
- Ô lưới + bảng thành viên đếm **dòng công trên ERP**; số "người có phiên" trong gợi ý đếm trên **máy** — lệch khi lượt quẹt chưa
  được ghi vào ERP (trang báo riêng dòng này). Test: `node --experimental-strip-types src/lib/__tests__/suyCaKip.test.ts`.
- HAP-SX có 6 ca (Ca 1/2/3 ngắn, Ca ngày/đêm dài, HC Sản xuất) — KHÔNG có HC Văn phòng (`hr_bo_phan_san_xuat_p2_bo_ca_hc_van_phong.sql`).
  Migration `hr_ca_kip_p1_xac_nhan_ca.sql`. Cả hai đã áp 25/12/2026.
- **Ngày kíp làm 2 ca** (owner báo 27/12/2026 — ngày đổi kíp: Ca 1 sáng rồi tối quay lại Ca 3): lịch kíp một ngày có thể là mã ghép
  `'SHORT_1+SHORT_3'` (`NOI_CA`/`tachCaKip` ở xepCaMayChamCong, `capHaiCa`/`chuanHoaCaKip` ở suyCaKip). Cặp hợp lệ = ca sớm KHÔNG qua đêm +
  ca sau vào sau giờ hết ca sớm ≥ 4 giờ (Ca 1+Ca 3 · Ca 1+Ca đêm · Ca ngày+Ca 3 · HC SX+Ca 3) — luật lặp ở `fn_ca_kip_xac_nhan` và
  `caKipService.haiCaHopLe` đọc từ lib; sửa lib thì sửa cả hàm DB. Bộ suy chỉ tự nhận ngày 2 ca khi MỖI ca được ≥ nửa số người có phiên làm
  (vài người tăng ca → kíp vẫn một ca, phiên thêm chờ xác nhận). Ca 1 + Ca 2 LIỀN nhau không phải ngày 2 ca (phiên dài, xếp từng người).
  DB: `shift_team_days.suggested_shift2_id / confirmed_shift2_id` (ca sớm luôn ở cột cũ), migration `hr_ca_kip_p2_hai_ca_mot_ngay.sql` (đã áp
  27/12/2026); màn Xác nhận ca kíp có ô "Ca thứ 2 trong ngày". Mỗi phiên khớp ca nào thì chốt ca đó → 2 dòng attendance cùng ngày KHÁC ca (khoá
  duy nhất employee_id + date + shift_id) → bảng công "2ca". ⚠ Xác nhận ngày đó chỉ "Ca 1" là đè gợi ý 2 ca → phiên Ca 3 thành chờ xác nhận.
- **Luật công máy ban hành 01/2027 (owner chốt 27/12/2026)** — ngưỡng ở `LUAT_XEP_CA` (xepCaMayChamCong), đổi luật = sửa hằng ở đó:
  ① Quên ra: quá giờ hết ca 90' không có lượt ra → tự chốt theo lịch kíp + cờ "thiếu lượt ra"; **quá 2 lần/tháng/người → chờ xác nhận**
  (`quenRaToiDaThang`, cờ `quen_ra_nhieu_lan`; đếm theo tháng của ngày công, mọi phiên thiếu ra kể cả đang chờ). ② Quên vào · ra giữa
  hai ca · ra trước giờ hết ca hơn 60' → không tự chọn ca, ca trưởng/HC xác nhận trong ngày hoặc hôm sau ở `/attendance/mcc` (ca trưởng
  chưa có tài khoản ERP). Owner chốt thêm 27/12/2026: ra trước giờ hết ca hơn 60' → chờ KỂ CẢ khi kíp đã có ca (kíp có ca thì ra muộn
  ≤ 4h = ca kíp + giờ ở lại, ra sớm ≤ 60' = ca kíp + phút về sớm); phiên thiếu RA mà có quẹt thêm sau giờ vào (< 3h nên không thành lượt
  ra) → chờ, không tự chốt đủ ca (lượt đó có thể là giờ về thật). Xác nhận có 3 kiểu (`mcc_xac_nhan.kieu`): `du_ca` "Hoàn thành ca" = ĐỦ
  công, không trễ/về sớm · `ve_som` "Về sớm thật" = chốt ca đã chọn theo GIỜ MÁY, giữ phút về sớm/trễ, thiếu ra thì lấy lần quẹt thêm
  cuối làm giờ ra (`chotTheoGioMay` ở xepCaMayChamCong; máy không có giờ ra nào thì không áp, phải "Hoàn thành ca") · `gio_vao` "Giờ vào
  thật" (kèm `ve_som` được). Mỗi người mỗi ngày MỘT lời chốt ca (`ux_mcc_xac_nhan_chot_ca`); migration `hr_mcc_p2_xac_nhan_ve_som.sql`
  (đã áp 27/12/2026). ③ Vào trễ / về sớm: vẫn
  chốt ca, ghi số phút theo ngưỡng của từng ca (bảng `shifts`); trừ hay không do HCNS quyết ở bảng công. ④ Ngày làm 2 ca: như mục trên.
  ⑤ Sổ ghép mã máy + xác nhận từng người nằm trên ERP (`mcc_people`, `mcc_xac_nhan`), không còn file trên máy tính trạm.
  Khung luật cho Hành chính ở đầu màn Xác nhận ca kíp (`LuatChamCongMay.tsx`: số đọc từ `LUAT_XEP_CA`, cặp 2 ca từ `capHaiCa`, mức
  trễ/về sớm 15' gõ tay theo bảng `shifts`) — đổi luật thì soát chữ ở đó. Quy ước màn: IN ĐẬM = phải xác nhận; bảng thành
  viên kíp còn tô MÀU (`MAU_CHU_Y` ở CrewShiftConfirmPage): ĐỎ + in đậm = phải xác nhận / xử lý mới có công · VÀNG = cần soát
  (máy tự chốt mà thiếu lượt ra — dò câu `GHI_TU_CHOT_THIEU_RA` của lib, đừng gõ lại chữ; trước ngày luật 7 thêm người không
  quẹt lượt nào khi ≥ nửa kíp có dòng công).
- **Luật 7 — THIẾU LƯỢT QUẸT (owner chốt 27/12/2026, ngày công từ `LUAT_XEP_CA.thieuLuotTuNgay` = 01/01/2027; trước đó vẫn luật ① cũ)**:
  một "lần" = quên vào · quên ra · kíp đi làm mà người đó KHÔNG quẹt lượt nào; ĐẾM CHUNG cả ba kiểu, theo tháng của ngày công. Lần thiếu
  lượt KHÔNG tự tính công theo ca kíp (trạng thái `thieu_luot`, 0 công; luật ① tự chốt quên ra tối đa 2 lần chỉ còn cho ngày trước mốc):
  lần 1–2 (`thieuLuotToiDaThang`) = HC đánh dấu "đã nhắc" + chốt ca (du_ca/ve_som) · từ lần 3 = "đã nhắc" + quyết định Giám đốc DUYỆT có
  ẢNH phiếu ký tay (ERP KHÔNG có bước Giám đốc bấm duyệt — cuối tháng in "Phiếu trình Giám đốc", HC tải ảnh) · Giám đốc không duyệt = 0 công.
  "Ghi không đi làm" (kèm lý do) cho ngày không quẹt → không tính lần (30/34 CN không có tài khoản ERP nên gần như không có đơn nghỉ); đơn nghỉ /
  công tác đã duyệt tự loại; dưới nửa kíp quẹt = kíp nghỉ, không xét. Ngày không quẹt đã đủ bước → dòng attendance KHÔNG giờ (có shift_id) —
  bảng công tháng nhận dòng máy có ca mà không giờ. "Về sớm thật" lấy lần quẹt thêm làm giờ ra → không còn là thiếu lượt. MỘT luật
  `buocThieuLuot` (lib) cho bộ nạp và màn. DB `hr_mcc_p3_thieu_luot.sql`: `mcc_thieu_luot` (bộ nạp ghi) · `mcc_nhac_nho` (da_nhac | nghi) ·
  `mcc_giam_doc` (lô ảnh, duyet | khong_duyet + ca) · kho ảnh riêng `mcc-giay-to` KHÔNG policy — tải/xem chỉ qua mcc-nap `body.anh`
  (`tai_len` → đường dẫn ký sẵn, `xem` → link 1 giờ). Bộ nạp tự lùi về luật cũ khi chưa có 3 bảng. Màn: tab "Thiếu lượt quẹt" ở `/attendance/mcc`
  + khối vàng trong ô kíp của Xác nhận ca kíp (`ThieuLuotQuet.tsx`, chừa người thiếu lượt ra khỏi ca kíp).
- **Quản lý mã trên máy từ ERP — HÀNG LỆNH (owner chốt 28/12/2026)**: thêm · đổi tên · khoá · mở · xoá mã trên máy khuôn mặt. ERP KHÔNG nói
  chuyện thẳng với máy: người có quyền (`fn_mcc_quyen`) xếp lệnh vào `mcc_lenh` qua `fn_mcc_lenh_tao` / `fn_mcc_lenh_huy` (RLS chỉ đọc, ghi chỉ
  qua hàm; mã gợi ý `fn_mcc_ma_goi_y` = sau mã lớn nhất TỪNG có, dưới 9000 — dải 9xxx để thử). Trạm (`tram-1.1`, chạy ở nhà máy từ 28/12/2026) lấy ≤ 5 lệnh mỗi lượt
  5 phút (`fn_mcc_lenh_lay`) SAU khi đã gửi lượt quẹt, mở MỘT kết nối riêng, ĐỌC LẠI máy để kiểm rồi báo (`fn_mcc_lenh_bao`). Luật:
  ① **ERP cấp mã, mặt đăng ký TẠI MÁY** — `them` chỉ nhận mã CHƯA TỪNG có (mã cũ = lượt cũ về nhầm người mới); máy chưa có mã = `cho_may`, HC
  đăng ký mặt vào đúng mã → lượt sau trạm đẩy tên + ghép mã ↔ nhân viên. ② **Khoá trước, xoá sau** — `xoa` chỉ mã đã khoá; dòng `mcc_people` giữ
  (lượt cũ vẫn về đúng người); `mcc_people.khoa` = MỌI bản ghi của mã đều tắt (trạm báo). ③ Không đụng mã quản trị; một mã chỉ một lệnh đang chờ
  (`ux_mcc_lenh_mot_ma_dang_cho`). ④ Tên ≤ 15 ký tự không dấu — regex lặp ở bảng, `fn_mcc_lenh_tao`, `tenMayHopLe` (mccService) và trạm: sửa một
  nơi sửa cả bốn. Trạm chặn thêm: tên trên máy phải còn khớp `ten_truoc`; ghi xong mà mã KHÁC mất/đổi bản ghi → dừng + tự tắt lệnh (tệp
  `TAT_LENH.txt` ở trạm, xoá tệp mới bật lại). ⚠ Số trả về của hàm ghi trong SDK máy KHÔNG tin được (thử 28/12: báo hỏng mà đã làm) — chỉ kết quả
  ĐỌC LẠI mới tính; chưa làm kịp / chưa kiểm được → trả lệnh về hàng `cho` (làm lại không hại), 4 lần vẫn chưa rõ → `loi`. Trạng thái
  `cho · dang_lam · cho_may · xong · loi · huy` (nhãn/màu `MCC_LENH_*` ở mccService; huỷ được khi `cho`/`cho_may`). Màn: tab "Lệnh gửi máy" +
  cột "Trên máy" ở `/attendance/mcc` (`LenhMayChamCong.tsx`), tự ẩn khi DB chưa có hàng lệnh (`mccService.coHangLenh`). Không đọc / gửi khuôn
  mặt, vân tay. Migration `hr_mcc_p4_lenh_may.sql` (đã áp 28/12/2026, sau khi chạy thử tự hoàn tác trên máy giả).

## Git
- Single branch: `main`
- Push = auto-deploy to Vercel (huyanhrubber.vn)
- Commit messages: English, imperative, descriptive
- Co-author tag: `Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>`
