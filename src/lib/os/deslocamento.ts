import { prisma, type Tx } from "@/lib/db";
import { OsError } from "@/lib/os/ordens";
import { horaSP } from "@/lib/ui/format";
import { podeMexerNaOs, type UsuarioTecnico } from "@/lib/os/tecnico";
import { duracao } from "@/lib/os/trabalho";

/**
 * Deslocamento do técnico até o cliente, separado da mão de obra: "Iniciar percurso" abre um trecho e
 * "Cheguei" (ou "Iniciar trabalho") fecha. A localização vem do GPS do celular pelo navegador, só nesses
 * dois toques e se o técnico permitir; com ela, guarda os pontos de saída e de chegada e a distância em
 * linha reta (o mapa mostra a rota de verdade). Sem permissão, fica só o tempo.
 */

export type Posicao = { lat: number; lng: number; precisao?: number | null };

export type TrechoDeslocamento = {
  id: string; inicio: string; fim: string | null; motivo: string | null; iniciadoPor: string; encerradoPor: string | null;
  origem: Posicao | null; destino: Posicao | null; distanciaKm: number | null;
};
export type ResumoDeslocamento = {
  emPercurso: boolean;
  /** início do percurso aberto (ISO), para o relógio correr na tela */
  abertoDesde: string | null;
  /** ms dos percursos já encerrados */
  fechadoMs: number;
  /** soma das distâncias em linha reta conhecidas */
  km: number;
  trechos: TrechoDeslocamento[];
};

/** Distância em linha reta (fórmula de Haversine), em km. */
export function distanciaKm(a: Posicao, b: Posicao) {
  const rad = (g: number) => (g * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const km = (v: number) => `${v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;

/** Link do Google Maps com a rota de carro entre a saída e a chegada (mostra a distância pela rua). */
export function linkRota(o: Posicao, d: Posicao) {
  return `https://www.google.com/maps/dir/?api=1&origin=${o.lat},${o.lng}&destination=${d.lat},${d.lng}&travelmode=driving`;
}
export const linkPonto = (p: Posicao) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;

/** Aceita só coordenadas válidas vindas do navegador; qualquer outra coisa vira "sem localização". */
export function posicaoValida(p: unknown): Posicao | null {
  if (!p || typeof p !== "object") return null;
  const { lat, lng, precisao } = p as Record<string, unknown>;
  if (typeof lat !== "number" || typeof lng !== "number" || !isFinite(lat) || !isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  const prec = typeof precisao === "number" && isFinite(precisao) && precisao >= 0 ? Math.round(precisao) : null;
  return { lat, lng, precisao: prec };
}

const pos = (lat: number | null, lng: number | null, precisao: number | null): Posicao | null =>
  lat != null && lng != null ? { lat, lng, precisao } : null;

export async function resumoDeslocamento(osId: string, db: Tx | typeof prisma = prisma): Promise<ResumoDeslocamento> {
  const trechos = await db.osDeslocamento.findMany({ where: { osId }, orderBy: { inicio: "asc" } });
  const aberto = trechos.find((t) => !t.fim);
  return {
    emPercurso: !!aberto,
    abertoDesde: aberto ? aberto.inicio.toISOString() : null,
    fechadoMs: trechos.reduce((s, t) => s + (t.fim ? t.fim.getTime() - t.inicio.getTime() : 0), 0),
    km: trechos.reduce((s, t) => s + (t.distanciaKm ?? 0), 0),
    trechos: trechos.map((t) => ({
      id: t.id, inicio: t.inicio.toISOString(), fim: t.fim?.toISOString() ?? null, motivo: t.motivo,
      iniciadoPor: t.iniciadoPor, encerradoPor: t.encerradoPor,
      origem: pos(t.origemLat, t.origemLng, t.origemPrecisao), destino: pos(t.destinoLat, t.destinoLng, t.destinoPrecisao), distanciaKm: t.distanciaKm,
    })),
  };
}

const historico = (tx: Tx, osId: string, u: { id: string; nome: string }, descricao: string) =>
  tx.osHistorico.create({ data: { osId, descricao, usuarioNome: u.nome, usuarioId: u.id } });

async function travar(tx: Tx, u: UsuarioTecnico, osId: string) {
  const [o] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "OrdemServico" WHERE id = ${osId} FOR NO KEY UPDATE`;
  if (!o) throw new OsError("OS não encontrada");
  if (!(await podeMexerNaOs(tx, u, osId))) throw new OsError("Você não é técnico desta OS nem da equipe dela");
}

/**
 * Fecha o percurso aberto (se houver) dentro de uma transação que já travou a OS. Usada pelo "Cheguei"
 * e pelo "Iniciar trabalho" (quem começa a trabalhar chegou). Devolve o texto para o histórico, ou null.
 */
export async function fecharPercursoTx(tx: Tx, u: { id: string; nome: string }, osId: string, destino: Posicao | null, motivo: string, agora: Date) {
  const aberto = await tx.osDeslocamento.findFirst({ where: { osId, fim: null } });
  if (!aberto) return null;
  const fim = agora < aberto.inicio ? aberto.inicio : agora;
  const origem = pos(aberto.origemLat, aberto.origemLng, aberto.origemPrecisao);
  const dist = origem && destino ? Math.round(distanciaKm(origem, destino) * 100) / 100 : null;
  await tx.osDeslocamento.update({ where: { id: aberto.id }, data: {
    fim, motivo, encerradoPor: u.nome,
    destinoLat: destino?.lat ?? null, destinoLng: destino?.lng ?? null, destinoPrecisao: destino?.precisao ?? null, distanciaKm: dist,
  } });
  const texto = `${motivo}: ${duracao(fim.getTime() - aberto.inicio.getTime())} de deslocamento (${horaSP(aberto.inicio)}–${horaSP(fim)})`
    + (dist != null ? ` · ${km(dist)} em linha reta` : !origem && !destino ? " · sem localização" : "");
  await historico(tx, osId, u, texto);
  return texto;
}

/**
 * Inicia o percurso. Se o trabalho estava correndo, pausa com o motivo "Deslocamento" (ex.: ir buscar material
 * ou ir para outro endereço do cliente). OS sem técnico passa a ser de quem saiu para atender.
 */
export function iniciarPercurso(u: UsuarioTecnico, osId: string, origem: Posicao | null, agora = new Date()) {
  return prisma.$transaction(async (tx) => {
    await travar(tx, u, osId);
    if (await tx.osDeslocamento.findFirst({ where: { osId, fim: null } })) throw new OsError("O percurso já está em andamento");
    const os = await tx.ordemServico.findUniqueOrThrow({ where: { id: osId }, select: { tecnicoId: true, tecnicoIds: true, tipoAtendimento: true } });
    // só visita técnica no local tem deslocamento; equipamento que veio para manutenção fica na loja
    if (os.tipoAtendimento !== "VISITA") throw new OsError("Percurso só existe em OS de visita técnica no local");
    const trabalhando = await tx.osTrabalho.findFirst({ where: { osId, fim: null } });
    if (trabalhando) {
      await tx.osTrabalho.update({ where: { id: trabalhando.id }, data: { fim: agora < trabalhando.inicio ? trabalhando.inicio : agora, motivo: "Deslocamento", encerradoPor: u.nome } });
      await historico(tx, osId, u, `Trabalho pausado (Deslocamento) · trecho ${horaSP(trabalhando.inicio)}–${horaSP(agora)}`);
    }
    const primeiro = !(await tx.osDeslocamento.count({ where: { osId } }));
    await tx.osDeslocamento.create({ data: {
      osId, inicio: agora, iniciadoPor: u.nome, iniciadoPorId: u.id,
      origemLat: origem?.lat ?? null, origemLng: origem?.lng ?? null, origemPrecisao: origem?.precisao ?? null,
    } });
    const semTecnico = !os.tecnicoId && !os.tecnicoIds.length;
    if (semTecnico) await tx.ordemServico.update({ where: { id: osId }, data: { tecnicoId: u.id, tecnicoIds: [u.id] } });
    await historico(tx, osId, u, `Percurso iniciado${origem ? "" : " (sem localização)"}`);
    if (semTecnico) await historico(tx, osId, u, `Técnico definido: ${u.nome} (saiu para atender)`);
    return { pausouTrabalho: !!trabalhando, primeiro };
  });
}

/** "Cheguei": encerra o percurso sem iniciar o trabalho. */
export function encerrarPercurso(u: UsuarioTecnico, osId: string, destino: Posicao | null, agora = new Date()) {
  return prisma.$transaction(async (tx) => {
    await travar(tx, u, osId);
    const texto = await fecharPercursoTx(tx, u, osId, destino, "Chegou", agora);
    if (!texto) throw new OsError("Nenhum percurso em andamento");
    return resumoDeslocamento(osId, tx);
  });
}

/** Iniciou o percurso sem querer: apaga o trecho aberto (fica no histórico). */
export function cancelarPercurso(u: UsuarioTecnico, osId: string, agora = new Date()) {
  return prisma.$transaction(async (tx) => {
    await travar(tx, u, osId);
    const aberto = await tx.osDeslocamento.findFirst({ where: { osId, fim: null } });
    if (!aberto) throw new OsError("Nenhum percurso em andamento");
    await tx.osDeslocamento.delete({ where: { id: aberto.id } });
    await historico(tx, osId, u, `Percurso cancelado (iniciado às ${horaSP(aberto.inicio)}, ${duracao(agora.getTime() - aberto.inicio.getTime())})`);
  });
}
