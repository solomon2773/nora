import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: "standalone",
  i18n: {
    locales: ["en", "es", "fr", "zh-Hans", "zh-Hant"],
    defaultLocale: "en",
    localeDetection: false,
  },
  // Older setup scripts and docs link here. Next.js applies this to every locale.
  async redirects() {
    return [{ source: "/pricing", destination: "/", permanent: true }];
  },
  turbopack: {
    root: path.resolve(process.cwd(), ".."),
  },
};

export default nextConfig;
