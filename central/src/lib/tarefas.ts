import type { Prisma } from "@prisma/client";
import { prisma } from "./db";

/** Tipos que o operador da VPS entende (vps/scripts/operador.sh). */
export const TIPOS = {
  CRIAR: "Criar sistema do cliente",
  BACKUP: "Backup agora",
  RESTAURAR: "Restaurar cópia",
  ATUALIZAR_TODOS: "Atualizar todos para a versão nova",
  SUSPENDER: "Suspender",
  REATIVAR: "Reativar",
  HORARIOS: "Mudar horários de backup",
  DOMINIO: "Mudar endereço",
} as const;
export type TipoTarefa = keyof typeof TIPOS;

export async function pedir(tipo: TipoTarefa, clienteId: string | null, parametros: Record<string, string> = {}, pedidoPor?: string) {
  // não empilha a mesma tarefa duas vezes enquanto a primeira não terminou
  const igual = await prisma.tarefa.findFirst({ where: { tipo, clienteId, situacao: { in: ["PENDENTE", "EXECUTANDO"] } } });
  if (igual && tipo !== "HORARIOS" && tipo !== "DOMINIO") return igual;
  return prisma.tarefa.create({ data: { tipo, clienteId, parametros: parametros as Prisma.InputJsonValue, pedidoPor } });
}

type TarefaVista = { id: string; tipo: string; clienteId: string | null; situacao: string; createdAt: Date };

/**
 * Tarefas com erro que dá para pedir de novo pelo botão "Tentar de novo": só a mais recente de cada tipo e cliente,
 * e só enquanto ainda faz sentido (criar só com o cliente em "criando", suspender só suspenso, reativar só ativo).
 * Restaurar fica de fora: precisa digitar a confirmação na aba Backups.
 */
export async function repetiveis(tarefas: TarefaVista[]): Promise<Set<string>> {
  const comErro = tarefas.filter((t) => t.situacao === "ERRO" && t.tipo !== "RESTAURAR");
  if (!comErro.length) return new Set();
  const ids = [...new Set(comErro.map((t) => t.clienteId).filter((x): x is string => !!x))];
  const [clientes, depois] = await Promise.all([
    prisma.cliente.findMany({ where: { id: { in: ids } }, select: { id: true, situacao: true } }),
    // pedidos mais novos do mesmo tipo e cliente (a lista da tela pode não ter todos)
    prisma.tarefa.findMany({ where: { OR: comErro.map((t) => ({ tipo: t.tipo, clienteId: t.clienteId, createdAt: { gt: t.createdAt } })) }, select: { tipo: true, clienteId: true, createdAt: true } }),
  ]);
  const sit = new Map(clientes.map((c) => [c.id, c.situacao]));
  const ok = new Set<string>();
  for (const t of comErro) {
    if (depois.some((d) => d.tipo === t.tipo && d.clienteId === t.clienteId && d.createdAt > t.createdAt)) continue;
    const s = t.clienteId ? sit.get(t.clienteId) : null;
    if (t.tipo === "CRIAR" && s !== "CRIANDO") continue;
    if (t.tipo === "SUSPENDER" && s !== "SUSPENSO" && s !== "CANCELADO") continue;
    if (t.tipo === "REATIVAR" && s !== "ATIVO") continue;
    ok.add(t.id);
  }
  return ok;
}
