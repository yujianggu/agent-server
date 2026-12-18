import { useCallback } from 'react'
import {
  ChevronRight, FolderPlus, MessageSquare, PencilLine, Pin, PinOff, Trash2,
} from 'lucide-react'
import type { Project, ProjectDetail, ProjectFilePreview } from '@agent-server/protocol'
import { api } from '../../api/client'
import { conversationUrl, InternalLink, type Navigate } from '../../app/navigation'
import { projectGlyph, projectRoute, projectTabs, projectUrl, type ProjectPinActions } from './model'
import { ProjectDirectory, type ProjectDirectoryData } from './ProjectDirectory'
import { ProjectFiles } from './ProjectFiles'
import { ProjectInstalledExperts, ProjectInstalledPlugins, ProjectInstalledSkills } from './ProjectInstallations'
import { useProjectPages, useProjectRequest } from './queries'
import { ProjectStatus } from './ProjectStatus'

type WorkspaceProps = {
  route: string
  workspaceKey: string
  navigate: Navigate
  openProject: Navigate
  directory: ProjectDirectoryData
  sidebarOpen: boolean
  openSidebar: () => void
  create: () => void
  remove: (project: Project) => void
  pin: ProjectPinActions
  startChat: (project: Project, file?: ProjectFilePreview) => void
  revision: number
}

export function ProjectWorkspace(props: WorkspaceProps) {
  const location = projectRoute(props.route)
  return <div className="project-workspace" key={location.id ?? (location.pinned ? 'pinned' : 'all')}>
    <div className="project-content">
      {location.id
        ? <ProjectDetails id={location.id} tab={location.tab} navigate={props.navigate}
          workspaceKey={props.workspaceKey} startChat={props.startChat} pin={props.pin} revision={props.revision} remove={props.remove} />
        : <>
          <header className="project-page-header">
            <h1>{location.pinned ? '置顶项目' : '全部项目'}</h1>
            <button className="solid-button project-button" type="button" onClick={props.create}><FolderPlus size={17} />新建项目</button>
          </header>
          {location.pinned
            ? props.sidebarOpen
              ? <p className="project-selection-hint">从二级菜单选择项目。</p>
              : <button className="project-button" type="button" onClick={props.openSidebar}>打开项目列表</button>
            : <ProjectDirectory directory={props.directory} navigate={props.openProject} />}
        </>}
    </div>
  </div>
}

type DetailProps = Pick<WorkspaceProps, 'workspaceKey' | 'navigate' | 'pin' | 'startChat' | 'revision' | 'remove'> & {
  id: string
  tab: ReturnType<typeof projectRoute>['tab']
}

function ProjectDetails({ id, tab, workspaceKey, navigate, pin, startChat, revision, remove }: DetailProps) {
  const load = useCallback((signal: AbortSignal) => api.project(id, signal), [id])
  const request = useProjectRequest(load, '项目详情加载失败', revision)
  const project = request.data
  const pinned = pin.status(id) ?? project?.pinned ?? false
  const Icon = projectGlyph(project?.icon)

  return <>
    <ProjectStatus error={request.error} loading={!project && request.loading} reload={request.reload} label="正在加载项目…" />
    {project && <>
      <header className="project-page-header project-heading">
        <div className="project-title"><span className="project-glyph"><Icon size={25} /></span><h1>{project.name}</h1></div>
        <div className="project-heading-actions">
          <button className="project-button" type="button"
            disabled={pin.pending.has(id) || request.loading} onClick={() => pin.change(id, !pinned)}>
            {pinned ? <PinOff size={16} /> : <Pin size={16} />}
            {pinned ? '取消置顶' : '置顶项目'}
          </button>
          {project.role === 'owner' && <button className="project-button project-remove" type="button"
            aria-haspopup="dialog" onClick={() => remove(project)}><Trash2 size={16} />移除项目</button>}
        </div>
      </header>
      <nav className="workspace-tabs" aria-label="项目详情">
        {projectTabs.map(([value, label]) => <InternalLink key={value} navigate={navigate}
          href={projectUrl(project.id, value)} aria-current={tab === value ? 'page' : undefined}>
          {label}
        </InternalLink>)}
      </nav>
      {tab === 'overview' && <ProjectOverview project={project} navigate={navigate} startChat={startChat} />}
      {tab === 'chats' && <ProjectChats id={project.id} navigate={navigate} revision={revision} startChat={() => startChat(project)} />}
      {tab === 'files' && <ProjectFiles id={project.id} startChat={(file) => startChat(project, file)} />}
      {tab === 'skills' && <ProjectInstalledSkills projectId={id} workspaceKey={workspaceKey} />}
      {tab === 'plugins' && <ProjectInstalledPlugins projectId={id} workspaceKey={workspaceKey} />}
      {tab === 'experts' && <ProjectInstalledExperts navigate={navigate} />}
    </>}
  </>
}

function ProjectOverview({ project, navigate, startChat }: { project: ProjectDetail; navigate: Navigate; startChat: WorkspaceProps['startChat'] }) {
  const latest = project.latestDiscussion
  return <div className="project-overview">
    <section aria-labelledby="project-description-heading">
      <h2 id="project-description-heading">项目描述</h2>
      <p className="project-description">{project.description || '暂未填写项目描述'}</p>
    </section>
    <section aria-labelledby="project-discussion-heading">
      <div className="project-section-header">
        <h2 id="project-discussion-heading">最近讨论</h2>
        {!!latest && <StartProjectChat onClick={() => startChat(project)} />}
      </div>
      {latest ? <InternalLink className="project-discussion" href={conversationUrl(latest.id)} navigate={navigate}>
        <MessageSquare size={18} />
        <div><strong>{latest.title}</strong><p>{latest.question}</p></div>
        <ChevronRight size={18} aria-hidden="true" />
      </InternalLink> : <div className="project-empty">
        <p>项目中还没有讨论。</p>
        <StartProjectChat onClick={() => startChat(project)} />
      </div>}
    </section>
  </div>
}

function StartProjectChat({ onClick }: { onClick: () => void }) {
  return <button className="solid-button project-button" type="button" onClick={onClick}>
    <PencilLine size={16} />在项目中开始对话
  </button>
}

const activityTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function ProjectChats({ id, navigate, revision, startChat }: { id: string; navigate: Navigate; revision: number; startChat: () => void }) {
  const load = useCallback((cursor: string | undefined, signal: AbortSignal) => api.conversations('project', id, cursor, signal), [id])
  const result = useProjectPages(load, '项目会话加载失败', revision)
  return <section aria-labelledby="project-chats-heading">
    <div className="project-section-header">
      <h2 id="project-chats-heading">项目会话</h2>
      <StartProjectChat onClick={startChat} />
    </div>
    <ProjectStatus error={result.error} loading={!result.page && result.loading} reload={result.reload} label="正在加载项目会话…" />
    {!!result.page?.items.length && <ul className="project-list">
      {result.page.items.map((item) => <li key={item.id}>
        <InternalLink className="project-list-row" href={conversationUrl(item.id)} navigate={navigate}
          aria-labelledby={`project-chat-${item.id}`}>
          <MessageSquare size={19} />
          <span className="project-list-label"><strong id={`project-chat-${item.id}`}>{item.title}</strong><small><span>工作</span> · <span>Codex</span></small></span>
          <time dateTime={item.updatedAt}>{activityTime.format(new Date(item.updatedAt))}</time>
          <ChevronRight size={17} aria-hidden="true" />
        </InternalLink>
      </li>)}
    </ul>}
    {result.page?.items.length === 0 && <div className="project-empty"><p>项目中还没有会话。</p></div>}
    {result.moreError && <p className="project-mutation-error" role="alert">{result.moreError}</p>}
    {result.page?.nextCursor && <button type="button" className="project-button project-load-more" disabled={result.moreLoading || result.loading}
      onClick={() => void result.loadMore()}>{result.moreLoading ? '正在加载…' : result.moreError ? '重试' : '加载更多'}</button>}
  </section>
}
