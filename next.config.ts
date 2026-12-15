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
      { source: "/", destination: "/login", permanent: false },
    ];
  },
  async rewrites() {
    return [
      { source: "/login", destination: "/Login.html" },
      { source: "/register", destination: "/Register.html" },
      { source: "/profile", destination: "/Profile.html" },
      { source: "/report", destination: "/Report.html" },
      { source: "/reset-password", destination: "/ResetPassword.html" },
      { source: "/install", destination: "/services.html" },
      { source: "/staff", destination: "/Staff.html" },
      { source: "/install/new", destination: "/Work.html" },
      { source: "/services", destination: "/services.html" },
      { source: "/work", destination: "/Work.html" },
    ];
  },
};

export default nextConfig;
