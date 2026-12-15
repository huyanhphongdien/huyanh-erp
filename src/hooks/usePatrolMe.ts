// Ai được thấy phần quản lý Tuần tra bảo vệ: hỏi DB (fn_patrol_me → fn_patrol_is_manager: Ban Giám đốc,
// phòng HC-TH, minhld). Không chép luật ở client — đổi người được xem thì chỉ đổi hàm SQL.
import { useQuery } from '@tanstack/react-query'
import { useAuthStore } from '../stores/authStore'
import { patrolService } from '../services/patrolService'

export function usePatrolMe(enabled = true) {
  const userId = useAuthStore((s) => s.user?.id)
  return useQuery({
    queryKey: ['patrol-me', userId],
    queryFn: patrolService.me,
    enabled: enabled && !!userId,
    staleTime: 5 * 60_000,
  })
}
