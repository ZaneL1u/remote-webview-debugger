import { Card } from '@/components/ui/card'
import { Forbidden } from '@/components/route-states'
import { AuditLog } from '@/features/audit-log'
import { useCan } from '@/lib/permissions'

export function AuditPage() {
  const allowed = useCan('audit.org')
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-[1.75rem]">审计日志</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          所有项目的登录、成员与配置变更、agent 接入和页面操作。记录不含页面内容和参数值，保留 180 天。
        </p>
      </div>
      {allowed ? (
        <AuditLog />
      ) : (
        <Card>
          <Forbidden description="只有所有者和管理员可以查看全部审计日志；成员可以在各项目的「审计」页查看。" />
        </Card>
      )}
    </div>
  )
}
