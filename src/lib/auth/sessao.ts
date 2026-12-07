import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { conferirSenha } from "./senha";
import { aoAvisoDosIrmaos, avisarIrmaos } from "@/lib/processos/irmaos";
import { conferirBloqueio, contarFalhas, limparFalhas } from "./tentativas";

export const COOKIE = "mxerp_sessao";
export const DURACAO_MS = 12 * 3600 * 1000; // um expediente; renova enquanto a pessoa usa
/** Sem atividade por 1 hora, a sessão cai (pedido do Luiz, 06/12/2026). A tela avisa 2 minutos antes. */
export const INATIVIDADE_MS = 60 * 60_000;
/** Senha conferida, falta o código do Google Authenticator: a sessão vale só para isso, por 10 minutos. */
export const PENDENTE_MS = 10 * 60_000;
/** Gravar o último uso no máximo uma vez por minuto (cada tela pede a sessão várias vezes). */
const GRAVAR_USO_MS = 60_000;

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

/**
 * Sessão nova. Sem `segundoFator` (usuário que ativou o Google Authenticator, que é opcional), ela só abre
 * /login/2fa por 10 minutos: o código do aplicativo libera o sistema em confirmarSegundoFator.
 */
export async function criarSessao(usuarioId: string, ip?: string | null, { segundoFator = false }: { segundoFator?: boolean } = {}) {
  const token = randomBytes(32).toString("base64url");
  // Sessão vencida não serve para mais nada e nunca era apagada: a tabela, lida a cada tela, só crescia (uma linha
  // por entrada no sistema, para sempre). A cada entrada saem as vencidas há mais de um dia. Se falhar, não impede
  // ninguém de entrar.
  await prisma.sessao.deleteMany({ where: { expira: { lt: new Date(Date.now() - 86400000) } } }).catch(() => {});
  await prisma.sessao.create({ data: { tokenHash: hash(token), usuarioId, ip: ip ?? null, segundoFator, expira: new Date(Date.now() + (segundoFator ? DURACAO_MS : PENDENTE_MS)) } });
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
type MemoriaSessoes = { mapa: Map<string, { id: string; usuario: UsuarioSessao; expira: number; ultimoUso: number; ate: number }>; pausaAte: number };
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

/**
 * Usuário da sessão, ou null se o token não existe, expirou, ficou 1 hora sem uso, ainda não passou pelo código do
 * Google Authenticator ou o usuário foi desativado. Renova a validade depois da metade.
 * `atividade`: a pessoa fez algo (abriu tela, gravou, mexeu na tela): marca o último uso.
 */
export async function usuarioDoToken(token: string | undefined | null, { atividade = false }: { atividade?: boolean } = {}) {
  if (!token) return null;
  const chave = hash(token);
  const agora = Date.now();
  let c = agora >= memoria.pausaAte ? memoria.mapa.get(chave) : undefined;
  // parada demais segundo a memória: confere no banco (o uso pode ter sido marcado em outro processo)
  if (c && (c.ate <= agora || c.expira <= agora || agora - c.ultimoUso > INATIVIDADE_MS)) c = undefined;
  if (!c) {
    const s = await lerSessao(chave);
    if (!s || !s.segundoFator || s.expira < new Date() || !s.usuario.ativo || !s.usuario.acessoSistema) { memoria.mapa.delete(chave); return null; }
    if (agora - s.ultimoUso.getTime() > INATIVIDADE_MS) {
      memoria.mapa.delete(chave);
      await prisma.$executeRaw`DELETE FROM "Sessao" WHERE id = ${s.id}`;
      return null;
    }
    let expira = s.expira.getTime();
    if (expira - Date.now() < DURACAO_MS / 2) {
      expira = Date.now() + DURACAO_MS;
      await prisma.sessao.update({ where: { id: s.id }, data: { expira: new Date(expira) } });
    }
    c = { id: s.id, usuario: s.usuario, expira, ultimoUso: s.ultimoUso.getTime(), ate: Date.now() + CACHE_SESSAO_MS };
    if (Date.now() >= memoria.pausaAte) {
      if (memoria.mapa.size > 2000) memoria.mapa.clear();
      memoria.mapa.set(chave, c);
    }
  }
  if (atividade && agora - c.ultimoUso > GRAVAR_USO_MS) {
    // SQL direto: gravar pelo Prisma esqueceria todas as sessões guardadas a cada minuto de cada pessoa.
    // Em UTC, como o Prisma grava e lê: o banco da VPS está no fuso de Brasília e now() numa coluna sem fuso gravava
    // a hora local, 3 horas "atrás". Na leitura seguinte a sessão parecia parada havia 3 horas e caía em minutos.
    c.ultimoUso = agora;
    await prisma.$executeRaw`UPDATE "Sessao" SET "ultimoUso" = (now() AT TIME ZONE 'UTC') WHERE id = ${c.id}`;
  }
  return c.usuario;
}

/** Sessão que conferiu a senha e espera o código do Google Authenticator (só a tela /login/2fa usa). */
export async function sessaoPendente(token: string | undefined | null) {
  if (!token) return null;
  const s = await lerSessao(hash(token));
  if (!s || s.segundoFator || s.expira < new Date() || !s.usuario.ativo || !s.usuario.acessoSistema) return null;
  return s;
}

/** Código certo: a sessão passa a valer para o sistema todo. */
export async function confirmarSegundoFator(sessaoId: string) {
  await prisma.sessao.update({ where: { id: sessaoId }, data: { segundoFator: true, ultimoUso: new Date(), expira: new Date(Date.now() + DURACAO_MS) } });
}

export async function encerrarSessao(token: string | undefined | null) {
  if (token) await prisma.sessao.deleteMany({ where: { tokenHash: hash(token) } });
  limparCacheSessoes();
}

// tentativas erradas por e-mail+ip: 5 erros bloqueiam por 15 minutos (contadas no banco: src/lib/auth/tentativas.ts)
export async function autenticar(email: string, senha: string, ip: string) {
  // o IP vem do X-Forwarded-For, que qualquer um pode trocar: o e-mail também tem um limite próprio (20 erros)
  const chaves = [{ k: `${email.toLowerCase().trim()}|${ip}`, max: 5 }, { k: `${email.toLowerCase().trim()}|*`, max: 20 }];
  await conferirBloqueio(chaves);
  const u = await prisma.usuario.findUnique({ where: { email: email.toLowerCase().trim() } });
  const ok = !!u && u.ativo && u.acessoSistema && !!u.senhaHash && (await conferirSenha(senha, u.senhaHash));
  if (!ok) {
    await contarFalhas(chaves.map((c) => c.k));
    return null;
  }
  await limparFalhas(chaves.map((c) => c.k));
  return u!;
}
