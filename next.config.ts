import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "www.rayong-oa.com", pathname: "/logo/**" },
    ],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "geolocation=(), camera=(), microphone=()",
          },
        ],
      },
    ];
  },
  async redirects() {
    return [
      { source: "/", destination: "/login", permanent: false },
      { source: "/index.html", destination: "/login", permanent: false },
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
