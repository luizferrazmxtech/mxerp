import Link from "@/components/Link";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { XMLParser } from "fast-xml-parser";
import { prisma } from "@/lib/db";
import { brl, dataHora, docFmt } from "@/lib/ui/format";
import BotaoAcao from "@/components/BotaoAcao";
import { buscarXmlNfseAcao, cancelar, cancelarServico, cartaCorrecaoAcao, consultarNotaAcao } from "../actions";
import { Pagina } from "@/components/ui/Pagina";
import Icone from "@/components/Icone";
import { numeroDaNota, rotuloNota } from "@/lib/fiscal/numeroNota";
import { origensDasNotas } from "@/lib/fiscal/origemNota";
import { completarNfse, deveBuscarXml } from "@/lib/fiscal/xmlNfse";
import { motivoDoXml, nomeEvento } from "@/lib/fiscal/eventosNota";
import { NUMERO_USADO_NA_SEFAZ } from "@/lib/fiscal/emissao";

export const dynamic = "force-dynamic";

type Det = { prod: { cProd: string; xProd: string; qCom: string; uCom: string; vUnCom: string; vProd: string } };

const SIT: Record<string, string> = {
  AUTORIZADA: "Autorizada", REJEITADA: "Rejeitada", CANCELADA: "Cancelada", DENEGADA: "Denegada", INUTILIZADA: "Inutilizada",
  ASSINADA: "Não enviada", ENVIADA: "Aguardando a SEFAZ", RASCUNHO: "Rascunho",
};

const COR_SIT: Record<string, string> = {
  AUTORIZADA: "border-emerald-300 bg-emerald-50 text-emerald-800", CANCELADA: "border-red-300 bg-red-50 text-red-800",
  REJEITADA: "border-red-300 bg-red-50 text-red-800", DENEGADA: "border-red-300 bg-red-50 text-red-800", INUTILIZADA: "border-slate-300 bg-slate-100 text-slate-700",
};

export default async function Nota({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ler = () => prisma.notaFiscal.findUnique({ where: { id }, include: { eventos: { orderBy: [{ createdAt: "asc" }] } } });
  let n = await ler();
  if (!n) notFound();
  // NFS-e sem XML (ex.: emitida no Gestão Click): busca no portal nacional para a tela ficar igual à das outras
  let falhaXml: string | null = null;
  if (deveBuscarXml(n)) {
    const r = await completarNfse(n.id);
    if (!r.ok) falhaXml = r.mensagem;
    n = (await ler())!;
  }
  const doc = n.xml ? new XMLParser({ ignoreAttributes: true, parseTagValue: false }).parse(n.xml) : null;
  const inf = doc?.nfeProc?.NFe?.infNFe ?? doc?.NFe?.infNFe;
  const dets: Det[] = inf ? [inf.det].flat() : [];
  const qr = doc?.nfeProc?.NFe?.infNFeSupl?.qrCode ?? doc?.NFe?.infNFeSupl?.qrCode;
  const qrImg = qr ? await QRCode.toDataURL(String(qr), { margin: 0, width: 180 }) : null;
  const chaveFmt = n.chave?.replace(/(\d{4})/g, "$1 ").trim();
  const cancelavel = n.status === "AUTORIZADA" && n.modelo !== "NFSE";
  const origem = n.origemId ? (await origensDasNotas([n])).get(n.origemId) ?? null : null;

  const emissora = n.empresaId ? await prisma.empresa.findUnique({ where: { id: n.empresaId }, select: { razaoSocial: true, cnpj: true } }) : null;
  const curto = n.modelo === "NFE" ? "NF-e" : n.modelo === "NFCE" ? "NFC-e" : "NFS-e";
  return (
    <Pagina voltar={`/fiscal?modelo=${n.modelo}`} titulo={<>{rotuloNota(n)} <span className={`rounded-full border px-2.5 py-0.5 text-[13px] font-semibold ${COR_SIT[n.status] ?? "border-amber-300 bg-amber-50 text-amber-800"}`}>{SIT[n.status] ?? n.status}</span></>} icone="notas" trilha={[{ rotulo: "Fiscal", href: "/fiscal" }, { rotulo: curto, href: `/fiscal?modelo=${n.modelo}` }, { rotulo: "Visualizar" }]}>
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          {origem && !origem.outraEmpresa && <Link href={origem.href} className="btn-sec"><Icone nome="vendas" size={14} /> Gerada pela {origem.rotulo}</Link>}
          {/* nota desta empresa para um documento de outra empresa do grupo (ex.: serviços da OS da MXTECH faturados pela VFX) */}
          {origem?.outraEmpresa && (
            <Link href={origem.href} className="btn-sec border-sky-300 bg-sky-50 text-sky-900" title={`Troca para a ${origem.outraEmpresa.nome} e abre a ${origem.rotulo}`}>
              <Icone nome="vendas" size={14} /> Gerada pela {origem.rotulo} da {origem.outraEmpresa.nome} <span className="rounded bg-sky-200 px-1.5 text-[11px]">empresa do grupo</span> ›
            </Link>
          )}
          {origem?.cliente && <span className="text-[13px] text-slate-600">Cliente: <Link href={`/clientes/${origem.cliente.id}`} className="font-semibold hover:underline">{origem.cliente.nome}</Link></span>}
        </div>
        <div className="flex gap-2">
          {n.xml && <a href={`/api/notas/${n.id}/xml`} className="btn-sec">Baixar XML</a>}
          {n.modelo === "NFSE" && n.chave && <a href={`/fiscal/${n.id}/danfse`} target="_blank" rel="noreferrer" className="btn">Abrir DANFSe (PDF A4)</a>}
          {n.modelo === "NFSE" && n.chave && <a href={`/fiscal/${n.id}/danfse?baixar=1`} className="btn-sec">Baixar PDF</a>}
          {n.modelo === "NFE" && n.xml && <a href={`/fiscal/${n.id}/danfe`} target="_blank" rel="noreferrer" className="btn">Abrir DANFE (PDF A4)</a>}
          {n.modelo === "NFE" && n.xml && <a href={`/fiscal/${n.id}/danfe?baixar=1`} className="btn-sec">Baixar PDF</a>}
          {n.modelo === "NFE" && n.xml && <Link href={`/fiscal/${n.id}/imprimir?formato=simplificado`} className="btn-sec">DANFE simplificado</Link>}
          {n.modelo === "NFCE" && n.xml && <Link href={`/fiscal/${n.id}/imprimir`} className="btn">Imprimir DANFCE</Link>}
        </div>
      </div>

      {/* situação: a mesma informação da lista, com a última consulta na SEFAZ */}
      <div className="cartao flex flex-wrap items-center gap-x-6 gap-y-1 p-3 text-[13px]">
        <span><span className="text-slate-500">{n.modelo === "NFE" ? "NF-e" : n.modelo === "NFCE" ? "NFC-e" : "NFS-e"} </span><b>{numeroDaNota(n)}</b> <span className="text-slate-500">{n.modelo === "NFSE" ? `DPS ${n.serie}/${n.numero}` : `série ${n.serie}`}</span></span>
        {emissora && <span>Emitida por: <b>{emissora.razaoSocial}</b> <span className="text-slate-500">(CNPJ {docFmt(emissora.cnpj)})</span></span>}
        <span>Situação: <b className={n.status === "AUTORIZADA" ? "text-emerald-700" : ["CANCELADA", "REJEITADA", "DENEGADA"].includes(n.status) ? "text-red-700" : "text-amber-700"}>{SIT[n.status] ?? n.status}</b></span>
        <span>Valor: <b>{brl(n.valorTotal)}</b></span>
        {n.protocolo && <span>Protocolo {n.protocolo}</span>}
        <span className={n.ambiente === "PRODUCAO" ? "" : "font-semibold text-amber-700"}>{n.ambiente === "PRODUCAO" ? "Produção" : "Homologação (sem valor fiscal)"}</span>
        <span className="text-slate-500">Última consulta na SEFAZ: {n.consultadaEm ? dataHora(n.consultadaEm) : "nunca"}</span>
        {n.motivo && <span className="w-full text-[12px] text-slate-500">Retorno: {n.motivo}</span>}
        {n.status === "REJEITADA" && n.modelo !== "NFSE" && !n.idLegado && !NUMERO_USADO_NA_SEFAZ.test(n.motivo ?? "") && (
          <span className="w-full text-[12px] text-sky-800">A nota rejeitada não fica registrada na SEFAZ: o nº {n.numero} vai na próxima nota emitida nesta série (deste documento ou de outro). Não precisa inutilizar.</span>
        )}
      </div>

      {n.modelo === "NFE" && n.xml && (
        <iframe src={`/fiscal/${n.id}/danfe`} title="DANFE" className="no-print h-[1150px] w-full rounded border bg-white" />
      )}

      {/* NFS-e autorizada: o DANFSe na página, como o DANFE da NF-e */}
      {n.modelo === "NFSE" && n.chave && ["AUTORIZADA", "CANCELADA"].includes(n.status) && (
        <iframe src={`/fiscal/${n.id}/danfse`} title="DANFSe" className="no-print h-[1150px] w-full rounded border bg-white" />
      )}

      {n.modelo === "NFSE" && !(n.chave && ["AUTORIZADA", "CANCELADA"].includes(n.status)) && (
        <div className="cartao space-y-2 p-4 text-sm">
          <h2 className="font-semibold">{["AUTORIZADA", "CANCELADA"].includes(n.status) ? "DANFSe e XML ainda não estão no MXERP" : `NFS-e ${SIT[n.status]?.toLowerCase() ?? n.status.toLowerCase()}`}</h2>
          {["AUTORIZADA", "CANCELADA"].includes(n.status) && <>
            <p className="text-slate-600">A nota foi emitida fora do MXERP{n.idLegado ? " (Gestão Click)" : ""}. O MXERP busca a chave pela DPS {n.serie}/{n.numero} e o XML no portal nacional da NFS-e, com o certificado da empresa emissora.</p>
            {(falhaXml) && <p className="text-red-700">{falhaXml}</p>}
            {n.consultadaEm && !falhaXml && <p className="text-xs text-slate-500">Última tentativa: {dataHora(n.consultadaEm)}</p>}
            <BotaoAcao acao={buscarXmlNfseAcao} campos={{ notaId: n.id }} rotulo="Buscar no portal nacional agora" secundario />
          </>}
          {n.ambiente === "HOMOLOGACAO" && <p className="text-xs font-bold text-red-700">PRODUÇÃO RESTRITA · SEM VALOR FISCAL</p>}
        </div>
      )}

      {/* NF-e/NFC-e sem XML (emitida no Gestão Click): o backup não traz o XML; a consulta é pela chave no portal da SEFAZ */}
      {n.modelo !== "NFSE" && !n.xml && (
        <div className="cartao space-y-2 p-4 text-sm">
          <h2 className="font-semibold">DANFE e XML não estão no MXERP</h2>
          <p className="text-slate-600">{n.idLegado ? "Nota emitida no Gestão Click: o backup traz só os dados da nota, sem o XML." : "A nota não tem XML autorizado."}</p>
          {n.chave && <p className="break-all font-mono text-xs">Chave {chaveFmt}</p>}
          {n.chave && <a href={`https://www.nfe.fazenda.gov.br/portal/consultaRecaptcha.aspx?tipoConsulta=resumo&nfe=${n.chave}`} target="_blank" rel="noreferrer" className="btn-sec inline-flex">Consultar pela chave no portal da NF-e</a>}
        </div>
      )}
      {n.modelo === "NFCE" && n.xml && (
      /* DANFCE / DANFCE: largura de bobina 80mm na impressão */
      <div className="cartao mx-auto max-w-md space-y-3 p-4 text-sm print:max-w-[76mm] print:border-0 print:p-0 print:shadow-none">
        <div className="text-center">
          <div className="font-semibold">{inf?.emit?.xNome}</div>
          <div className="text-xs">CNPJ {inf?.emit?.CNPJ} · IE {inf?.emit?.IE}</div>
          <div className="text-xs">{inf?.emit?.enderEmit?.xLgr}, {inf?.emit?.enderEmit?.nro} · {inf?.emit?.enderEmit?.xMun}/{inf?.emit?.enderEmit?.UF}</div>
          <div className="mt-2 text-xs font-semibold">
            {n.modelo === "NFCE" ? "DANFE NFC-e · Documento Auxiliar da Nota Fiscal de Consumidor Eletrônica" : "DANFE simplificado · NF-e"}
          </div>
          {n.ambiente === "HOMOLOGACAO" && <div className="text-xs font-bold text-red-700">EMITIDA EM HOMOLOGAÇÃO · SEM VALOR FISCAL</div>}
          {n.status !== "AUTORIZADA" && <div className="text-xs font-bold text-red-700">{n.status} · {n.motivo}</div>}
        </div>
        <table className="w-full text-xs">
          <thead><tr className="border-b"><th className="text-left">Item</th><th className="text-right">Qtd</th><th className="text-right">Unit.</th><th className="text-right">Total</th></tr></thead>
          <tbody>
            {dets.map((d, i) => (
              <tr key={i}><td>{d.prod.cProd} {d.prod.xProd}</td><td className="text-right">{Number(d.prod.qCom)} {d.prod.uCom}</td><td className="text-right">{Number(d.prod.vUnCom).toFixed(2)}</td><td className="text-right">{d.prod.vProd}</td></tr>
            ))}
          </tbody>
        </table>
        <div className="space-y-0.5 border-t pt-2 text-xs">
          <div className="flex justify-between"><span>Qtd. de itens</span><span>{dets.length}</span></div>
          {Number(inf?.total?.ICMSTot?.vDesc ?? 0) > 0 && <div className="flex justify-between"><span>Descontos</span><span>{brl(inf.total.ICMSTot.vDesc)}</span></div>}
          <div className="flex justify-between text-sm font-semibold"><span>Valor a pagar</span><span>{brl(inf?.total?.ICMSTot?.vNF ?? n.valorTotal)}</span></div>
        </div>
        <div className="text-center text-xs">
          <div>Nº {n.numero} · Série {n.serie} · {dataHora(n.emitidaEm ?? n.createdAt)}</div>
          {n.protocolo && <div>Protocolo de autorização {n.protocolo}</div>}
          {n.modelo === "NFCE" && <div>Consulte pela chave de acesso em {doc?.nfeProc?.NFe?.infNFeSupl?.urlChave}</div>}
          <div className="font-mono">{chaveFmt}</div>
          <div className="mt-1">{inf?.dest ? `Consumidor: ${inf.dest.CNPJ ?? inf.dest.CPF} ${inf.dest.xNome ?? ""}` : "Consumidor não identificado"}</div>
          {qrImg && n.status === "AUTORIZADA" && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qrImg} alt="QR Code da NFC-e" className="mx-auto mt-2 h-36 w-36" />
          )}
          {inf?.infAdic?.infCpl && <div className="mt-1">{inf.infAdic.infCpl}</div>}
        </div>
      </div>

      )}

      {n.modelo === "NFSE" && n.status === "AUTORIZADA" && n.chave && (
        <div id="cancelar" className="no-print cartao mx-auto max-w-md scroll-mt-20 p-4">
          <h2 className="mb-2 font-semibold">Cancelar NFS-e</h2>
          <BotaoAcao acao={cancelarServico} campos={{ notaId: n.id }} rotulo="Cancelar NFS-e" secundario>
            <select name="cMotivo" className="campo" defaultValue="1">
              <option value="1">Erro na emissão</option>
              <option value="2">Serviço não prestado</option>
              <option value="9">Outros</option>
            </select>
            <textarea name="justificativa" minLength={15} required rows={2} className="campo" placeholder="Motivo (mínimo 15 caracteres)" />
          </BotaoAcao>
        </div>
      )}

      {n.chave && n.modelo !== "NFSE" && (
        <div id="consultar" className="no-print cartao mx-auto max-w-md scroll-mt-20 p-4">
          <h2 className="mb-2 font-semibold">{n.status === "ENVIADA" ? "Aguardando a SEFAZ" : "Situação na SEFAZ"}</h2>
          <p className="mb-2 text-xs text-slate-500">{n.status === "ENVIADA"
            ? "A nota foi enviada e a SEFAZ não devolveu o resultado. Consulte antes de emitir outra, para não duplicar a venda."
            : "Confere na SEFAZ se a nota continua autorizada (ou se foi cancelada) e atualiza aqui."}</p>
          <BotaoAcao acao={consultarNotaAcao} campos={{ notaId: n.id }} rotulo="Consultar na SEFAZ" secundario={n.status !== "ENVIADA"} />
        </div>
      )}

      {n.modelo === "NFE" && n.status === "AUTORIZADA" && (
        <div id="cce" className="no-print cartao mx-auto max-w-md scroll-mt-20 p-4">
          <h2 className="mb-2 font-semibold">Carta de correção</h2>
          <p className="mb-2 text-xs text-slate-500">
            Corrige dados que não mudam imposto, valor, quantidade, remetente/destinatário nem a data. Cada nova carta substitui a anterior:
            escreva todas as correções de novo.
          </p>
          <BotaoAcao acao={cartaCorrecaoAcao} campos={{ notaId: n.id }} rotulo="Enviar carta de correção" secundario>
            <textarea name="correcao" minLength={15} maxLength={1000} required rows={3} className="campo"
              defaultValue={n.eventos.filter((x) => x.tipo === "110110").at(-1)?.texto ?? ""} placeholder="ex.: Onde se lê endereço de entrega Rua A, 10, leia-se Rua B, 20" />
          </BotaoAcao>
        </div>
      )}

      {n.eventos.length > 0 && (
        <div className="no-print cartao mx-auto max-w-md p-4 text-sm">
          <h2 className="mb-2 font-semibold">Eventos da nota</h2>
          {n.eventos.map((ev) => (
            <div key={ev.id} className="mb-2 border-b pb-2 last:border-0">
              <div className="flex justify-between"><b>{nomeEvento(ev.tipo, ev.sequencia)}</b><span className="text-xs text-slate-500">{dataHora(ev.createdAt)}</span></div>
              {(ev.texto ?? motivoDoXml(ev.xml)) && <p className="text-xs text-slate-600">Motivo: {ev.texto ?? motivoDoXml(ev.xml)}</p>}
              <div className="flex gap-3 text-xs">
                {ev.protocolo && <span className="text-slate-500">Protocolo {ev.protocolo}</span>}
                {ev.xml && <a className="text-marca hover:underline" href={`/api/notas/eventos/${ev.id}`}>XML</a>}
                {ev.tipo === "110110" && <Link className="text-marca hover:underline" href={`/fiscal/${n.id}/cce/${ev.id}`}>Imprimir</Link>}
              </div>
            </div>
          ))}
        </div>
      )}

      {cancelavel && (
        <div id="cancelar" className="no-print cartao mx-auto max-w-md scroll-mt-20 p-4">
          <h2 className="mb-2 font-semibold">Cancelar nota</h2>
          <p className="mb-2 text-xs text-slate-500">Prazo: NFC-e até 30 minutos, NF-e até 24 horas após a autorização.</p>
          <BotaoAcao acao={cancelar} campos={{ notaId: n.id }} rotulo="Cancelar na SEFAZ" secundario>
            <textarea name="justificativa" minLength={15} required rows={2} className="campo" placeholder="Justificativa (mínimo 15 caracteres)" />
          </BotaoAcao>
        </div>
      )}
    </div>
    </Pagina>
  );
}
