import type { NextConfig } from 'next';
const apiOrigin = (process.env.API_PROXY_TARGET || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const nextConfig: NextConfig = {
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiOrigin}/api/:path*` }];
  }
};
export default nextConfig;
