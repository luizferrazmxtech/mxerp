import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { conferirSenha } from "./senha";
import { aoAvisoDosIrmaos, avisarIrmaos } from "@/lib/processos/irmaos";

export const COOKIE = "mxerp_sessao";
export const DURACAO_MS = 12 * 3600 * 1000; // um expediente; renova enquanto a pessoa usa

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

export async function criarSessao(usuarioId: string, ip?: string | null) {
  const token = randomBytes(32).toString("base64url");
  // Sessão vencida não serve para mais nada e nunca era apagada: a tabela, lida a cada tela, só crescia (uma linha
  // por entrada no sistema, para sempre). A cada entrada saem as vencidas há mais de um dia. Se falhar, não impede
  // ninguém de entrar.
  await prisma.sessao.deleteMany({ where: { expira: { lt: new Date(Date.now() - 86400000) } } }).catch(() => {});
  await prisma.sessao.create({ data: { tokenHash: hash(token), usuarioId, ip: ip ?? null, expira: new Date(Date.now() + DURACAO_MS) } });
  return token;
}

/**
 * Cada tela pedia a mesma sessão ao banco 3 a 4 vezes (permissão de entrada, menu, empresa atual e a própria tela).
 * A sessão lida vale por alguns segundos na memória. Sair, desativar o usuário ou alterar o cadastro dele esquece
 * tudo na hora: src/lib/db.ts chama isto a cada gravação em Usuario ou Sessao, e por PAUSA_MS depois de uma
 * gravação nada é guardado (a gravação pode estar numa transação ainda não confirmada, e uma leitura feita nesse
 * meio tempo guardaria o dado antigo).
 * Fica no globalThis para a entrada (middleware) e as telas usarem a mesma memória.
 */
const CACHE_SESSAO_MS = 10_000;
const PAUSA_MS = 6_000;
type UsuarioSessao = NonNullable<Awaited<ReturnType<typeof lerSessao>>>["usuario"];
type MemoriaSessoes = { mapa: Map<string, { usuario: UsuarioSessao; expira: number; ate: number }>; pausaAte: number };
const g = globalThis as unknown as { __mxSessoes?: MemoriaSessoes };
const memoria = (g.__mxSessoes ??= { mapa: new Map(), pausaAte: 0 });
function esquecerSessoes() {
  memoria.mapa.clear();
  memoria.pausaAte = Date.now() + PAUSA_MS;
}
/** Esquece as sessões guardadas, neste processo e nos outros do mesmo cliente. */
export function limparCacheSessoes() {
  esquecerSessoes();
  avisarIrmaos("sessoes");
}
aoAvisoDosIrmaos("sessoes", esquecerSessoes);

const lerSessao = (tokenHash: string) => prisma.sessao.findUnique({ where: { tokenHash }, include: { usuario: { omit: { foto: true, senhaHash: false } } } });

/** Usuário da sessão, ou null se o token não existe, expirou ou o usuário foi desativado. Renova a validade depois da metade. */
export async function usuarioDoToken(token: string | undefined | null) {
  if (!token) return null;
  const chave = hash(token);
  const agora = Date.now();
  const c = agora >= memoria.pausaAte ? memoria.mapa.get(chave) : undefined;
  if (c && c.ate > agora && c.expira > agora) return c.usuario;
  const s = await lerSessao(chave);
  if (!s || s.expira < new Date() || !s.usuario.ativo || !s.usuario.acessoSistema) { memoria.mapa.delete(chave); return null; }
  let expira = s.expira.getTime();
  if (expira - Date.now() < DURACAO_MS / 2) {
    expira = Date.now() + DURACAO_MS;
    await prisma.sessao.update({ where: { id: s.id }, data: { expira: new Date(expira) } });
  }
  if (Date.now() >= memoria.pausaAte) {
    if (memoria.mapa.size > 2000) memoria.mapa.clear();
    memoria.mapa.set(chave, { usuario: s.usuario, expira, ate: Date.now() + CACHE_SESSAO_MS });
  }
  return s.usuario;
}

export async function encerrarSessao(token: string | undefined | null) {
  if (token) await prisma.sessao.deleteMany({ where: { tokenHash: hash(token) } });
  limparCacheSessoes();
}

// tentativas erradas por e-mail+ip: 5 erros bloqueiam por 15 minutos
const falhas = new Map<string, { n: number; ate: number }>();
const contarFalha = (k: string) => { const f = falhas.get(k); falhas.set(k, { n: (f && f.ate > Date.now() ? f.n : 0) + 1, ate: Date.now() + 15 * 60000 }); };
// com mais de um processo no cliente, o erro contado num vale nos outros (senão cada processo daria as suas 5 tentativas)
aoAvisoDosIrmaos("login-falha", (ks) => { for (const k of Array.isArray(ks) ? ks : []) contarFalha(String(k)); });
aoAvisoDosIrmaos("login-ok", (ks) => { for (const k of Array.isArray(ks) ? ks : []) falhas.delete(String(k)); });

export async function autenticar(email: string, senha: string, ip: string) {
  // o IP vem do X-Forwarded-For, que qualquer um pode trocar: o e-mail também tem um limite próprio (20 erros)
  const chaves = [{ k: `${email.toLowerCase().trim()}|${ip}`, max: 5 }, { k: `${email.toLowerCase().trim()}|*`, max: 20 }];
  for (const { k, max } of chaves) {
    const f = falhas.get(k);
    if (f && f.n >= max && f.ate > Date.now()) throw new Error("Muitas tentativas. Espere 15 minutos e tente de novo.");
  }
  const u = await prisma.usuario.findUnique({ where: { email: email.toLowerCase().trim() } });
  const ok = !!u && u.ativo && u.acessoSistema && !!u.senhaHash && (await conferirSenha(senha, u.senhaHash));
  if (!ok) {
    for (const { k } of chaves) contarFalha(k);
    avisarIrmaos("login-falha", chaves.map((c) => c.k));
    return null;
  }
  for (const { k } of chaves) falhas.delete(k);
  avisarIrmaos("login-ok", chaves.map((c) => c.k));
  return u!;
}
