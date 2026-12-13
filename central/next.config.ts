import type { NextConfig } from "next";

// No build do Docker o lint e os tipos não rodam: quem confere é o GitHub em cada PR (.github/workflows/verificar.yml)
const semVerificar = process.env.MXERP_BUILD_SEM_VERIFICAR === "1";

const nextConfig: NextConfig = {
  eslint: { ignoreDuringBuilds: semVerificar },
  typescript: { ignoreBuildErrors: semVerificar },
  experimental: { serverActions: { bodySizeLimit: "5mb" } },
};

export default nextConfig;
