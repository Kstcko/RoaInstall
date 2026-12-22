import { describe, expect, it } from "vitest";
import nextConfig from "./next.config";

describe("legacy page routing", () => {
  it("serves the Login page at /login", async () => {
    const rewrites = await nextConfig.rewrites?.();

    expect(Array.isArray(rewrites)).toBe(true);
    expect(rewrites).toContainEqual({ source: "/login", destination: "/Login.html" });
    expect(rewrites).not.toContainEqual({ source: "/", destination: "/Login.html" });
  });

  it("serves the Dashboard and all-jobs pages on separate routes", async () => {
    const rewrites = await nextConfig.rewrites?.();

    expect(rewrites).toContainEqual({ source: "/install", destination: "/services.html" });
    expect(rewrites).toContainEqual({ source: "/services", destination: "/services.html" });
    expect(rewrites).toContainEqual({ source: "/report", destination: "/Report.html" });
    expect(rewrites).toContainEqual({ source: "/staff", destination: "/Staff.html" });
    expect(rewrites).toContainEqual({ source: "/profile", destination: "/Profile.html" });
    expect(rewrites).toContainEqual({ source: "/install/new", destination: "/Work.html" });
  });

  it("redirects root and direct Landing Page requests to Login before public files", async () => {
    const redirects = await nextConfig.redirects?.();
    const rewrites = await nextConfig.rewrites?.();

    expect(redirects).toContainEqual({
      source: "/",
      destination: "/login",
      permanent: false,
    });
    expect(redirects).toContainEqual({
      source: "/index.html",
      destination: "/login",
      permanent: false,
    });
    expect(rewrites).not.toContainEqual({ source: "/", destination: "/Login.html" });
  });
});

describe("security headers", () => {
  it("applies the approved headers to all routes without adding CSP or HSTS", async () => {
    const headers = await nextConfig.headers?.();

    expect(headers).toEqual([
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
    ]);
  });
});
