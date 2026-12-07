import { ler } from "@/lib/config";
import { dataHoraBR } from "@/lib/datas";
import type { Regua } from "@/lib/regua";
import { Pagina, Bloco, Aviso, Campo } from "@/components/ui";
import { salvarGeral, salvarInterTela, salvarSmtpTela, salvarNfseTela } from "../acoes";
import { opcoesNfse, mxerpDaCasa, type OpcoesNfse } from "@/lib/nfse";

export const dynamic = "force-dynamic";

/** A régua em palavras, com um vencimento no dia 10. */
function exemploRegua(r: Regua) {
  const dia = (n: number) => `dia ${10 + n}`;
  const partes = [
    r.diasAvisoAntes > 0 ? `faixa "vence em…" a partir do ${dia(-r.diasAvisoAntes)}` : null,
    `faixa de atraso a partir do ${dia(Math.max(1, r.diasAviso))}`,
    r.diasLeitura > 0 && r.diasLeitura < r.diasBloqueio ? `só consulta no ${dia(r.diasLeitura + 1)}` : null,
    `trava no ${dia(r.diasBloqueio + 1)}`,
  ].filter(Boolean);
  return `Exemplo, vencimento no dia 10: ${partes.join(", ")}. Pagou, o sistema libera sozinho em alguns minutos.`;
}

export default async function Configuracoes({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const sp = await searchParams;
  const [geral, regua, inter, smtp, nfse] = await Promise.all([ler("geral"), ler("regua"), ler("inter"), ler("smtp"), ler("nfse")]);
  // empresas e serviços vêm do MXERP da MXTECH (só na VPS, com a Central ligada a ele)
  let opcoes: OpcoesNfse | null = null, erroOpcoes = "";
  if (mxerpDaCasa()) { try { opcoes = await opcoesNfse(); } catch (e) { erroOpcoes = e instanceof Error ? e.message : String(e); } }
  else erroOpcoes = "A Central ainda não está ligada ao MXERP da MXTECH: rode ./vps/mxerp.sh atualizar na VPS.";
  const empresaNfse = opcoes?.empresas.find((e) => e.cnpj === nfse?.empresaCnpj);
  const n = (v: number) => String(v).replace(".", ",");
  return (
    <Pagina titulo="Configurações" icone="configuracoes" trilha={[{ rotulo: "Configurações" }]}>
      {sp.ok && <Aviso>{sp.ok}</Aviso>}
      {sp.erro && <Aviso tipo="erro">{sp.erro}</Aviso>}

      <form action={salvarGeral}>
        <Bloco titulo={<>Geral e <b>régua de cobrança</b></>} icone="configuracoes" acoes={<button className="btn">Salvar</button>}>
          <div className="grid gap-3 md:grid-cols-4">
            <Campo rotulo="Endereço público da Central" className="md:col-span-2"><input name="urlPublica" defaultValue={geral.urlPublica} placeholder="https://central.mxtech.inf.br" className="campo" /></Campo>
            <Campo rotulo="Nome nos e-mails"><input name="nomeEmpresa" defaultValue={geral.nomeEmpresa} className="campo" /></Campo>
            <div />
            <Campo rotulo="Multa (%)"><input name="multaPct" defaultValue={n(geral.multaPct)} className="campo" /></Campo>
            <Campo rotulo="Juros ao mês (%)"><input name="jurosMesPct" defaultValue={n(geral.jurosMesPct)} className="campo" /></Campo>
            <Campo rotulo="Gerar a mensalidade quantos dias antes"><input name="diasAntecedencia" type="number" min={1} max={30} defaultValue={regua.diasAntecedencia} className="campo" /></Campo>
            <div />
            <Campo rotulo="Faixa &quot;vence em…&quot; quantos dias antes (0 = não)"><input name="diasAvisoAntes" type="number" min={0} defaultValue={regua.diasAvisoAntes} className="campo" /></Campo>
            <Campo rotulo="Faixa de atraso a partir de (dias de atraso)"><input name="diasAviso" type="number" min={1} defaultValue={regua.diasAviso} className="campo" /></Campo>
            <Campo rotulo="Só consulta se passar de (dias, 0 = não usa)"><input name="diasLeitura" type="number" min={0} defaultValue={regua.diasLeitura} className="campo" /></Campo>
            <Campo rotulo="Trava o sistema se passar de (dias)"><input name="diasBloqueio" type="number" min={1} defaultValue={regua.diasBloqueio} className="campo" /></Campo>
          </div>
          <p className="mt-2 text-[12px] text-slate-500">{exemploRegua(regua)}</p>
          <p className="mt-1 text-[12px] text-slate-500">O endereço público vai no link do boleto e no webhook do Inter (baixa na hora).</p>
        </Bloco>
      </form>

      <form action={salvarInterTela}>
        <Bloco titulo={<><b>Banco Inter</b> (recebe as mensalidades)</>} icone="banco" acoes={<button className="btn">Salvar e testar</button>}>
          {inter && <Aviso tipo="info">Conectado · conta {inter.contaCorrente || "—"} · {inter.ambiente}{inter.webhookMsg ? ` · ${inter.webhookMsg}` : " · webhook não cadastrado (preencha o Endereço público no bloco Geral e clique em Salvar daquele bloco)"}{inter.ultimaSinc ? ` · última consulta ${dataHoraBR(new Date(inter.ultimaSinc))}: ${inter.ultimaSincMsg}` : ""}</Aviso>}
          <div className="grid gap-3 md:grid-cols-4">
            <Campo rotulo="Client ID" className="md:col-span-2"><input name="clientId" defaultValue={inter?.clientId} className="campo" required /></Campo>
            <Campo rotulo={inter ? "Client Secret (vazio = mantém)" : "Client Secret"} className="md:col-span-2"><input name="clientSecret" type="password" className="campo" autoComplete="off" /></Campo>
            <Campo rotulo="Conta corrente"><input name="contaCorrente" defaultValue={inter?.contaCorrente} className="campo" /></Campo>
            <Campo rotulo="Ambiente"><select name="ambiente" defaultValue={inter?.ambiente ?? "producao"} className="campo"><option value="producao">Produção</option><option value="sandbox">Sandbox (teste)</option></select></Campo>
            <Campo rotulo={inter ? ".zip do Inter (vazio = mantém)" : ".zip baixado do Inter Empresas (.crt + .key)"} className="md:col-span-2"><input name="arquivos" type="file" multiple accept=".zip,.crt,.key,.pem" className="campo" /></Campo>
          </div>
          <p className="mt-2 text-[12px] text-slate-500">Crie no Inter Empresas uma integração <b>só para a Central</b>, com permissão de boletos (leitura e escrita). Não use a mesma integração do MXERP: o Inter guarda um webhook por integração e um apagaria o do outro.</p>
        </Bloco>
      </form>

      <form action={salvarNfseTela}>
        <Bloco titulo={<><b>Nota fiscal</b> (NFS-e) das mensalidades</>} icone="mensalidades" acoes={<button className="btn">Salvar</button>}>
          {erroOpcoes && <Aviso tipo="alerta">Não consegui ler as empresas e os serviços do MXERP: {erroOpcoes}</Aviso>}
          <label className="mb-3 flex items-center gap-2 text-[14px]"><input type="checkbox" name="ativo" defaultChecked={nfse?.ativo} /> Emitir a nota fiscal de cada mensalidade automaticamente</label>
          <div className="grid gap-3 md:grid-cols-4">
            <Campo rotulo="Empresa que emite (CNPJ)" className="md:col-span-2">
              <select name="empresaCnpj" defaultValue={nfse?.empresaCnpj ?? ""} className="campo">
                <option value="">Escolha…</option>
                {opcoes?.empresas.map((e) => <option key={e.cnpj} value={e.cnpj}>{e.nome} · {e.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5")} · série do MXERP {e.serieDps}{e.certificado ? "" : " · SEM CERTIFICADO"}{e.ambiente === "PRODUCAO" ? "" : " · homologação"}</option>)}
                {nfse?.empresaCnpj && !empresaNfse && <option value={nfse.empresaCnpj}>{nfse.empresaCnpj}</option>}
              </select>
            </Campo>
            <Campo rotulo="Serviço (código da NFS-e e alíquota)" className="md:col-span-2">
              <select name="servicoId" defaultValue={nfse?.servicoId ?? ""} className="campo">
                <option value="">Escolha…</option>
                {opcoes?.servicos.map((s) => <option key={s.id} value={s.id}>{s.nome} · {s.codigo}{s.aliquotaIss != null ? ` · ISS ${String(s.aliquotaIss).replace(".", ",")}%` : ""}</option>)}
                {nfse?.servicoId && !opcoes?.servicos.some((s) => s.id === nfse.servicoId) && <option value={nfse.servicoId}>serviço salvo</option>}
              </select>
            </Campo>
            <Campo rotulo="Série só da Central"><input name="serie" type="number" min={1} defaultValue={nfse?.serie || 900} className="campo" /></Campo>
            <Campo rotulo="Quando emitir" className="md:col-span-2">
              <select name="momento" defaultValue={nfse?.momento ?? "GERAR"} className="campo">
                <option value="GERAR">Junto com a mensalidade (vai no e-mail do boleto)</option>
                <option value="PAGAR">Depois do pagamento</option>
              </select>
            </Campo>
          </div>
          <p className="mt-2 text-[12px] text-slate-500">A nota sai pelo MXERP da MXTECH, com o certificado da empresa escolhida, numa série própria{empresaNfse ? ` (a do dia a dia de ${empresaNfse.nome} é a ${empresaNfse.serieDps}: use outra)` : ""}. Assim a numeração não se mistura com a das vendas, OS e contratos. Ao ligar, vale para as mensalidades geradas daqui em diante; as anteriores têm o botão Emitir nota em Mensalidades. As notas aparecem também em Notas fiscais no MXERP.</p>
        </Bloco>
      </form>

      <form action={salvarSmtpTela}>
        <Bloco titulo={<><b>E-mail</b> de envio das mensalidades</>} icone="email" acoes={<button className="btn">Salvar</button>}>
          <div className="grid gap-3 md:grid-cols-4">
            <Campo rotulo="Servidor SMTP" className="md:col-span-2"><input name="host" defaultValue={smtp?.host} placeholder="smtp.gmail.com" className="campo" /></Campo>
            <Campo rotulo="Porta"><input name="porta" type="number" defaultValue={smtp?.porta ?? 587} className="campo" /></Campo>
            <label className="flex items-center gap-1 pt-5 text-[13px]"><input type="checkbox" name="seguro" defaultChecked={smtp?.seguro} /> SSL direto (porta 465)</label>
            <Campo rotulo="Usuário"><input name="usuario" defaultValue={smtp?.usuario} className="campo" /></Campo>
            <Campo rotulo={smtp ? "Senha (vazio = mantém)" : "Senha"}><input name="senha" type="password" className="campo" autoComplete="off" /></Campo>
            <Campo rotulo="Remetente"><input name="remetente" defaultValue={smtp?.remetente} placeholder="financeiro@mxtech.inf.br" className="campo" /></Campo>
            <Campo rotulo="Mandar um teste para"><input name="testar" type="email" placeholder="opcional" className="campo" /></Campo>
          </div>
        </Bloco>
      </form>
    </Pagina>
  );
}
