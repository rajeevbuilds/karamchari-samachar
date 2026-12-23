const MERGED_FITMENT_POSTS = [
  '8th-pay-commission-fitment-factor-2-00-3-00',
  '8-18-000-minimum-pay-34-973-fitment-factor',
  '8th-cpc-1-94-fitment-factor-explained-how-18-000-basic-pay-could-become-34-973',
];

// Posts whose web address was corrected after publishing: old slug -> new slug.
const RENAMED_POSTS = {
  'railway-board-ordered-da-effective-from-ist-july-2006-know-rule-1303':
    'railway-da-63-percent-rule-1303-pay-level-wise-table-rbe-91-2026',
};

// Older posts folded into the later, fuller post on the same news: old slug -> kept slug.
const MERGED_POSTS = {
  // "DA may rise to 63%" posts from before the 28 Oct 2026 announcement.
  ...Object.fromEntries(
    [
      'da-60-63',
      '7th-pay-commission-da-60-63',
      'increase-of-dearness-allowance-is-awaited-know-how-much-it-will-be-increased',
      'july-2026-da-hike-will-central-government-employees-get-a-3-increase-after-dussehra',
      'da-hike-all-eyes-on-21st-october-cabinet-meeting-know-how-much-it-will-be-increased',
      'government-to-announce-da-on-28th-october-know-the-hike',
    ].map((slug) => [slug, 'central-government-announces-3-percent-dearness-allowance-for-central'])
  ),
  '2027-da-cpi-iw-67': 'da-dearness-allowance-january-2027-estimate-aicpi-iw-67-percent',
  'for-pensioners-how-to-submit-life-certificate-online':
    'life-certificate-jeevan-pramaan-november-2026-deadline-pensioners',
};

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Shared hosting (cPanel/CloudLinux) enforces a low per-account process
  // limit. Next's default build parallelism spawns one worker per CPU core,
  // which blows past that limit and crashes with
  // "pthread_create: Resource temporarily unavailable". Force a single
  // build worker to stay within the account's limits.
  experimental: {
    cpus: 1,
    workerThreads: false,
  },
  images: {
    // http is allowed too: WordPress (including AIRF imports) sometimes hands
    // out http:// media URLs, and next/image throws on any unlisted protocol.
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'airfindia.org',
      },
      {
        protocol: 'http',
        hostname: 'airfindia.org',
      },
      {
        protocol: 'https',
        hostname: 'www.airfindia.org',
      },
      {
        protocol: 'http',
        hostname: 'www.airfindia.org',
      },
    ],
  },
  // The site answers on both sarkarikaramchari.com and www.sarkarikaramchari.com,
  // so search engines saw every page twice. Send the www address to the main one
  // permanently (path and query string are kept). Only the exact www host matches,
  // so the main address, GoDaddy's preview address and local testing are untouched.
  async redirects() {
    return [
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'www.sarkarikaramchari.com' }],
        destination: 'https://sarkarikaramchari.com/:path*',
        permanent: true,
      },
      // Three older 8th CPC fitment-factor posts were merged into one fuller
      // post. Their addresses go to it permanently so old links, shares and
      // search results keep working.
      ...MERGED_FITMENT_POSTS.map((slug) => ({
        source: `/circulars/${slug}`,
        destination: '/circulars/8-fitment-factor-basic-pay',
        permanent: true,
      })),
      // Merged and corrected posts: old link goes to the kept one.
      ...Object.entries({ ...MERGED_POSTS, ...RENAMED_POSTS }).map(([from, to]) => ({
        source: `/circulars/${from}`,
        destination: `/circulars/${to}`,
        permanent: true,
      })),
    ];
  },
  async headers() {
    return [
      {
        // GoDaddy's hosting layer applies a blanket long-lived cache to
        // static-looking file extensions, which caught sw.js along with
        // regular content-hashed JS chunks. Unlike those, the service
        // worker script's own freshness is what lets browsers notice a
        // new deploy at all - an open tab can otherwise keep running
        // whatever JS it already loaded for as long as this cache holds,
        // even though the server has moved on. Force revalidation on
        // every request so a reload always picks up the latest version.
        source: '/sw.js',
        headers: [{ key: 'Cache-Control', value: 'no-cache' }],
      },
    ];
  },
};

module.exports = nextConfig;
