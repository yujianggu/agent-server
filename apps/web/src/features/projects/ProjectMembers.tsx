import { useCallback, useState } from 'react'
import { UserRound, UserRoundPlus } from 'lucide-react'
import { api, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { useProjectRequest } from './queries'
import { ProjectStatus } from './ProjectStatus'

export function ProjectMembers({ id, owner }: { id: string; owner: boolean }) {
  const load = useCallback((signal: AbortSignal) => api.projectMembers(id, signal), [id])
  const request = useProjectRequest(load, '项目成员加载失败')
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState('')
  const [error, setError] = useState('')

  async function add(userId: string) {
    if (adding) return
    setAdding(userId)
    setError('')
    try {
      await api.addProjectMember(id, userId)
      setOpen(false)
      request.reload()
    } catch (failure) {
      setError(errorText(failure, '添加成员失败'))
    } finally {
      setAdding('')
    }
  }

  return <section aria-labelledby="project-members-heading">
    <div className="project-section-header">
      <h2 id="project-members-heading">成员名单</h2>
      {owner && request.data && <button type="button" className="solid-button project-button" onClick={() => {
        setError('')
        setOpen(true)
      }}><UserRoundPlus size={17} />添加成员</button>}
    </div>
    <ProjectStatus error={request.error} loading={!request.data && request.loading} reload={request.reload} label="正在加载项目成员…" />
    {request.data && <ul className="project-list">
      {request.data.members.map((member) => <li key={member.userId} className="project-list-row">
        <UserRound size={19} />
        <span className="project-list-label"><strong>{member.isCurrentUser ? '当前用户' : member.userId}</strong></span>
        <small className="project-role">{member.role === 'owner' ? '创建者' : '协作者'}</small>
      </li>)}
    </ul>}
    {open && request.data && <Modal title="添加项目成员" close={() => { if (!adding) setOpen(false) }}>
      <div className="dialog-results" aria-busy={!!adding}>
        {request.data.candidates.map(({ userId }) => <button key={userId} type="button" className="dialog-option"
          disabled={!!adding} onClick={() => void add(userId)}>
          <UserRound size={17} /><span>{userId}</span>{adding === userId && <small>正在添加…</small>}
        </button>)}
        {!request.data.candidates.length && <p className="dialog-status">当前工作区暂无可添加的成员。</p>}
      </div>
      {error && <p className="project-mutation-error" role="alert">{error}</p>}
    </Modal>}
  </section>
}
