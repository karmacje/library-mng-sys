import type { NextConfig } from "next";

if (process.env.VERCEL && !process.env.API_URL) {
  throw new Error("API_URL is missing. Set it to the address of the FastAPI project in the Vercel settings.");
}
const apiUrl = (process.env.API_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");

const headers = [
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
];

export default {
  // `next dev` would otherwise write its own instruction files into the repository.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // Next gives up on a proxied request after 30 seconds. Reading covers may take 90.
    proxyTimeout: 120_000,
  },
  rewrites: async () => [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }],
  headers: async () => [{ source: "/:path*", headers }],
} satisfies NextConfig;
