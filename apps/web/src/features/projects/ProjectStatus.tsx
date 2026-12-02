export function ProjectStatus({ error, loading, reload, label }: {
  error: string
  loading: boolean
  reload: () => void
  label: string
}) {
  if (error) return <p className="project-status" role="alert">{error} <button className="text-button" type="button" onClick={reload}>重试</button></p>
  return loading ? <p className="project-status" role="status">{label}</p> : null
}
