import type { NextConfig } from "next";

function securityHeaders() {
  const isProduction = process.env.NODE_ENV === "production";
  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    {
      key: "Content-Security-Policy",
      value: [
        "default-src 'self'",
        // React dev tooling uses eval() in development only; keep production
        // strict without it.
        isProduction
          ? "script-src 'self' 'unsafe-inline'"
          : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "object-src 'none'",
      ].join("; "),
    },
  ];
}

const nextConfig: NextConfig = {
  serverExternalPackages: ["pg"],
  poweredByHeader: false,
  typedRoutes: false,
  experimental: {
    // Keep production builds within the memory available on small CI/dev
    // machines; Next defaults to one worker per CPU, which can exhaust a
    // low-memory Windows host during static generation.
    cpus: Number(process.env.NEXT_BUILD_CPUS ?? 1),
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders() }];
  },
};

export default nextConfig;
