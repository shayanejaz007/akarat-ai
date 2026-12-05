/** @type {import('next').NextConfig} */

// Headers applied to every response. None of these change how the app works;
// they close the defaults a browser falls back to when a site says nothing.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // microphone=(self): voice input in the AI advisor and a service request's
  // description uses the browser's speech recognition, which needs the
  // microphone. geolocation=(self): "Use my location" on a service request.
  // An empty list denies a feature to this site too, and it fails with "not
  // allowed". Other origins (embeds, iframes) still get nothing.
  { key: 'Permissions-Policy', value: 'geolocation=(self), microphone=(self), camera=(), interest-cohort=()' },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=31536000; includeSubDomains'
  }
];

const nextConfig = {
  poweredByHeader: false,

  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },

  // /, /en and /ar are route handlers now (app/route.ts, app/[lang]/route.ts)
  // that serve the application with server-rendered content and per-language
  // metadata: see lib/shell.ts. They read Akarat.dc.html from the repository
  // root, so it has to travel with those functions.
  outputFileTracingIncludes: {
    '/': ['./Akarat.dc.html'],
    '/[lang]': ['./Akarat.dc.html'],
  },

  async redirects() {
    // The bare paths are what people type, and what gets pasted into a
    // Facebook app's Privacy Policy and Data Deletion fields or an app store
    // submission — none of which know about the /en and /ar prefixes. English
    // is the default for the same reason it is the x-default in metadata: it
    // is what a reader of neither language should land on.
    return [
      // The raw template used to be served from here. Anything that indexed
      // or bookmarked it lands on the real page instead.
      { source: '/Akarat.dc.html', destination: '/', permanent: true },
      { source: '/privacy', destination: '/en/privacy', permanent: false },
      { source: '/terms', destination: '/en/terms', permanent: false },
      { source: '/data-deletion', destination: '/en/data-deletion', permanent: false },
      { source: '/support', destination: '/en/support', permanent: false }
    ];
  }
};

export default nextConfig;
