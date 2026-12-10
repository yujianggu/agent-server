import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import {
  ArrowDownRight, ArrowRight, ArrowUpRight, BookOpen, Command, Grid2X2, LayoutDashboard, Network, ShieldCheck, Sparkles,
} from 'lucide-react'
import type { BusinessSystemDirectory, Home } from '@agent-server/protocol'
import { chatUrl } from '../features/chat/routes'
import { businessSystemsUrl } from '../features/business-systems/model'
import { businessDashboardUrl } from '../features/business-dashboards/routes'
import {
  qualityApplications, qualityProcesses, qualitySuggestions, type QualityApplication, type QualityProcess,
} from '../features/quality-home/catalog'
import { applicationDirectoryUrl, processTask } from '../features/quality-home/model'
import { WorkPanels } from '../features/quality-home/WorkPanels'
import heroImage from '../features/quality-home/vehicle-digital-twin.webp'
import '../features/quality-home/quality-home.css'
import { Modal } from './Modal'
import { conversationUrl, InternalLink, type Navigate } from './navigation'

type HomePanel = { process: QualityProcess } | { application: QualityApplication; from?: QualityProcess }

const commonApplications = qualityApplications.filter(({ code }) => ['PQCP', 'QWO', 'TPQM', 'COP'].includes(code))

export function WorkspaceHome({ navigate, startTask, home, homeError, reloadHome, directory, accountAction, adminHref, draftText, draftUpdatedAt }: {
  navigate: Navigate
  startTask?: (text: string) => string | undefined
  home?: Home
  homeError?: string
  reloadHome?: () => void
  directory?: BusinessSystemDirectory
  draftText?: string
  draftUpdatedAt?: string
  accountAction?: ReactNode
  adminHref?: string
}) {
  const [panel, setPanel] = useState<HomePanel>()
  const [question, setQuestion] = useState('')
  const [taskError, setTaskError] = useState('')
  const panelTrigger = useRef<HTMLButtonElement>(null)
  const process = panel && 'process' in panel ? panel.process : undefined
  const application = panel && 'application' in panel ? panel.application : undefined
  const previousProcess = panel && 'application' in panel ? panel.from : undefined

  useEffect(() => {
    if (window.location.hash === '#quality-process' || window.location.hash === '#quality-apps') {
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView()
    }
  }, [])

  function showPanel(next?: HomePanel, trigger?: HTMLButtonElement) {
    setTaskError('')
    if (trigger) panelTrigger.current = trigger
    if (!next && panel) requestAnimationFrame(() => panelTrigger.current?.focus({ preventScroll: true }))
    setPanel(next)
  }

  function continueInChat(text: string) {
    if (!startTask) {
      showPanel()
      navigate(chatUrl())
      return
    }
    const error = startTask(text)
    if (error) setTaskError(error)
    else showPanel()
  }

  function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (question.trim()) continueInChat(question)
  }

  function jumpToSection(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const hash = event.currentTarget.hash
    const section = document.getElementById(hash.slice(1))
    if (!section) return
    event.preventDefault()
    window.history.replaceState(window.history.state, '', hash)
    section.focus({ preventScroll: true })
    section.scrollIntoView()
  }

  return <div className="quality-home">
    <div className="quality-frame">
      <header className="quality-masthead">
        <div className="quality-wordmark">
          <span className="quality-brand-icon"><Command size={21} aria-hidden="true" /></span>
          <span>质量安全智能工作台</span>
        </div>
        <nav className="quality-jumps" aria-label="首页栏目">
          <a href="#quality-process" onClick={jumpToSection}><Network size={16} aria-hidden="true" />流程知识</a>
          <a href="#quality-apps" onClick={jumpToSection}><Grid2X2 size={16} aria-hidden="true" />质量应用</a>
          <InternalLink href="/library" navigate={navigate}><BookOpen size={16} aria-hidden="true" />资料空间</InternalLink>
          <InternalLink href={businessDashboardUrl()} navigate={navigate}><LayoutDashboard size={16} aria-hidden="true" />业务看板</InternalLink>
          {adminHref && <InternalLink href={adminHref} navigate={navigate}><ShieldCheck size={16} aria-hidden="true" />后台管理</InternalLink>}
        </nav>
        {accountAction}
      </header>

      <section className="quality-hero" aria-labelledby="quality-home-title">
        <img className="quality-hero-image" src={heroImage} alt="" fetchPriority="high" />
        <div className="quality-hero-copy">
          <p className="quality-hero-kicker"><Sparkles size={16} aria-hidden="true" />质量智能助手</p>
          <h1 id="quality-home-title">数字质量超级大脑</h1>
          <p className="quality-hero-description">查流程、找应用，沿着证据链分析质量问题。</p>
          {startTask ? <form className="quality-question" onSubmit={ask}>
            <label className="quality-visually-hidden" htmlFor="quality-question">向质量助手提问</label>
            <Sparkles size={18} aria-hidden="true" className="quality-question-icon" />
            <input id="quality-question" autoComplete="off" maxLength={40000} value={question}
              onChange={(event) => { setQuestion(event.target.value); setTaskError('') }}
              placeholder="输入质量问题、流程或分析任务…" />
            <button type="submit" disabled={!question.trim()}>进入分析<ArrowUpRight size={16} aria-hidden="true" /></button>
          </form> : <InternalLink className="quality-guest-action" href={chatUrl()} navigate={navigate}>
            登录后使用质量助手 <ArrowUpRight size={17} aria-hidden="true" />
          </InternalLink>}
          {!panel && taskError && <p className="quality-hero-error" role="alert">{taskError}</p>}
          {startTask && <div className="quality-suggestions" aria-label="常用质量任务">
            {qualitySuggestions.map(({ label, icon: Icon, prompt }) => <button type="button" key={label} onClick={() => continueInChat(prompt)}>
              <Icon size={14} aria-hidden="true" />{label}
            </button>)}
          </div>}
        </div>
      </section>

      <WorkPanels navigate={navigate} startTask={startTask} home={home} homeError={homeError} reloadHome={reloadHome}
        draftText={draftText} draftUpdatedAt={draftUpdatedAt}>
        <section id="quality-apps" className="quality-work-panel" aria-labelledby="quality-apps-title" tabIndex={-1}>
          <header className="quality-work-heading">
            <h2 id="quality-apps-title">常用应用</h2>
            <InternalLink className="quality-section-link" href={businessSystemsUrl()} navigate={navigate}>
              业务系统目录 <ArrowRight size={14} aria-hidden="true" />
            </InternalLink>
          </header>
          <div className="quality-application-grid">
            {commonApplications.map((item) => <button type="button" className="quality-application-card" key={item.code}
              data-tone={item.tone} aria-haspopup="dialog" aria-label={item.code + ' ' + item.title}
              onClick={(event) => showPanel({ application: item }, event.currentTarget)}>
              <span className="quality-card-icon"><item.icon size={18} aria-hidden="true" /></span>
              <span className="quality-application-title"><strong>{item.title}</strong><small>{item.code}</small></span>
            </button>)}
          </div>
        </section>
      </WorkPanels>

      <section id="quality-process" className="quality-section" aria-labelledby="quality-process-title" tabIndex={-1}>
        <header className="quality-section-header">
          <div>
            <h2 id="quality-process-title">质量流程全景</h2>
            <p>企业流程 2.15 · 质量管理</p>
          </div>
          <span className="quality-section-meta"><Network size={15} aria-hidden="true" />4 个流程分支</span>
        </header>
        <div className="quality-process-grid">
          {qualityProcesses.map((item) => {
            const { code, short, title, summary, topics, tone, icon: Icon } = item
            return <button type="button" className="quality-process-card" key={code} data-tone={tone} aria-haspopup="dialog"
              onClick={(event) => showPanel({ process: item }, event.currentTarget)}>
              <span className="quality-process-top">
                <span className="quality-card-icon"><Icon size={22} aria-hidden="true" /></span>
                <span className="quality-process-code">{code}{short !== title ? ' / ' + short : ''}</span>
              </span>
              <strong>{title}</strong>
              <span className="quality-card-description">{summary}</span>
              <span className="quality-process-foot">
                <span>{topics.length} 个子流程</span>
                <ArrowUpRight size={16} aria-hidden="true" />
              </span>
            </button>
          })}
        </div>
      </section>
    </div>

    {process && <Modal key={process.code} title={process.title} close={() => showPanel()} className="quality-detail">
      <p className="quality-detail-tag">{process.code}{process.short !== process.title ? ' · ' + process.short : ''}</p>
      <p className="quality-detail-summary">{process.summary}</p>
      <h3>子流程</h3>
      <ul className="quality-detail-topics">
        {process.topics.map((topic, index) => <li key={topic}>
          <span className="quality-detail-tag">{process.code}.{index + 1}</span><span>{topic}</span>
        </li>)}
      </ul>
      {!!process.applications.length && <>
        <h3>相关质量应用</h3>
        <div className="quality-detail-apps">
          {qualityApplications.filter(({ code }) => process.applications.some((related) => related === code))
            .map((item) => <button type="button" key={item.code} onClick={() => showPanel({ application: item, from: process })}>
              {item.code} {item.title}<ArrowDownRight size={13} aria-hidden="true" />
            </button>)}
        </div>
      </>}
      {taskError && <p className="quality-detail-error" role="alert">{taskError}</p>}
      <div className="quality-detail-actions">
        <button type="button" className="quality-detail-action" onClick={() => continueInChat(processTask(process))}>
          {startTask ? '用这个流程发起分析' : '登录后发起分析'}<ArrowRight size={16} aria-hidden="true" />
        </button>
        {startTask && <a className="quality-section-link" href={process.source} target="_blank" rel="noreferrer">
          企业流程原卡 <ArrowUpRight size={14} aria-hidden="true" />
        </a>}
      </div>
    </Modal>}

    {application && <Modal key={application.code} title={application.title} close={() => showPanel()} className="quality-detail">
      <p className="quality-detail-tag">{application.code} · {application.domain}</p>
      <p className="quality-detail-summary">{application.detail}</p>
      <div className="quality-detail-actions">
        {previousProcess && <button type="button" className="quality-section-link"
          onClick={() => showPanel({ process: previousProcess })}>返回流程</button>}
        <InternalLink className="quality-detail-action" href={applicationDirectoryUrl(application, directory)} navigate={navigate}>
          在业务系统目录中查看 <ArrowRight size={16} aria-hidden="true" />
        </InternalLink>
      </div>
    </Modal>}
  </div>
}
