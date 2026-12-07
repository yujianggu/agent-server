import { useState } from 'react'
import { ChevronRight, Search } from 'lucide-react'
import type { ProjectSummary } from '@agent-server/protocol'
import { InternalLink, type Navigate } from '../../app/navigation'
import { projectGlyph, projectUrl } from './model'
import { ProjectStatus } from './ProjectStatus'

export type ProjectDirectoryData = {
  items?: ProjectSummary[]
  loading: boolean
  error: string
  reload: () => void
}

export function ProjectDirectory({ directory: { items, loading, error, reload }, navigate }: {
  directory: ProjectDirectoryData
  navigate: Navigate
}) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const matches = query ? items?.filter(project => project.name.toLowerCase().includes(query)
    || project.description.toLowerCase().includes(query)) : items

  return <>
    <label className="search-field project-directory-search">
      <Search size={17} aria-hidden="true" />
      <input type="search" aria-label="搜索项目" aria-controls="project-directory-results" placeholder="搜索项目名称或描述"
        value={search} onChange={event => setSearch(event.target.value)} />
    </label>
    <ProjectStatus error={error} loading={loading && !items} reload={reload} label="正在加载项目…" />
    <div id="project-directory-results">
      {matches?.length === 0 && !loading && !error && <p className="project-empty" role="status">
        {query ? '未找到匹配的项目' : '还没有项目'}
      </p>}
      {!!matches?.length && <ul className="project-card-list" aria-label="项目卡片">
        {matches.map(project => <ProjectCard key={project.id} project={project} navigate={navigate} />)}
      </ul>}
    </div>
  </>
}

function ProjectCard({ project, navigate }: { project: ProjectSummary; navigate: Navigate }) {
  const Icon = projectGlyph(project.icon)
  const titleId = `project-card-title-${project.id}`
  return <li>
    <InternalLink className="project-card" href={projectUrl(project.id)} navigate={navigate} aria-labelledby={titleId}>
      <span className="project-glyph"><Icon size={21} aria-hidden="true" /></span>
      <div className="project-card-copy">
        <h2 id={titleId}>{project.name}</h2>
        {project.description && <p>{project.description}</p>}
      </div>
      <ChevronRight className="project-card-chevron" size={17} aria-hidden="true" />
    </InternalLink>
  </li>
}
