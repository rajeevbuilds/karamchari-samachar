import type { MetadataRoute } from 'next';
import { getAllCirculars } from '@/lib/data';
import { SECTION_OPTIONS } from '@/lib/constants';
import { SECTION_TOOLS } from '@/lib/calculators';
import { INFO_LINKS, SITE_URL } from '@/lib/site';

// Built from the database on every request, so a newly published post is in
// the sitemap straight away (no rebuild needed).
export const dynamic = 'force-dynamic';

// Posts store IST wall-clock time ("2026-09-28 14:30:00") or just a date, so
// pin the offset explicitly instead of trusting the server's own timezone.
function toDate(iso: string | undefined): Date | undefined {
  if (!iso) return undefined;
  const withTime = iso.length > 10 ? iso.replace(' ', 'T') : `${iso}T00:00:00`;
  const d = new Date(`${withTime}+05:30`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const circulars = await getAllCirculars();
  const latest = toDate(circulars[0]?.postedAt ?? circulars[0]?.issueDate);

  const entry = (
    path: string,
    changeFrequency: MetadataRoute.Sitemap[number]['changeFrequency'],
    priority: number,
    lastModified?: Date
  ): MetadataRoute.Sitemap[number] => ({ url: `${SITE_URL}${path}`, changeFrequency, priority, lastModified });

  const toolPaths = Object.values(SECTION_TOOLS).flat().map((t) => t.href);

  // A section with no posts and no tools is an empty page; it joins the sitemap
  // by itself once it has a post.
  const sections = SECTION_OPTIONS.filter(
    (s) => SECTION_TOOLS[s.value]?.length || circulars.some((c) => c.sections.includes(s.value))
  );

  return [
    entry('/', 'hourly', 1, latest),
    entry('/circulars', 'daily', 0.8, latest),
    entry('/da-cpc-tracker', 'daily', 0.9, latest),
    entry('/dearness-allowance', 'daily', 0.9, latest),
    entry('/guides/railway-transfer', 'monthly', 0.8),
    entry('/census-2027', 'weekly', 0.8),
    entry('/census-2027/checklist', 'monthly', 0.6),
    entry('/census-2027/app-guide', 'monthly', 0.6),
    entry('/census-2027/faq', 'weekly', 0.7),
    ...sections.map((s) => entry(`/section/${s.value}`, 'daily', 0.8, latest)),
    ...toolPaths.map((p) => entry(p, 'monthly', 0.7)),
    // State pages are left out on purpose: they mostly repeat the central circulars, and
    // listing them made Google spend its visits on near-copies. They still work and are
    // linked from the site.
    ...INFO_LINKS.map((l) => entry(l.href, 'yearly', 0.3)),
    ...circulars.map((c) => entry(`/circulars/${c.slug}`, 'weekly', 0.7, toDate(c.postedAt ?? c.issueDate))),
  ];
}
