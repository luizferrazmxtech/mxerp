import { prisma } from "./db";
import { ler } from "./config";

/**
 * NFS-e das mensalidades. A Central não emite nota: pede ao MXERP da MXTECH (mesma VPS, rede interna) pelas rotas
 * /api/central/nfse do MXERP, com o CRON_SECRET dele (CLIENTE_ZERO_SEGREDO, posto pelo ./vps/mxerp.sh). A nota sai
 * pelo CNPJ e certificado da empresa escolhida, numa série própria: a numeração não se mistura com a do MXERP.
 */
export function mxerpDaCasa() {
  const slug = process.env.CLIENTE_ZERO_SLUG || "mxtech";
  const url = process.env.CLIENTE_ZERO_URL || process.env.URL_SISTEMAS_MODELO?.replace("{slug}", slug);
  const segredo = process.env.CLIENTE_ZERO_SEGREDO;
  return url && segredo ? { url: url.replace(/\/+$/, ""), segredo } : null;
}

async function chamar(caminho: string, init: RequestInit = {}) {
  const m = mxerpDaCasa();
  if (!m) throw new Error("A Central não está ligada ao MXERP da MXTECH (rode ./vps/mxerp.sh atualizar na VPS)");
  const r = await fetch(`${m.url}${caminho}`, { ...init, cache: "no-store", signal: AbortSignal.timeout(90_000), headers: { ...init.headers, authorization: `Bearer ${m.segredo}` } });
  return r;
}

export type OpcoesNfse = {
  empresas: { cnpj: string; nome: string; serieDps: number; ambiente: string; certificado: boolean }[];
  servicos: { id: string; nome: string; codigo: string | null; aliquotaIss: number | null }[];
};

export async function opcoesNfse(): Promise<OpcoesNfse> {
  const r = await chamar("/api/central/nfse");
  if (!r.ok) throw new Error(`MXERP respondeu HTTP ${r.status}${r.status === 404 ? " (atualize o MXERP da MXTECH)" : ""}`);
  return r.json();
}

/** Pede a nota de uma mensalidade e grava o resultado nela. Nunca lança: o erro fica na mensalidade. */
export async function emitirNfse(faturaId: string) {
  const f = await prisma.fatura.findUniqueOrThrow({ where: { id: faturaId }, include: { cliente: true } });
  if (f.nfseSituacao === "AUTORIZADA") return f;
  const cfg = await ler("nfse");
  let dados: { nfseSituacao: string; nfseNumero?: number | null; nfseMsg: string | null };
  try {
    if (!cfg?.empresaCnpj || !cfg.servicoId || !cfg.serie) throw new Error("Configure a nota fiscal em Configurações");
    const c = f.cliente;
    const mes = `${f.competencia.slice(5)}/${f.competencia.slice(0, 4)}`;
    const r = await chamar("/api/central/nfse", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        faturaId: f.id, empresaCnpj: cfg.empresaCnpj, servicoId: cfg.servicoId, serieDps: cfg.serie, valor: Number(f.valor), competencia: f.competencia,
        referencia: `Mensalidade do sistema MXERP ${mes}`,
        tomador: { documento: c.documento, nome: c.nome, email: c.email, telefone: c.telefone, cep: c.cep, logradouro: c.logradouro, numero: c.numero, complemento: c.complemento, bairro: c.bairro, cidade: c.cidade, uf: c.uf },
      }),
    });
    const j = (await r.json().catch(() => ({}))) as { situacao?: string; numero?: number; numeroNfse?: number | null; motivo?: string | null; erro?: string };
    if (!r.ok) throw new Error(j.erro || `MXERP respondeu HTTP ${r.status}`);
    dados = j.situacao === "AUTORIZADA"
      ? { nfseSituacao: "AUTORIZADA", nfseNumero: j.numeroNfse ?? j.numero ?? null, nfseMsg: null }
      : { nfseSituacao: "ERRO", nfseMsg: (j.motivo || "Nota recusada").slice(0, 1000) };
  } catch (e) {
    dados = { nfseSituacao: "ERRO", nfseMsg: (e instanceof Error ? e.message : String(e)).slice(0, 1000) };
  }
  return prisma.fatura.update({ where: { id: f.id }, data: { ...dados, nfseTentadaEm: new Date() } });
}

/** PDF da nota (DANFSe) de uma mensalidade com nota autorizada. */
export async function pdfNfse(faturaId: string): Promise<{ pdf: Buffer; nome: string } | null> {
  const r = await chamar(`/api/central/nfse/${encodeURIComponent(faturaId)}`);
  if (!r.ok) return null;
  const nome = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "nota-fiscal.pdf";
  return { pdf: Buffer.from(await r.arrayBuffer()), nome };
}

/**
 * Mensalidades que ainda pedem nota (cada uma é pedida automaticamente só uma vez; depois, pelo botão).
 * GERAR: as geradas desde que ligou, abertas ou pagas. PAGAR: as pagas desde que ligou.
 */
export async function faturasSemNota() {
  const cfg = await ler("nfse");
  if (!cfg?.ativo || !cfg.desde) return [];
  const desde = new Date(cfg.desde);
  return prisma.fatura.findMany({
    where: {
      nfseTentadaEm: null, cliente: { interno: false },
      ...(cfg.momento === "PAGAR" ? { situacao: "PAGA", pagaEm: { gte: new Date(cfg.desde.slice(0, 10)) } } : { situacao: { in: ["ABERTA", "PAGA"] }, createdAt: { gte: desde } }),
    },
    select: { id: true },
  });
}
