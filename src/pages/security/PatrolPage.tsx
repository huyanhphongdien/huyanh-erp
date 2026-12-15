// ============================================================================
// /security/patrol — Tuần tra bảo vệ: theo dõi · sự cố · thiết lập (Ban Giám đốc / phòng HC-TH / minhld)
// App của bảo vệ: /m/bao-ve (src/pages/mobile/patrol). Bảng + luật: docs/migrations/patrol_p1.sql, p2_access.sql
// ============================================================================
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Badge, Button, Segmented, Space, Tabs, message } from 'antd'
import PageState from '../../components/common/PageState'
import { patrolService } from '../../services/patrolService'
import { usePatrolMe } from '../../hooks/usePatrolMe'
import { initWebPush } from '../../services/webPush'
import { todayVN, addDaysStr } from '../../utils/dateVN'
import PatrolMonitor from './PatrolMonitor'
import PatrolIncidents from './PatrolIncidents'
import PatrolSetup from './PatrolSetup'

const LUU_NM = 'patrol_facility'

export default function PatrolPage() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'theo-doi'
  const me = usePatrolMe()
  const facilities = useQuery({ queryKey: ['patrol-facilities'], queryFn: patrolService.facilities, staleTime: 5 * 60_000 })
  const [picked, setPicked] = useState(() => localStorage.getItem(LUU_NM) || '')
  const list = facilities.data ?? []
  const facility = list.find(f => f.id === picked) ?? list.find(f => f.code === 'PD') ?? list[0]

  // Sự cố: mọi cái chưa xử lý + 90 ngày gần đây (cũng nuôi số đếm trên tab)
  const incidents = useQuery({
    queryKey: ['patrol-incidents', facility?.id],
    queryFn: () => patrolService.incidents(facility!.id, addDaysStr(todayVN(), -89), todayVN()),
    enabled: !!facility && !!me.data?.is_manager,
    refetchInterval: 30_000,
  })
  const openId = params.get('id')
  const cho = (incidents.data ?? []).filter(i => i.status !== 'da_xu_ly').length

  const batThongBao = async () => {
    const st = await initWebPush(true)
    if (st === 'granted') message.success('Đã bật — sự cố sẽ báo lên máy này')
    else if (st === 'denied') message.warning('Trình duyệt đang chặn thông báo — mở khoá trong cài đặt trang web')
    else message.warning('Máy/trình duyệt này không nhận được thông báo đẩy')
  }

  return (
    <div style={{ padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 8 }}>
        <h1 style={{ fontSize: 20, fontWeight: 800, margin: 0 }}>Tuần tra bảo vệ</h1>
        {me.data?.is_manager && (
          <Space wrap>
            {list.length > 1 && facility && (
              <Segmented value={facility.id} options={list.map(f => ({ value: f.id, label: f.name }))}
                onChange={v => { setPicked(v as string); localStorage.setItem(LUU_NM, v as string) }} />
            )}
            <Button onClick={batThongBao}>Bật thông báo trên máy này</Button>
          </Space>
        )}
      </div>

      <PageState loading={me.isLoading || facilities.isLoading} error={me.error ?? facilities.error} onRetry={() => { me.refetch(); facilities.refetch() }}>
        {!me.data?.is_manager ? (
          <div style={{ padding: 32, textAlign: 'center', color: '#6B7280' }}>Màn này dành cho Ban giám đốc, Hành chính – Tổng hợp và quản trị.</div>
        ) : facility && (
          <Tabs activeKey={tab} destroyOnHidden onChange={k => setParams(k === 'theo-doi' ? {} : { tab: k })} items={[
            { key: 'theo-doi', label: 'Theo dõi', children: <PatrolMonitor key={facility.id} facility={facility} incidents={incidents.data ?? []} /> },
            {
              key: 'su-co', label: <span>Sự cố <Badge count={cho} size="small" /></span>,
              children: <PatrolIncidents rows={incidents.data ?? []} loading={incidents.isLoading} error={incidents.error} onRefresh={() => incidents.refetch()}
                openId={openId} onClose={() => openId && setParams({ tab: 'su-co' })} />,
            },
            { key: 'thiet-lap', label: 'Thiết lập', children: <PatrolSetup facility={facility} facilities={list} /> },
          ]} />
        )}
      </PageState>
    </div>
  )
}
