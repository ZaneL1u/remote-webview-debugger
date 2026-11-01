import { useMutation } from '@tanstack/react-query'
import { LoaderCircleIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ApiError, api, errorMessage } from '@/lib/api'
import { MIN_PASSWORD } from '@/lib/format'

export function ChangePasswordDialog({
  open,
  onOpenChange,
  email,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  email?: string
}) {
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)

  const change = useMutation({
    mutationFn: () => api.changePassword(oldPassword, newPassword),
    meta: { silent: true },
    onSuccess: () => {
      toast.success('密码已修改')
      onOpenChange(false)
    },
    onError: (err) => {
      // The contract does not name the error code; any 400/401 here means the old password was rejected.
      if (err instanceof ApiError && (err.status === 401 || err.code === 'bad_password')) setError('当前密码不正确')
      else setError(errorMessage(err))
    },
  })

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) {
          setOldPassword('')
          setNewPassword('')
          setConfirm('')
          setError(null)
          change.reset()
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>修改密码</DialogTitle>
          <DialogDescription>修改后，其他设备上的登录状态不受影响。</DialogDescription>
        </DialogHeader>
        <form
          id="change-password"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!oldPassword) return setError('请输入当前密码')
            if (newPassword.length < MIN_PASSWORD) return setError(`新密码至少 ${MIN_PASSWORD} 位`)
            if (newPassword === oldPassword) return setError('新密码不能与当前密码相同')
            if (newPassword !== confirm) return setError('两次输入的新密码不一致')
            setError(null)
            change.mutate()
          }}
        >
          <input type="text" name="username" autoComplete="username" value={email ?? ''} readOnly hidden />
          <div className="space-y-2">
            <Label htmlFor="old-password">当前密码</Label>
            <Input
              id="old-password"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-password">新密码</Label>
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">至少 {MIN_PASSWORD} 位。</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirm-password">确认新密码</Label>
            <Input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" form="change-password" disabled={change.isPending}>
            {change.isPending && <LoaderCircleIcon className="animate-spin" />}
            修改密码
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
