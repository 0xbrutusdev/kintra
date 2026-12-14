import type { NextConfig } from 'next';

const API_ORIGIN = process.env.KINTRA_API_ORIGIN ?? 'http://localhost:4000';

const config: NextConfig = {
  transpilePackages: ['@kintra/shared'],
  reactStrictMode: true,
  async rewrites() {
    // Same-origin proxy so the session cookie is first-party and never crosses origins.
    return [{ source: '/api/:path*', destination: `${API_ORIGIN}/api/:path*` }];
  },
};

export default config;
