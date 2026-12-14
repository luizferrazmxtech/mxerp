import { baseLinks } from "@/lib/financeiro/boletos";
import { assinarLink } from "@/lib/seguranca/segredos";
import { MarketplaceError } from "./adaptador";

/**
 * Fotos de produto para marketplaces que baixam a imagem por endereço (Magalu, Amazon): link público assinado
 * (/api/marketplaces/foto/[id]/[assinatura]) no endereço do ERP visto de fora.
 */

export function linkFoto(base: string, fotoId: string) {
  return `${base.replace(/\/+$/, "")}/api/marketplaces/foto/${encodeURIComponent(fotoId)}/${assinarLink("foto-produto", fotoId)}.jpg`;
}

const https = (u: string | null | undefined) => {
  try {
    const x = new URL(u ?? "");
    return x.protocol === "https:" && !/^(localhost|127\.|10\.|192\.168\.)/.test(x.hostname) ? x.origin : null;
  } catch { return null; }
};

/**
 * Endereço https do ERP visto de fora: URL_PUBLICA do .env, a URL de redirecionamento do app, o endereço público
 * do Inter ou o da própria tela (atrás do proxy).
 */
export async function enderecoPublico(redirectUri?: string | null): Promise<string> {
  const achado = https(process.env.URL_PUBLICA?.trim()) ?? https(redirectUri) ?? https(await baseLinks().catch(() => null));
  if (achado) return achado;
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host");
    const daTela = host ? https(`${h.get("x-forwarded-proto") ?? "https"}://${host}`) : null;
    if (daTela) return daTela;
  } catch { /* fora de uma requisição */ }
  throw new MarketplaceError("Para publicar, o ERP precisa de um endereço https público (as fotos vão por ele). Publique pela tela, no endereço https do sistema");
}
