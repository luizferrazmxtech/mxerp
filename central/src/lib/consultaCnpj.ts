import { cnpjValido, digitos } from "./documentos";

/**
 * Dados de uma empresa pelo CNPJ para o cadastro do cliente na Central (mesma ideia do MXERP):
 * base pública da Receita pela BrasilAPI, depois CNPJ.ws, depois ReceitaWS.
 * A inscrição estadual vem do CNPJ.ws (a Central não tem certificado A1 para consultar a SEFAZ).
 */
export type DadosCnpj = {
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string;
  situacao: string;
  email: string;
  telefone: string;
  cep: string; logradouro: string; numero: string; complemento: string; bairro: string; cidade: string; uf: string;
  inscricaoEstadual: string;
  fonte: string;
  avisos: string[];
};

type Publico = Omit<DadosCnpj, "cnpj" | "avisos" | "inscricaoEstadual"> & { inscricoes?: { ie: string; uf: string; ativa: boolean }[] };

const s = (v: unknown) => (v == null ? "" : String(v).trim());
const telefone = (ddd: unknown, num: unknown) => {
  const d = digitos(s(ddd)) + digitos(s(num));
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  return d;
};
const cep = (v: unknown) => { const d = digitos(s(v)); return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : d; };
const logradouro = (tipo: unknown, nome: unknown) => {
  const t = s(tipo), n = s(nome);
  return t && !n.toUpperCase().startsWith(t.toUpperCase() + " ") ? `${t} ${n}` : n;
};
type Obj = Record<string, unknown>;

async function json(f: typeof fetch, url: string, limite: number) {
  const r = await f(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(limite), cache: "no-store" });
  if (r.status === 404) throw new Error("CNPJ não encontrado");
  if (r.status === 429) throw new Error("limite de consultas atingido");
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as Obj;
}

async function brasilApi(cnpj: string, f: typeof fetch, limite: number): Promise<Publico> {
  const j = await json(f, `https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, limite);
  return {
    fonte: "BrasilAPI", razaoSocial: s(j.razao_social), nomeFantasia: s(j.nome_fantasia), situacao: s(j.descricao_situacao_cadastral),
    email: s(j.email).toLowerCase(), telefone: telefone("", j.ddd_telefone_1),
    cep: cep(j.cep), logradouro: logradouro(j.descricao_tipo_de_logradouro, j.logradouro), numero: s(j.numero), complemento: s(j.complemento),
    bairro: s(j.bairro), cidade: s(j.municipio), uf: s(j.uf).toUpperCase(),
  };
}

async function cnpjWs(cnpj: string, f: typeof fetch, limite: number): Promise<Publico> {
  const j = await json(f, `https://publica.cnpj.ws/cnpj/${cnpj}`, limite);
  const e = (j.estabelecimento ?? {}) as Obj;
  const ies = (e.inscricoes_estaduais ?? []) as Obj[];
  return {
    fonte: "CNPJ.ws", razaoSocial: s(j.razao_social), nomeFantasia: s(e.nome_fantasia), situacao: s(e.situacao_cadastral),
    email: s(e.email).toLowerCase(), telefone: telefone(e.ddd1, e.telefone1),
    cep: cep(e.cep), logradouro: logradouro(e.tipo_logradouro, e.logradouro), numero: s(e.numero), complemento: s(e.complemento),
    bairro: s(e.bairro), cidade: s((e.cidade as Obj | undefined)?.nome), uf: s((e.estado as Obj | undefined)?.sigla).toUpperCase(),
    inscricoes: ies.map((i) => ({ ie: digitos(s(i.inscricao_estadual)), uf: s((i.estado as Obj | undefined)?.sigla).toUpperCase(), ativa: i.ativo === true })),
  };
}

async function receitaWs(cnpj: string, f: typeof fetch, limite: number): Promise<Publico> {
  const j = await json(f, `https://receitaws.com.br/v1/cnpj/${cnpj}`, limite);
  if (s(j.status) === "ERROR") throw new Error(s(j.message) || "CNPJ não encontrado");
  return {
    fonte: "ReceitaWS", razaoSocial: s(j.nome), nomeFantasia: s(j.fantasia), situacao: s(j.situacao),
    email: s(j.email).toLowerCase(), telefone: s(j.telefone).split("/")[0].trim(),
    cep: cep(j.cep), logradouro: s(j.logradouro), numero: s(j.numero), complemento: s(j.complemento),
    bairro: s(j.bairro), cidade: s(j.municipio), uf: s(j.uf).toUpperCase(),
  };
}

const NOMES = new Map<unknown, string>([[brasilApi, "BrasilAPI"], [cnpjWs, "CNPJ.ws"], [receitaWs, "ReceitaWS"]]);

export async function buscarCnpj(valor: string, deps: { fetch?: typeof fetch; limite?: number } = {}): Promise<DadosCnpj> {
  const cnpj = digitos(valor);
  if (!cnpjValido(cnpj)) throw new Error("CNPJ inválido: confira os dígitos");
  const f = deps.fetch ?? fetch;
  const limite = deps.limite ?? 8000;
  const falhas: string[] = [];
  let pub: Publico | null = null;
  for (const fonte of [brasilApi, cnpjWs, receitaWs]) {
    try {
      pub = await fonte(cnpj, f, limite);
      if (pub.razaoSocial) break;
      pub = null;
    } catch (e) {
      const m = (e as Error).name === "TimeoutError" ? "sem resposta" : (e as Error).message;
      falhas.push(`${NOMES.get(fonte)}: ${m}`);
      // a BrasilAPI é a mais completa: se ela diz que não existe, as outras também não acham
      if (m === "CNPJ não encontrado" && fonte === brasilApi) break;
    }
  }
  if (!pub) throw new Error(`Não consegui consultar o CNPJ (${falhas.join("; ") || "sem resposta"}). Preencha os dados à mão.`);

  const avisos: string[] = [];
  if (pub.situacao && pub.situacao.toUpperCase() !== "ATIVA") avisos.push(`Situação na Receita: ${pub.situacao}`);

  // inscrição estadual: só o CNPJ.ws traz; se a fonte foi outra, pergunta a ele (sem travar o cadastro se falhar)
  let ie = "";
  let ies = pub.inscricoes;
  if (ies === undefined) { try { ies = (await cnpjWs(cnpj, f, limite)).inscricoes; } catch { /* sem IE pública */ } }
  if (ies) {
    const daUf = ies.filter((i) => i.ie && (!pub.uf || i.uf === pub.uf));
    ie = daUf.find((i) => i.ativa)?.ie ?? "";
    if (!ie && daUf.length) avisos.push(`Inscrição estadual ${daUf.map((i) => i.ie).join(", ")} consta como inativa`);
  }
  const { inscricoes: _i, ...resto } = pub;
  void _i;
  return { ...resto, cnpj, inscricaoEstadual: ie, avisos };
}

/** Domínio base dos subdomínios dos clientes: central.mxtech.inf.br → mxtech.inf.br. */
export function dominioBase(...enderecos: (string | null | undefined)[]) {
  for (const e of enderecos) {
    const host = s(e).replace(/^https?:\/\//i, "").split(/[/:]/)[0].toLowerCase();
    const partes = host.split(".").filter(Boolean);
    if (partes.length >= 3) return partes.slice(1).join(".");
  }
  return "mxtech.inf.br";
}
