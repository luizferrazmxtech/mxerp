import type { Cliente, Plano } from "@prisma/client";
import type { ClienteForm, PlanoForm } from "@/components/FormCliente";

/** Converte os registros do Prisma (Decimal, Date) em dados simples para o formulário do navegador. */
export const clienteForm = (c: Cliente): ClienteForm => ({
  documento: c.documento, nome: c.nome, nomeFantasia: c.nomeFantasia, inscricaoEstadual: c.inscricaoEstadual, email: c.email, telefone: c.telefone,
  cep: c.cep, logradouro: c.logradouro, numero: c.numero, complemento: c.complemento, bairro: c.bairro, cidade: c.cidade, uf: c.uf,
  planoId: c.planoId, valorMensal: c.valorMensal == null ? null : Number(c.valorMensal), maxEmpresas: c.maxEmpresas, maxUsuarios: c.maxUsuarios,
  diaVencimento: c.diaVencimento, inicioCobranca: c.inicioCobranca.toISOString().slice(0, 10), observacoes: c.observacoes, emitirNota: c.emitirNota,
});

export const planosForm = (ps: Plano[]): PlanoForm[] =>
  ps.map((p) => ({ id: p.id, nome: p.nome, valorMensal: Number(p.valorMensal), maxEmpresas: p.maxEmpresas, maxUsuarios: p.maxUsuarios }));
