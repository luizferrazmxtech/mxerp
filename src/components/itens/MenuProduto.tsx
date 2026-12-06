"use client";

import Icone from "@/components/Icone";
import Suspenso from "@/components/ui/Suspenso";
import LinkSuspenso from "@/components/ui/LinkSuspenso";
import BotaoExcluir from "@/components/ui/BotaoExcluir";
import { clonarProdutoAcao, excluirProdutoAcao } from "@/lib/itens/acoes";

/** Menu ⋮ de cada produto da lista, montado no navegador a partir do id e do nome (como MenuOs). */
export default function MenuProduto({ id, nome }: { id: string; nome: string }) {
  return (
    <Suspenso direita classe="btn-icone" botao={<Icone nome="opcoes" size={13} />}>
      <LinkSuspenso href={`/produtos/${id}?aba=movimentacoes`} icone="atualizar">Movimentações de estoque</LinkSuspenso>
      <LinkSuspenso href={`/produtos/${id}?aba=historico`} icone="relogio">Histórico de valores</LinkSuspenso>
      <form action={clonarProdutoAcao.bind(null, id)}><button className="flex w-full items-center gap-2 px-3 py-[7px] text-left hover:bg-slate-100"><Icone nome="copiar" size={15} /> Clonar produto</button></form>
      <BotaoExcluir acao={() => excluirProdutoAcao(id)} pergunta={`Excluir ${nome}?`} rotulo="Excluir" />
    </Suspenso>
  );
}
