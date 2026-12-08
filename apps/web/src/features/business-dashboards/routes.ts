const dashboardRoot = '/business-dashboards'
const dashboardPath = /^\/business-dashboards(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?\/?$/

export function businessDashboardUrl(reportId?: string) {
  return reportId ? dashboardRoot + '/' + reportId : dashboardRoot
}

export function businessDashboardRoute(route: string) {
  const match = dashboardPath.exec(route.split('?')[0] ?? '')
  return match ? { reportId: match[1] } : undefined
}
