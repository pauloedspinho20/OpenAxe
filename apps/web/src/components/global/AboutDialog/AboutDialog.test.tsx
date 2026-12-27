// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  BUY_ME_A_COFFEE_URL,
  GITHUB_SPONSORS_URL,
  LANDING_BLOG_URL,
  LANDING_CHANGELOG_URL,
  LANDING_COMMUNITY_URL,
  LANDING_COMPATIBILITY_URL,
  LANDING_DOCS_URL,
  LANDING_DOWNLOAD_URL,
  LANDING_REPORT_BUG_URL,
  LANDING_ROADMAP_URL,
  LANDING_SUPPORT_URL,
} from '@/config/landing'
import { AboutDialog } from './AboutDialog'

describe('AboutDialog', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders donation CTAs, landing page links, and compact credits without the old Technology block', () => {
    render(<AboutDialog open onClose={vi.fn()} />)

    expect(screen.getByRole('link', { name: 'GitHub Sponsors' })).toHaveAttribute(
      'href',
      GITHUB_SPONSORS_URL,
    )
    expect(screen.getByRole('link', { name: 'Buy Me a Coffee' })).toHaveAttribute(
      'href',
      BUY_ME_A_COFFEE_URL,
    )
    expect(screen.getByRole('link', { name: 'Support page' })).toHaveAttribute(
      'href',
      LANDING_SUPPORT_URL,
    )

    const expectedLandingLinks: [RegExp, string][] = [
      [/^Download/i, LANDING_DOWNLOAD_URL],
      [/^Docs & Guides/i, LANDING_DOCS_URL],
      [/^Changelog/i, LANDING_CHANGELOG_URL],
      [/^Roadmap/i, LANDING_ROADMAP_URL],
      [/^Blog/i, LANDING_BLOG_URL],
      [/^Compatibility/i, LANDING_COMPATIBILITY_URL],
      [/^Community/i, LANDING_COMMUNITY_URL],
      [/^Report a bug/i, LANDING_REPORT_BUG_URL],
    ]
    for (const [pattern, href] of expectedLandingLinks) {
      expect(screen.getByRole('link', { name: pattern })).toHaveAttribute('href', href)
    }

    expect(screen.getByRole('link', { name: 'Neural Amp Modeler' })).toHaveAttribute(
      'href',
      'https://github.com/sdatkinson/NeuralAmpModelerCore',
    )
    expect(screen.getByRole('link', { name: 'TONE3000' })).toHaveAttribute(
      'href',
      'https://www.tone3000.com',
    )
    expect(screen.getByRole('link', { name: 'Hot Dogtor' })).toHaveAttribute(
      'href',
      'https://hotdogtor.com',
    )

    expect(screen.queryByText('Technology')).not.toBeInTheDocument()
  })
})
