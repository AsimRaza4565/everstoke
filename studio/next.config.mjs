/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: { ignoreBuildErrors: true },
  turbopack: {
    root: '.',
  },
  // lib/data.mjs reads brands.json at runtime — make sure it ships in the
  // serverless bundle when this deploys to Vercel.
  outputFileTracingIncludes: {
    '/api/overview': ['./lib/brands.json'],
  },
  async redirects() {
    // /keys and /channels consolidated into Overview (/).
    return [
      { source: '/keys', destination: '/', permanent: true },
      { source: '/channels', destination: '/', permanent: true },
    ];
  },
};

export default nextConfig;
