// ============================================================================
// ScaleProvider — MỘT kết nối đầu cân cho cả app cân xe
// File: apps/weighbridge/src/scale/ScaleProvider.tsx
//
// Trước 28/12/2026 trang Chính, trang Cân và trang Cài đặt mỗi trang gọi useKeliScale() riêng →
// 3 kết nối, mỗi cái có auto-reconnect + watchdog riêng, tranh nhau một cổng COM:
//   • chuyển trang là đóng cổng rồi trang mới dò lại từ đầu (dò đủ danh sách ~80 giây);
//   • bấm "Kết nối cổng COM" ở Cài đặt bị BỎ QUA im lặng khi kết nối của trang đó còn đang dò;
//   • lỗi "already in progress" khi hai lần open() chồng nhau.
// App Cân mủ lẻ làm đúng kiểu này từ đầu (apps/retail-scale/src/scale/ScaleProvider.tsx).
// Đừng gọi useKeliScale() trong trang nữa — dùng useScale().
//
// Giữ nguyên như cũ: localStorage 'keli_scale_*', thông số theo nhà máy (VITE_FACILITY_CODE; TL khoá
// 9600/8/None/1). Thêm defaultConfig = thông số đã kiểm của nhà máy theo facilityStore — vì bản PĐ trên
// Vercel KHÔNG có VITE_FACILITY_CODE (kiểm bundle 28/12/2026): hook tự đọc env nên không biết là PĐ,
// mặc định 9600/8/Even/1 (sai parity), còn facilityStore thì mặc định 'PD' khi thiếu env.
// ============================================================================

import { createContext, useContext, type ReactNode } from 'react'
import { useKeliScale, facilityScaleConfig, type UseKeliScaleReturn } from '@erp/hooks/useKeliScale'
import { getFacilityCode } from '@/stores/facilityStore'

// Hằng MODULE-LEVEL (identity ổn định). Nhà máy chưa có thông số đã kiểm (LAO) → undefined = như cũ.
const FACILITY_SCALE_CONFIG = facilityScaleConfig(getFacilityCode()) ?? undefined

const ScaleContext = createContext<UseKeliScaleReturn | null>(null)

export function ScaleProvider({ children }: { children: ReactNode }) {
  const scale = useKeliScale({ defaultConfig: FACILITY_SCALE_CONFIG })
  return <ScaleContext.Provider value={scale}>{children}</ScaleContext.Provider>
}

export function useScale(): UseKeliScaleReturn {
  const ctx = useContext(ScaleContext)
  if (!ctx) throw new Error('useScale phải nằm trong <ScaleProvider>')
  return ctx
}
