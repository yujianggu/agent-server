export interface PluginEntry {
  name: string
  summary: string
  endpoint?: string
}

export function localPlugin(name: unknown, description: unknown): PluginEntry {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
    throw new Error('请填写 1 到 80 个字符的插件名称。')
  }
  if (typeof description !== 'string' || !description.trim() || description.trim().length > 500) {
    throw new Error('请填写 1 到 500 个字符的插件说明。')
  }
  return { name: name.trim(), summary: description.trim() }
}

export function parseManifest(raw: string): PluginEntry {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error('无法解析清单，请选择 JSON 文件。')
  }
  if (!data || typeof data !== 'object' || !('name' in data && 'description' in data)) {
    throw new Error('清单需要包含 name 和 description 两个文本字段。')
  }
  return localPlugin(data.name, data.description)
}

export function mcpPlugin(name: string, address: string): PluginEntry {
  const url = URL.canParse(address) ? new URL(address) : null
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.href.length > 2048) {
    throw new Error('请输入有效的 HTTP 或 HTTPS 地址，地址中请勿包含账号或密码。')
  }
  return { ...localPlugin(name, '自定义 MCP 服务器'), endpoint: url.href }
}
