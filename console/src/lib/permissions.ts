import { useQuery } from '@tanstack/react-query'

import { meQuery } from './queries'
import type { Me, Role } from './types'

// docs/protocol.md section 10.1. The gateway enforces these; the console only hides what a role cannot do.
export type Permission =
  | 'project.manage' // create / rename / disable / delete projects, rotate the app key, allowed origins
  | 'policy.manage'
  | 'key.manage'
  | 'invite.manage' // device invites (section 10.4): support staff (members) send them too
  | 'member.view'
  | 'member.manage'
  | 'audit.org' // the organization-wide audit page
  | 'devtools.open' // Chrome DevTools on a device's page (section 13)

const grants: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set<Permission>([
    'project.manage',
    'policy.manage',
    'key.manage',
    'invite.manage',
    'member.view',
    'member.manage',
    'audit.org',
    'devtools.open',
  ]),
  admin: new Set<Permission>([
    'project.manage',
    'policy.manage',
    'key.manage',
    'invite.manage',
    'member.view',
    'audit.org',
    'devtools.open',
  ]),
  member: new Set<Permission>(['invite.manage']),
}

export function can(me: Pick<Me, 'role'> | undefined, permission: Permission): boolean {
  return !!me && (grants[me.role]?.has(permission) ?? false)
}

/** The signed-in member. Inside the authenticated layout the query is always populated. */
export function useMe(): Me | undefined {
  return useQuery(meQuery).data
}

export function useCan(permission: Permission): boolean {
  return can(useMe(), permission)
}

export const roleLabels: Record<Role, string> = { owner: '所有者', admin: '管理员', member: '成员' }

export const roleDescriptions: Record<Role, string> = {
  owner: '全部权限，包括邀请成员、修改角色和删除成员。',
  admin: '管理项目、API Key、接入策略、设备和邀请，打开调试工具，查看审计和成员列表。',
  member: '查看项目和设备；可以邀请用户接入、测试连接、结束调试、查看审计。',
}
