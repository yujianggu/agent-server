import type { MarketSyncOptions } from './market-sync.js'
import type { SkillInstallSync } from '../../modules/managed-skills/install-sync.js'
import type { ContinueInput, NewConversationInput, Submission, SystemSkillInstallation } from '@agent-server/protocol'
import { systemSkills } from '../../../schema/index.mjs'
import type { TurnRepository } from '../../modules/turns/ports/turn-repository.js'
import { AdminProjectQueries } from './admin-projects.js'
import { BusinessDashboardQueries } from './business-dashboards.js'
import { BusinessSystemQueries } from './business-systems.js'
import { ConversationQueries } from './conversations.js'
import { openDatabase } from './database.js'
import type { Database, DatabaseOptions } from './database.js'
import { ExecutionJobs } from './executions.js'
import { ExpertQueries } from './experts.js'
import { HomeWorkItemQueries } from './home-work-items.js'
import { MarketQueries, type LoadMarketSkillCode } from './market.js'
import { checkAccess, type Actor } from './model.js'
import { ProjectQueries } from './projects.js'
import { submit } from './submissions.js'
import { TaskQueries } from './tasks.js'

export { StoreError } from './model.js'
export type { Actor, Execution } from './model.js'

export class Store extends ConversationQueries implements TurnRepository {
  private readonly jobs: ExecutionJobs
  readonly adminProjects: AdminProjectQueries
  readonly projectManagement: ProjectQueries
  readonly expertManagement: ExpertQueries
  readonly market: MarketQueries
  readonly workItems: HomeWorkItemQueries
  readonly businessDashboards: BusinessDashboardQueries
  readonly businessSystems: BusinessSystemQueries
  readonly schedules: TaskQueries

  constructor(private readonly adapter: Database, installedSync?: SkillInstallSync, loadSkillCode?: LoadMarketSkillCode, syncOptions?: MarketSyncOptions, installedPlugins?: SkillInstallSync) {
    super(adapter)
    this.jobs = new ExecutionJobs(adapter)
    this.adminProjects = new AdminProjectQueries(adapter)
    this.projectManagement = new ProjectQueries(adapter, installedSync, installedPlugins)
    this.expertManagement = new ExpertQueries(adapter)
    this.market = new MarketQueries(adapter, installedSync, loadSkillCode, syncOptions, installedPlugins)
    this.workItems = new HomeWorkItemQueries(adapter)
    this.businessDashboards = new BusinessDashboardQueries(adapter)
    this.businessSystems = new BusinessSystemQueries(adapter)
    this.schedules = new TaskQueries(adapter)
  }

  listSystemSkillInstallations(actor: Actor): Promise<SystemSkillInstallation[]> {
    return this.adapter.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<{ skill_code: string; installed_at: Date }>(`SELECT skill_code, installed_at
        FROM managed_skill_installations WHERE scope_type = 'system' ORDER BY skill_code`)
      return rows.map(row => {
        const skill = systemSkills.find(item => item.id === row.skill_code)
        if (!skill) throw new Error('System skill installation has no catalog definition')
        return { scope: 'system', source: 'system', skill, installedAt: row.installed_at.toISOString() }
      })
    })
  }

  submit(
    actor: Actor,
    key: string,
    input: NewConversationInput | ContinueInput,
    conversationId?: string,
    validate?: () => Promise<void>,
  ): Promise<Submission> {
    return submit(this.adapter, actor, key, input, conversationId, validate)
  }

  get claim() { return this.jobs.claim.bind(this.jobs) }
  get authorizeExecution() { return this.jobs.authorizeExecution.bind(this.jobs) }
  get renew() { return this.jobs.renew.bind(this.jobs) }
  get recover() { return this.jobs.recover.bind(this.jobs) }
  get bindThread() { return this.jobs.bindThread.bind(this.jobs) }
  get beginDispatch() { return this.jobs.beginDispatch.bind(this.jobs) }
  get bindTurn() { return this.jobs.bindTurn.bind(this.jobs) }
  get delta() { return this.jobs.delta.bind(this.jobs) }
  get replace() { return this.jobs.replace.bind(this.jobs) }
  get finish() { return this.jobs.finish.bind(this.jobs) }
  get stop() { return this.jobs.stop.bind(this.jobs) }

  close(): Promise<void> {
    return this.adapter.close()
  }
}

export async function openStore(options: DatabaseOptions = {}): Promise<Store> {
  return new Store(await openDatabase(options))
}
