import type { NextConfig } from "next";

// No build do Docker (MXERP_BUILD_SEM_VERIFICAR=1) o lint e a checagem de tipos não rodam: quem confere é o GitHub
// em cada PR (.github/workflows/verificar.yml). O `npm run build` fora do Docker continua conferindo tudo.
const semVerificar = process.env.MXERP_BUILD_SEM_VERIFICAR === "1";

const nextConfig: NextConfig = {
  eslint: { ignoreDuringBuilds: semVerificar },
  typescript: { ignoreBuildErrors: semVerificar },
  // Na VPS quem comprime as respostas é o Caddy (vps/mxerp.sh põe MXERP_COMPRESSAO=proxy): ele comprime a resposta
  // inteira, e não pedaço por pedaço como o Next, e fora do processo do sistema. Medido com 60 telas: 1.672 KB → 901 KB
  // na rede e 13% menos processador no Node. Sem a variável (instalação sem Caddy na frente), o Next continua comprimindo.
  compress: process.env.MXERP_COMPRESSAO !== "proxy",
  // backups do Gestão Click passam de 10 MB: o middleware (runtime nodejs) corta o corpo no limite dele e a ação
  // recebe o formulário sem o arquivo ("Escolha o arquivo .zip"), por isso os dois limites sobem juntos
  experimental: { serverActions: { bodySizeLimit: "100mb" }, middlewareClientMaxBodySize: "100mb" },
  // geram o PDF do DANFE no servidor (pdfkit lê as fontes do próprio pacote)
  serverExternalPackages: ["pdfkit", "bwip-js"],
};

export default nextConfig;
