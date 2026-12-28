// ============================================================================
// USE KELI SCALE — Web Serial API hook for Keli D2008FA indicator
// File: src/hooks/useKeliScale.ts
// Doc truc tiep tu dau can Keli qua cong RS232/USB, khong can gateway server
// Ho tro: Chrome 89+, Edge 89+
// ============================================================================
//
// Keli D2008FA protocol:
//   Continuous output mode: ST,GS,+  12345 kg\r\n
//   Format: [Status],[Mode],[Sign][Weight] [Unit]\r\n
//   Status: ST=Stable, US=Unstable
//   Mode: GS=Gross, NT=Net, TR=Tare
//   Weight: 8 chars right-aligned with spaces
//   Unit: kg, lb, t
//
// Some Keli models use simpler format:
//   +  12345\r\n  (just sign + weight)
//
// This hook handles both formats.
// ============================================================================

import { useState, useCallback, useRef, useEffect } from 'react'

// ============================================================================
// WEB SERIAL API TYPE DECLARATIONS (not in default TS lib)
// ============================================================================

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Navigator {
    serial?: {
      requestPort(options?: any): Promise<any>
      getPorts(): Promise<any[]>
    }
  }
}

type SerialPort = any
type ParityType = 'none' | 'even' | 'odd'
type FlowControlType = 'none' | 'hardware'

// ============================================================================
// TYPES
// ============================================================================

export interface ScaleReading {
  weight: number
  unit: string
  stable: boolean
  timestamp: number
}

export interface KeliScaleConfig {
  baudRate: number
  dataBits: number
  stopBits: number
  parity: ParityType
  flowControl: FlowControlType
}

/**
 * Tuỳ chọn cho hook — MẶC ĐỊNH giữ nguyên 100% hành vi cũ của app cân xe.
 * Thêm vào 2026-08-21 để app Cân mủ lẻ (apps/retail-scale) dùng chung hook này mà
 * KHÔNG đá localStorage và KHÔNG bị ép thông số của đầu cân XE.
 */
export interface KeliScaleOptions {
  /**
   * Tiền tố key localStorage. Mặc định 'keli_scale' (app cân xe, ERP).
   * App Cân mủ lẻ truyền 'rs_scale' → cân bàn và cân xe nhớ cấu hình RIÊNG.
   * Cực kỳ quan trọng khi 2 app chạy cùng 1 máy trạm: chung key = ghim sai baud cho nhau.
   */
  storageNamespace?: string
  /**
   * Có áp thông số mặc định/khoá theo nhà máy (FACILITY_DEFAULT_CONFIG, LOCKED_FACILITIES)
   * hay không. Mặc định true (cân XE — thông số đã xác minh tại PĐ/TL).
   * Cân bàn/cân sàn là ĐẦU CÂN KHÁC → truyền false để tự dò, đừng ép 9600/8/None/1 của cân xe.
   */
  useFacilityDefaults?: boolean
  /**
   * Thông số ƯU TIÊN của chính đầu cân này. App Cân mủ lẻ truyền 9600/7/None/1 (XK3118T1 cân bàn,
   * useFacilityDefaults=false) → nối THẲNG, khỏi dò; auto-detect cũng thử nó TRƯỚC. App cân xe truyền
   * facilityScaleConfig(mã nhà máy) để vẫn đúng khi build thiếu VITE_FACILITY_CODE (bản PĐ).
   * localStorage (đã dò đúng lần trước) vẫn ưu tiên hơn nếu có.
   */
  defaultConfig?: KeliScaleConfig
  /**
   * Hệ số nhân số cân đọc được → ra kg. Mặc định 1 (đầu cân xuất thẳng kg).
   * ĐẦU CÂN 1 TẤN của Cân mủ lẻ (XK3118T1) xuất theo TẤN: "=0.02000" = 0.02 tấn = 20 kg
   * → truyền 1000 để hiển thị đúng kg (XÁC NHẬN 2026-09-09: 20 kg thật ↔ chuỗi "=0.02000").
   */
  weightScale?: number
  /**
   * Làm tròn số cân (sau khi ×weightScale) về bội của giá trị này = ĐỘ CHIA đầu cân.
   * Cân 1 tấn mủ lẻ độ chia 0,5 kg (5 lạng) → truyền 0.5 để khỏi hiện số lẻ vô nghĩa.
   * Mặc định 0 = không làm tròn.
   */
  snapKg?: number
}

export interface UseKeliScaleReturn {
  /** Whether Web Serial API is supported in this browser */
  supported: boolean
  /** Whether scale is connected and reading */
  connected: boolean
  /** Current live weight reading */
  liveWeight: ScaleReading | null
  /** Connect to scale — opens browser serial port picker */
  connect: () => Promise<boolean>
  /** Disconnect from scale */
  disconnect: () => void
  /** Read single weight (for manual trigger) */
  readOnce: () => Promise<ScaleReading | null>
  /** Check if port is still open */
  checkStatus: () => Promise<boolean>
  /** Error message if any */
  error: string | null
  /** Đang kết nối / dò thông số / tự nối lại — lúc này bấm connect() sẽ bị bỏ qua, UI nên khoá nút. */
  connecting: boolean
  /** Scale config */
  config: KeliScaleConfig
  /** Update config */
  setConfig: (config: Partial<KeliScaleConfig>) => void
  /** Quên mọi cổng đã cấp quyền + cờ tự nối lại + cổng đã nhớ. GIỮ thông số đầu cân (xem forgetSavedPort). */
  forgetSavedPort: () => Promise<void>
}

// ============================================================================
// DEFAULT CONFIG — Keli D2008FA standard RS232 settings
// ============================================================================

const DEFAULT_CONFIG: KeliScaleConfig = {
  baudRate: 9600,
  dataBits: 8,
  stopBits: 1,
  parity: 'even' as ParityType,
  flowControl: 'none' as FlowControlType,
}

// Cấu hình mặc định theo NHÀ MÁY (đầu cân thực tế đã xác định qua console/Cài đặt).
// → vào thẳng cấu hình đúng, KHỎI dò 14 lần (~60s).
//   TL (Tân Lâm / Quảng Trị): 9600/8/None/1 — XÁC NHẬN 2026-08-17 qua console máy thật
//      (đầu cân trả frame NHỊ PHÂN 10 byte "+00000001B", GIỐNG Phong Điền). Đầu cân model
//      XK3118T-A3 map ra preset D2008FA/DS3/DS6. "1200 legacy" TRƯỚC ĐÂY LÀ SAI (đọc ra
//      rác HEX c0/c1/e0 — sai baud). Đừng đổi lại 1200.
//   PD (Phong Điền): 9600/8/None/1 — preset XK3118K8, xuất frame NHỊ PHÂN 10 byte
//      STX + '+' + 7 chữ số + dp + status + ETX (vd "+000000001B"). Xác nhận 18/07/2026.
//      LƯU Ý: parity = None (khác DEFAULT_CONFIG generic dùng Even).
const FACILITY_DEFAULT_CONFIG: Record<string, KeliScaleConfig> = {
  TL: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' },
  PD: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' },
}
function getFacilityCode(): string {
  try { return String((import.meta as any).env?.VITE_FACILITY_CODE || '').toUpperCase() } catch { return '' }
}
function getFacilityDefaultConfig(useFacilityDefaults = true): KeliScaleConfig | null {
  if (!useFacilityDefaults) return null
  return FACILITY_DEFAULT_CONFIG[getFacilityCode()] || null
}
/**
 * Thông số đầu cân XE đã kiểm của một nhà máy theo MÃ (null nếu chưa có). Để app cân xe truyền vào
 * `defaultConfig` khi build THIẾU VITE_FACILITY_CODE — bản PĐ trên Vercel thiếu biến này (kiểm bundle
 * 28/12/2026) nên hook không biết nhà máy, mặc định generic 9600/8/Even/1. Trả về CHÍNH object trong
 * bảng (identity ổn định, không churn deps của hook).
 */
export function facilityScaleConfig(code: string | null | undefined): KeliScaleConfig | null {
  return FACILITY_DEFAULT_CONFIG[String(code || '').toUpperCase()] || null
}

// Nhà máy KHÓA cấu hình cân — LUÔN dùng thông số CỐ ĐỊNH, KHÔNG tự dò (auto-detect
// hay chọn nhầm cấu hình / mất ổn định). Tân Lâm (TL) hay lỗi → cố định 9600/8/None/1.
// Muốn đổi thông số TL: sửa FACILITY_DEFAULT_CONFIG.TL ở trên (1 chỗ duy nhất).
const LOCKED_FACILITIES = new Set(['TL'])
function getLockedConfig(useFacilityDefaults = true): KeliScaleConfig | null {
  if (!useFacilityDefaults) return null
  const code = getFacilityCode()
  return LOCKED_FACILITIES.has(code) ? (FACILITY_DEFAULT_CONFIG[code] || null) : null
}

function isLockedFacility(useFacilityDefaults = true): boolean {
  return getLockedConfig(useFacilityDefaults) != null
}

/** Cấu hình ĐANG DÙNG: localStorage (do dò thành công lần trước) → defaultConfig của đầu cân → mặc định nhà máy → generic. */
function readSavedConfig(ns = DEFAULT_NS, useFacilityDefaults = true, defaultConfig?: KeliScaleConfig | null): KeliScaleConfig {
  try {
    const s = localStorage.getItem(cfgKey(ns))
    if (s) return { ...DEFAULT_CONFIG, ...JSON.parse(s) }
  } catch { /* ignore */ }
  return defaultConfig ?? getFacilityDefaultConfig(useFacilityDefaults) ?? DEFAULT_CONFIG
}

/** Nhà máy hiện tại có KHÓA cấu hình cân không (ưu tiên thông số cố định, chỉ dò khi cần). */
export function getScaleLock(
  ns = DEFAULT_NS,
  useFacilityDefaults = true,
): { locked: boolean; config: KeliScaleConfig | null; facility: string } {
  return {
    locked: isLockedFacility(useFacilityDefaults),
    config: readSavedConfig(ns, useFacilityDefaults),
    facility: getFacilityCode(),
  }
}

// Configs to try when auto-detecting (most common for weighbridge scales)
// Order: most common truck scales first → small scales
// Some 120T truck scales use 7 data bits + even parity + 2 stop bits
const AUTO_DETECT_CONFIGS: Array<{ baudRate: number; parity: ParityType; dataBits?: number; stopBits?: number; label: string }> = [
  // 8 data bits (most common)
  { baudRate: 9600, parity: 'even', label: '9600/8/Even/1 (XK3190-A9/A9+/QS-D)' },
  { baudRate: 9600, parity: 'none', label: '9600/8/None/1 (D2008FA/DS3/DS6)' },
  // 7 data bits — CÂN BÀN XK3118T1 (Cân mủ lẻ): 9600/7/None/1, xuất "=NN.NNNN" liên tục.
  //   XÁC NHẬN 2026-09-09 qua Terminal máy thật (số thực 2.2kg = "=02.2000"). Đặt SỚM vì đây
  //   là đầu cân bàn thật của Huy Anh; đừng bỏ.
  { baudRate: 9600, parity: 'none', dataBits: 7, stopBits: 1, label: '9600/7/None/1 (XK3118T1 cân bàn)' },
  // 7 data bits + even parity (common for large truck scales 120T)
  { baudRate: 9600, parity: 'even', dataBits: 7, stopBits: 2, label: '9600/7/Even/2 (120T truck scale)' },
  { baudRate: 9600, parity: 'even', dataBits: 7, stopBits: 1, label: '9600/7/Even/1 (truck scale)' },
  { baudRate: 9600, parity: 'none', dataBits: 7, stopBits: 2, label: '9600/7/None/2' },
  { baudRate: 9600, parity: 'odd', label: '9600/8/Odd/1' },
  { baudRate: 2400, parity: 'none', label: '2400/8/None/1 (XK3118T1)' },
  { baudRate: 2400, parity: 'even', dataBits: 7, stopBits: 2, label: '2400/7/Even/2 (old truck scale)' },
  { baudRate: 2400, parity: 'even', label: '2400/8/Even/1' },
  { baudRate: 4800, parity: 'none', label: '4800/8/None/1 (XK3190-A12E)' },
  { baudRate: 4800, parity: 'even', label: '4800/8/Even/1' },
  { baudRate: 4800, parity: 'even', dataBits: 7, stopBits: 2, label: '4800/7/Even/2' },
  { baudRate: 19200, parity: 'none', label: '19200/8/None/1 (high-speed)' },
  { baudRate: 1200, parity: 'none', label: '1200/8/None/1 (legacy)' },
  { baudRate: 1200, parity: 'even', dataBits: 7, stopBits: 2, label: '1200/7/Even/2 (legacy)' },
  { baudRate: 115200, parity: 'none', label: '115200/8/None/1 (modern)' },
]

// Key localStorage — có NAMESPACE để nhiều app cân chạy trên CÙNG một máy trạm mà không
// ghi đè cấu hình của nhau (cân xe và cân bàn là 2 đầu cân khác nhau, khác baud).
//   'keli_scale' → keli_scale_config / keli_scale_last_success  (app cân xe — GIỮ NGUYÊN)
//   'rs_scale'   → rs_scale_config   / rs_scale_last_success    (app Cân mủ lẻ)
const DEFAULT_NS = 'keli_scale'
function cfgKey(ns: string): string { return `${ns}_config` }
// Flag chỉ ON khi đã connect thành công 1 lần — gate cho auto-reconnect ở mount.
// Nếu user chưa từng kết nối thành công → KHÔNG auto-reconnect (tránh spam DOMException
// trên cổng cũ đã grant nhưng disconnected).
function lastOkKey(ns: string): string { return `${ns}_last_success` }

// CỔNG ĐÃ RA SỐ lần trước — nhớ theo mã USB (vendor/product id) vì Web Serial không cho biết tên
// COM. Lý do (PĐ báo "không lưu được cấu hình cân" 28/12/2026): máy trạm từng cấp quyền ≥ 2 cổng
// (vd COM1 sẵn trên bo mạch + cổng USB của cân) thì bản cũ tự nối lại vào getPorts()[0] — có thể là
// cổng CÂM → dò ~80 giây, mở được cổng câm, watchdog đóng, lặp "mất kết nối" mãi; bấm "Kết nối" lại
// bị bỏ qua vì đang dò. Cổng chỉ được NHỚ khi đã RA SỐ (mở được chưa đủ — cổng câm cũng mở được).
// Cổng sẵn trên bo mạch không có mã USB → nhớ thành {} (khớp mọi cổng không mã USB).
function portKey(ns: string): string { return `${ns}_port` }
type PortInfo = { usbVendorId?: number; usbProductId?: number }
function portInfoOf(port: SerialPort): PortInfo {
  try {
    const i = port?.getInfo?.() || {}
    return { usbVendorId: i.usbVendorId, usbProductId: i.usbProductId }
  } catch { return {} }
}
function readRememberedPort(ns: string): PortInfo | null {
  try { const s = localStorage.getItem(portKey(ns)); return s ? JSON.parse(s) : null } catch { return null }
}
function samePortInfo(a: PortInfo, b: PortInfo): boolean {
  return (a.usbVendorId ?? null) === (b.usbVendorId ?? null) && (a.usbProductId ?? null) === (b.usbProductId ?? null)
}

// ============================================================================
// PARSER — Parse Keli output formats (text + binary)
// ============================================================================

/**
 * Tách buffer thành các "dòng" đọc được. Ngoài \r\n|\r|\n, còn coi '=' là ĐẦU mỗi bản đọc:
 * đầu cân bàn XK3118T1 gửi "=NN.NNNN" NỐI LIỀN nhau, KHÔNG có \r\n (vd "=02.2000=02.2000…").
 * Không tách kiểu này thì buffer phình mãi và không parse được bản nào (đúng lỗi cân mủ lẻ).
 * Chèn '\n' trước mỗi '=' → mỗi bản "=NN.NNNN" thành 1 dòng riêng; đuôi dở giữ lại ở `rest`.
 * Vô hại với format khác: "ST,GS,+…" và frame nhị phân (parse từ byte, không phải text) không có '='.
 */
function splitScaleLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.replace(/=/g, '\n=').split(/\r\n|\r|\n/)
  const rest = parts.pop() || ''
  return { lines: parts, rest }
}

/** Nhân số cân với hệ số → kg (đầu cân 1 tấn xuất theo TẤN nên factor=1000), rồi làm tròn về
 *  độ chia đầu cân (snapKg, vd 0.5 = 5 lạng). factor=1 & snapKg=0 → giữ nguyên. */
function scaleReading(r: ScaleReading, factor: number, snapKg = 0): ScaleReading {
  let w = (!factor || factor === 1) ? r.weight : r.weight * factor
  if (snapKg && snapKg > 0) w = Math.round(w / snapKg) * snapKg
  return { ...r, weight: Math.round(w * 100) / 100 }
}

function parseKeliOutput(line: string): ScaleReading | null {
  const trimmed = line.trim()
  if (!trimmed || trimmed.length < 3) return null

  // Format 1: "ST,GS,+  12345 kg" (full Keli protocol)
  const fullMatch = trimmed.match(
    /^(ST|US|OL),\s*(GS|NT|TR),\s*([+-])\s*([\d.]+)\s*(kg|lb|t|g)?/i
  )
  if (fullMatch) {
    const statusCode = fullMatch[1].toUpperCase()
    const stable = statusCode === 'ST'
    const overload = statusCode === 'OL'
    const sign = fullMatch[3] === '-' ? -1 : 1
    const weight = parseFloat(fullMatch[4]) * sign
    const unit = (fullMatch[5] || 'kg').toLowerCase()

    if (overload) {
      console.error(`[KeliScale] ⚠️ OVERLOAD (OL) detected! Weight: ${weight} ${unit} — Cân quá tải!`)
    }

    if (isNaN(weight)) return null

    return {
      weight: Math.round(weight * 100) / 100,
      unit,
      stable,
      timestamp: Date.now(),
    }
  }

  // Format 2: Keli XK3118T1 gửi số cân ĐẢO NGƯỢC (LSB-first) — phải đảo chuỗi rồi mới đọc.
  //   "=0.02000" → đảo "0.02000" → "00020.0" = 20,0 kg
  //   "=0.58000" → đảo "0.58000" → "00085.0" = 85,0 kg
  //   XÁC NHẬN 2026-09-09 qua 2 mẫu thật (20 kg ↔ "=0.02000", 85 kg ↔ "=0.58000").
  //   (Đây là lý do trước đó ×1000 chỉ đúng tình cờ ở 20 kg mà sai ở 85 kg → 580.)
  const xk3118Match = trimmed.match(/^=\s*([\d.]+)\s*\(?(kg|lb|t|g)?\)?$/i)
  if (xk3118Match) {
    const reversed = xk3118Match[1].split('').reverse().join('')
    const weight = parseFloat(reversed)
    const unit = (xk3118Match[2] || 'kg').toLowerCase()

    if (isNaN(weight)) return null

    return {
      weight: Math.round(weight * 100) / 100,
      unit,
      stable: true,
      timestamp: Date.now(),
    }
  }

  // Format 3: "+  12345" or "  12345" (simple weight only)
  const simpleMatch = trimmed.match(/^([+-])?\s*([\d.]+)\s*(kg|lb|t|g)?$/i)
  if (simpleMatch) {
    const sign = simpleMatch[1] === '-' ? -1 : 1
    const weight = parseFloat(simpleMatch[2]) * sign
    const unit = (simpleMatch[3] || 'kg').toLowerCase()

    if (isNaN(weight)) return null

    return {
      weight: Math.round(weight * 100) / 100,
      unit,
      stable: true, // assume stable in simple format
      timestamp: Date.now(),
    }
  }

  // Format 4: "12345.5" (just a number)
  const numOnly = parseFloat(trimmed)
  if (!isNaN(numOnly) && trimmed.match(/^[+-]?[\d.]+$/)) {
    return {
      weight: Math.round(numOnly * 100) / 100,
      unit: 'kg',
      stable: true,
      timestamp: Date.now(),
    }
  }

  return null
}

// ============================================================================
// BINARY FRAME PARSER — Parse STX/ETX binary protocol (120T truck scales)
// ============================================================================
// Many large Keli indicators (XK3190-A9, D2008FA) use binary continuous output:
//   Frame: STX(0x02) + [status] + [sign] + [weight digits] + [dp] + ETX(0x03)
//   Or:    STX(0x02) + [6-8 data bytes] + ETX(0x03) + optional CR LF
//
// Some variants:
//   - 0x02 SS DD DD DD DD DD DD PP 0x03  (10 bytes: STX + status + 6 digits + decimal_pos + ETX)
//   - Weight digits are ASCII '0'-'9' (0x30-0x39) or BCD encoded

function parseBinaryFrame(rawBytes: number[]): ScaleReading | null {
  // Look for STX (0x02) ... ETX (0x03) frame
  const stxIdx = rawBytes.indexOf(0x02)
  if (stxIdx === -1) return null

  const etxIdx = rawBytes.indexOf(0x03, stxIdx + 1)
  if (etxIdx === -1) return null

  const frame = rawBytes.slice(stxIdx + 1, etxIdx)
  const frameHex = frame.map(b => b.toString(16).padStart(2, '0')).join(' ')
  console.log(`[KeliScale] 🔍 Binary frame (${frame.length} bytes): ${frameHex}`)

  // D2008FA binary frame format (between STX and ETX):
  //   Byte 0:     Sign '+' (0x2B) or '-' (0x2D)
  //   Byte 1..N-2: Weight digits (ASCII '0'-'9')
  //   Byte N-1:   Decimal point position (ASCII digit: '0'=0dp, '1'=1dp, '2'=2dp, etc.)
  //   Byte N:     Status byte (letter: 'B','D', etc.)
  //
  // Example: "+00006001D" → sign=+, digits="0000600", dp='1'=1 decimal, status='D'
  //          → raw=600, weight=600/10=60.0 kg

  const asciiChars = frame.filter(b => b >= 0x20 && b <= 0x7E).map(b => String.fromCharCode(b)).join('')
  console.log(`[KeliScale] 🔍 Frame ASCII: "${asciiChars}"`)

  if (asciiChars.length >= 4) {
    // Byte 0: sign
    const sign = asciiChars[0] === '-' ? -1 : 1

    // Last byte: status (letter)
    const statusChar = asciiChars[asciiChars.length - 1]

    // Second-to-last byte: decimal point position (ASCII digit)
    const dpChar = asciiChars[asciiChars.length - 2]
    const decimalPlaces = (dpChar >= '0' && dpChar <= '9') ? parseInt(dpChar, 10) : 0

    // Middle bytes: weight digits (between sign and dp byte)
    const digitStr = asciiChars.slice(1, -2).replace(/[^0-9]/g, '')
    const rawWeight = parseInt(digitStr, 10)

    if (!isNaN(rawWeight)) {
      const weight = sign * rawWeight / Math.pow(10, decimalPlaces)

      // Status byte: 'B' bit1=stable? Various models use different conventions
      // For now treat as stable if we got a valid reading
      const stable = true

      console.log(`[KeliScale] ✅ Binary parsed: ${weight} kg (digits="${digitStr}", dp=${decimalPlaces}, status=${statusChar})`)
      return {
        weight: Math.round(weight * 1000) / 1000,
        unit: 'kg',
        stable,
        timestamp: Date.now(),
      }
    }
  }

  // Fallback: try pure digit extraction
  const digitMatch = asciiChars.match(/([+-])?\s*([\d.]+)/)
  if (digitMatch) {
    const fallbackSign = digitMatch[1] === '-' ? -1 : 1
    const weight = parseFloat(digitMatch[2]) * fallbackSign
    if (!isNaN(weight)) {
      console.log(`[KeliScale] ✅ Binary fallback: ${weight} kg`)
      return {
        weight: Math.round(weight * 100) / 100,
        unit: 'kg',
        stable: true,
        timestamp: Date.now(),
      }
    }
  }

  return null
}

// Extract binary frames from raw byte buffer, returns { readings, remainingBytes }
function extractBinaryFrames(rawBytes: number[]): { readings: ScaleReading[]; remaining: number[] } {
  const readings: ScaleReading[] = []
  let searchFrom = 0

  while (searchFrom < rawBytes.length) {
    const stxIdx = rawBytes.indexOf(0x02, searchFrom)
    if (stxIdx === -1) break

    const etxIdx = rawBytes.indexOf(0x03, stxIdx + 1)
    if (etxIdx === -1) {
      // Incomplete frame — keep from STX onward for next read
      return { readings, remaining: rawBytes.slice(stxIdx) }
    }

    const reading = parseBinaryFrame(rawBytes.slice(stxIdx, etxIdx + 1))
    if (reading) readings.push(reading)
    searchFrom = etxIdx + 1
  }

  // Keep last 50 bytes max as potential partial frame
  const keepFrom = Math.max(0, rawBytes.length - 50)
  const lastStx = rawBytes.lastIndexOf(0x02, rawBytes.length - 1)
  const remaining = lastStx >= keepFrom ? rawBytes.slice(lastStx) : []

  return { readings, remaining }
}

// ============================================================================
// HELPER — Try to open port with a config, read for a short time, check data
// ============================================================================

// D2008FA query commands — some indicators only respond to commands, not continuous output
const QUERY_COMMANDS = ['CP\r\n', 'R\r\n', 'W\r\n', 'P\r\n']

async function sendCommand(port: SerialPort, cmd: string): Promise<void> {
  if (!port.writable) return
  const writer = port.writable.getWriter()
  try {
    await writer.write(new TextEncoder().encode(cmd))
  } finally {
    writer.releaseLock()
  }
}

async function tryConfigOnPort(
  port: SerialPort,
  cfg: { baudRate: number; parity: ParityType; dataBits?: number; stopBits?: number },
  timeoutMs = 4000,
  // false = CHỈ NGHE, không gửi lệnh hỏi số — dùng khi nghe thử các cổng chưa chắc là đầu cân
  // (đừng gửi chuỗi lệnh vào một thiết bị khác cắm cổng COM). Đầu cân PĐ/TL tự phát số liên tục.
  sendQuery = true,
): Promise<'ok' | 'parity' | 'no_data' | 'garbled' | 'error' | 'cannot_open'> {
  // Cổng còn đang mở (lần thử trước chưa đóng hẳn) → ĐÓNG trước khi mở lại. Nếu không,
  // port.open() ném InvalidStateError "port is already open" → autoDetect tưởng sai config,
  // thử tiếp cả 15 lần đều lỗi. (Lưu ý: ca "already in progress" = open() ĐANG BAY thì guard
  //  này KHÔNG bắt được vì readable/writable còn null — ca đó xử ở catch bên dưới = trả 'error'
  //  để thử lại, không phải 'cannot_open'.)
  if (port.readable || port.writable) {
    try { await port.close() } catch { /* ignore */ }
    await new Promise(r => setTimeout(r, 150))
  }
  try {
    await port.open({
      baudRate: cfg.baudRate,
      dataBits: cfg.dataBits ?? 8,
      stopBits: cfg.stopBits ?? 1,
      parity: cfg.parity,
      flowControl: 'none',
    })
  } catch (err: any) {
    // DOMException "Failed to open serial port" — port bị app khác chiếm, driver
    // chưa cài, hoặc port không tồn tại. Không có config nào fix được → bail.
    const name = err?.name || ''
    const msg = (err?.message || '').toLowerCase()
    // "already in progress" = một open() KHÁC đang bay (thường do instance/điều hướng khác,
    // vd Home→Weighing) — TẠM THỜI, KHÔNG phải cổng bị chiếm hẳn → trả 'error' để dò tiếp
    // (khe 300ms giữa các lần dò sẽ để open kia settle). Đừng báo "cổng bị chiếm" gây hiểu nhầm.
    if (msg.includes('already in progress')) return 'error'
    // InvalidStateError "already open" / DOMException "failed to open" = cổng đang bị giữ →
    // bail 1 lần thay vì hammer 15 lần (guard đóng-trước ở trên đã xử ca cổng của CHÍNH ta).
    if (
      name === 'InvalidStateError' || name === 'DOMException' ||
      msg.includes('failed to open') || msg.includes('already open') ||
      msg.includes('invalidstateerror')
    ) {
      return 'cannot_open'
    }
    return 'error'
  }

  let result: 'ok' | 'parity' | 'no_data' | 'garbled' = 'no_data'

  try {
    if (!port.readable) {
      try { await port.close() } catch { /* ignore — đừng để throw thoát ra làm sập cả vòng dò */ }
      return 'error'
    }

    // Send query commands to wake up indicators in command mode (D2008FA)
    if (sendQuery) {
      for (const cmd of QUERY_COMMANDS) {
        try { await sendCommand(port, cmd) } catch { /* ignore */ }
      }
    }

    const reader = port.readable.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let totalBytesReceived = 0
    const rawByteBuffer: number[] = []

    // Read with timeout
    const deadline = Date.now() + timeoutMs
    try {
      while (Date.now() < deadline) {
        const readPromise = reader.read()
        const timeoutPromise = new Promise<{ value: undefined; done: true }>(resolve =>
          setTimeout(() => resolve({ value: undefined, done: true }), deadline - Date.now())
        )
        const { value, done } = await Promise.race([readPromise, timeoutPromise])
        if (done || !value) break

        totalBytesReceived += value.length

        // Collect raw bytes for binary frame detection
        for (let i = 0; i < value.length; i++) rawByteBuffer.push(value[i])

        buffer += decoder.decode(value, { stream: true })

        // Check text lines (kể cả stream "=NN.NNNN" nối liền của XK3118T1 cân bàn)
        const { lines, rest } = splitScaleLines(buffer)
        buffer = rest

        for (const line of lines) {
          if (line.trim() && parseKeliOutput(line)) {
            result = 'ok'
            break
          }
        }
        if (result === 'ok') break

        // Check binary frames (STX/ETX)
        const { readings } = extractBinaryFrames(rawByteBuffer)
        if (readings.length > 0) {
          result = 'ok'
          break
        }
      }
    } catch (err: any) {
      if (err.name === 'ParityError' || (err.message && err.message.includes('Parity'))) {
        result = 'parity'
      }
    } finally {
      try { await reader.cancel() } catch { /* ignore */ }
      try { reader.releaseLock() } catch { /* ignore */ }
    }

    // If we received bytes but couldn't parse any lines or frames → garbled
    if (result === 'no_data' && totalBytesReceived > 10) {
      const hexSample = rawByteBuffer.slice(0, 30).map(b => b.toString(16).padStart(2, '0')).join(' ')
      console.log(`[KeliScale] tryConfig: ${totalBytesReceived} bytes, no valid data. Sample: ${hexSample}`)
      result = 'garbled'
    }
  } finally {
    await new Promise(r => setTimeout(r, 100))
    try { await port.close() } catch { /* ignore */ }
  }

  return result
}

// ============================================================================
// HOOK
// ============================================================================

export function useKeliScale(options?: KeliScaleOptions): UseKeliScaleReturn {
  // Check browser support
  const supported = typeof navigator !== 'undefined' && 'serial' in navigator

  // Namespace localStorage + có dùng thông số mặc định theo nhà máy hay không.
  // Bỏ trống = hành vi CŨ của app cân xe (không đổi gì).
  const ns = options?.storageNamespace || DEFAULT_NS
  const useFacDefaults = options?.useFacilityDefaults !== false
  // Thông số ưu tiên của đầu cân này (cân bàn mủ lẻ truyền 9600/7/None/1). null = không có.
  const defaultCfg = options?.defaultConfig ?? null
  // Hệ số nhân số cân → kg. Cân 1 tấn mủ lẻ xuất theo TẤN → truyền 1000. Mặc định 1 (kg thẳng).
  const weightScale = options?.weightScale ?? 1
  // Làm tròn về độ chia đầu cân (0.5 kg = 5 lạng cho cân 1 tấn mủ lẻ). 0 = không làm tròn.
  const snapKg = options?.snapKg ?? 0

  const [connected, setConnected] = useState(false)
  const [liveWeight, setLiveWeight] = useState<ScaleReading | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Cấu hình đang dùng = localStorage (dò lần trước lưu) → mặc định nhà máy → generic.
  const [config, setConfigState] = useState<KeliScaleConfig>(() => readSavedConfig(ns, useFacDefaults, defaultCfg))

  const portRef = useRef<SerialPort | null>(null)
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null)
  const readingRef = useRef(false)
  const bufferRef = useRef('')
  const rawByteBufferRef = useRef<number[]>([])
  // Prevent auto-reconnect after fatal error (ParityError, etc.)
  const fatalErrorRef = useRef(false)
  // Chặn connect()/auto-reconnect chạy ĐỒNG THỜI (tranh cổng → kết nối không khóa được)
  const connectingRef = useRef(false)
  // --- Tự kết nối lại khi RỚT GIỮA CHỪNG (cáp lỏng / đầu cân reset / USB re-enumerate) ---
  const reconnectTimerRef = useRef<any>(null)
  const reconnectTriesRef = useRef(0)
  // Mốc thời gian nhận số cuối cùng — watchdog dùng để phát hiện "cổng mở nhưng câm".
  const lastDataAtRef = useRef(0)
  // User bấm Ngắt kết nối → KHÔNG tự nối lại.
  const manualDisconnectRef = useRef(false)
  // Lần rớt vừa rồi do SAI CẤU HÌNH (ParityError / đọc rác liên tục) → lần nối lại phải DÒ LẠI
  // cả danh sách chứ đừng dùng lại config cũ (nếu không sẽ lặp ParityError vô tận).
  const needsRedetectRef = useRef(false)
  // Ref trỏ tới scheduleReconnect (tránh phụ thuộc vòng giữa read-loop và reconnect).
  const scheduleRef = useRef<(delayMs?: number) => void>(() => {})
  // Cờ "đang kết nối/dò" cho UI — đi CÙNG connectingRef (ref để chặn trùng tức thời, state để vẽ).
  const [connecting, setConnecting] = useState(false)
  const setBusy = useCallback((v: boolean) => { connectingRef.current = v; setConnecting(v) }, [])
  // Cổng đã RA SỐ trong phiên này (tự nối lại sau khi rớt dùng lại đúng cổng này).
  const lastGoodPortRef = useRef<SerialPort | null>(null)
  // Kết nối hiện tại đã ra số chưa → chỉ ghi nhớ cổng 1 lần / kết nối.
  const portProvenRef = useRef(false)

  // Cổng vừa ra số hợp lệ → nhớ lại (phiên này + localStorage cho lần mở app sau).
  const rememberGoodPort = useCallback((port: SerialPort) => {
    if (portProvenRef.current) return
    portProvenRef.current = true
    lastGoodPortRef.current = port
    try { localStorage.setItem(portKey(ns), JSON.stringify(portInfoOf(port))) } catch { /* ignore */ }
  }, [ns])

  // Save config
  const setConfig = useCallback((partial: Partial<KeliScaleConfig>) => {
    setConfigState(prev => {
      const next = { ...prev, ...partial }
      try { localStorage.setItem(cfgKey(ns), JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
    // Clear fatal error flag when user changes config
    fatalErrorRef.current = false
  }, [ns])

  // --------------------------------------------------------------------------
  // READ LOOP — Continuously read from serial port
  // --------------------------------------------------------------------------

  const startReading = useCallback(async (port: SerialPort) => {
    if (readingRef.current) return
    readingRef.current = true
    bufferRef.current = ''
    rawByteBufferRef.current = []

    let consecutiveErrors = 0
    const MAX_CONSECUTIVE_ERRORS = 5

    // Send query commands for D2008FA command mode
    for (const cmd of QUERY_COMMANDS) {
      try { await sendCommand(port, cmd) } catch { /* ignore */ }
    }

    try {
      while (port.readable && readingRef.current) {
        const reader = port.readable.getReader()
        readerRef.current = reader

        try {
          const decoder = new TextDecoder()

          while (readingRef.current) {
            const { value, done } = await reader.read()
            if (done) break

            // Reset error counter on successful read
            consecutiveErrors = 0

            // Collect raw bytes for binary frame detection
            const bytes = new Uint8Array(value)
            for (let i = 0; i < bytes.length; i++) rawByteBufferRef.current.push(bytes[i])
            // Keep buffer bounded (max 500 bytes)
            if (rawByteBufferRef.current.length > 500) {
              rawByteBufferRef.current = rawByteBufferRef.current.slice(-200)
            }

            const rawText = decoder.decode(value, { stream: true })
            const rawHex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ')
            console.log(`[KeliScale] 📥 Raw (${bytes.length} bytes):`, JSON.stringify(rawText), '| HEX:', rawHex)
            bufferRef.current += rawText

            // === Method 1: Text lines (kể cả stream "=NN.NNNN" nối liền của XK3118T1 cân bàn) ===
            const { lines, rest } = splitScaleLines(bufferRef.current)
            bufferRef.current = rest
            let textParsed = false

            for (const line of lines) {
              if (line.trim()) {
                const parsed = parseKeliOutput(line)
                if (parsed) {
                  const reading = scaleReading(parsed, weightScale, snapKg)
                  console.log(`[KeliScale] ✅ Weight: ${reading.weight} ${reading.unit} | Stable: ${reading.stable} | Line: ${JSON.stringify(line)}`)
                  setLiveWeight(reading)
                  lastDataAtRef.current = Date.now()
                  rememberGoodPort(port)
                  textParsed = true
                } else {
                  console.warn(`[KeliScale] ❌ Cannot parse text: ${JSON.stringify(line)}`)
                }
              }
            }

            // === Method 2: Binary frames (STX/ETX) — fallback for D2008FA binary mode ===
            if (!textParsed) {
              const { readings, remaining } = extractBinaryFrames(rawByteBufferRef.current)
              rawByteBufferRef.current = remaining
              for (const parsed of readings) {
                const reading = scaleReading(parsed, weightScale, snapKg)
                console.log(`[KeliScale] ✅ Binary weight: ${reading.weight} ${reading.unit}`)
                setLiveWeight(reading)
                lastDataAtRef.current = Date.now()
                rememberGoodPort(port)
              }
            }
          }
        } catch (err: any) {
          // ParityError — parity config doesn't match the scale hardware
          if (err.name === 'ParityError' || (err.message && err.message.includes('Parity'))) {
            console.error('[KeliScale] Parity error — cài đặt parity không khớp đầu cân')
            setError('Lỗi Parity — đang tự động dò cấu hình đúng...')
            readingRef.current = false
            setConnected(false)
            fatalErrorRef.current = true
            // Parity sai = SAI CẤU HÌNH → lần nối lại phải DÒ LẠI, đừng dùng lại config cũ
            // (không có cờ này thì reconnectNow nối lại đúng config sai → lặp Parity vô tận).
            needsRedetectRef.current = true
            // Close port so auto-detect can use it
            try { await port.close() } catch { /* ignore */ }
            portRef.current = null
            // Dò lại cấu hình rồi nối lại (parity sai → autoDetect sẽ tìm đúng)
            scheduleRef.current?.(2000)
            break
          }

          if (err.name !== 'NetworkError' && readingRef.current) {
            consecutiveErrors++
            console.error(`[KeliScale] Read error (${consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}):`, err)

            if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
              console.error('[KeliScale] Too many consecutive errors, stopping read loop')
              setError(`Lỗi đọc cân liên tục: ${err.message || err.name}. Đang thử kết nối lại...`)
              readingRef.current = false
              setConnected(false)
              fatalErrorRef.current = true
              try { await port.close() } catch { /* ignore */ }
              portRef.current = null
              // Lỗi đọc thường là tạm thời (nhiễu/cáp) → thử nối lại thay vì nằm im
              scheduleRef.current?.(3000)
              break
            }
          }
        } finally {
          reader.releaseLock()
          readerRef.current = null
        }
      }
    } finally {
      readingRef.current = false
    }
  }, [weightScale, snapKg, rememberGoodPort])

  // --------------------------------------------------------------------------
  // AUTO-DETECT — Try different configs to find the right one
  // --------------------------------------------------------------------------

  const autoDetect = useCallback(async (port: SerialPort): Promise<KeliScaleConfig | null> => {
    console.log('[KeliScale] Auto-detecting config...')

    // Thử cấu hình ĐÃ LƯU (hoặc default theo nhà máy) TRƯỚC — kết nối nhanh
    // (tránh dò 14 cấu hình ~50s) + giảm cửa sổ race với auto-reconnect.
    // Sai thì rơi xuống danh sách dò đầy đủ.
    let configList: typeof AUTO_DETECT_CONFIGS = AUTO_DETECT_CONFIGS
    try {
      let firstCfg: { baudRate: number; parity?: ParityType; dataBits?: number; stopBits?: number } | null = null
      const saved = localStorage.getItem(cfgKey(ns))
      if (saved) {
        const s = JSON.parse(saved)
        if (s && typeof s.baudRate === 'number') firstCfg = s
      }
      // Chưa lưu → thử defaultConfig của đầu cân (cân bàn mủ lẻ: 9600/7/None/1) TRƯỚC,
      // rồi mới tới default theo nhà máy (chỉ áp cho cân XE).
      if (!firstCfg) firstCfg = defaultCfg
      if (!firstCfg) firstCfg = getFacilityDefaultConfig(useFacDefaults)
      if (firstCfg) {
        configList = [
          {
            baudRate: firstCfg.baudRate,
            parity: (firstCfg.parity ?? 'none') as ParityType,
            dataBits: firstCfg.dataBits ?? 8,
            stopBits: firstCfg.stopBits ?? 1,
            label: `Ưu tiên: ${firstCfg.baudRate}/${firstCfg.dataBits ?? 8}/${firstCfg.parity ?? 'none'}/${firstCfg.stopBits ?? 1}`,
          },
          ...AUTO_DETECT_CONFIGS,
        ]
      }
    } catch { /* ignore */ }

    for (const cfg of configList) {
      // User bấm Ngắt (hoặc trang unmount) GIỮA lúc dò → dừng ngay, đừng nối "số ma".
      if (manualDisconnectRef.current) {
        console.log('[KeliScale] Dừng dò — user đã Ngắt kết nối')
        return null
      }
      setError(`Đang thử cấu hình ${cfg.label}...`)
      console.log(`[KeliScale] Trying: ${cfg.label}`)

      // Wait for port to be fully released
      await new Promise(r => setTimeout(r, 300))

      const result = await tryConfigOnPort(port, {
        baudRate: cfg.baudRate,
        parity: cfg.parity,
        dataBits: cfg.dataBits,
        stopBits: cfg.stopBits,
      })

      console.log(`[KeliScale] ${cfg.label} → ${result}`)

      // Bail sớm: nếu port không mở được, không config nào cứu được — dừng ngay.
      // Nguyên nhân: cổng đang bị app khác chiếm (CanOto...), driver chưa cài,
      // hoặc cổng đã bị rút. Báo user rõ ràng thay vì spam 16 lần error.
      if (result === 'cannot_open') {
        console.error('[KeliScale] Cổng không mở được — dừng auto-detect, không thử tiếp.')
        setError('Không mở được cổng COM này. Có thể do: (1) cổng đang bị app khác chiếm (CanOto?), (2) driver USB-Serial chưa cài, (3) chọn nhầm cổng. Bấm "Quên cổng đã lưu" rồi chọn cổng khác.')
        return null
      }

      if (result === 'ok') {
        const found: KeliScaleConfig = {
          baudRate: cfg.baudRate,
          dataBits: cfg.dataBits ?? 8,
          stopBits: cfg.stopBits ?? 1,
          parity: cfg.parity,
          flowControl: 'none',
        }
        console.log(`[KeliScale] Auto-detect SUCCESS: ${cfg.label}`)
        return found
      }
    }

    return null
  }, [ns, useFacDefaults, defaultCfg])

  /**
   * Chọn cổng để TỰ nối lại (không hỏi người dùng). Thứ tự:
   *   1. cổng đã ra số trong phiên này (rớt giữa chừng → nối lại đúng cổng đó);
   *   2. chỉ có 1 cổng → cổng đó;
   *   3. đúng MỘT cổng khớp cổng đã nhớ (mã USB) → cổng đó;
   *   4. còn mập mờ (≥ 2 cổng, chưa nhớ / nhớ khớp nhiều cổng) → NGHE thử từng cổng (tối đa 4) bằng
   *      thông số đã lưu, KHÔNG gửi lệnh; cổng nào ra số thì chọn;
   *   5. không cổng nào ra số → cổng ưu tiên đầu danh sách (như bản cũ: getPorts()[0]).
   * Trả null nếu người dùng bấm Ngắt giữa chừng.
   */
  const pickAutoPort = useCallback(async (ports: SerialPort[]): Promise<SerialPort | null> => {
    if (!ports.length) return null
    const lastGood = lastGoodPortRef.current
    if (lastGood && ports.includes(lastGood)) return lastGood
    if (ports.length === 1) return ports[0]
    const remembered = readRememberedPort(ns)
    const matches = remembered ? ports.filter(p => samePortInfo(portInfoOf(p), remembered)) : []
    if (matches.length === 1) return matches[0]
    const ordered = [...matches, ...ports.filter(p => !matches.includes(p))].slice(0, 4)
    const cfg = readSavedConfig(ns, useFacDefaults, defaultCfg)
    console.log(`[KeliScale] Có ${ports.length} cổng đã cấp quyền — nghe thử từng cổng (${cfg.baudRate}/${cfg.dataBits}/${cfg.parity}/${cfg.stopBits}, không gửi lệnh)`)
    for (const p of ordered) {
      if (manualDisconnectRef.current) return null
      const r = await tryConfigOnPort(p, cfg, 2500, false)
      console.log(`[KeliScale] Nghe thử cổng ${JSON.stringify(portInfoOf(p))} → ${r}`)
      if (r === 'ok') return p
      await new Promise(res => setTimeout(res, 300))
    }
    return ordered[0]
  }, [ns, useFacDefaults, defaultCfg])

  // --------------------------------------------------------------------------
  // CONNECT — Open browser serial port picker
  // --------------------------------------------------------------------------

  const connectWithConfig = useCallback(async (port: SerialPort, cfg: KeliScaleConfig): Promise<boolean> => {
    try {
      // User đã bấm Ngắt kết nối TRONG lúc dò/validate → KHÔNG mở nối, đóng cổng và thoát.
      // (portRef còn null lúc dò nên disconnect() không đóng được cổng — chốt chặn cuối ở đây,
      //  tránh cân "kết nối lại" + chảy số ma sau khi thao tác viên đã chủ động ngắt.)
      if (manualDisconnectRef.current) {
        try { if (port.readable || port.writable) await port.close() } catch { /* ignore */ }
        return false
      }
      // Cổng còn mở (validate xong chưa đóng hẳn / lần trước rớt) → đóng trước, tránh
      // InvalidStateError "port is already open" khi mở để đọc thật.
      if (port.readable || port.writable) {
        try { await port.close() } catch { /* ignore */ }
        await new Promise(r => setTimeout(r, 150))
      }
      await port.open({
        baudRate: cfg.baudRate,
        dataBits: cfg.dataBits,
        stopBits: cfg.stopBits,
        parity: cfg.parity,
        flowControl: cfg.flowControl,
      })

      portRef.current = port
      // Cổng này chưa ra số trong lần mở này → read-loop sẽ nhớ cổng khi có số đầu tiên.
      portProvenRef.current = false
      setConnected(true)
      setError(null)
      fatalErrorRef.current = false
      // Mốc cho watchdog: nếu 12s sau vẫn không có số nào → coi như rớt, nối lại.
      lastDataAtRef.current = Date.now()
      // Đánh dấu đã connect thành công ít nhất 1 lần — auto-reconnect lần load sau OK
      try { localStorage.setItem(lastOkKey(ns), '1') } catch { /* ignore */ }
      console.log(`[KeliScale] ✅ Connected — Baud: ${cfg.baudRate} | Parity: ${cfg.parity} | DataBits: ${cfg.dataBits} | StopBits: ${cfg.stopBits}`)
      console.log(`[KeliScale] 📡 Listening for weight data... (check console for raw bytes)`)

      startReading(port)

      port.addEventListener('disconnect', () => {
        console.log('[KeliScale] Port disconnected')
        setConnected(false)
        setLiveWeight(null)
        readingRef.current = false
        portRef.current = null
        // Rớt ngoài ý muốn → tự nối lại (trừ khi user chủ động ngắt)
        if (!manualDisconnectRef.current) scheduleRef.current?.(2000)
      })

      return true
    } catch (err: any) {
      console.error('[KeliScale] Open error:', err)
      return false
    }
  }, [startReading, ns])

  const connect = useCallback(async (): Promise<boolean> => {
    if (!supported) {
      setError('Trình duyệt không hỗ trợ Web Serial API. Dùng Chrome hoặc Edge.')
      return false
    }
    if (connectingRef.current) {
      console.log('[KeliScale] Đang kết nối/dò cấu hình — bỏ qua yêu cầu trùng')
      return false
    }
    setBusy(true)

    try {
      setError(null)
      fatalErrorRef.current = false
      // User bấm kết nối lại → cho phép tự nối lại về sau
      manualDisconnectRef.current = false
      if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null }
      reconnectTriesRef.current = 0

      // Close existing connection cleanly
      if (portRef.current) {
        readingRef.current = false
        if (readerRef.current) {
          try { await readerRef.current.cancel() } catch { /* ignore */ }
          try { readerRef.current.releaseLock() } catch { /* ignore */ }
          readerRef.current = null
        }
        await new Promise(r => setTimeout(r, 200))
        try { await portRef.current.close() } catch { /* ignore */ }
        portRef.current = null
        await new Promise(r => setTimeout(r, 200))
      }

      // Request port from user (browser shows picker dialog)
      const port = await (navigator as any).serial.requestPort()

      // Nhà máy KHÓA (TL): thử THẲNG cấu hình cố định/đã lưu (nhanh, không dò cả danh sách).
      // KIỂM có ra số hợp lệ không bằng tryConfigOnPort — connectWithConfig chỉ MỞ cổng,
      // không phân biệt số thật vs RÁC (1200 sai vẫn "mở OK" nhưng đọc c0/c1/e0). Chỉ khi
      // đọc được số mới dùng; nếu ra rác/không số → RƠI xuống auto-detect để tự phục hồi.
      if (isLockedFacility(useFacDefaults)) {
        const fixed = readSavedConfig(ns, useFacDefaults)
        setError(`Nối thông số cố định ${fixed.baudRate}/${fixed.dataBits}/${fixed.parity}…`)
        const test = await tryConfigOnPort(port, fixed)
        await new Promise(r => setTimeout(r, 300))
        if (test === 'cannot_open') {
          setError('Không mở được cổng COM. Có thể: cổng bị app khác chiếm / driver USB-Serial chưa cài / chọn nhầm cổng.')
          return false
        }
        if (test === 'ok') {
          setConfigState(fixed)
          try { localStorage.setItem(cfgKey(ns), JSON.stringify(fixed)) } catch { /* ignore */ }
          const ok = await connectWithConfig(port, fixed)
          if (ok) { setError(null); return true }
        }
        console.warn('[KeliScale] Cấu hình cố định chưa đọc được số hợp lệ → dò lại để phục hồi')
        setError('Thông số cố định chưa đọc được số — đang dò lại để tìm đúng…')
        // (rơi xuống auto-detect bên dưới — tìm được sẽ lưu, lần sau dùng thẳng, khỏi dò)
      }

      // Always auto-detect first — try all configs to find one that returns valid weight data
      setError('Đang tự động dò cấu hình đầu cân...')

      const detectedConfig = await autoDetect(port)
      // User bấm Ngắt giữa lúc dò → thoát sạch, đóng cổng, đừng báo lỗi "không tìm được cấu hình".
      if (manualDisconnectRef.current) {
        try { if (port.readable || port.writable) await port.close() } catch { /* ignore */ }
        return false
      }
      if (detectedConfig) {
        // Save detected config
        setConfigState(detectedConfig)
        try { localStorage.setItem(cfgKey(ns), JSON.stringify(detectedConfig)) } catch { /* ignore */ }

        // Connect with detected config
        await new Promise(r => setTimeout(r, 300))
        const ok = await connectWithConfig(port, detectedConfig)
        if (ok) {
          setError(null)
          return true
        }
      }

      // Fallback: try current config directly (user may have set it manually)
      console.log('[KeliScale] Auto-detect failed, trying saved config...')
      await new Promise(r => setTimeout(r, 300))
      try { await port.close() } catch { /* ignore */ }
      await new Promise(r => setTimeout(r, 300))
      const success = await connectWithConfig(port, config)
      if (success) {
        setError(null)
        return true
      }

      setError('Không tìm được cấu hình phù hợp. Kiểm tra kết nối cáp RS232 và đầu cân.')
      return false
    } catch (err: any) {
      if (err.name === 'NotFoundError') {
        return false
      }
      console.error('[KeliScale] Connect error:', err)
      setError(err.message || 'Không thể kết nối đầu cân')
      setConnected(false)
      return false
    } finally {
      setBusy(false)
    }
  }, [supported, config, connectWithConfig, autoDetect, ns, useFacDefaults, setBusy])

  // --------------------------------------------------------------------------
  // TỰ KẾT NỐI LẠI khi rớt giữa chừng + WATCHDOG "cổng mở nhưng câm"
  // --------------------------------------------------------------------------

  const reconnectNow = useCallback(async (): Promise<boolean> => {
    if (!supported || manualDisconnectRef.current) return false
    if (connectingRef.current || portRef.current) return false
    // Chỉ tự nối lại nếu đã từng kết nối thành công (cổng đã được cấp quyền)
    const everConnected = (() => {
      try { return localStorage.getItem(lastOkKey(ns)) === '1' } catch { return false }
    })()
    if (!everConnected) return false

    setBusy(true)
    try {
      const ports = await (navigator as any).serial.getPorts()
      if (!ports.length) return false
      // Đúng cổng đã ra số (không còn mặc định getPorts()[0] — xem pickAutoPort).
      const port = await pickAutoPort(ports)
      if (!port) return false

      // Rớt do SAI CẤU HÌNH (ParityError / đọc rác liên tục) → DÒ LẠI cả danh sách, tìm đúng
      // rồi LƯU (self-heal). Không có nhánh này thì nối lại đúng config sai → lặp Parity vô tận
      // (đúng lỗi cân mủ lẻ kẹt ở 9600/8/Even).
      if (needsRedetectRef.current) {
        needsRedetectRef.current = false
        console.log('[KeliScale] Nối lại: rớt do sai cấu hình → dò lại để tìm đúng')
        const detected = await autoDetect(port)
        if (detected) {
          setConfigState(detected)
          try { localStorage.setItem(cfgKey(ns), JSON.stringify(detected)) } catch { /* ignore */ }
          await new Promise(r => setTimeout(r, 300))
          return await connectWithConfig(port, detected)
        }
        // Dò không ra → thử config đã lưu như đường lùi.
      }
      // Rớt bình thường (cáp/nguồn/USB re-enumerate) → dùng thẳng cấu hình ĐANG CHẠY, mở phát 1
      // cho nhanh (dò 14 config mất ~60s, không hợp cho tự-nối-lại thường).
      const saved = readSavedConfig(ns, useFacDefaults, defaultCfg)
      return await connectWithConfig(port, saved)
    } catch {
      return false
    } finally {
      setBusy(false)
    }
  }, [supported, connectWithConfig, autoDetect, pickAutoPort, ns, useFacDefaults, defaultCfg, setBusy])

  const scheduleReconnect = useCallback((delayMs?: number) => {
    if (manualDisconnectRef.current) return
    if (reconnectTimerRef.current) return          // đã hẹn rồi, khỏi hẹn chồng
    const tries = reconnectTriesRef.current
    const delay = delayMs ?? Math.min(3000 + tries * 2000, 15000)   // backoff, tối đa 15s
    console.log(`[KeliScale] ⏳ Thử kết nối lại sau ${Math.round(delay / 1000)}s (lần ${tries + 1})`)
    setError(`Mất kết nối đầu cân — đang tự kết nối lại (lần ${tries + 1})…`)
    reconnectTimerRef.current = setTimeout(async () => {
      reconnectTimerRef.current = null
      reconnectTriesRef.current++
      const ok = await reconnectNow()
      if (ok) {
        reconnectTriesRef.current = 0
        setError(null)
        console.log('[KeliScale] ✅ Đã tự kết nối lại')
      } else if (portRef.current) {
        // reconnectNow trả false vì cổng ĐÃ mở (đang kết nối rồi) → coi như xong, đừng spam.
        reconnectTriesRef.current = 0
        setError(null)
      } else {
        scheduleRef.current?.()                    // thử tiếp, giãn dần
      }
    }, delay)
  }, [reconnectNow])

  // Cho read-loop / handler 'disconnect' gọi mà không tạo phụ thuộc vòng
  useEffect(() => { scheduleRef.current = scheduleReconnect }, [scheduleReconnect])

  // WATCHDOG: cổng còn mở nhưng đầu cân ngưng gửi → UI vẫn "Cân OK" mà số đứng im.
  // Quá 12s không nhận số → coi như rớt, đóng cổng rồi nối lại.
  useEffect(() => {
    if (!supported) return
    const iv = setInterval(() => {
      // Đang có luồng connect()/dò/reconnect chạy → watchdog đứng ngoài, tránh đóng cổng
      // nửa chừng rồi hẹn reconnect chồng lên (gây banner "Mất kết nối" giả khi vẫn đang nối).
      if (connectingRef.current) return
      if (!portRef.current || manualDisconnectRef.current) return
      if (!lastDataAtRef.current) return
      const silentMs = Date.now() - lastDataAtRef.current
      if (silentMs > 12000) {
        console.warn(`[KeliScale] ⚠️ ${Math.round(silentMs / 1000)}s không nhận số — coi như mất kết nối, nối lại`)
        readingRef.current = false
        try { readerRef.current?.cancel() } catch { /* ignore */ }
        readerRef.current = null
        const p = portRef.current
        portRef.current = null
        setConnected(false)
        setLiveWeight(null)
        lastDataAtRef.current = 0
        if (p) { try { p.close() } catch { /* ignore */ } }
        scheduleRef.current?.(1500)
      }
    }, 5000)
    return () => clearInterval(iv)
  }, [supported])

  // --------------------------------------------------------------------------
  // DISCONNECT
  // --------------------------------------------------------------------------

  const disconnect = useCallback(async () => {
    // 0. User chủ động ngắt → KHÔNG tự nối lại + huỷ lịch hẹn đang chờ
    manualDisconnectRef.current = true
    if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null }
    reconnectTriesRef.current = 0
    lastDataAtRef.current = 0

    // 1. Stop read loop first
    readingRef.current = false

    // 2. Cancel reader (releases the lock on readable stream)
    if (readerRef.current) {
      try {
        await readerRef.current.cancel()
      } catch { /* already released */ }
      try {
        readerRef.current.releaseLock()
      } catch { /* already released */ }
      readerRef.current = null
    }

    // 3. Small delay to let read loop exit cleanly
    await new Promise(r => setTimeout(r, 100))

    // 4. Close port
    if (portRef.current) {
      try {
        await portRef.current.close()
      } catch { /* already closed */ }
      portRef.current = null
    }

    setConnected(false)
    setLiveWeight(null)
    setError(null)
    console.log('[KeliScale] Disconnected cleanly')
  }, [])

  // --------------------------------------------------------------------------
  // READ ONCE — Return current reading (snapshot)
  // --------------------------------------------------------------------------

  const readOnce = useCallback(async (): Promise<ScaleReading | null> => {
    if (liveWeight && Date.now() - liveWeight.timestamp < 5000) {
      return liveWeight
    }
    return null
  }, [liveWeight])

  // --------------------------------------------------------------------------
  // CHECK STATUS
  // --------------------------------------------------------------------------

  const checkStatus = useCallback(async (): Promise<boolean> => {
    const isOpen = portRef.current !== null && connected
    return isOpen
  }, [connected])

  // --------------------------------------------------------------------------
  // CLEANUP on unmount
  // --------------------------------------------------------------------------

  useEffect(() => {
    return () => {
      readingRef.current = false
      if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null }
      if (readerRef.current) {
        try { readerRef.current.cancel() } catch { /* ignore */ }
        try { readerRef.current.releaseLock() } catch { /* ignore */ }
        readerRef.current = null
      }
      // Delay port close to let reader finish
      const port = portRef.current
      portRef.current = null
      if (port) {
        setTimeout(async () => {
          try { await port.close() } catch { /* ignore */ }
        }, 150)
      }
    }
  }, [])

  // --------------------------------------------------------------------------
  // AUTO-RECONNECT to previously paired port (skip if fatal error)
  // --------------------------------------------------------------------------

  useEffect(() => {
    if (!supported || fatalErrorRef.current) return

    const tryAutoConnect = async () => {
      // Bỏ qua nếu đang có connect()/dò khác chạy, hoặc đã mở cổng rồi → tránh
      // 2 autoDetect tranh cổng làm kết nối không bao giờ khóa được.
      if (connectingRef.current || portRef.current) {
        console.log('[KeliScale] Bỏ qua auto-reconnect — đang kết nối hoặc đã mở cổng')
        return
      }
      // Gate: chỉ auto-reconnect nếu user đã từng connect thành công.
      // Lần đầu chưa connect → skip, tránh spam DOMException trên port "ma".
      const everConnected = (() => {
        try { return localStorage.getItem(lastOkKey(ns)) === '1' } catch { return false }
      })()
      if (!everConnected) {
        console.log('[KeliScale] Bỏ qua auto-reconnect — chưa có kết nối thành công trước đây. User cần bấm "Kết nối cổng COM".')
        return
      }
      setBusy(true)
      try {
        const ports = await (navigator as any).serial.getPorts()
        if (ports.length > 0 && !portRef.current && !fatalErrorRef.current) {
          // Đúng cổng đã ra số lần trước (≥ 2 cổng thì nghe thử) — không còn mặc định ports[0].
          const port = await pickAutoPort(ports)
          if (!port) return

          // Nhà máy KHÓA (TL): thử cấu hình cố định/đã lưu; nếu ra rác/không số → dò phục hồi.
          if (isLockedFacility(useFacDefaults)) {
            const fixed = readSavedConfig(ns, useFacDefaults)
            const test = await tryConfigOnPort(port, fixed)
            await new Promise(r => setTimeout(r, 300))
            // Cổng bị app khác chiếm / không mở được → dừng, đừng dò tiếp (như connect()).
            if (test === 'cannot_open') {
              console.warn('[KeliScale] Auto-reconnect: cổng không mở được — để user tự nối lại')
              return
            }
            if (test === 'ok') {
              setConfigState(fixed)
              try { localStorage.setItem(cfgKey(ns), JSON.stringify(fixed)) } catch { /* ignore */ }
              const ok = await connectWithConfig(port, fixed)
              if (ok) { console.log('[KeliScale] Auto-reconnect (cấu hình cố định) SUCCESS'); return }
            }
            console.warn('[KeliScale] Auto-reconnect: cấu hình cố định chưa đọc được số → dò lại phục hồi')
            // (rơi xuống auto-detect bên dưới)
          }

          // Try auto-detect first to find the right config
          console.log('[KeliScale] Auto-reconnect: running auto-detect...')
          const detectedConfig = await autoDetect(port)
          if (detectedConfig) {
            setConfigState(detectedConfig)
            try { localStorage.setItem(cfgKey(ns), JSON.stringify(detectedConfig)) } catch { /* ignore */ }
            await new Promise(r => setTimeout(r, 300))
            const ok = await connectWithConfig(port, detectedConfig)
            if (ok) {
              console.log('[KeliScale] Auto-reconnect with detected config SUCCESS')
              return
            }
          }

          // Fallback: try saved config
          await new Promise(r => setTimeout(r, 300))
          try { await port.close() } catch { /* ignore */ }
          await new Promise(r => setTimeout(r, 300))
          const success = await connectWithConfig(port, config)
          if (!success) {
            console.log('[KeliScale] Auto-reconnect failed, user can connect manually')
          }
        }
      } catch {
        // getPorts() may fail
      } finally {
        setBusy(false)
      }
    }

    tryAutoConnect()
    // Only run on mount, not on config changes (to avoid reconnect loops)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported])

  /**
   * Quên hết các cổng đã cấp quyền + cờ tự nối lại + cổng đã nhớ.
   * Dùng khi đã đổi cáp / cổng USB / thay máy / cần chọn lại cổng cân từ đầu.
   * `port.forget()` yêu cầu Chrome 103+. Browser cũ chỉ xoá được phần lưu trong localStorage.
   *
   * GIỮ thông số đầu cân (từ 28/12/2026): thông số là của ĐẦU CÂN, không phải của cổng — đổi cáp
   * thì đầu cân vẫn 9600/8/None/1. Bản cũ xoá luôn thông số, mà hướng dẫn lại bảo bấm nút này mỗi
   * khi lỗi mở cổng → mất thông số, lần sau dò lại từ đầu (một phần lỗi "không lưu được cấu hình
   * cân" ở PĐ). Thông số sai vẫn tự sửa: lần nối sau thử thông số đã lưu TRƯỚC, không ra số thì dò
   * cả danh sách rồi lưu thông số dò được.
   */
  const forgetSavedPort = useCallback(async () => {
    try {
      if ((navigator as any).serial) {
        const ports = await (navigator as any).serial.getPorts()
        for (const p of ports) {
          try { await p.forget?.() } catch { /* ignore — Chrome < 103 không có forget() */ }
        }
      }
    } catch { /* ignore */ }
    try { localStorage.removeItem(lastOkKey(ns)) } catch { /* ignore */ }
    try { localStorage.removeItem(portKey(ns)) } catch { /* ignore */ }
    lastGoodPortRef.current = null
    // Reset hook state local
    portRef.current = null
    setConnected(false)
    setLiveWeight(null)
    setError(null)
    console.log('[KeliScale] Đã quên tất cả cổng đã lưu + reset flag (giữ thông số đầu cân) — user cần chọn lại cổng')
  }, [ns])

  return {
    supported,
    connected,
    liveWeight,
    connect,
    disconnect,
    readOnce,
    checkStatus,
    error,
    connecting,
    config,
    setConfig,
    forgetSavedPort,
  }
}

export default useKeliScale
