/**
 * Conversa entre os processos do mesmo cliente.
 *
 * Com mais de um processo atendendo o mesmo cliente (scripts/iniciar.mjs, PROCESSOS no cliente.env), cada um tem a
 * sua memória: a sessão guardada por 10 s, as permissões, a lista de empresas, o medidor de desempenho. Quando um
 * deles esquece uma dessas memórias porque o dado mudou, os outros precisam esquecer também, senão a pessoa grava
 * uma permissão, a tela seguinte cai no outro processo e mostra o valor antigo.
 *
 * O processo que sobe os demais repassa as mensagens: `avisarIrmaos` manda para todos os outros, sem esperar;
 * `perguntarAosIrmaos` manda e junta as respostas (o medidor usa para somar os números de todos).
 *
 * Com um processo só (o padrão), nada disso liga: as funções voltam na hora sem fazer nada.
 */
type Tratador = (dados: unknown) => unknown;
type Mensagem = { mx: "irmaos"; tipo: "avisar" | "aviso" | "perguntar" | "pergunta" | "resposta" | "respostas"; nome?: string; id?: string; dados?: unknown; limiteMs?: number };
type Estado = { ligado: boolean; tratadores: Map<string, Tratador[]>; esperando: Map<string, (r: unknown[]) => void>; seq: number };

// no globalThis: a entrada (middleware), as telas e as ações são pacotes diferentes do mesmo processo
const g = globalThis as unknown as { __mxIrmaos?: Estado };
const est = () => (g.__mxIrmaos ??= { ligado: false, tratadores: new Map(), esperando: new Map(), seq: 0 });

type Canal = { send?: (m: Mensagem) => unknown; on?: (evento: "message", fn: (m: unknown) => void) => unknown; env?: Record<string, string | undefined> };
const canal = (): Canal => (typeof process === "undefined" ? {} : (process as unknown as Canal));

/** Há outros processos do mesmo cliente para avisar? (só quando quem subiu este foi o scripts/iniciar.mjs) */
export function temIrmaos() {
  const p = canal();
  return typeof p.send === "function" && typeof p.on === "function" && Number(p.env?.MXERP_PROCESSOS ?? 1) > 1;
}

function mandar(m: Mensagem) {
  try { canal().send?.(m); } catch { /* o processo de cima saiu: cada memória ainda tem a própria validade */ }
}

/** Exportada para os testes: o que este processo faz com uma mensagem que chega. */
export function receberDosIrmaos(m: unknown) {
  const msg = m as Mensagem | null;
  if (!msg || msg.mx !== "irmaos") return;
  const e = est();
  if (msg.tipo === "aviso") {
    for (const fn of e.tratadores.get(msg.nome ?? "") ?? []) {
      try { void Promise.resolve(fn(msg.dados)).catch(() => null); } catch { /* um aviso nunca derruba o processo */ }
    }
  } else if (msg.tipo === "pergunta") {
    const responder = (dados: unknown) => mandar({ mx: "irmaos", tipo: "resposta", id: msg.id, dados });
    Promise.resolve().then(async () => {
      for (const fn of e.tratadores.get(msg.nome ?? "") ?? []) { const r = await fn(msg.dados); if (r != null) return r; }
      return null;
    }).then(responder, () => responder(null));
  } else if (msg.tipo === "respostas" && msg.id) {
    e.esperando.get(msg.id)?.(Array.isArray(msg.dados) ? msg.dados : []);
  }
}

function ligar() {
  const e = est();
  if (e.ligado || !temIrmaos()) return;
  e.ligado = true;
  canal().on!("message", receberDosIrmaos);
}

/** O que este processo faz quando um irmão avisa (ou pergunta) `nome`. Chame ao carregar o módulo dono da memória. */
export function aoAvisoDosIrmaos(nome: string, fn: Tratador) {
  if (!temIrmaos()) return;
  // lista, e não um só: o mesmo módulo pode estar carregado em mais de um pacote do processo, cada um com a sua memória
  const e = est();
  e.tratadores.set(nome, [...(e.tratadores.get(nome) ?? []), fn]);
  ligar();
}

/** Avisa os outros processos do cliente, sem esperar. Sem irmãos, não faz nada. */
export function avisarIrmaos(nome: string, dados?: unknown) {
  if (!temIrmaos()) return;
  ligar();
  mandar({ mx: "irmaos", tipo: "avisar", nome, dados });
}

/** Pergunta aos outros processos e devolve o que cada um respondeu (quem não responder a tempo fica de fora). */
export function perguntarAosIrmaos<T>(nome: string, dados?: unknown, limiteMs = 1500): Promise<T[]> {
  if (!temIrmaos()) return Promise.resolve([]);
  ligar();
  const e = est();
  const id = `${process.pid}:${++e.seq}`;
  return new Promise<T[]>((resolve) => {
    const fim = (r: unknown[]) => { clearTimeout(relogio); e.esperando.delete(id); resolve(r.filter((x) => x != null) as T[]); };
    const relogio = setTimeout(() => fim([]), limiteMs + 500);
    e.esperando.set(id, fim);
    mandar({ mx: "irmaos", tipo: "perguntar", nome, id, dados, limiteMs });
  });
}
