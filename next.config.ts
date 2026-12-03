import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["better-sqlite3"],
  // 開発サーバーに LAN の IP でアクセスすると Next.js 16 は JS/HMR を遮断するため、
  // 利用するオリジンをここで許可する
  allowedDevOrigins: ["192.168.68.108"],
  experimental: {
    serverActions: {
      // Server Action の本文は既定で 1MB までじゃ。参考画像をそのまま添えられるよう
      // 上げておる——localhost の単一利用ゆえ、他人に踏まれる心配は無い
      bodySizeLimit: "50mb",
    },
  },
};

export default nextConfig;
