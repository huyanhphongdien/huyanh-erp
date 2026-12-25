// Ai được xem + xác nhận ca kíp: hỏi DB (fn_ca_kip_me → fn_ca_kip_duoc_xac_nhan: minhld + bảng shift_confirmers).
// Không chép luật ở client — đổi người được xác nhận thì chỉ đổi dữ liệu ở DB.
import { useQuery } from '@tanstack/react-query'
import { useAuthStore } from '../stores/authStore'
import { caKipService } from '../services/caKipService'

export function useCaKipMe(enabled = true) {
  const userId = useAuthStore((s) => s.user?.id)
  return useQuery({
    queryKey: ['ca-kip-me', userId],
    queryFn: caKipService.me,
    enabled: enabled && !!userId,
    staleTime: 5 * 60_000,
  })
}
