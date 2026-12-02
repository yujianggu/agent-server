import type { ScheduledTask, TaskInput, TaskRun } from '@agent-server/protocol'

const taskPath = /^\/tasks(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?\/?$/

export function taskRoute(path: string) {
  return taskPath.exec(path.split('?')[0] ?? '')
}

export function taskUrl(id?: string) {
  return id ? '/tasks/' + encodeURIComponent(id) : '/tasks'
}

export const taskFrequencies = {
  once: '仅一次', daily: '每天', weekly: '每周',
} satisfies Record<TaskInput['frequency'], string>

export const taskStatuses = {
  enabled: '已开启', paused: '已暂停', completed: '已完成',
} satisfies Record<ScheduledTask['status'], string>

export const runStatuses = {
  queued: '等待执行', running: '运行中', stopping: '正在停止',
  completed: '已完成', failed: '执行失败', stopped: '已停止',
} satisfies Record<TaskRun['status'], string>

export function taskDate(value: string, timeZone: string) {
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value))
}

export function localDateTime(date: Date) {
  const twoDigits = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`
    + `T${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`
}
