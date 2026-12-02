import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared'
import { HitlyWordmark } from '@hitly/ui'

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: <HitlyWordmark className="text-base" trademark />,
    },
  }
}
