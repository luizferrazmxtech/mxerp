/**
 * Medidor de desempenho: quanto tempo o servidor leva em cada tela, por empresa, e por quanto tempo ele fica sem
 * atender ninguém (uma tarefa pesada segura todos os usuários, porque o servidor atende numa fila só).
 *
 * Só memória, zera quando o sistema reinicia. Não guarda endereço completo, busca digitada nem dado de cliente:
 * os códigos dos registros viram ":id" e o que vem depois do "?" é descartado.
 * Liga em src/instrumentation.ts; lê em /api/desempenho (./vps/mxerp.sh diagnostico) e em Configurações › Desempenho do sistema.
 */

/**
 * Limite superior (ms) de cada faixa do histograma; a última faixa é "acima do último limite". Os degraus sobem de
 * 25% em 25%, mais ou menos: "metade em até 65 ms" quer dizer que a metade real está entre 50 e 65 ms.
 */
import { aoAvisoDosIrmaos, avisarIrmaos, perguntarAosIrmaos } from "@/lib/processos/irmaos";

export const FAIXAS_MS = [
  5, 10, 15, 20, 25, 30, 40, 50, 65, 80, 100, 125, 150, 200, 250, 300, 400, 500, 650, 800,
  1000, 1300, 1600, 2000, 2500, 3200, 4000, 5000, 6500, 8000, 10000, 15000, 30000,
];

export type TipoPedido = "tela" | "navegação" | "ação" | "api" | "busca antecipada";
export type LinhaMedida = { rota: string; empresa: string; tipo: TipoPedido; n: number; totalMs: number; maxMs: number; faixas: number[]; erros: number };
export type PedidoLento = { quando: number; rota: string; empresa: string; tipo: TipoPedido; ms: number; status: number };
/** `processo` só aparece quando o cliente roda com mais de um: qual deles ficou parado (os outros seguiram atendendo). */
export type Travada = { quando: number; ms: number; processo?: number };
export type Estado = {
  desde: number;
  linhas: Map<string, LinhaMedida>;
  lentos: PedidoLento[];
  travadas: Travada[];
  pedidos: number;
  maiorTravadaMs: number;
};

/** A partir de quanto um pedido entra na lista dos últimos lentos, e uma parada do servidor na lista de travadas. */
export const LENTO_MS = 1000;
export const TRAVADA_MS = 150;
const MAX_ROTAS = 600;
const MAX_LISTA = 40;

export const novoEstado = (agora = Date.now()): Estado => ({ desde: agora, linhas: new Map(), lentos: [], travadas: [], pedidos: 0, maiorTravadaMs: 0 });

// o mesmo estado para quem mede (instrumentation) e para quem lê (rota e tela), que o Next empacota em separado
const g = globalThis as unknown as { __mxDesempenho?: Estado };
export const estado = (): Estado => (g.__mxDesempenho ??= novoEstado());
export function zerar() { g.__mxDesempenho = novoEstado(); }

/** O estado em formato que viaja entre processos (o Map vira lista). */
export type EstadoSolto = Omit<Estado, "linhas"> & { linhas: LinhaMedida[]; processo?: number };
export const soltar = (e: Estado, processo?: number): EstadoSolto => ({ ...e, linhas: [...e.linhas.values()], processo });

/**
 * Soma os números de vários processos do mesmo cliente num estado só: cada um mede os pedidos que atendeu. As
 * paradas ficam marcadas com o processo em que aconteceram, porque com mais de um os outros seguiram atendendo.
 */
export function juntarEstados(partes: EstadoSolto[]): Estado {
  const e = novoEstado(Math.min(...partes.map((p) => p.desde)));
  const varios = partes.length > 1;
  for (const p of partes) {
    e.pedidos += p.pedidos;
    if (p.maiorTravadaMs > e.maiorTravadaMs) e.maiorTravadaMs = p.maiorTravadaMs;
    for (const l of p.linhas) {
      const chave = `${l.tipo}|${l.empresa}|${l.rota}`;
      const a = e.linhas.get(chave);
      if (!a) { e.linhas.set(chave, { ...l, faixas: [...l.faixas] }); continue; }
      a.n += l.n; a.totalMs += l.totalMs; a.erros += l.erros;
      if (l.maxMs > a.maxMs) a.maxMs = l.maxMs;
      l.faixas.forEach((v, i) => { a.faixas[i] = (a.faixas[i] ?? 0) + v; });
    }
    e.lentos.push(...p.lentos);
    e.travadas.push(...p.travadas.map((t) => (varios && p.processo ? { ...t, processo: p.processo } : t)));
  }
  e.lentos = e.lentos.sort((a, b) => a.quando - b.quando).slice(-MAX_LISTA);
  e.travadas = e.travadas.sort((a, b) => a.quando - b.quando).slice(-MAX_LISTA);
  return e;
}

const esteProcesso = () => Number(process.env.MXERP_PROCESSO ?? 0) + 1;
aoAvisoDosIrmaos("medidor", () => soltar(estado(), esteProcesso()));
aoAvisoDosIrmaos("medidor-zerar", zerar);

/** Os números do cliente inteiro: os deste processo somados aos dos outros (com um processo só, é o próprio estado). */
export async function estadoDeTodos(): Promise<Estado> {
  const outros = await perguntarAosIrmaos<EstadoSolto>("medidor");
  return outros.length ? juntarEstados([soltar(estado(), esteProcesso()), ...outros]) : estado();
}

/** Recomeça a contagem em todos os processos do cliente. */
export function zerarEmTodos() {
  zerar();
  avisarIrmaos("medidor-zerar");
}

/** Endereço sem o que identifica um registro: "/vendas/cmx9…/editar?x=1" → "/vendas/:id/editar". Null = não medir. */
export function rotaDe(url: string): string | null {
  const caminho = url.split("?")[0].split("#")[0];
  if (caminho.startsWith("/_next/") || caminho === "/favicon.ico" || caminho.startsWith("/marca/") || caminho === "/api/saude" || caminho === "/api/desempenho") return null;
  const partes = caminho.split("/").map((p) => {
    if (!p) return p;
    if (/^\d+$/.test(p)) return ":n";
    // cuid, token de link público, uuid: letras e números misturados, 16 ou mais caracteres
    if (p.length >= 16 && /\d/.test(p) && /^[A-Za-z0-9_-]+$/.test(p)) return ":id";
    if (p.length >= 24 && /^[A-Za-z0-9_-]+$/.test(p)) return ":id";
    return p.length > 40 ? ":id" : p;
  });
  return partes.join("/") || "/";
}

/** Que tipo de pedido é, pelos cabeçalhos que o navegador manda. */
export function tipoDe(metodo: string, rota: string, cabecalhos: Record<string, string | string[] | undefined>): TipoPedido {
  if (rota.startsWith("/api/")) return "api";
  if (cabecalhos["next-action"]) return "ação";
  if (cabecalhos["next-router-prefetch"]) return "busca antecipada";
  if (cabecalhos["rsc"]) return "navegação";
  return metodo === "GET" || metodo === "HEAD" ? "tela" : "ação";
}

/** Empresa selecionada (cookie mxerp_loja); "" = a primeira (padrão). */
export function empresaDoCookie(cookie: string | undefined): string {
  const m = /(?:^|;\s*)mxerp_loja=([^;]+)/.exec(cookie ?? "");
  return m ? decodeURIComponent(m[1]).slice(0, 40) : "";
}

export function registrar(e: Estado, p: { rota: string; empresa: string; tipo: TipoPedido; ms: number; status: number; quando?: number }) {
  e.pedidos++;
  const chave = `${p.tipo}|${p.empresa}|${p.rota}`;
  let l = e.linhas.get(chave);
  if (!l) {
    // endereços demais (robô varrendo o site): junta o resto numa linha só, para a memória não crescer
    if (e.linhas.size >= MAX_ROTAS) {
      const resto = `${p.tipo}|${p.empresa}|(outras)`;
      l = e.linhas.get(resto);
      if (!l) e.linhas.set(resto, (l = { rota: "(outras)", empresa: p.empresa, tipo: p.tipo, n: 0, totalMs: 0, maxMs: 0, faixas: new Array(FAIXAS_MS.length + 1).fill(0), erros: 0 }));
    } else {
      e.linhas.set(chave, (l = { rota: p.rota, empresa: p.empresa, tipo: p.tipo, n: 0, totalMs: 0, maxMs: 0, faixas: new Array(FAIXAS_MS.length + 1).fill(0), erros: 0 }));
    }
  }
  l.n++;
  l.totalMs += p.ms;
  if (p.ms > l.maxMs) l.maxMs = p.ms;
  if (p.status >= 500) l.erros++;
  let i = 0;
  while (i < FAIXAS_MS.length && p.ms > FAIXAS_MS[i]) i++;
  l.faixas[i]++;
  if (p.ms >= LENTO_MS) {
    e.lentos.push({ quando: p.quando ?? Date.now(), rota: p.rota, empresa: p.empresa, tipo: p.tipo, ms: Math.round(p.ms), status: p.status });
    if (e.lentos.length > MAX_LISTA) e.lentos.shift();
  }
}

export function registrarTravada(e: Estado, ms: number, quando = Date.now()) {
  if (ms > e.maiorTravadaMs) e.maiorTravadaMs = ms;
  if (ms < TRAVADA_MS) return;
  e.travadas.push({ quando, ms: Math.round(ms) });
  if (e.travadas.length > MAX_LISTA) e.travadas.shift();
}

/** Tempo abaixo do qual ficaram `parte` (0 a 1) dos pedidos, pelo histograma (limite de cima da faixa). */
export function percentil(l: Pick<LinhaMedida, "faixas" | "n" | "maxMs">, parte: number): number {
  if (!l.n) return 0;
  const alvo = Math.ceil(l.n * parte);
  let soma = 0;
  for (let i = 0; i < l.faixas.length; i++) {
    soma += l.faixas[i];
    if (soma >= alvo) return i < FAIXAS_MS.length ? Math.min(FAIXAS_MS[i], Math.round(l.maxMs)) : Math.round(l.maxMs);
  }
  return Math.round(l.maxMs);
}

export type Resumo = {
  desde: string; minutos: number; pedidos: number; maiorTravadaMs: number;
  linhas: { rota: string; empresa: string; tipo: TipoPedido; n: number; mediaMs: number; p50: number; p95: number; maxMs: number; totalS: number; erros: number }[];
  lentos: PedidoLento[]; travadas: Travada[];
};

/** O que mais pesou (pela soma do tempo), com nome de empresa no lugar do código. */
export function resumir(e: Estado, nomes: Map<string, string> = new Map(), quantas = 40, agora = Date.now()): Resumo {
  const nome = (id: string) => (id ? nomes.get(id) ?? id.slice(0, 8) : nomes.get("") ?? "(padrão)");
  const linhas = [...e.linhas.values()].sort((a, b) => b.totalMs - a.totalMs).slice(0, quantas).map((l) => ({
    rota: l.rota, empresa: nome(l.empresa), tipo: l.tipo, n: l.n, mediaMs: Math.round(l.totalMs / l.n), p50: percentil(l, 0.5), p95: percentil(l, 0.95),
    maxMs: Math.round(l.maxMs), totalS: Math.round(l.totalMs / 100) / 10, erros: l.erros,
  }));
  return {
    desde: new Date(e.desde).toISOString(), minutos: Math.round((agora - e.desde) / 60000), pedidos: e.pedidos, maiorTravadaMs: Math.round(e.maiorTravadaMs),
    linhas, lentos: e.lentos.map((x) => ({ ...x, empresa: nome(x.empresa) })).reverse(), travadas: [...e.travadas].reverse(),
  };
}
