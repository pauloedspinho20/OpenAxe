/**
 * Scroll reveal for the marketing pages (Base.astro loads it).
 *
 * - `data-reveal`: the element fades and rises in when it scrolls into view.
 * - `data-reveal-stagger`: each child does, one after another.
 * - `data-count="40"` (optional `data-count-suffix`): the number counts up
 *   from zero when revealed. The real value is in the HTML, so no-JS
 *   visitors and crawlers read it.
 *
 * Only what is still below the fold when this runs is hidden, so nothing that
 * was already painted blinks out. With reduced motion, or without
 * IntersectionObserver, nothing changes.
 */
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches

function countUp(el: HTMLElement) {
  const target = Number(el.dataset.count)
  if (!Number.isFinite(target)) return
  const suffix = el.dataset.countSuffix ?? ''
  const start = performance.now()
  const duration = 1200
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / duration)
    const eased = 1 - Math.pow(1 - t, 3)
    el.textContent = `${Math.round(target * eased)}${suffix}`
    if (t < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

if (!reduce && 'IntersectionObserver' in window) {
  const fold = window.innerHeight
  const targets: HTMLElement[] = []

  document.querySelectorAll<HTMLElement>('[data-reveal]').forEach((el) => targets.push(el))
  document.querySelectorAll<HTMLElement>('[data-reveal-stagger]').forEach((group) => {
    Array.from(group.children).forEach((child, i) => {
      if (!(child instanceof HTMLElement)) return
      child.style.setProperty('--reveal-i', String(Math.min(i, 8)))
      targets.push(child)
    })
  })

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const el = entry.target as HTMLElement
        el.classList.add('is-revealed')
        observer.unobserve(el)
        el.querySelectorAll<HTMLElement>('[data-count]').forEach(countUp)
        if (el.dataset.count) countUp(el)
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.1 },
  )

  for (const el of targets) {
    if (el.getBoundingClientRect().top < fold) continue
    el.classList.add('reveal-pending')
    observer.observe(el)
  }
}
