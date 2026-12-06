"use client";

import Icone from "@/components/Icone";
import Suspenso from "@/components/ui/Suspenso";
import LinkSuspenso from "@/components/ui/LinkSuspenso";
import BotaoAcao from "@/components/ui/BotaoAcao";
import BotaoExcluir from "@/components/ui/BotaoExcluir";
import { clonarCompraAcao, excluirCompraAcao } from "@/lib/compras/acoes";

/** O que o menu ⋮ precisa saber de cada compra: id, número e o endereço de "Alterar situação". */
export type DadosMenuCompra = { id: string; n: number; sit: string };

/** Menu ⋮ de cada compra da lista, montado no navegador a partir de poucos dados (como MenuOs). */
export default function MenuCompra({ c }: { c: DadosMenuCompra }) {
  return (
    <Suspenso direita classe="btn-icone" botao={<Icone nome="opcoes" size={13} />}>
      <LinkSuspenso href={c.sit} icone="atualizar">Alterar situação</LinkSuspenso>
      <LinkSuspenso href={`/financeiro?tipo=PAGAR&periodo=todos&doc=${c.id}`} icone="financeiro">Ver no financeiro</LinkSuspenso>
      <LinkSuspenso href={`/compras/${c.id}?compartilhar=1`} icone="compartilhar">Compartilhar</LinkSuspenso>
      <a href={`/compras/${c.id}/imprimir`} target="_blank" className="flex items-center gap-2 px-3 py-[7px] hover:bg-slate-100"><Icone nome="imprimir" size={15} /> Imprimir</a>
      <LinkSuspenso href={`/compras/${c.id}?aba=anexos`} icone="anexos">Documentos</LinkSuspenso>
      <BotaoAcao acao={() => clonarCompraAcao(c.id)} icone="copiar">Cópia</BotaoAcao>
      <BotaoExcluir acao={() => excluirCompraAcao(c.id)} pergunta={`Excluir a compra nº ${c.n}? O estoque lançado sai e as contas a pagar em aberto são apagadas.`} rotulo="Excluir" />
    </Suspenso>
  );
}
