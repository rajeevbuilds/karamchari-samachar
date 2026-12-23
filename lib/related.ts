type PostRef = { slug: string; sections: string[] };

const MIN_GROUP = 6;

const groupKey = (p: PostRef) => p.sections[0] ?? '';

// Picks "Read more" slugs for a post. `all` must be every published post,
// newest first, including the current one. The first `newest` picks are the
// closest matches; the other `older` picks are the posts that follow this one
// in its own section, wrapping round at the end. That wrap is what guarantees
// every post, however old, is linked from several others.
export function pickRelatedSlugs(all: PostRef[], currentSlug: string, newest = 4, older = 4): string[] {
  const current = all.find((p) => p.slug === currentSlug);
  if (!current) return all.slice(0, newest + older).map((p) => p.slug);

  const sizes = new Map<string, number>();
  for (const p of all) sizes.set(groupKey(p), (sizes.get(groupKey(p)) ?? 0) + 1);
  // Sections with only a few posts share one ring, so none is left short of links.
  const ringOf = (p: PostRef) => ((sizes.get(groupKey(p)) ?? 0) < MIN_GROUP ? '' : groupKey(p));

  const ring = all.filter((p) => ringOf(p) === ringOf(current));
  const at = ring.indexOf(current);
  const next = Array.from({ length: Math.min(older, ring.length - 1) }, (_, i) => ring[(at + 1 + i) % ring.length].slug);

  const mine = new Set(current.sections);
  const shared = (p: PostRef) => p.sections.filter((s) => mine.has(s)).length;
  const closest = all
    .filter((p) => p !== current && !next.includes(p.slug))
    .sort((a, b) => shared(b) - shared(a))
    .slice(0, newest)
    .map((p) => p.slug);

  return [...closest, ...next];
}
