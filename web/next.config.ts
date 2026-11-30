import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "www.rayong-oa.com", pathname: "/logo/**" },
    ],
  },
  async redirects() {
    return [
      { source: "/services", destination: "/install", permanent: false },
      { source: "/work", destination: "/install/new", permanent: false },
    ];
  },
};

export default nextConfig;
