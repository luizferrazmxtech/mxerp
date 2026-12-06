"use client";

import Icone from "@/components/Icone";
import Suspenso from "@/components/ui/Suspenso";
import LinkSuspenso from "@/components/ui/LinkSuspenso";
import BotaoAcao from "@/components/ui/BotaoAcao";
import BotaoExcluir from "@/components/ui/BotaoExcluir";
import { clonarOrcamentoAcao, excluirOrcamentoAcao, gerarOsAcao, gerarVendaAcao } from "@/lib/orcamentos/acoes";

const ITEM = "flex items-center gap-2 px-3 py-[7px] hover:bg-slate-100";

/** O que o menu ⋮ precisa saber de cada orçamento. Nomes curtos de propósito: isto vai em todas as linhas da lista. */
export type DadosMenuOrcamento = {
  id: string;
  n: number;
  /** token da proposta */
  tk: string;
  /** endereço de "Alterar situação" (a própria lista, com o orçamento escolhido) */
  sit: string;
  /** venda / OS já gerada do orçamento: [id, número] */
  venda?: [string, number];
  os?: [string, number];
};

/** Menu ⋮ de cada orçamento da lista, montado no navegador a partir de poucos dados (como MenuOs). */
export default function MenuOrcamento({ o }: { o: DadosMenuOrcamento }) {
  return (
    <Suspenso direita classe="btn-icone" botao={<Icone nome="opcoes" size={13} />}>
      <a href={`/proposta/${o.tk}`} target="_blank" className={ITEM}><Icone nome="olho" size={15} /> Ver proposta</a>
      <LinkSuspenso href={o.sit} icone="atualizar">Alterar situação</LinkSuspenso>
      {o.venda ? <LinkSuspenso href={`/vendas/${o.venda[0]}`} icone="carrinho">Ver venda nº {o.venda[1]}</LinkSuspenso>
        : <BotaoAcao acao={() => gerarVendaAcao(o.id)} icone="carrinho" confirmar={`Gerar a venda do orçamento nº ${o.n}? O orçamento passa para concretizado e os produtos ficam reservados no estoque.`}>Gerar venda</BotaoAcao>}
      {o.os ? <LinkSuspenso href={`/os/${o.os[0]}`} icone="os">Ver OS nº {o.os[1]}</LinkSuspenso>
        : <BotaoAcao acao={() => gerarOsAcao(o.id)} icone="os" confirmar={`Gerar uma OS do orçamento nº ${o.n}? O orçamento passa para concretizado e a OS leva o cliente, os itens e os valores.`}>Gerar OS</BotaoAcao>}
      <a href={`/orcamentos/${o.id}/imprimir`} target="_blank" className={ITEM}><Icone nome="imprimir" size={15} /> Imprimir</a>
      <LinkSuspenso href={`/orcamentos/${o.id}?compartilhar=1`} icone="compartilhar">Compartilhar</LinkSuspenso>
      <BotaoAcao acao={() => clonarOrcamentoAcao(o.id)} icone="copiar">Gerar cópia</BotaoAcao>
      <BotaoExcluir acao={() => excluirOrcamentoAcao(o.id)} pergunta={`Excluir o orçamento nº ${o.n}?`} rotulo="Excluir" />
    </Suspenso>
  );
}
