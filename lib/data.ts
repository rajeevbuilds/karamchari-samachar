// The single seam between the UI and the database. Read functions
// (getAllCirculars, getCircularBySlug, getCircularsByState, getLatestDa,
// getDaHistory) never throw — if the database is unreachable or not yet
// configured, they log a warning and return empty/default data so pages
// still render (and `next build` still succeeds). Write functions used by
// the admin panel are allowed to throw; the API routes that call them turn
// those errors into proper HTTP error responses.

import mergedPosts from './merged-posts.json';
import { pickRelatedSlugs } from './related';
import type { ResultSetHeader } from 'mysql2/promise';
import { query } from './db';

export type Circular = {
  slug: string;
  title: string;
  department: string;
  states: string[]; // ["all"] for pan-India, or specific state slugs
  sections: string[]; // zero or more of SECTION_OPTIONS
  refNumber: string;
  issueDate: string; // ISO date — kept in sync with postedAt's date part, used for sorting
  postedAt?: string; // full date+time of posting (IST wall-clock), "Date of Posting" — undefined on rows saved before this column existed
  effectiveDate?: string;
  summary: string;
  pdfUrl: string | null;
  imageUrl: string | null;
  isFeatured: boolean; // marks it for the homepage "Must Read" sidebar
  viewCount: number;
  category: 'da' | 'pay' | 'transfer' | 'recruitment' | 'pension' | 'general';
  // Drafts (e.g. fresh AIRF imports) are admin-only until saved as published.
  status: 'draft' | 'published';
};

export type DaRecord = {
  effectiveFrom: string;
  percentage: number;
  ordersIssued: string;
};

export type AdminCircular = Circular & { id: number };
export type AdminDaRecord = DaRecord & { id: number };

type CircularRow = {
  id: number;
  slug: string;
  title: string;
  department: string;
  states: string;
  sections: string | null;
  ref_number: string;
  issue_date: string;
  posted_at: string | null;
  effective_date: string | null;
  summary: string;
  pdf_url: string | null;
  image_url: string | null;
  is_featured: number | boolean;
  view_count: number;
  category: Circular['category'];
  status: Circular['status'];
};

type DaRow = {
  id: number;
  effective_from: string;
  percentage: number;
  orders_issued: string;
};

function mapCircular(row: CircularRow): AdminCircular {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    department: row.department,
    states: row.states
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    sections: row.sections
      ? row.sections
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    refNumber: row.ref_number,
    issueDate: row.issue_date,
    postedAt: row.posted_at ?? undefined,
    effectiveDate: row.effective_date ?? undefined,
    summary: row.summary,
    pdfUrl: row.pdf_url,
    imageUrl: row.image_url ?? null,
    isFeatured: Boolean(row.is_featured),
    viewCount: Number(row.view_count) || 0,
    category: row.category,
    status: row.status ?? 'published',
  };
}

function mapDa(row: DaRow): AdminDaRecord {
  return {
    id: row.id,
    effectiveFrom: row.effective_from,
    percentage: row.percentage,
    ordersIssued: row.orders_issued,
  };
}

const FALLBACK_DA: DaRecord = { effectiveFrom: '', percentage: 0, ordersIssued: '' };

// mysql2 connection failures (e.g. ECONNREFUSED) often surface as an
// AggregateError with an empty top-level message — pull the useful bits
// (error code, nested errors) out so logs are actually actionable.
export function describeDbError(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    const nested = (err as { errors?: unknown[] }).errors;
    if (nested?.length) {
      return nested.map((e) => (e instanceof Error ? e.message : String(e))).join('; ');
    }
    return code ? `${err.message || err.name} (${code})` : err.message || err.name;
  }
  return String(err);
}

// ---- Reads (used by public pages — never throw) ----------------------

// Posts to show in public lists: published, and not one whose address now
// redirects to a later post (next.config.js).
const LISTED = `status = 'published' AND slug NOT IN (${Object.keys(mergedPosts)
  .map((slug) => `'${slug}'`)
  .join(', ')})`;

export async function getAllCirculars(): Promise<Circular[]> {
  try {
    const rows = await query<CircularRow[]>(
      `SELECT * FROM circulars WHERE ${LISTED} ORDER BY issue_date DESC`
    );
    return rows.map(mapCircular);
  } catch (err) {
    console.error('getAllCirculars: database query failed —', describeDbError(err));
    return [];
  }
}

export async function getCircularBySlug(slug: string): Promise<Circular | undefined> {
  try {
    const rows = await query<CircularRow[]>(
      "SELECT * FROM circulars WHERE slug = ? AND status = 'published' LIMIT 1",
      [slug]
    );
    return rows[0] ? mapCircular(rows[0]) : undefined;
  } catch (err) {
    console.error('getCircularBySlug: database query failed —', describeDbError(err));
    return undefined;
  }
}

export async function getCircularsByState(state: string): Promise<Circular[]> {
  try {
    const rows =
      state === 'central'
        ? await query<CircularRow[]>(
            `SELECT * FROM circulars WHERE ${LISTED} AND FIND_IN_SET('all', states) ORDER BY issue_date DESC`
          )
        : await query<CircularRow[]>(
            `SELECT * FROM circulars WHERE ${LISTED} AND (FIND_IN_SET('all', states) OR FIND_IN_SET(?, states)) ORDER BY issue_date DESC`,
            [state]
          );
    return rows.map(mapCircular);
  } catch (err) {
    console.error('getCircularsByState: database query failed —', describeDbError(err));
    return [];
  }
}

// Used only to build the admin "Edit" link on the public detail page —
// callers must check isAdminAuthenticated() themselves before using this.
export async function getCircularIdBySlug(slug: string): Promise<number | null> {
  try {
    const rows = await query<{ id: number }[]>('SELECT id FROM circulars WHERE slug = ? LIMIT 1', [slug]);
    return rows[0]?.id ?? null;
  } catch (err) {
    console.error('getCircularIdBySlug: database query failed —', describeDbError(err));
    return null;
  }
}

// The post pinned at the top of the 8th Pay Commission page (chosen in the post form).
// Returns undefined when nothing is pinned or the pinned post is no longer published
// in that section.
export async function getPinnedCpc8Circular(): Promise<Circular | undefined> {
  try {
    const settings = await getAllSettings();
    const id = Number(settings.cpc8_pinned_id);
    if (!Number.isInteger(id) || id <= 0) return undefined;
    const rows = await query<CircularRow[]>(
      `SELECT * FROM circulars WHERE id = ? AND ${LISTED} AND FIND_IN_SET('pay-commission', sections)`,
      [id]
    );
    return rows[0] ? mapCircular(rows[0]) : undefined;
  } catch (err) {
    console.error('getPinnedCpc8Circular: database query failed —', describeDbError(err));
    return undefined;
  }
}

export async function getCircularsBySection(section: string): Promise<Circular[]> {
  try {
    const rows = await query<CircularRow[]>(
      `SELECT * FROM circulars WHERE ${LISTED} AND FIND_IN_SET(?, sections) ORDER BY issue_date DESC`,
      [section]
    );
    return rows.map(mapCircular);
  } catch (err) {
    console.error('getCircularsBySection: database query failed —', describeDbError(err));
    return [];
  }
}

// "Read more" suggestions under a post (see lib/related.ts for how they are
// chosen). Never throws.
export async function getRelatedCirculars(current: Circular): Promise<Circular[]> {
  try {
    const all = await query<Pick<CircularRow, 'slug' | 'sections'>[]>(
      `SELECT slug, sections FROM circulars WHERE ${LISTED} ORDER BY issue_date DESC, id DESC`
    );
    const slugs = pickRelatedSlugs(
      all.map((r) => ({ slug: r.slug, sections: (r.sections ?? '').split(',').map((s) => s.trim()).filter(Boolean) })),
      current.slug
    );
    if (slugs.length === 0) return [];
    const rows = await query<CircularRow[]>(
      `SELECT * FROM circulars WHERE slug IN (${slugs.map(() => '?').join(', ')})`,
      slugs
    );
    return rows.map(mapCircular).sort((a, b) => slugs.indexOf(a.slug) - slugs.indexOf(b.slug));
  } catch (err) {
    console.error('getRelatedCirculars: database query failed —', describeDbError(err));
    return [];
  }
}

// Fire-and-forget view tracking, called from the circular detail page for
// real (non-admin) visitors only — callers must check isAdminAuthenticated()
// themselves before calling this, so the admin's own preview views while
// editing/testing don't inflate the counts.
// Swallows its own errors so a slow/unreachable database never breaks the
// page — the caller doesn't need to (and shouldn't) await/catch this.
export async function incrementViewCount(slug: string): Promise<void> {
  try {
    await query('UPDATE circulars SET view_count = view_count + 1 WHERE slug = ?', [slug]);
    await query(
      `INSERT INTO settings (key_name, value) VALUES (?, '1')
       ON DUPLICATE KEY UPDATE value = CAST(value AS UNSIGNED) + 1`,
      [TOTAL_SITE_VIEWS_KEY]
    );
  } catch (err) {
    console.error('incrementViewCount: database query failed —', describeDbError(err));
  }
  // Views by day, kept separately so the totals above never depend on it.
  try {
    await ensureDailyViewsTable();
    await query(
      `INSERT INTO daily_views (view_date, circular_id, views)
       SELECT ?, id, 1 FROM circulars WHERE slug = ?
       ON DUPLICATE KEY UPDATE views = views + 1`,
      [todayIst(), slug]
    );
  } catch (err) {
    console.error('incrementViewCount (daily): database query failed —', describeDbError(err));
  }
}

// ---- Static page views (guides that aren't `circulars` rows) --------------

// View counter for standalone pages like /census-2027 and its sub-pages,
// which aren't rows in `circulars` and so can't use incrementViewCount above.
// Keyed by path; fire-and-forget, same as incrementViewCount.
let pageViewsTableReady: Promise<void> | null = null;
function ensurePageViewsTable(): Promise<void> {
  if (!pageViewsTableReady) {
    pageViewsTableReady = query(
      `CREATE TABLE IF NOT EXISTS page_views (
         path VARCHAR(255) NOT NULL PRIMARY KEY,
         views INT NOT NULL DEFAULT 0
       )`
    )
      .then(() => undefined)
      .catch((err) => {
        pageViewsTableReady = null; // try again next time
        throw err;
      });
  }
  return pageViewsTableReady;
}

export async function incrementPageView(path: string): Promise<void> {
  try {
    await ensurePageViewsTable();
    await query(
      `INSERT INTO page_views (path, views) VALUES (?, 1)
       ON DUPLICATE KEY UPDATE views = views + 1`,
      [path]
    );
  } catch (err) {
    console.error('incrementPageView: database query failed —', describeDbError(err));
  }
}

export type PageViewRow = { path: string; views: number };

export async function getPageViews(): Promise<PageViewRow[]> {
  try {
    await ensurePageViewsTable();
    const rows = await query<{ path: string; views: number }[]>('SELECT path, views FROM page_views ORDER BY views DESC');
    return rows.map((r) => ({ path: r.path, views: Number(r.views) || 0 }));
  } catch (err) {
    console.error('getPageViews: database query failed —', describeDbError(err));
    return [];
  }
}

// ---- Views by date --------------------------------------------------------

// Today's date in India (IST, UTC+5:30) as YYYY-MM-DD, whatever the server's own timezone is.
export function todayIst(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

let dailyViewsReady: Promise<void> | null = null;
// Creates the per-day table the first time it is needed, so no SQL has to be run by hand.
function ensureDailyViewsTable(): Promise<void> {
  if (!dailyViewsReady) {
    dailyViewsReady = query(
      `CREATE TABLE IF NOT EXISTS daily_views (
         view_date DATE NOT NULL,
         circular_id INT NOT NULL,
         views INT NOT NULL DEFAULT 0,
         PRIMARY KEY (view_date, circular_id)
       )`
    )
      .then(() => undefined)
      .catch((err) => {
        dailyViewsReady = null; // try again next time
        throw err;
      });
  }
  return dailyViewsReady;
}

export type DayViews = {
  date: string;
  total: number;
  posts: { id: number; title: string; slug: string; views: number }[];
  firstDate: string | null; // the first day that has any record
  allTime: number; // the site's all-time counter
  counted: number; // views recorded by date so far, over all days
  last7: { date: string; views: number }[]; // the 7 days up to and including `date`
};

export type ViewsRange = '7d' | '1m' | '3m' | '6m' | '1y';

// First day of a period of `range` that ends on `toISO` (inclusive): 7 days,
// or 1, 3, 6, 12 calendar months back, so "1 month" ending 20 Oct starts 21 Sep.
export function rangeStart(toISO: string, range: ViewsRange): string {
  const d = new Date(`${toISO}T00:00:00Z`);
  if (range === '7d') {
    d.setUTCDate(d.getUTCDate() - 6);
    return d.toISOString().slice(0, 10);
  }
  const months = range === '1m' ? 1 : range === '3m' ? 3 : range === '6m' ? 6 : 12;
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export type RangeViews = {
  from: string;
  to: string;
  total: number;
  posts: { id: number; title: string; slug: string; views: number }[];
  firstDate: string | null;
  allTime: number;
  counted: number;
};

// All-time counter against what has been recorded by date, so the two can be reconciled.
async function getViewTotals(): Promise<{ allTime: number; counted: number }> {
  const sum = await query<{ n: number | null }[]>('SELECT COALESCE(SUM(views), 0) AS n FROM daily_views');
  return { allTime: await getTotalSiteViews(), counted: Number(sum[0]?.n ?? 0) };
}

// Views of every post from `fromISO` to `toISO`, both included.
export async function getViewsInRange(fromISO: string, toISO: string): Promise<RangeViews> {
  const empty: RangeViews = { from: fromISO, to: toISO, total: 0, posts: [], firstDate: null, allTime: 0, counted: 0 };
  try {
    await ensureDailyViewsTable();
    const posts = await query<{ id: number; title: string; slug: string; views: number }[]>(
      `SELECT c.id, c.title, c.slug, SUM(d.views) AS views
         FROM daily_views d JOIN circulars c ON c.id = d.circular_id
        WHERE d.view_date BETWEEN ? AND ?
        GROUP BY c.id, c.title, c.slug
        ORDER BY views DESC, c.id DESC`,
      [fromISO, toISO]
    );
    const first = await query<{ first: string | null }[]>('SELECT MIN(view_date) AS first FROM daily_views');
    const totals = await getViewTotals();
    return {
      ...totals,
      from: fromISO,
      to: toISO,
      total: posts.reduce((s, p) => s + Number(p.views), 0),
      posts: posts.map((p) => ({ ...p, views: Number(p.views) })),
      firstDate: first[0]?.first ? String(first[0].first).slice(0, 10) : null,
    };
  } catch (err) {
    console.error('getViewsInRange: database query failed —', describeDbError(err));
    return empty;
  }
}

export async function getViewsOnDate(dateISO: string): Promise<DayViews> {
  const empty: DayViews = { date: dateISO, total: 0, posts: [], firstDate: null, allTime: 0, counted: 0, last7: [] };
  try {
    await ensureDailyViewsTable();
    const posts = await query<{ id: number; title: string; slug: string; views: number }[]>(
      `SELECT c.id, c.title, c.slug, d.views
         FROM daily_views d JOIN circulars c ON c.id = d.circular_id
        WHERE d.view_date = ?
        ORDER BY d.views DESC, c.id DESC`,
      [dateISO]
    );
    const first = await query<{ first: string | null }[]>('SELECT MIN(view_date) AS first FROM daily_views');
    const days = await query<{ day: string; views: number }[]>(
      `SELECT view_date AS day, SUM(views) AS views FROM daily_views
        WHERE view_date BETWEEN DATE_SUB(?, INTERVAL 6 DAY) AND ? GROUP BY view_date`,
      [dateISO, dateISO]
    );
    const byDay = new Map(days.map((d) => [String(d.day).slice(0, 10), Number(d.views)]));
    const last7: DayViews['last7'] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(`${dateISO}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - i);
      const iso = d.toISOString().slice(0, 10);
      last7.push({ date: iso, views: byDay.get(iso) ?? 0 });
    }
    const totals = await getViewTotals();
    return {
      ...totals,
      date: dateISO,
      total: posts.reduce((s, p) => s + Number(p.views), 0),
      posts: posts.map((p) => ({ ...p, views: Number(p.views) })),
      firstDate: first[0]?.first ? String(first[0].first).slice(0, 10) : null,
      last7,
    };
  } catch (err) {
    console.error('getViewsOnDate: database query failed —', describeDbError(err));
    return empty;
  }
}

// Top N most-viewed circulars, for the admin "Overview" panel.
export async function getTopViewedCirculars(limit = 10): Promise<AdminCircular[]> {
  try {
    // LIMIT is a server-controlled integer (never user input), interpolated
    // directly — mysql2's prepared-statement protocol is finicky about
    // binding LIMIT/OFFSET as a placeholder.
    const rows = await query<CircularRow[]>(
      `SELECT * FROM circulars WHERE ${LISTED} ORDER BY view_count DESC LIMIT ${Number(limit) || 10}`
    );
    return rows.map(mapCircular);
  } catch (err) {
    console.error('getTopViewedCirculars: database query failed —', describeDbError(err));
    return [];
  }
}

// The newest published circulars (by date and time of posting), with their
// view counts, for the admin "Post Views" page.
export async function getRecentCirculars(limit = 3): Promise<AdminCircular[]> {
  try {
    const rows = await query<CircularRow[]>(
      `SELECT * FROM circulars WHERE ${LISTED} ORDER BY COALESCE(posted_at, issue_date) DESC, id DESC LIMIT ${Number(limit) || 3}`
    );
    return rows.map(mapCircular);
  } catch (err) {
    console.error('getRecentCirculars: database query failed —', describeDbError(err));
    return [];
  }
}

// ---- Settings (ad slot embed codes + pension-calculator constants; read
// by public pages, written only via the admin settings API) ---------------

export const SETTINGS_KEYS = [
  'ad_sidebar_1',
  'ad_sidebar_2',
  'ad_in_article',
  // Pension calculator (/calculators/pension-ops) constants — these change
  // periodically (DR twice yearly) without a redeploy, hence living here
  // rather than as a hardcoded value.
  'pension_min_floor',
  'pension_default_dr_percent',
  // Gratuity calculator (/calculators/gratuity): maximum retirement / death
  // gratuity in ₹ — revised by the government when DA crosses a threshold.
  'gratuity_ceiling',
  // Contact details shown on the Contact Us page (left empty until the admin
  // fills them in under Settings).
  'contact_email',
  'contact_whatsapp',
  // 8th Pay Commission page: short summary, milestone table (JSON, see lib/cpc8.ts),
  // the date they were last saved, and the id of the post pinned at the top.
  'cpc8_summary',
  'cpc8_timeline',
  'cpc8_updated',
  'cpc8_pinned_id',
] as const;
export type SettingKey = (typeof SETTINGS_KEYS)[number];

const SETTINGS_DEFAULTS: Record<SettingKey, string> = {
  ad_sidebar_1: '',
  ad_sidebar_2: '',
  ad_in_article: '',
  pension_min_floor: '9000',
  pension_default_dr_percent: '60',
  gratuity_ceiling: '2500000',
  contact_email: '',
  contact_whatsapp: '',
  cpc8_summary: '',
  cpc8_timeline: '',
  cpc8_updated: '',
  cpc8_pinned_id: '',
};

export async function getAllSettings(): Promise<Record<SettingKey, string>> {
  const result = { ...SETTINGS_DEFAULTS };
  try {
    const rows = await query<{ key_name: string; value: string }[]>('SELECT key_name, value FROM settings');
    const byKey = new Map(rows.map((r) => [r.key_name, r.value]));
    for (const key of SETTINGS_KEYS) {
      result[key] = byKey.get(key) ?? SETTINGS_DEFAULTS[key];
    }
    return result;
  } catch (err) {
    console.error('getAllSettings: database query failed —', describeDbError(err));
    return result;
  }
}

export async function setSetting(key: SettingKey, value: string): Promise<void> {
  await query(
    'INSERT INTO settings (key_name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
    [key, value]
  );
}

// Site-wide view counter — a single settings row, incremented alongside
// each circular's own view_count in incrementViewCount(). Reuses the
// settings table rather than a dedicated one, since this is exactly the
// small persistent counter it's for.
const TOTAL_SITE_VIEWS_KEY = 'total_site_views';

export async function getTotalSiteViews(): Promise<number> {
  try {
    const rows = await query<{ value: string }[]>(
      'SELECT value FROM settings WHERE key_name = ?',
      [TOTAL_SITE_VIEWS_KEY]
    );
    return rows[0] ? Number(rows[0].value) || 0 : 0;
  } catch (err) {
    console.error('getTotalSiteViews: database query failed —', describeDbError(err));
    return 0;
  }
}

export async function getDaHistory(): Promise<DaRecord[]> {
  try {
    const rows = await query<DaRow[]>('SELECT * FROM da_history ORDER BY effective_from DESC');
    return rows.map(mapDa);
  } catch (err) {
    console.error('getDaHistory: database query failed —', describeDbError(err));
    return [];
  }
}

export async function getLatestDa(): Promise<DaRecord> {
  const history = await getDaHistory();
  return history[0] ?? FALLBACK_DA;
}

// The DA rate the calculators start from: the latest rate in the DA history
// if there is one, otherwise the "Default DR rate" saved in admin Settings (DA
// and DR are the same rate). `found` is false only when neither is set.
export async function getDefaultDa(): Promise<{ percentage: number; found: boolean }> {
  const history = await getDaHistory();
  if (history[0]) return { percentage: history[0].percentage, found: true };
  const settings = await getAllSettings();
  const p = Number(settings.pension_default_dr_percent);
  return Number.isFinite(p) && p > 0 ? { percentage: p, found: true } : { percentage: 0, found: false };
}

// ---- Admin reads (include id; used only behind the admin auth check) -

export async function getAllCircularsAdmin(): Promise<AdminCircular[]> {
  try {
    // Drafts first, so fresh imports awaiting review sit at the top.
    const rows = await query<CircularRow[]>(
      "SELECT * FROM circulars ORDER BY status = 'draft' DESC, issue_date DESC"
    );
    return rows.map(mapCircular);
  } catch (err) {
    console.error('getAllCircularsAdmin: database query failed —', describeDbError(err));
    return [];
  }
}

export async function getAllDaHistoryAdmin(): Promise<AdminDaRecord[]> {
  try {
    const rows = await query<DaRow[]>('SELECT * FROM da_history ORDER BY effective_from DESC');
    return rows.map(mapDa);
  } catch (err) {
    console.error('getAllDaHistoryAdmin: database query failed —', describeDbError(err));
    return [];
  }
}

// ---- Writes (admin panel only — let errors bubble up to the caller) --

export type CircularWriteInput = {
  title: string;
  // Optional hand-written web address (Latin letters, digits, hyphens). Blank
  // means: new posts derive it from the title, edits keep the current one.
  slug: string;
  states: string[];
  sections: string[];
  issueDate: string;
  postedAt: string;
  summary: string;
  pdfUrl: string;
  imageUrl: string | null;
  isFeatured: boolean;
  category: Circular['category'];
  status: Circular['status'];
};

function slugify(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-+|-+$)/g, '') || 'circular';
}

// Checks every row, drafts included: getCircularBySlug only sees published
// ones, but slug is UNIQUE across the whole table.
async function uniqueSlug(text: string, ignoreId?: number): Promise<string> {
  const baseSlug = slugify(text);
  let slug = baseSlug;
  let suffix = 2;
  while (
    (
      await query<{ id: number }[]>('SELECT id FROM circulars WHERE slug = ? AND id <> ? LIMIT 1', [
        slug,
        ignoreId ?? 0,
      ])
    ).length
  ) {
    slug = `${baseSlug}-${suffix++}`;
  }
  return slug;
}

export async function createCircular(input: CircularWriteInput): Promise<number> {
  const slug = await uniqueSlug(input.slug || input.title);

  const result = await query<ResultSetHeader>(
    `INSERT INTO circulars
       (slug, title, department, states, sections, ref_number, issue_date, posted_at, effective_date, summary, pdf_url, image_url, is_featured, category, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      slug,
      input.title,
      // department is no longer collected from the admin form; the column
      // is kept for existing rows but new ones just get ''.
      '',
      input.states.join(','),
      input.sections.join(','),
      // ref_number/effective_date are retained in the schema for existing
      // rows but are no longer collected from the admin form.
      '',
      input.issueDate,
      input.postedAt,
      null,
      input.summary,
      input.pdfUrl || null,
      input.imageUrl || null,
      input.isFeatured ? 1 : 0,
      input.category,
      input.status,
    ]
  );
  return result.insertId;
}

export async function updateCircular(id: number, input: CircularWriteInput): Promise<void> {
  // department is deliberately left out of the SET list — the admin form no
  // longer collects it, and leaving it out (rather than writing '') keeps
  // whatever value an existing row already had.
  // A blank slug box leaves the existing address alone, so old links keep working.
  const slug = input.slug ? await uniqueSlug(input.slug, id) : null;
  await query(
    `UPDATE circulars
     SET slug = COALESCE(?, slug), title = ?, states = ?, sections = ?, issue_date = ?, posted_at = ?,
         summary = ?, pdf_url = ?, image_url = ?, is_featured = ?, category = ?, status = ?
     WHERE id = ?`,
    [
      slug,
      input.title,
      input.states.join(','),
      input.sections.join(','),
      input.issueDate,
      input.postedAt,
      input.summary,
      input.pdfUrl || null,
      input.imageUrl || null,
      input.isFeatured ? 1 : 0,
      input.category,
      input.status,
      id,
    ]
  );
}

export async function deleteCircular(id: number): Promise<void> {
  await query('DELETE FROM circulars WHERE id = ?', [id]);
}

// ---- AIRF import (admin only) -----------------------------------------
// Imported posts store their WordPress permalink in pdf_url, which doubles
// as the "already imported?" key.

export async function getExistingPdfUrls(urls: string[]): Promise<Set<string>> {
  if (urls.length === 0) return new Set();
  const rows = await query<{ pdf_url: string }[]>(
    `SELECT pdf_url FROM circulars WHERE pdf_url IN (${urls.map(() => '?').join(', ')})`,
    urls
  );
  return new Set(rows.map((r) => r.pdf_url));
}

export type ImportDraftInput = {
  title: string;
  issueDate: string;
  summary: string;
  sourceUrl: string;
  imageUrl: string | null;
};

// Department, category, section and states are deliberately left blank —
// the admin assigns them (the edit form requires them) before publishing.
export async function createImportedDraft(input: ImportDraftInput): Promise<number> {
  const slug = await uniqueSlug(input.title);
  const result = await query<ResultSetHeader>(
    `INSERT INTO circulars
       (slug, title, department, states, sections, ref_number, issue_date, effective_date, summary, pdf_url, image_url, is_featured, category, status)
     VALUES (?, ?, '', '', NULL, '', ?, NULL, ?, ?, ?, 0, 'general', 'draft')`,
    [slug, input.title, input.issueDate, input.summary, input.sourceUrl, input.imageUrl]
  );
  return result.insertId;
}

export type DaWriteInput = {
  effectiveFrom: string;
  percentage: number;
  ordersIssued: string;
};

export async function createDaRecord(input: DaWriteInput): Promise<number> {
  const result = await query<ResultSetHeader>(
    'INSERT INTO da_history (effective_from, percentage, orders_issued) VALUES (?, ?, ?)',
    [input.effectiveFrom, input.percentage, input.ordersIssued]
  );
  return result.insertId;
}

export async function updateDaRecord(id: number, input: DaWriteInput): Promise<void> {
  await query(
    'UPDATE da_history SET effective_from = ?, percentage = ?, orders_issued = ? WHERE id = ?',
    [input.effectiveFrom, input.percentage, input.ordersIssued, id]
  );
}

export async function deleteDaRecord(id: number): Promise<void> {
  await query('DELETE FROM da_history WHERE id = ?', [id]);
}
