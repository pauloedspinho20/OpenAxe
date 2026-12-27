import { Dialog, HardwareButton, Wordmark } from '@openaxe/ui'
import pkg from '../../../../package.json'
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
import styles from './AboutDialog.module.css'

export interface AboutDialogProps {
  open: boolean
  onClose: () => void
}

const EXPLORE_LINKS = [
  { label: 'Download', hint: 'Desktop app & DAW plugin', href: LANDING_DOWNLOAD_URL },
  { label: 'Docs & Guides', hint: 'Setup, rig, tabs & capture', href: LANDING_DOCS_URL },
  { label: 'Changelog', hint: "What's new in each release", href: LANDING_CHANGELOG_URL },
  { label: 'Roadmap', hint: 'Planned features & milestones', href: LANDING_ROADMAP_URL },
  { label: 'Blog', hint: 'Release notes & deep dives', href: LANDING_BLOG_URL },
  { label: 'Compatibility', hint: 'OS, browsers & DAWs', href: LANDING_COMPATIBILITY_URL },
  { label: 'Community', hint: 'Discussions & contributors', href: LANDING_COMMUNITY_URL },
  { label: 'Report a bug', hint: 'Issues & troubleshooting', href: LANDING_REPORT_BUG_URL },
] as const

export function AboutDialog({ open, onClose }: AboutDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="About OpenAxe"
      width="min(560px, 92vw)"
      mobilePresentation="sheet"
    >
      <div className={styles.body}>
        <div className={styles.hero}>
          <Wordmark version={pkg.version} />
          <p className={styles.description}>
            A free, open-source guitar and bass rig powered by Neural Amp Modeler. No accounts, no
            tracking.
          </p>
        </div>

        <section className={styles.supportCard} aria-labelledby="about-support-title">
          <div className={styles.supportHead}>
            <h3 id="about-support-title" className={styles.sectionTitle}>
              Support development
            </h3>
            <p className={styles.supportText}>
              OpenAxe is free everywhere. Donations help fund development, testing hardware, and
              releases across web, desktop, and DAW plugins.
            </p>
          </div>
          <div className={styles.supportActions}>
            <HardwareButton
              label="GitHub Sponsors"
              href={GITHUB_SPONSORS_URL}
              target="_blank"
              variant="accent"
              size="small"
            />
            <HardwareButton
              label="Buy Me a Coffee"
              href={BUY_ME_A_COFFEE_URL}
              target="_blank"
              size="small"
            />
            <HardwareButton
              label="Support page"
              href={LANDING_SUPPORT_URL}
              target="_blank"
              size="small"
            />
          </div>
        </section>

        <section className={styles.section} aria-labelledby="about-explore-title">
          <h3 id="about-explore-title" className={styles.sectionTitle}>
            OpenAxe Website
          </h3>
          <div className={styles.linkGrid}>
            {EXPLORE_LINKS.map((item) => (
              <a
                key={item.label}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.linkCard}
              >
                <span className={styles.linkLabel}>
                  {item.label} <span aria-hidden="true">↗</span>
                </span>
                <span className={styles.linkHint}>{item.hint}</span>
              </a>
            ))}
          </div>
        </section>

        <footer className={styles.credits}>
          <p className={styles.creditLine}>
            Built with{' '}
            <a
              href="https://github.com/sdatkinson/NeuralAmpModelerCore"
              target="_blank"
              rel="noopener noreferrer"
            >
              Neural Amp Modeler
            </a>{' '}
            &amp;{' '}
            <a href="https://www.tone3000.com" target="_blank" rel="noopener noreferrer">
              TONE3000
            </a>
          </p>
          <p className={styles.creditLine}>
            Made with ❤ by{' '}
            <a href="https://hotdogtor.com" target="_blank" rel="noopener noreferrer">
              Hot Dogtor
            </a>{' '}
            · 2024–2026 OpenAxe
          </p>
        </footer>
      </div>
    </Dialog>
  )
}
