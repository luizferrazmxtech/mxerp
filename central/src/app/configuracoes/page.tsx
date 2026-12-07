import { ler } from "@/lib/config";
import { dataHoraBR } from "@/lib/datas";
import type { Regua } from "@/lib/regua";
import { Pagina, Bloco, Aviso, Campo } from "@/components/ui";
import { salvarGeral, salvarInterTela, salvarSmtpTela, salvarNfseTela } from "../acoes";
import { configNfse, DESCRICAO_PADRAO } from "@/lib/notas";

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
  const [geral, regua, inter, smtp, nf] = await Promise.all([ler("geral"), ler("regua"), ler("inter"), ler("smtp"), configNfse()]);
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
      <form action={salvarNfseTela}>
        <Bloco titulo={<><b>Nota fiscal</b> (NFS-e das mensalidades)</>} icone="mensalidades" acoes={<button className="btn">Salvar</button>}>
          {nf.certificadoCifrado
            ? <Aviso tipo="info">Certificado A1 do CNPJ {nf.certificadoCnpj ?? "—"}, válido até {nf.certificadoValidoAte ? new Date(nf.certificadoValidoAte).toLocaleDateString("pt-BR") : "—"} · emissão automática {nf.automatica ? "LIGADA" : "desligada"}</Aviso>
            : <Aviso tipo="alerta">Envie o certificado A1 da VFX INFO SERVICE (o mesmo da VFX no MXERP) para emitir as notas.</Aviso>}
          <div className="grid gap-3 md:grid-cols-4">
            <label className="flex items-center gap-1 text-[13px] md:col-span-2"><input type="checkbox" name="automatica" defaultChecked={nf.automatica} /> <b>Emitir a NFS-e das mensalidades automaticamente</b></label>
            <Campo rotulo="Quando emitir"><select name="quando" defaultValue={nf.quando} className="campo"><option value="GERAR">Ao gerar a mensalidade</option><option value="PAGAR">Só depois de paga</option></select></Campo>
            <label className="flex items-center gap-1 pt-5 text-[13px]"><input type="checkbox" name="enviarEmail" defaultChecked={nf.enviarEmail} /> Mandar a nota por e-mail ao cliente</label>
            <Campo rotulo="Ambiente"><select name="ambiente" defaultValue={String(nf.ambiente)} className="campo"><option value="1">Produção</option><option value="2">Homologação (teste, sem valor fiscal)</option></select></Campo>
            <Campo rotulo="Série da DPS (própria da Central)"><input name="serie" type="number" min={1} max={49999} defaultValue={nf.serie} className="campo" /></Campo>
            <Campo rotulo="Número inicial da DPS"><input name="numeroInicial" type="number" min={1} defaultValue={nf.numeroInicial} className="campo" /></Campo>
            <div />
            <Campo rotulo={nf.certificadoCifrado ? "Certificado A1 .pfx (vazio = mantém)" : "Certificado A1 (.pfx ou .p12)"} className="md:col-span-2"><input name="pfx" type="file" accept=".pfx,.p12" className="campo" /></Campo>
            <Campo rotulo={nf.certificadoCifrado ? "Senha do certificado (vazio = mantém)" : "Senha do certificado"}><input name="senha" type="password" className="campo" autoComplete="off" /></Campo>
            <div />
            <Campo rotulo="CNPJ do prestador"><input name="cnpj" defaultValue={nf.cnpj} placeholder="vem do certificado" className="campo" /></Campo>
            <Campo rotulo="Inscrição municipal"><input name="inscricaoMunicipal" defaultValue={nf.inscricaoMunicipal ?? ""} className="campo" /></Campo>
            <label className="flex items-center gap-1 pt-5 text-[13px]"><input type="checkbox" name="enviarIm" defaultChecked={nf.enviarIm} /> Mandar a inscrição municipal (desligue se a Sefin recusar com E0120)</label>
            <Campo rotulo="Código IBGE do município"><input name="codigoMunicipio" defaultValue={nf.codigoMunicipio} placeholder="7 dígitos" className="campo" /></Campo>
            <Campo rotulo="Telefone"><input name="telefone" defaultValue={nf.telefone ?? ""} className="campo" /></Campo>
            <Campo rotulo="E-mail"><input name="email" defaultValue={nf.email ?? ""} className="campo" /></Campo>
            <Campo rotulo="Regime"><select name="opSimpNac" defaultValue={String(nf.opSimpNac)} className="campo"><option value="3">ME/EPP do Simples Nacional</option><option value="2">MEI</option><option value="1">Não optante (regime normal)</option></select></Campo>
            <Campo rotulo="Apuração (Simples)"><select name="apuracao" defaultValue={String(nf.apuracao)} className="campo"><option value="1">Federais e ISS pelo Simples</option><option value="2">Federais pelo Simples, ISS por fora</option><option value="3">Tudo por fora do Simples</option></select></Campo>
            <Campo rotulo="% aprox. tributos do Simples (vazio = 6)"><input name="pTotTribSN" defaultValue={nf.pTotTribSN == null ? "" : String(nf.pTotTribSN).replace(".", ",")} className="campo" /></Campo>
            <Campo rotulo="Regime especial (0 = nenhum)"><input name="regEspTrib" type="number" min={0} max={9} defaultValue={nf.regEspTrib} className="campo" /></Campo>
            <Campo rotulo="Natureza"><select name="natureza" defaultValue={String(nf.natureza)} className="campo"><option value="1">Operação tributável</option><option value="2">Imunidade</option><option value="4">Não incidência</option></select></Campo>
            <Campo rotulo="Cód. tributação nacional (6 dígitos)"><input name="cTribNac" defaultValue={nf.cTribNac} placeholder="ex.: 010501" className="campo" /></Campo>
            <Campo rotulo="Código NBS (opcional)"><input name="cNBS" defaultValue={nf.cNBS ?? ""} className="campo" /></Campo>
            <Campo rotulo="Alíquota ISS % (opcional)"><input name="aliquotaIss" defaultValue={nf.aliquotaIss == null ? "" : String(nf.aliquotaIss).replace(".", ",")} className="campo" /></Campo>
            <Campo rotulo="Descrição do serviço na nota" className="md:col-span-4"><input name="descricao" defaultValue={nf.descricao} placeholder={DESCRICAO_PADRAO} className="campo" /></Campo>
          </div>
          <p className="mt-2 text-[12px] text-slate-500">Use os mesmos dados fiscais da VFX INFO SERVICE no MXERP (Configurações › Empresas) e um código de serviço de licença de software. A <b>série tem que ser diferente</b> da série de DPS da VFX no MXERP (900): as duas emitem com o mesmo CNPJ e cada uma tem a própria numeração. A Central usa a 901. Na descrição dá para usar {"{mes}"}, {"{vencimento}"}, {"{cliente}"}, {"{plano}"} e {"{valor}"}.</p>
          <p className="mt-1 text-[12px] text-slate-500">A automática sai na rotina de hora em hora (8h às 20h), uma tentativa por mensalidade com vencimento de até 30 dias atrás. Se falhar, o motivo aparece em Mensalidades com o botão para tentar de novo.</p>
        </Bloco>
      </form>
    </Pagina>
  );
}
