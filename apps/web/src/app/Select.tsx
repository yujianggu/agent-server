import type { ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'
import './select.css'

type SelectProps = Omit<ComponentProps<'select'>, 'multiple' | 'size'>

export function Select(props: SelectProps) {
  return <span className="form-select">
    <select {...props} />
    <ChevronDown size={16} aria-hidden="true" />
  </span>
}
