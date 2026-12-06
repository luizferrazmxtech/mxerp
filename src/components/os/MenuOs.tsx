"use client";

import Icone from "@/components/Icone";
import Suspenso from "@/components/ui/Suspenso";
import LinkSuspenso from "@/components/ui/LinkSuspenso";
import BotaoAcao from "@/components/ui/BotaoAcao";
import BotaoExcluir from "@/components/ui/BotaoExcluir";
import { clonarOsAcao, emitirNotaOsAcao, excluirOsAcao } from "@/lib/os/acoes";

const ITEM = "flex items-center gap-2 px-3 py-[7px] hover:bg-slate-100";

/** O que o menu ⋮ precisa saber de cada OS. Nomes curtos de propósito: isto vai em todas as linhas da tela. */
export type DadosMenuOs = {
  id: string;
  /** número da OS (para as perguntas de confirmação) */
  n: number;
  /** token do link de cobrança */
  tk: string;
  /** endereço de "Alterar situação" (a própria lista, com a OS escolhida) */
  sit: string;
  /** serviços faturados por outra empresa: [link do financeiro lá, nome dela] */
  serv?: [string, string];
  /** OS concluída com serviços / com peças: pode emitir a nota */
  nfse?: boolean;
  nfe?: boolean;
};

/**
 * Menu ⋮ de cada OS, na lista e no quadro.
 *
 * É montado no navegador a partir de poucos dados da OS. Antes o servidor montava o menu inteiro, com os doze itens,
 * em cada linha: uns 4,6 KB por OS, mesmo com o menu fechado. No quadro com 900 OS eram mais de 4 MB só de menus.
 * As ações conferem a permissão de quem chama (src/lib/os/acoes.ts), como sempre.
 */
export default function MenuOs({ o, quadro, financeiro }: { o: DadosMenuOs; quadro?: boolean; financeiro?: boolean }) {
  const contas = `/financeiro?tipo=RECEBER&periodo=todos&doc=${o.id}`;
  return (
    <Suspenso direita classe="btn-icone" botao={<Icone nome="opcoes" size={13} />}>
      {quadro && <LinkSuspenso href={`/os/${o.id}`} icone="ver">Visualizar</LinkSuspenso>}
      {quadro && <LinkSuspenso href={`/os/${o.id}/editar`} icone="editar">Editar</LinkSuspenso>}
      <a href={`/cobranca/os/${o.tk}`} target="_blank" className={ITEM}><Icone nome="dinheiro" size={15} /> Link de cobrança</a>
      {financeiro && <LinkSuspenso href={contas} icone="financeiro">Ver financeiro</LinkSuspenso>}
      {financeiro && o.serv && <a href={o.serv[0]} className={ITEM} title={`Contas dos serviços, faturados pela ${o.serv[1]} (troca para essa empresa)`}><Icone nome="financeiro" size={15} /> Ver financeiro dos serviços</a>}
      <LinkSuspenso href={o.sit} icone="atualizar">Alterar situação</LinkSuspenso>
      <a href={`/os/${o.id}/imprimir`} target="_blank" className={ITEM}><Icone nome="imprimir" size={15} /> Imprimir</a>
      <a href={`/os/${o.id}/etiqueta`} target="_blank" className={ITEM}><Icone nome="imprimir" size={15} /> Etiqueta 10x15</a>
      <LinkSuspenso href={`/os/${o.id}?compartilhar=1`} icone="compartilhar">Compartilhar</LinkSuspenso>
      <LinkSuspenso href={`/os/${o.id}/separacao`} icone="locais">Lista de separação</LinkSuspenso>
      {o.nfse && <BotaoAcao acao={() => emitirNotaOsAcao(o.id, "NFSE")} icone="notas" confirmar={`Emitir a NFS-e da OS nº ${o.n}?`}>Emitir NFS-e</BotaoAcao>}
      {o.nfe && <BotaoAcao acao={() => emitirNotaOsAcao(o.id, "NFE")} icone="notas" confirmar={`Emitir a NF-e das peças da OS nº ${o.n}?`}>Emitir NF-e</BotaoAcao>}
      <BotaoAcao acao={() => clonarOsAcao(o.id)} icone="copiar">Gerar cópia</BotaoAcao>
      <BotaoExcluir acao={() => excluirOsAcao(o.id)} pergunta={`Excluir a OS nº ${o.n}? As peças voltam ao estoque e as contas a receber em aberto são apagadas.`} rotulo="Excluir" />
    </Suspenso>
  );
}
