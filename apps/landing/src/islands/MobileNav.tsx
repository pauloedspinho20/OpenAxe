/**
 * The header's navigation below 900 px: a Menu button that opens a drawer.
 * Hydrated only at that width (`client:media`), so wide screens ship none of it.
 */
import { Drawer, HardwareButton } from '@openaxe/ui'
import { useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import styles from './MobileNav.module.css'

export interface MobileNavProps {
  items: ReadonlyArray<{ label: string; href: string; current: 'page' | boolean }>
  appUrl: string
  githubUrl: string
  supportUrl?: string
}

const noSubscription = () => () => {}

export default function MobileNav({ items, appUrl, githubUrl, supportUrl }: MobileNavProps) {
  const [open, setOpen] = useState(false)
  // The drawer goes to <body>: inside the header, whose backdrop-filter makes
  // it the containing block for `position: fixed`, it is clipped to the bar.
  // The server has no <body> to portal to, so it renders after hydration.
  const mounted = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  )
  const close = () => setOpen(false)
  const drawer = (
    <Drawer open={open} onClose={close} title="Menu" width="min(320px, 86vw)">
      {/* Close on any link, so in-page anchors (/#rooms) don't leave the drawer over the page. */}
      <nav
        id="mobile-nav"
        aria-label="Primary"
        className={styles.nav}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a')) close()
        }}
      >
        {items.map((item) => (
          <HardwareButton
            key={item.href}
            label={item.label}
            href={item.href}
            ariaCurrent={item.current || undefined}
            className={styles.item}
          />
        ))}
        {supportUrl && <HardwareButton label="Support" href={supportUrl} className={styles.item} />}
        <HardwareButton label="GitHub" href={githubUrl} target="_blank" className={styles.item} />
        <HardwareButton
          label="Open the app"
          href={appUrl}
          variant="accent"
          className={styles.item}
        />
      </nav>
    </Drawer>
  )
  return (
    <>
      <HardwareButton
        label="Menu"
        size="small"
        ariaExpanded={open}
        ariaControls="mobile-nav"
        onClick={() => setOpen(true)}
      />
      {mounted && createPortal(drawer, document.body)}
    </>
  )
}
