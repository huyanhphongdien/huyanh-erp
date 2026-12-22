// Ai được xem Giám sát lò đốt: hỏi DB (fn_lo_me → fn_lo_is_viewer: minhld + danh sách minhld cấp; admin = minhld).
// Không chép luật ở client — đổi người được xem thì chỉ đổi hàm SQL.
import { useQuery } from '@tanstack/react-query'
import { useAuthStore } from '../stores/authStore'
import { loMonitorService } from '../services/loMonitorService'

export function useLoMe(enabled = true) {
  const userId = useAuthStore((s) => s.user?.id)
  return useQuery({
    queryKey: ['lo-me', userId],
    queryFn: loMonitorService.me,
    enabled: enabled && !!userId,
    staleTime: 5 * 60_000,
  })
}
