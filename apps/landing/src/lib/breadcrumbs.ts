/** A page's trail from the home page, for both the visible breadcrumbs and BreadcrumbList. */
export interface Crumb {
  name: string
  /** Site path; the last crumb is the current page. */
  path: string
}

/** schema.org BreadcrumbList for a trail, with absolute URLs from `site`. */
export function breadcrumbList(crumbs: readonly Crumb[], site: URL) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: crumb.name,
      item: new URL(crumb.path, site).href,
    })),
  }
}
