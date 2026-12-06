import { prisma } from "./db";
import { ler } from "./config";
import { diaSP, dataBR, diasEntre, moeda } from "./datas";
import { situacaoLicenca, pagarAte, dataTrava, type SituacaoLicenca } from "./regua";

export type Licenca = {
  situacao: SituacaoLicenca;
  diasAtraso: number;
  mensagem: string | null;
  maxEmpresas: number;
  maxUsuarios: number;
  plano: string;
  fatura: { competencia: string; vencimento: string; valor: number; linhaDigitavel: string | null; pixCopiaECola: string | null; link: string | null } | null;
  verificadoEm: string;
};

/** O que o sistema do cliente recebe ao consultar a licença (situação, limites e a fatura a pagar). */
export async function licencaDoCliente(clienteId: string, hoje = diaSP()): Promise<Licenca> {
  const c = await prisma.cliente.findUniqueOrThrow({ where: { id: clienteId }, include: { plano: true, faturas: { where: { situacao: "ABERTA" }, orderBy: { vencimento: "asc" } } } });
  const [regua, geral] = await Promise.all([ler("regua"), ler("geral")]);
  const vencidas = c.faturas.filter((f) => f.vencimento <= hoje);
  const { situacao, diasAtraso } = situacaoLicenca(c, vencidas, hoje, regua);
  const f = c.faturas[0] ?? null;
  const valor = f ? moeda(f.valor as unknown as number) : "";
  let mensagem: string | null = null;
  if (situacao === "EM_DIA") {
    // faixa "vence em…" alguns dias antes (e no próprio dia do vencimento)
    const faltam = f ? diasEntre(hoje, f.vencimento) : -1;
    if (f && regua.diasAvisoAntes > 0 && faltam >= 0 && faltam <= regua.diasAvisoAntes) {
      mensagem = `Mensalidade de ${valor} vence ${faltam === 0 ? "hoje" : faltam === 1 ? "amanhã" : `em ${dataBR(f.vencimento)}`}.`;
    }
  } else if (situacao === "AVISO") {
    if (c.liberadoAte && c.liberadoAte >= hoje) mensagem = `Mensalidade de ${valor} em aberto há ${diasAtraso} dia(s). Liberado até ${dataBR(c.liberadoAte)}, como combinado.`;
    else {
      const p = f ? pagarAte(f.vencimento, regua) : null;
      const ultimo = p && diasEntre(hoje, p.data) === 0;
      mensagem = `Mensalidade de ${valor} em aberto há ${diasAtraso} dia(s).${p ? ` Pague ${ultimo ? "hoje" : `até ${dataBR(p.data)}`} para o sistema não ${p.etapa === "BLOQUEADO" ? "ser bloqueado" : "ficar só para consulta"}.` : ""}`;
    }
  } else if (situacao === "SO_LEITURA") {
    mensagem = `Mensalidade em aberto há ${diasAtraso} dia(s): o sistema está só para consulta.${f ? ` Bloqueio total em ${dataBR(dataTrava(f.vencimento, regua))}.` : ""}`;
  } else {
    mensagem = c.situacao === "ATIVO"
      ? `Sistema bloqueado: mensalidade em aberto há ${diasAtraso} dia(s). Pague pelo boleto ou Pix e o sistema libera sozinho em alguns minutos.`
      : "Sistema suspenso. Fale com a MXTECH.";
  }
  return {
    situacao, diasAtraso, mensagem,
    maxEmpresas: c.maxEmpresas ?? c.plano?.maxEmpresas ?? 99, maxUsuarios: c.maxUsuarios ?? c.plano?.maxUsuarios ?? 999, plano: c.plano?.nome ?? "MXTECH",
    fatura: f ? {
      competencia: f.competencia, vencimento: f.vencimento.toISOString().slice(0, 10), valor: Number(f.valor),
      linhaDigitavel: f.linhaDigitavel, pixCopiaECola: f.pixCopiaECola,
      link: geral.urlPublica && f.codigoSolicitacao ? `${geral.urlPublica.replace(/\/+$/, "")}/boleto/${f.id}/${c.licencaToken.slice(0, 16)}` : null,
    } : null,
    verificadoEm: new Date().toISOString(),
  };
}
