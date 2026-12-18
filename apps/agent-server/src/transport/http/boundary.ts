import type { IncomingMessage, ServerResponse } from 'node:http'
import { minimumPasswordLength } from '@agent-server/protocol'
import type { ZodType } from 'zod'
import { ServiceError as HttpError } from '../../service-error.js'

export { HttpError }

const maxJsonBytes = 128 * 1024
const loopbackAuthorities = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

export function parse<T>(schema: ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new HttpError('INVALID_INPUT', 400)
  return parsed.data
}

export function validateRequestOrigin(request: IncomingMessage, publicOrigin?: string, requiresOrigin = false) {
  const host = request.headers.host
  const expected = publicOrigin ? new URL(publicOrigin) : null
  const localManaged = requiresOrigin && expected?.protocol === 'http:' && loopbackAuthorities.test(expected.host)
  const localAlias = localManaged && host && loopbackAuthorities.test(host)
    && host.replace(/^(?:127\.0\.0\.1|localhost|\[::1\])/i, '') === (expected.port ? ':' + expected.port : '')
  if (!host || (expected ? host !== expected.host && !localAlias : !loopbackAuthorities.test(host))) {
    throw new HttpError('FORBIDDEN', 403)
  }
  if (request.method === 'GET' || request.method === 'HEAD') return
  if (request.headers['sec-fetch-site'] === 'cross-site') throw new HttpError('FORBIDDEN', 403)
  const origin = request.headers.origin
  const allowedOrigin = localManaged ? `http://${host}` : expected?.origin ?? `http://${host}`
  if ((origin || requiresOrigin) && origin !== allowedOrigin) throw new HttpError('FORBIDDEN', 403)
}

export async function readJson(request: IncomingMessage, maxBytes = maxJsonBytes): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new HttpError('INVALID_CONTENT_TYPE', 415)
  }
  if (Number(request.headers['content-length']) > maxBytes) {
    request.resume()
    throw new HttpError('REQUEST_TOO_LARGE', 413)
  }
  let bytes = 0
  const chunks: Buffer[] = []
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length
    if (bytes > maxBytes) {
      request.resume()
      throw new HttpError('REQUEST_TOO_LARGE', 413)
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new HttpError('INVALID_INPUT', 400)
  }
}

export function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(body))
}

export function success(response: ServerResponse, data: unknown, status = 200) {
  json(response, status, { success: true, data })
}

export function boundedInteger(value: string | null, defaultValue: number, min: number, max: number) {
  if (value === null) return defaultValue
  if (!/^\d+$/.test(value)) throw new HttpError('INVALID_INPUT', 400)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new HttpError('INVALID_INPUT', 400)
  return parsed
}

export function idempotencyKey(request: IncomingMessage) {
  const key = request.headers['idempotency-key']
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
    throw new HttpError('IDEMPOTENCY_KEY_REQUIRED', 400)
  }
  return key
}

const messages: Record<string, string> = {
  INVALID_INPUT: '请求参数不正确。',
  INVALID_PROJECT_NAME: '项目名称必须是有效的单个目录名，请检查长度、特殊字符及保留名称。',
  PROJECT_SKILL_OWNER_UNRESOLVED: '请先确认该项目的唯一所有者，再更改项目的技能安装。',
  PROJECT_NAME_TAKEN: '你已创建同名项目，请换一个项目名称。',
  INVALID_CONTENT_TYPE: '此接口接收 JSON 请求。',
  REQUEST_TOO_LARGE: '请求内容过大。',
  FORBIDDEN: '无法访问此资源。',
  NOT_FOUND: '找不到此资源。',
  AUTH_REQUIRED: '需要登录后继续。',
  AUTH_INVALID_CREDENTIALS: '登录信息不正确。',
  AUTH_RATE_LIMIT: '尝试过于频繁，请稍后重试。',
  ACCOUNT_ACCESS_CONFLICT: '账号不存在或此次更改会使平台失去最后一位启用的管理员。',
  AUTH_CONTEXT_CHANGED: '登录会话已变更，请刷新后重试。',
  DISPLAY_NAME_TAKEN: '此显示名称已被使用。',
  AUTH_UNLINK_REFUSED: '无法解除此绑定，请刷新账号信息并确认仍有可用的登录方式。',
  AUTH_LINK_INVALID: '链接已失效，请重新获取。',
  INVALID_PASSWORD: `密码至少需要 ${minimumPasswordLength} 个字符，最多 256 字节。`,
  OIDC_PROVIDER_UNAVAILABLE: '企业登录暂时不可用，请稍后重试。',
  TURN_ACTIVE: '当前会话有回合正在运行。',
  TURN_FEEDBACK_UNAVAILABLE: '此回合还没有可评价的回复。',
  WORK_ITEM_NOT_PENDING: '该工作项当前没有待办事项。',
  DASHBOARD_FOLDER_NOT_EMPTY: '请先移走或删除此目录中的看板。',
  DASHBOARD_INVALID_EMBED_URL: '请填写外部报表或看板的 HTTPS 嵌入地址。',
  TASK_START_IN_PAST: '请选择未来的任务运行时间。',
  TASK_CONVERSATION: '这是定时任务的会话，请在任务模块管理。',
  IDEMPOTENCY_KEY_REQUIRED: '提交请求需要有效的幂等键。',
  IDEMPOTENCY_CONFLICT: '此幂等键已用于其他请求。',
  CURSOR_EXPIRED: '事件游标已过期，请刷新会话。',
  INVALID_CURSOR: '游标无效，请刷新后重试。',
  INVALID_RETRY: '只能重试当前聊天最近一次失败的回合。',
  PROVIDER_UNAVAILABLE: '当前执行后端不可用。',
  MODEL_UNAVAILABLE: '所选模型不可用，请重新选择。',
  MODEL_LIST_UNAVAILABLE: '暂时无法验证模型，请稍后重试。',
  EXPERT_UNAVAILABLE: '该专家已停用或当前不可用，请换用其他专家或本轮不使用专家。',
  EXPERT_VERSION_CONFLICT: '专家版本已更新，请刷新后重试。',
  EXPERT_MARKET_CATEGORY_UNAVAILABLE: '请选择可用的市场业务分类。',
  EXPERT_CODE_TAKEN: '平台已使用此专家代号。',
  EXPERT_FOLDER_NAME_TAKEN: '平台已有同名专家目录。',
  EXPERT_CAPABILITY_UNAVAILABLE: '专家绑定的技能或插件已失效或不可用，请更新绑定。',
  PLUGIN_UNAVAILABLE: '当前执行环境未启用该插件。',
  EXPERT_PLUGIN_INSTALLATION_UNAVAILABLE: '专家绑定的插件不可用，请确认已安装该插件及对应版本。',
  PLUGIN_ID_TAKEN: '插件代号已被使用。',
  PLUGIN_PACKAGE_VERSION_TAKEN: '清单中的插件版本号已被使用，请更新清单后重试。',
  PLUGIN_STILL_PUBLISHED: '请先下架插件，再删除。',
  PLUGIN_STILL_INSTALLED: '插件仍有安装记录，卸载后才能删除。',
  PLUGIN_SOURCE_CONFLICT: '源文件已有新提交，请比较最新内容后重试。',
  PLUGIN_SOURCE_INVALID: '插件源文件无效，请检查相对路径和文件大小。',
  PLUGIN_GIT_UNAVAILABLE: '暂时无法访问插件源文件仓库，请稍后重试。',
  PLUGIN_PACKAGE_INVALID: '插件包需要有效的清单和技能，目前支持文本技能及静态资源。',
  PLUGIN_MANIFEST_NAME_MISMATCH: '插件清单的 name 必须与插件代号一致。',
  PLUGIN_REFERENCE_UNAVAILABLE: '插件运行时读取 SKILL.md。请将执行所需的本地文件内容写入正文。',
  PLUGIN_MARKET_VERSION_CHANGED: '市场版本已更新，请刷新后重新查看。',
  PLUGIN_VERSION_CHANGED: '市场版本已更新，请确认新版本后再安装。',
  SKILL_ID_TAKEN: '技能代号已被使用。',
  SKILL_WORK_CHANGED: '此代号对应的技能已更换，请刷新页面后重试。',
  SKILL_DELETE_CONFLICT: '仓库草稿已有变化，删除已取消。请刷新并核对源文件，重新保存后再删除。',
  SKILL_DELETING: '技能正在删除，暂时无法进行其他操作。请在我的技能列表中重试删除。',
  SKILL_HAS_PUBLICATION_HISTORY: '该技能曾经上架，只能归档，无法永久删除。',
  SKILL_NEVER_PUBLISHED: '未上架过的技能不能归档。',
  SKILL_SYNC_PENDING: '技能仍有 Git 同步任务，请等待同步完成后重试。',
  SKILL_STILL_PUBLISHED: '请先下架技能，再归档。',
  SKILL_STILL_INSTALLED: '技能仍有安装记录，卸载后才能删除。',
  SKILL_SOURCE_CONFLICT: '源文件已有新提交，请比较最新内容后重试。',
  SKILL_SOURCE_INVALID: '源文件或目录无效，请检查文件路径、类型和大小。',
  SKILL_GIT_UNAVAILABLE: '暂时无法访问技能源文件仓库，请稍后重试。',
  SKILL_ENTRY_INVALID: '请检查根目录是否有 SKILL.md，并在文件开头的 YAML 中填写 name 和 description。',
  SKILL_BODY_REQUIRED: '请在「源文件」的 SKILL.md 标题下补充技能说明或执行步骤，保存后重试。',
  SKILL_ENTRY_NAME_INVALID: 'SKILL.md 的 name 须为 1–64 个小写英文字母或数字，可用单个连字符分隔。',
  SKILL_ENTRY_NAME_MISMATCH: 'SKILL.md 的 name 必须与创建时填写的技能代号一致。',
  SKILL_REFERENCE_INVALID: 'SKILL.md 引用了无效的本地路径，请确认所需文件在技能目录内。',
  SKILL_MARKET_VERSION_CHANGED: '市场版本已更新，请刷新后重新查看。',
  SKILL_LATEST_VERSION_REQUIRED: '技能市场只能上架最新版本，请刷新技能详情后重试。',
  SKILL_INSTALL_REPLACEMENT_REQUIRED: '该位置已有同代号技能，请确认是否覆盖安装。',
  SKILL_INSTALL_CODE_CHANGED: '仓库中的技能代号与市场卡片不一致，请联系管理员核对来源和版本。',
  SKILL_INSTALL_REQUIRED: '请先安装技能的最新版本，再上架到市场。',
  SKILL_MARKET_CATEGORY_UNAVAILABLE: '所选技能分类已停用或不存在，请重新选择。',
  SKILL_VERSION_CHANGED: '市场版本已更新，请确认新版本后再安装。',
  MARKET_SOURCE_CONFLICT: '来源编码、名称或该市场的官方来源已存在。',
  MARKET_OFFICIAL_SOURCE_DELETE_FORBIDDEN: '官方来源不支持删除。',
  MARKET_SOURCE_IN_USE: '该来源仍在使用，无法删除或变更来源类型。',
  MARKET_REPOSITORY_HOST_UNTRUSTED: '此仓库主机尚未受信任，请联系管理员配置该主机。',
  MARKET_REPOSITORY_UNAVAILABLE: '无法读取仓库内容。请确认仓库、版本和目录可匿名访问，然后重试。',
  MARKET_REPOSITORY_RATE_LIMITED: '仓库服务的请求已达限额，请稍后重试。',
  MARKET_SOURCE_REPOSITORY_LOCKED: '该来源仍在使用，无法直接更换 Git 平台或仓库地址。',
  MARKET_SOURCE_OFFICIAL: '官方来源由平台管理。请在插件开发中发布技能或插件。',
  MARKET_OFFICIAL_SOURCE_UNCONFIGURED: '请管理员在市场来源配置中填写对应官方来源的 Git 平台和仓库地址。',
  MARKET_OFFICIAL_SOURCE_DISABLED: '对应的官方市场来源已停用，请联系管理员。',
  MARKET_GIT_UNAVAILABLE: '无法读取仓库，请检查仓库地址和读取权限。',
  MARKET_GIT_PUBLIC_REPOSITORY: '该仓库允许匿名读取，已阻止写入。请将官方来源配置为私有仓库。',
  MARKET_GIT_WRITE_UNAVAILABLE: '无法访问 Git 推送服务，请检查仓库地址和写入权限。',
  MARKET_GIT_CREDENTIAL_REQUIRED: '请在市场来源中配置该官方仓库的 Git 用户名和 Access Token。',
  MARKET_GIT_CREDENTIAL_INVALID: '服务端无法解密 Git 凭据，或远端仓库拒绝了该凭据。请检查服务端密钥、令牌和仓库权限。',
  MARKET_GIT_KEY_UNAVAILABLE: '服务端未配置市场凭据加密密钥，请联系平台管理员。',
  MARKET_SOURCE_KIND_INVALID: '请选择市场类型字典中已启用的所属市场。',
  MARKET_SOURCE_KIND_LOCKED: '该来源仍在使用，无法更改所属市场。',
  MARKET_SOURCE_KIND_MISMATCH: '请选择与卡片类型一致的市场来源。',
  MARKET_SKILL_NOT_SYNCED: '此作品尚未同步至内部仓库，请联系管理员同步市场来源。',
  MARKET_SKILL_SYNC_MANAGED: '同步管理的作品由上游确定目录，请在来源配置中同步。',
  MARKET_SKILL_EXCLUDED: '该作品已被排除，请先从排除名单移除。',
  MARKET_SYNC_BUSY: '市场来源正在同步，请等待同步完成后再试。',
  MARKET_HISTORY_UNAVAILABLE: '本地历史版本不可用，请联系管理员恢复快照后重试。',
  MARKET_STORAGE_UNAVAILABLE: '本地市场仓库不可用，请联系管理员检查存储目录和权限。',
  MARKET_SKILL_DIRECTORY_INSTALLED: '此作品已有安装。如需更改来源、目录或代号，请新建市场卡片。',
  MARKET_SNAPSHOT_CONFLICT: '此卡片已关联同一提交中的另一份作品，请联系管理员为新目录创建卡片。',
  MARKET_INSTALLATION_CHANGED: '安装记录已变更，请刷新列表后重试。',
  SYSTEM_SKILL_CLEANUP_PENDING: '旧版本目录正在清理，请稍后重新安装。',
  SYSTEM_SKILL_PATH_IN_USE: '该版本目录正在使用。请先卸载当前系统安装的版本，再安装新卡片。',
  MARKET_ITEM_PUBLISHED: '已上架的市场卡片需要先下架才能删除。',
  MARKET_ITEM_IN_USE: '仍有安装记录或待处理的 Git 同步，暂时无法删除此市场卡片。',
  MARKET_ITEM_CHANGED: '市场卡片已变更，请刷新后重试。',
  PUBLICATION_IN_PROGRESS: '同代号的作品正在发布中，请稍后再试。',
  PUBLICATION_FAILED: '发布失败，请检查作品版本和仓库配置后重试。',
  MARKET_PLUGIN_CODE_CONFLICT: '该市场来源下的插件代号已被占用，请检查已有卡片（含草稿和已下架卡片）。',
  MARKET_SKILL_CODE_CONFLICT: '该市场来源下的技能代号已被占用，请检查已有卡片（含草稿和已下架卡片）。',
  MARKET_ITEM_CONFLICT: '该来源下已有相同类型和路径的卡片。',
  DICTIONARY_VALUE_IN_USE: '已有工作目录引用该字典值，请先修改或删除相关记录。',
  WORK_DIRECTORY_TYPE_INVALID: '请选择 sys_server_dir_type 下已启用的目录类型。',
  WORK_DIRECTORY_INVALID: '工作目录无法使用，请检查路径、访问权限及仓库状态。',
  DICTIONARY_CODE_TAKEN: '编码已存在，请使用其他编码。',
  DICTIONARY_INVALID_PARENT: '请选择此字典中的一级分类。单层字典的字典值直接添加在顶层。',
  DICTIONARY_STRUCTURE_CONFLICT: '导入数据的字典结构和现有字典不一致。',
  DICTIONARY_IMPORT_CHANGED: '字典或导入内容已变化，请重新生成预览。',
  DICTIONARY_DELETE_CHANGED: '字典已有变更，请关闭弹窗后重新确认。',
  ATTACHMENT_NOT_READY: '当前执行环境无法读取选中的文件。',
  LIBRARY_EXECUTION_DISABLED: '当前执行环境尚未启用资料空间聊天。',
  LIBRARY_VERSION_CHANGED: '资料原版本已变化或不可用，请重新选择。',
  LIBRARY_CONTEXT_TOO_LARGE: '选中的资料内容超出本轮上限，请减少选中的资料。',
  LIBRARY_CONTENT_TOO_LARGE: '资料内容超过读取上限。',
  LIBRARY_FEISHU_UNAVAILABLE: '飞书授权暂时不可用，请稍后重试。',
  LIBRARY_REVISION_CONFLICT: '概览已有新版本，请刷新后重新编辑。',
  LIBRARY_SOURCE_UNAVAILABLE: '资料来源暂时不可用，请稍后重试。',
  LIBRARY_SPACE_NAME_CONFLICT: '这个存储空间下已有同名资料空间。',
  CAPABILITY_UNAVAILABLE: '当前执行环境未启用此能力。',
  STREAM_LIMIT: '当前会话订阅过多，请关闭其他窗口后重试。',
  INTERNAL_ERROR: '服务暂时无法处理请求。',
}

export function publicError(code: string, requestId: string, activeTurnId?: string) {
  return { code, message: Object.hasOwn(messages, code) ? messages[code] : '无法完成该请求。', requestId, activeTurnId }
}
