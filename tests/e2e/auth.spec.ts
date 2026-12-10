import { expect, test, type Page } from './fixture'

const validTestPassword = 'valid-test-passphrase'
const replacementTestPassword = 'replacement-passphrase'
const confirmationTestPassword = 'confirmation-password'
const testInvitationCode = 'fake-invitation-token'
const testResetCode = 'fake-reset-token'

const members = [{ id: 'team-a', name: '工作区 A' }, { id: 'team-b', name: '工作区 B' }]
const user = { id: 'user-a', username: 'example', displayName: '账户示例' }

async function authFixture(page: Page) {
  let authenticated = false
  let workspaceId: string | null = null
  let context = 'test-session-context'
  let workspaces = members
  let inviteSubmission: unknown
  let resetSubmission: unknown
  let linkSubmission: unknown
  let ssoReturn: string | null = null
  await page.route('**/api/v1/auth/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.slice('/api/v1/auth'.length)
    const success = (data: object) => route.fulfill({ json: { success: true, data } })
    if (path === '/session') return success({
      mode: 'managed', user: authenticated ? user : null,
      workspaces: authenticated ? workspaces : [], workspaceId, ssoAvailable: true, canLinkSso: authenticated,
      context: authenticated ? context : null,
    })
    if (path === '/login') {
      if (route.request().postDataJSON().password !== validTestPassword) return route.fulfill({
        status: 401,
        json: { success: false, error: { code: 'INVALID_CREDENTIALS', message: '邮箱或密码有误', requestId: 'test' } },
      })
      authenticated = true
      return success({})
    }
    if (authenticated && ['/logout', '/workspace', '/sso/link'].includes(path)
      && route.request().headers()['x-agent-session-context'] !== context) return route.fulfill({
      status: 409,
      json: { success: false, error: { code: 'AUTH_CONTEXT_CHANGED', message: '会话已变化', requestId: 'test' } },
    })
    if (path === '/logout') {
      authenticated = false
      workspaceId = null
      return success({})
    }
    if (path === '/workspace') {
      workspaceId = route.request().postDataJSON().workspaceId
      return success({})
    }
    if (path === '/sso/start') {
      ssoReturn = url.searchParams.get('returnTo')
      authenticated = true
      workspaceId = members[0].id
      return route.fulfill({ status: 302, headers: { location: ssoReturn ?? '/' } })
    }
    if (path === '/invitations/accept') {
      inviteSubmission = route.request().postDataJSON()
      return success({})
    }
    if (path === '/password/reset') {
      resetSubmission = route.request().postDataJSON()
      return success({})
    }
    if (path === '/sso/link') {
      if (route.request().postDataJSON().password !== validTestPassword) return route.fulfill({
        status: 401,
        json: { success: false, error: { code: 'AUTH_INVALID_CREDENTIALS', message: '登录信息不正确', requestId: 'test' } },
      })
      linkSubmission = route.request().postDataJSON()
      return success({ authorizationUrl: '/login?error=sso_link' })
    }
    return route.fulfill({ status: 404 })
  })
  return {
    inviteSubmission: () => inviteSubmission,
    linkSubmission: () => linkSubmission,
    resetSubmission: () => resetSubmission,
    ssoReturn: () => ssoReturn,
    switchInAnotherTab(newContext: string, newWorkspaceId: string) { context = newContext; workspaceId = newWorkspaceId },
    expire() { authenticated = false; workspaceId = null },
    revokeWorkspace() { workspaces = members.slice(1); workspaceId = null },
  }
}

async function login(page: Page, password = validTestPassword) {
  const dialog = page.getByRole('dialog', { name: '登录 Agent Server' })
  await dialog.getByLabel('邮箱').fill('member@example.test')
  await dialog.getByLabel('密码', { exact: true }).fill(password)
  await dialog.getByRole('button', { name: '登录', exact: true }).click()
}

test('访客工作区自动打开登录弹窗，关闭后可重新登录', async ({ page }) => {
  await authFixture(page)
  const apiRequests: string[] = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/v1/')) apiRequests.push(request.method() + ' ' + pathname)
  })
  await page.goto('/projects')
  const dialog = page.getByRole('dialog', { name: '登录 Agent Server' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('link', { name: '企业 SSO 登录' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  const rail = page.getByRole('navigation', { name: '一级菜单' })
  await expect(rail.getByRole('button', { name: 'Token 用量', exact: true })).toBeVisible()
  await expect(rail.getByRole('button', { name: '用户管理', exact: true })).toHaveCount(0)
  await expect(rail.getByRole('button', { name: '账户', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await rail.getByRole('button', { name: '聊天', exact: true }).click()
  await expect(page).toHaveURL('/chat')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '登录后输入工作任务', exact: true })).toBeVisible()
  expect(new Set(apiRequests)).toEqual(new Set(['GET /api/v1/auth/session']))
})

test('访客从实验室打开 Auto Skill，登录后进入质量工单', async ({ page }) => {
  await authFixture(page)
  await page.goto('/')
  const dialog = page.getByRole('dialog', { name: '登录 Agent Server' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '实验室', exact: true }).click()
  await page.getByRole('region', { name: '实验室菜单' }).getByText('Auto Skill', { exact: true }).click()
  await expect(dialog).toBeVisible()
  await login(page)
  await page.getByRole('button', { name: '工作区 A' }).click()
  await expect(page.getByRole('heading', { name: '质量工单', exact: true })).toBeVisible()
})

test('访客关闭登录后可用首页导航浏览流程', async ({ page }) => {
  await authFixture(page)
  await page.goto('/')
  const loginDialog = page.getByRole('dialog', { name: '登录 Agent Server' })
  await expect(loginDialog).toBeVisible()
  await page.keyboard.press('Escape')
  const jump = page.getByRole('navigation', { name: '首页栏目' }).getByRole('link', { name: '流程知识' })
  await jump.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: '质量流程全景' })).toBeFocused()
  await page.getByRole('button', { name: /产品端到端质量/ }).click()
  await expect(page.getByRole('dialog', { name: '产品端到端质量' })).toBeVisible()
  await expect(loginDialog).toHaveCount(0)
})

test('业务看板旧链接在登录并选择工作区后打开原看板', async ({ page }) => {
  await authFixture(page)
  const folderId = '71'
  const reportId = '72'
  const legacyId = '4514ad72-bce1-47fb-ada6-ce9c961c63fa'
  const embedUrl = 'https://bi.example.test/embed'
  let requests = 0
  await page.route('**/api/v1/business-dashboards', route => {
    requests++
    return route.fulfill({ json: { success: true, data: { canManage: false, folders: [
      { id: folderId, name: '品质', reports: [{ id: reportId, folderId, name: '合格率', embedUrl }] },
    ] } } })
  })
  await page.route('**/api/v1/business-dashboards/reports/' + legacyId, route => route.fulfill({
    json: { success: true, data: { id: reportId } },
  }))
  await page.route(embedUrl, route => route.fulfill({ body: 'Report' }))
  await page.goto('/business-dashboards/' + legacyId)
  await expect(page.getByRole('dialog', { name: '登录 Agent Server' })).toBeVisible()
  expect(requests).toBe(0)
  await login(page)
  await page.getByRole('button', { name: '工作区 A' }).click()
  await expect(page.getByRole('heading', { name: '合格率' })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/business-dashboards/${reportId}$`))
})

test('受保护页面等待自有账号登录，工作区切换和退出清除草稿', async ({ page }) => {
  await authFixture(page)
  await page.goto('/projects')
  await expect(page.getByRole('dialog', { name: '登录 Agent Server' })).toBeVisible()
  await expect(page).toHaveURL(/\/projects$/)
  await login(page, 'invalid-test-passphrase')
  await expect(page.getByRole('alert')).toContainText('邮箱或密码有误')
  await login(page)
  await page.getByRole('button', { name: '工作区 A' }).click()
  await expect(page).toHaveURL(/\/projects$/)
  const rail = page.getByRole('navigation', { name: '一级菜单' })
  const account = rail.getByRole('button', { name: '账户', exact: true })
  await expect(account).toBeVisible()
  await expect(rail.getByRole('button', { name: '用户管理', exact: true })).toHaveCount(0)
  const chat = rail.getByRole('button', { name: '聊天', exact: true })
  await chat.click()
  const draft = page.getByRole('textbox', { name: '输入工作任务' })
  await draft.fill('工作区 A 的私有草稿')
  await account.click()
  await page.getByRole('menuitem', { name: '设置', exact: true }).click()
  await page.getByRole('dialog', { name: '账户设置' }).getByRole('button', { name: '工作区 B' }).click()
  await chat.click()
  await expect(draft).toHaveValue('')
  await draft.fill('工作区 B 的私有草稿')
  await account.click()
  await page.getByRole('menuitem', { name: '退出登录' }).click()
  await expect(page.getByRole('heading', { name: '登录 Agent Server' })).toBeVisible()
  await login(page)
  await page.getByRole('button', { name: '工作区 B' }).click()
  await chat.click()
  await expect(draft).toHaveValue('')
})

test('企业登录携带站内返回位置，外部返回地址降级到首页', async ({ page }) => {
  const auth = await authFixture(page)
  await page.goto('/login?returnTo=%2F%2Foutside.example')
  await page.getByRole('link', { name: '企业 SSO 登录' }).click()
  await expect(page.getByRole('main').getByRole('heading', { name: '数字质量超级大脑', exact: true })).toBeVisible()
  expect(auth.ssoReturn()).toBe('/')
  await page.getByRole('button', { name: '账户', exact: true }).click()
  await page.getByRole('menuitem', { name: '退出登录' }).click()
  await page.goto('/projects/pinned')
  await page.getByRole('link', { name: '企业 SSO 登录' }).click()
  await expect(page).toHaveURL(/\/projects\/pinned$/)
  expect(auth.ssoReturn()).toBe('/projects/pinned')
})

test('直接打开触发记录可在企业登录后回到原页面', async ({ page }) => {
  const auth = await authFixture(page)
  await page.goto('/intent-recognition/trigger-history')
  await page.getByRole('link', { name: '企业 SSO 登录' }).click()
  expect(auth.ssoReturn()).toBe('/intent-recognition/trigger-history')
  await expect(page.getByRole('main').getByRole('heading', { name: '触发记录', exact: true })).toBeVisible()
})

test('邀请码从地址栏移除，业务认证失效后回到登录页', async ({ page }) => {
  const auth = await authFixture(page)
  await page.goto(`/login#invite=${testInvitationCode}`)
  await expect(page.getByRole('heading', { name: '设置账号密码' })).toBeVisible()
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('新密码').fill(validTestPassword)
  await page.getByRole('button', { name: '设置密码' }).click()
  await expect(page.getByRole('dialog', { name: '登录 Agent Server' }).getByRole('status')).toContainText('现在可以登录')
  expect(auth.inviteSubmission()).toEqual({ token: testInvitationCode, password: validTestPassword })
  await login(page)
  await page.getByRole('button', { name: '工作区 A' }).click()
  await expect(page.getByRole('main').getByRole('heading', { name: '数字质量超级大脑', exact: true })).toBeVisible()
  auth.expire()
  await page.route('**/api/v1/projects', (route) => route.fulfill({
    status: 401,
    json: { success: false, error: { code: 'AUTH_REQUIRED', message: '请登录', requestId: 'test' } },
  }))
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '项目', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '登录 Agent Server' })).toBeVisible()
  await expect(page).toHaveURL(/\/projects$/)
})

test('绑定企业账号要求重新输入当前密码，失败后给出反馈', async ({ page }) => {
  const auth = await authFixture(page)
  await page.goto('/')
  await login(page)
  await page.getByRole('button', { name: '工作区 A' }).click()
  await page.getByRole('button', { name: '账户', exact: true }).click()
  await page.getByRole('menuitem', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '绑定企业账号' }).click()
  await page.getByLabel('当前密码').fill('invalid-test-passphrase')
  await page.getByRole('button', { name: '继续绑定' }).click()
  await expect(page.getByRole('alert')).toContainText('登录信息不正确')
  await page.getByLabel('当前密码').fill(validTestPassword)
  await page.getByRole('button', { name: '继续绑定' }).click()
  await expect(page.getByRole('alert')).toContainText('第三方账号绑定失败')
  expect(auth.linkSubmission()).toEqual({ password: validTestPassword })
})

test('重置密码后可登录，当前工作区撤销时提示重新选择', async ({ page }) => {
  const auth = await authFixture(page)
  await page.goto(`/login#reset=${testResetCode}`)
  await expect(page.getByRole('heading', { name: '重置密码' })).toBeVisible()
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('新密码').fill(replacementTestPassword)
  await page.getByRole('button', { name: '重置密码' }).click()
  await expect(page.getByRole('dialog', { name: '登录 Agent Server' }).getByRole('status')).toContainText('密码已重置')
  expect(auth.resetSubmission()).toEqual({ token: testResetCode, password: replacementTestPassword })
  await login(page)
  await page.getByRole('button', { name: '工作区 A' }).click()
  await expect(page.getByRole('main').getByRole('heading', { name: '数字质量超级大脑', exact: true })).toBeVisible()
  auth.revokeWorkspace()
  await page.route('**/api/v1/projects', (route) => route.fulfill({
    status: 403,
    json: { success: false, error: { code: 'AUTH_WORKSPACE_REQUIRED', message: '请选择工作区', requestId: 'test' } },
  }))
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '项目', exact: true }).click()
  await expect(page.getByRole('heading', { name: '选择工作区' })).toBeVisible()
  await expect(page.getByRole('button', { name: '工作区 A' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '工作区 B' })).toBeVisible()
})

test('旧标签页请求绑定到原会话上下文，只有切换工作区才丢弃草稿', async ({ page }) => {
  const auth = await authFixture(page)
  const attempts: (string | undefined)[] = []
  await page.route('**/api/v1/conversations', (route) => {
    attempts.push(route.request().headers()['x-agent-session-context'])
    return route.fulfill({
      status: 409,
      json: { success: false, error: { code: 'AUTH_CONTEXT_CHANGED', message: '会话已变化', requestId: 'test' } },
    })
  })
  await page.goto('/chat')
  await login(page)
  await page.getByRole('button', { name: '工作区 A' }).click()
  const draft = page.getByRole('textbox', { name: '输入工作任务' })
  const send = page.getByRole('button', { name: '发送', exact: true })
  await draft.fill('仅工作区 A 可见的草稿')
  async function sendAndWaitForSession() {
    await Promise.all([page.waitForResponse('**/api/v1/auth/session'), send.click()])
  }
  auth.switchInAnotherTab('rotated-context', members[0].id)
  await sendAndWaitForSession()
  await expect(draft).toHaveValue('仅工作区 A 可见的草稿')
  auth.switchInAnotherTab('switched-context', members[1].id)
  await sendAndWaitForSession()
  await expect(draft).toHaveValue('')
  expect(attempts).toEqual(['test-session-context', 'rotated-context'])
  await page.getByRole('button', { name: '账户', exact: true }).click()
  await page.getByRole('menuitem', { name: '设置', exact: true }).click()
  await expect(page.getByRole('button', { name: '工作区 B' })).toHaveAttribute('aria-current', 'true')
})

test('多渠道登录、绑定和解绑使用所选渠道与账号', async ({ page }) => {
  const providers = [{ providerCode: 'company', displayName: '企业账号' }, { providerCode: 'partner', displayName: '合作平台' }]
  let identities = [{ id: '51', ...providers[0]!, subject: 'member-51' }]
  let authenticated = false
  let bindingPassword = ''
  await page.route('**/api/v1/auth/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1/auth', '')
    const success = (data: object) => route.fulfill({ json: { success: true, data } })
    if (path === '/session') return success({ mode: 'managed', user: authenticated ? user : null,
      workspaces: authenticated ? members : [], workspaceId: null, ssoAvailable: true, ssoProviders: providers,
      externalIdentities: authenticated ? identities : [], canLinkSso: authenticated, canUnlinkSso: authenticated,
      context: authenticated ? 'account-context' : null })
    if (path === '/sso/partner/start') {
      authenticated = true
      return route.fulfill({ status: 302, headers: { location: '/' } })
    }
    if (request.headers()['x-agent-session-context'] !== 'account-context') return route.fulfill({ status: 409 })
    if (path === '/sso/unlink') {
      expect(request.postDataJSON()).toEqual({ id: '51', password: confirmationTestPassword })
      identities = []
      return success({})
    }
    if (path === '/sso/partner/link') {
      bindingPassword = request.postDataJSON().password
      return success({ authorizationUrl: '/' })
    }
    return route.fulfill({ status: 404 })
  })
  await page.goto('/login?error=sso_unbound')
  await expect(page.getByRole('alert')).toContainText('尚未绑定')
  await expect(page.getByRole('link', { name: '企业账号 登录' })).toBeVisible()
  await page.getByRole('link', { name: '合作平台 登录' }).click()
  await expect(page.getByText('member-51')).toBeVisible()
  await page.getByRole('button', { name: '解绑 企业账号 member-51' }).click()
  await page.getByLabel('当前密码').fill(confirmationTestPassword)
  await page.getByRole('button', { name: '确认解绑' }).click()
  await expect(page.getByText('member-51')).toHaveCount(0)
  await page.getByRole('button', { name: '绑定合作平台' }).click()
  await page.getByLabel('当前密码').fill('binding-password')
  await page.getByRole('button', { name: '继续绑定' }).click()
  await expect.poll(() => bindingPassword).toBe('binding-password')
})

test('在账户中编辑个人资料并保留工作区上下文', async ({ page }) => {
  await authFixture(page)
  await page.route('**/api/v1/auth/profile', async route => {
    expect(route.request().method()).toBe('PUT')
    expect(route.request().headers()['x-agent-session-context']).toBe('test-session-context')
    expect(route.request().postDataJSON()).toEqual({ displayName: '新名称', avatarKey: 'avatars/example.png' })
    await route.fulfill({ json: { success: true, data: {} } })
  })
  await page.goto('/projects')
  await login(page)
  await page.getByRole('button', { name: '工作区 A' }).click()
  await page.getByRole('button', { name: '账户', exact: true }).click()
  await page.getByRole('menuitem', { name: '个人资料' }).click()
  const account = page.getByRole('dialog', { name: '个人资料' })
  await account.getByRole('button', { name: '编辑个人资料' }).click()
  await account.getByLabel('显示名称').fill('新名称')
  await account.getByLabel('头像存储键').fill('avatars/example.png')
  await account.getByRole('button', { name: '保存资料' }).click()
  await expect(account.getByText('新名称', { exact: true })).toBeVisible()
  await account.getByRole('button', { name: '关闭弹窗' }).click()
  const trigger = page.getByRole('button', { name: '账户', exact: true })
  await expect(trigger).toBeFocused()
  await trigger.click()
  const menu = page.getByRole('menu', { name: '账户菜单' })
  await expect(menu.getByText('新名称', { exact: true })).toBeVisible()
  await expect(menu.getByText('工作区 A', { exact: true })).toBeVisible()
  await expect(page).toHaveURL('/projects')
})

test('账户头像打开浮层，支持键盘操作和外部点击关闭', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 480 })
  await authFixture(page)
  await page.goto('/login')
  await page.getByRole('link', { name: '企业 SSO 登录' }).click()
  const trigger = page.getByRole('button', { name: '账户', exact: true })
  const menu = page.getByRole('menu', { name: '账户菜单' })
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await trigger.press('ArrowDown')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(menu).toBeInViewport({ ratio: 1 })
  await expect(menu.getByText('账户示例', { exact: true })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: '个人资料' })).toBeFocused()
  await page.keyboard.press('End')
  await expect(menu.getByRole('menuitem', { name: '退出登录' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: '个人资料' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()

  await trigger.click()
  await expect(menu).toBeVisible()
  await trigger.click()
  await expect(menu).toBeHidden()
  await trigger.click()
  await page.mouse.click(340, 20)
  await expect(menu).toBeHidden()
  await trigger.click()
  await menu.getByRole('menuitem', { name: '帮助' }).click()
  const help = page.getByRole('dialog', { name: '账户帮助' })
  await expect(help).toContainText('联系管理员')
  await page.keyboard.press('Escape')
  await expect(help).toBeHidden()
  await expect(trigger).toBeFocused()

  await page.setViewportSize({ width: 320, height: 180 })
  await trigger.press('ArrowUp')
  const logout = menu.getByRole('menuitem', { name: '退出登录' })
  await expect(logout).toBeFocused()
  await expect(logout).toBeInViewport({ ratio: 1 })
})

test('退出登录失败在菜单中提示并允许重试', async ({ page }) => {
  await authFixture(page)
  let failLogout = true
  await page.route('**/api/v1/auth/logout', route => failLogout ? route.fulfill({
    status: 503,
    json: { success: false, error: { code: 'UNAVAILABLE', message: '会话服务暂不可用', requestId: 'test' } },
  }) : route.fallback())
  await page.goto('/login')
  await page.getByRole('link', { name: '企业 SSO 登录' }).click()
  await page.getByRole('button', { name: '账户', exact: true }).click()
  const menu = page.getByRole('menu', { name: '账户菜单' })
  const logout = menu.getByRole('menuitem', { name: '退出登录' })
  await logout.click()
  await expect(menu.getByRole('alert')).toContainText('会话服务暂不可用')
  failLogout = false
  await logout.click()
  await expect(page.getByRole('dialog', { name: '登录 Agent Server' })).toBeVisible()
})
