const { withBotId } = require("botid/next/config");
const { denApiUrl } = require("./lib/den-features.ts");

/** @type {import('next').NextConfig} */
const mintlifyOrigin = "https://differentai.mintlify.dev";

const ALIAS_HOSTS = [
  "www.openworklabs.com",
  "openwork.software",
  "www.openwork.software",
  "openworkapp.com",
  "www.openworkapp.com",
  "openwork.studio",
  "www.openwork.studio",
  "openworkco.com",
  "www.openworkco.com",
  "www.openworklabs.com",
];

const nextConfig = {
  reactStrictMode: true,
  skipTrailingSlashRedirect: true,
  transpilePackages: ["@openwork/ui"],
  // Lets evals build/serve a production instance beside next dev without clobbering .next.
  distDir: process.env.LANDING_DIST_DIR || ".next",
  // Bake VERCEL_ENV at build time so the PostHog gate in app/layout.tsx
  // behaves per-deployment: on Vercel the build env matches the runtime env,
  // and local `next start` mirrors what was built.
  env: {
    VERCEL_ENV: process.env.VERCEL_ENV || "",
  },
  // Alias domains serve the same build; send them to the canonical host so
  // search and answer engines don't split citations across duplicate URLs.
  async redirects() {
    return [
      ...ALIAS_HOSTS.map((host) => ({
        source: "/:path*",
        has: [{ type: "host", value: host }],
        destination: "https://openworklabs.com/:path*",
        permanent: true,
      })),
      // Security details moved to the hosted Trust Center.
      {
        source: "/trust",
        destination: "https://trust.openworklabs.com/",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    const apiOrigin = denApiUrl();
    return [
      {
        source: "/ow/static/:path*",
        destination: "https://us-assets.i.posthog.com/static/:path*",
      },
      {
        source: "/ow/array/:path*",
        destination: "https://us-assets.i.posthog.com/array/:path*",
      },
      {
        source: "/ow/:path*",
        destination: "https://us.i.posthog.com/:path*",
      },
      {
        source: "/docs",
        destination: `${mintlifyOrigin}/docs`,
      },
      {
        source: "/docs/:match*",
        destination: `${mintlifyOrigin}/docs/:match*`,
      },
      {
        source: "/.well-known/poppy.json",
        destination: `${apiOrigin}/.well-known/poppy.json`,
      },
      {
        source: "/.well-known/oauth-protected-resource",
        destination: `${apiOrigin}/.well-known/poppy/oauth-protected-resource`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/",
        headers: [
          {
            key: "Link",
            value:
              '</docs>; rel="service-doc", </llms.txt>; rel="llms-txt", </.well-known/agent-skills/index.json>; rel="https://agentskills.io/rel/index", </.well-known/agent-skills/index.json>; rel="agent-skills", </.well-known/mcp/server-card.json>; rel="mcp-server-card", </.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"',
          },
        ],
      },
      {
        source: "/.well-known/agent-skills/index.json",
        headers: [
          { key: "Content-Type", value: "application/json" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        source: "/.well-known/mcp.json",
        headers: [
          { key: "Content-Type", value: "application/json" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        source: "/.well-known/mcp/server-card.json",
        headers: [
          { key: "Content-Type", value: "application/json" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        source: "/.well-known/agent-skills/:path*/SKILL.md",
        headers: [
          { key: "Content-Type", value: "text/markdown; charset=utf-8" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
    ];
  },
};

module.exports = withBotId(nextConfig);
