import { businessDashboardPagePath } from '@agent-server/protocol'

const dashboardRoot = '/business-dashboards'

export function businessDashboardUrl(reportId?: string) {
  return reportId ? dashboardRoot + '/' + reportId : dashboardRoot
}

export function businessDashboardRoute(route: string) {
  return businessDashboardPagePath(route.split('?')[0] ?? '')
}
