// Phân quyền xem Giám sát lò — CHỈ minhld (DB chặn người khác ở mọi hàm fn_lo_viewer*).
// Cấp/thu quyền ghi nhật ký lo_monitor_viewer_log. Bảng + hàm: docs/migrations/lo_monitor_p2_phan_quyen.sql
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Popconfirm, Select, Table, Tag, message } from 'antd'
import PageState from '../../components/common/PageState'
import { useDebounce } from '../../hooks/useDebounce'
import { loMonitorService, type LoViewer } from '../../services/loMonitorService'
import { dichLoiHeThong } from '../../utils/dichLoiHeThong'
import { fmtDateTime } from '../../utils/format'

export default function LoPhanQuyen() {
  const qc = useQueryClient()
  const viewers = useQuery({ queryKey: ['lo-viewers'], queryFn: loMonitorService.viewers })
  const log = useQuery({ queryKey: ['lo-viewer-log'], queryFn: () => loMonitorService.viewerLog(50) })

  const [q, setQ] = useState('')
  const dq = useDebounce(q, 400)
  const search = useQuery({
    queryKey: ['lo-emp-search', dq],
    queryFn: () => loMonitorService.searchEmployees(dq),
    enabled: dq.trim().length >= 2,
  })
  const [picked, setPicked] = useState<string | null>(null)

  const setViewer = useMutation({
    mutationFn: ({ id, allow }: { id: string; allow: boolean }) => loMonitorService.setViewer(id, allow),
    onSuccess: (_, v) => {
      message.success(v.allow ? 'Đã cấp quyền xem' : 'Đã thu quyền xem')
      setPicked(null); setQ('')
      qc.invalidateQueries({ queryKey: ['lo-viewers'] })
      qc.invalidateQueries({ queryKey: ['lo-viewer-log'] })
    },
    onError: (e) => message.error(dichLoiHeThong(e)),
  })

  const daCo = new Set((viewers.data ?? []).map((v) => v.employee_id))
  const options = (search.data ?? []).map((e) => ({
    value: e.employee_id,
    disabled: daCo.has(e.employee_id),
    label: `${e.full_name}${e.department ? ` — ${e.department}` : ''}${daCo.has(e.employee_id) ? ' (đã có quyền)' : !e.has_login ? ' (chưa có tài khoản ERP)' : ''}`,
  }))

  return (
    <div className="flex flex-col gap-4 max-w-[900px]">
      <div className="text-sm text-gray-600">
        Chỉ tài khoản quản trị (minhld) cấp hoặc thu được quyền. Người được cấp xem số trực tiếp và lịch sử,
        <b> không ai điều khiển được lò từ ERP</b>. Thu quyền có hiệu lực ngay ở lần tải số kế tiếp (≤ 2 giây).
      </div>

      <section className="rounded-xl border border-gray-200 bg-white p-3">
        <h2 className="text-sm font-bold text-gray-700 mt-0 mb-2">Cấp quyền cho người mới</h2>
        <div className="flex flex-wrap gap-2">
          <Select showSearch className="flex-1 min-w-[260px]" placeholder="Gõ tên, email hoặc mã nhân viên (≥ 2 ký tự)"
            value={picked} onChange={setPicked} onSearch={setQ} filterOption={false} options={options}
            loading={search.isFetching}
            notFoundContent={dq.trim().length < 2 ? 'Gõ ít nhất 2 ký tự' : search.isError ? dichLoiHeThong(search.error) : 'Không tìm thấy nhân viên đang làm'} />
          <Button type="primary" disabled={!picked} loading={setViewer.isPending}
            onClick={() => picked && setViewer.mutate({ id: picked, allow: true })}>Cấp quyền xem</Button>
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-3">
        <h2 className="text-sm font-bold text-gray-700 mt-0 mb-2">Đang có quyền xem ({viewers.data?.length ?? 0} người + quản trị)</h2>
        <PageState loading={viewers.isLoading} error={viewers.error} onRetry={() => viewers.refetch()}
          empty={(viewers.data ?? []).length === 0} emptyText="Chưa cấp cho ai — hiện chỉ quản trị xem được.">
          <Table<LoViewer> size="small" rowKey="employee_id" pagination={false} dataSource={viewers.data ?? []}
            columns={[
              { title: 'Họ tên', dataIndex: 'full_name' },
              { title: 'Phòng', dataIndex: 'department', render: (v) => v ?? '—' },
              { title: 'Chức vụ', dataIndex: 'chuc_vu', render: (v) => v ?? '—' },
              {
                title: 'Tình trạng', key: 'tt',
                render: (_, r) => r.active === false ? <Tag color="red">Đã nghỉ việc</Tag>
                  : !r.has_login ? <Tag color="gold">Chưa có tài khoản</Tag> : <Tag color="green">Xem được</Tag>,
              },
              { title: 'Cấp lúc', dataIndex: 'added_at', render: (v, r) => r.added_by === 'khoi-tao-bgd' ? 'Khởi tạo (BGĐ)' : fmtDateTime(v) },
              {
                title: '', key: 'x', width: 110,
                render: (_, r) => (
                  <Popconfirm title={`Thu quyền xem của ${r.full_name}?`} okText="Thu quyền" cancelText="Không" okButtonProps={{ danger: true }}
                    onConfirm={() => setViewer.mutate({ id: r.employee_id, allow: false })}>
                    <Button size="small" danger>Thu quyền</Button>
                  </Popconfirm>
                ),
              },
            ]} />
        </PageState>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-3">
        <h2 className="text-sm font-bold text-gray-700 mt-0 mb-2">Nhật ký cấp / thu quyền</h2>
        <PageState loading={log.isLoading} error={log.error} onRetry={() => log.refetch()}
          empty={(log.data ?? []).length === 0} emptyText="Chưa có thay đổi nào." minHeight={80}>
          <ul className="m-0 pl-4 text-sm">
            {(log.data ?? []).map((l, i) => (
              <li key={i} className="py-0.5">
                <span className="text-gray-500 tabular-nums">{fmtDateTime(l.at)}</span> · {l.action === 'cap' ? 'Cấp' : 'Thu'} quyền{' '}
                <b>{l.employee_name ?? '—'}</b> <span className="text-gray-500">— bởi {l.by_email}</span>
              </li>
            ))}
          </ul>
        </PageState>
      </section>
    </div>
  )
}
