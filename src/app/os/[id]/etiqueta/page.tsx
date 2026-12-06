import { headers } from "next/headers";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import Link from "@/components/Link";
import BotaoImprimir from "@/components/orcamentos/BotaoImprimir";
import { prisma } from "@/lib/db";
import { empresaDoDocumento } from "@/lib/empresa/atual";
import { tituloOs } from "@/lib/documentos/nomeArquivo";
import { dataSP, docFmt, horaSP } from "@/lib/ui/format";

export const dynamic = "force-dynamic";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) { return tituloOs({ id: (await params).id }, "Etiqueta da OS"); }

/**
 * Etiqueta 10x15 cm da OS (impressora térmica): cabe inteira numa etiqueta, só em preto, com o que importa em destaque
 * (nº da OS, cliente, equipamento, defeito, condições). O QR abre a OS no ERP. Só dados da versão do cliente
 * (nada de observação interna, histórico ou valores).
 */
const CSS = `
@page { size: 100mm 150mm; margin: 0; }
@media print { html, body { width: 100mm; height: 150mm; margin: 0 !important; padding: 0 !important; } body * { visibility: hidden; } .etq, .etq * { visibility: visible; } .etq { position: fixed; left: 0; top: 0; border: 0 !important; box-shadow: none !important; margin: 0 !important; } }
.etq { width: 100mm; height: 150mm; padding: 3mm 3.5mm; display: flex; flex-direction: column; overflow: hidden; background: #fff; color: #000; font-size: 9pt; line-height: 1.25; box-sizing: border-box; }
.etq * { box-sizing: border-box; }
.etq .topo { display: flex; align-items: center; gap: 2mm; border-bottom: .6mm solid #000; padding-bottom: 1.5mm; }
.etq .topo img { height: 11mm; width: auto; filter: grayscale(1) contrast(1.6); }
.etq .emp { margin-left: auto; text-align: right; font-size: 7.5pt; line-height: 1.25; }
.etq .emp b { font-size: 8.5pt; }
.etq .num { display: flex; align-items: stretch; gap: 2mm; margin-top: 2mm; }
.etq .caixa { flex: 1; min-width: 0; border: .7mm solid #000; border-radius: 1.5mm; padding: 1mm 2mm; }
.etq .caixa .r { font-size: 8pt; font-weight: 700; letter-spacing: .3pt; }
.etq .caixa .n { font-size: 34pt; font-weight: 800; line-height: 1; white-space: nowrap; }
.etq .caixa .d { font-size: 8.5pt; margin-top: .5mm; }
.etq .qr { width: 22mm; text-align: center; font-size: 6.5pt; }
.etq .qr img { width: 21mm; height: 21mm; display: block; margin: 0 auto 1mm; }
.etq .rot { font-size: 7pt; font-weight: 700; text-transform: uppercase; letter-spacing: .4pt; margin-top: 2.2mm; border-bottom: .3mm solid #000; }
.etq .cli { font-size: 13pt; font-weight: 800; text-transform: uppercase; line-height: 1.15; margin-top: .6mm; }
.etq .sub { font-size: 8.5pt; }
.etq .eq { font-size: 11.5pt; font-weight: 800; text-transform: uppercase; line-height: 1.15; margin-top: .6mm; }
.etq .def { margin-top: 1.5mm; background: #000; color: #fff; border-radius: 1.2mm; padding: 1.2mm 2mm; font-size: 10.5pt; font-weight: 700; line-height: 1.2; white-space: pre-line; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.etq .def span { display: block; font-size: 7pt; letter-spacing: .4pt; }
.etq .lin { margin-top: 1mm; white-space: pre-line; }
.etq .lin b { font-weight: 800; }
.etq .rod { margin-top: auto; padding-top: 2mm; }
.etq .inf { display: flex; justify-content: space-between; gap: 2mm; font-size: 8pt; border-top: .3mm solid #000; padding-top: 1mm; }
.etq .ass { display: flex; gap: 4mm; margin-top: 6mm; font-size: 7pt; text-align: center; text-transform: uppercase; }
.etq .ass div { flex: 1; border-top: .3mm solid #000; padding-top: .5mm; }
`;

export default async function EtiquetaOs({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const os = await prisma.ordemServico.findUnique({
    where: { id },
    include: {
      cliente: { select: { nome: true, fantasia: true, celular: true, telefone: true } },
      vendedor: { select: { nome: true } }, tecnico: { select: { nome: true } }, situacaoCfg: { select: { nome: true } },
      equipamentos: { orderBy: { ordem: "asc" } },
    },
  });
  if (!os) notFound();
  const h = await headers();
  const [emp, tecs, qr] = await Promise.all([
    empresaDoDocumento(os.empresaId),
    os.tecnicoIds.length ? prisma.usuario.findMany({ where: { id: { in: os.tecnicoIds } }, select: { nome: true } }) : [],
    QRCode.toDataURL(`${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}/os/${os.id}`, { margin: 0, width: 240, errorCorrectionLevel: "M" }),
  ]);
  const c = os.cliente;
  const tecnicos = tecs.length ? tecs.map((t) => t.nome).join(", ") : os.tecnico?.nome;
  const nomeEmpresa = emp?.nomeFantasia || emp?.razaoSocial || "MXTECH";
  return (
    <div className="bg-slate-100 py-4 print:bg-white print:p-0">
      <style>{CSS}</style>
      <div className="no-print mx-auto mb-3 flex w-[100mm] gap-2"><Link href={`/os/${os.id}`} className="btn-sec">Voltar</Link><span className="self-center text-[12px] text-slate-500">Etiqueta 10x15 cm</span><span className="ml-auto" /><BotaoImprimir /></div>
      <div className="etq mx-auto shadow">
        <div className="topo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/marca/logo-claro.svg" alt="MXTECH" />
          <div className="emp"><b>{emp?.razaoSocial ?? "MXTECH"}</b>{emp && <><br />CNPJ {docFmt(emp.cnpj)}</>}{emp?.telefone && <><br />{emp.telefone}</>}</div>
        </div>
        <div className="num">
          <div className="caixa">
            <div className="r">ORDEM DE SERVIÇO</div>
            <div className="n">Nº {os.numero}</div>
            <div className="d">Entrada: <b>{dataSP(os.entrada)} {horaSP(os.entrada)}</b><br />Situação: <b>{os.situacaoCfg?.nome ?? os.situacao}</b></div>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <div className="qr"><img src={qr} alt="QR da OS" />Abrir no ERP</div>
        </div>
        <div className="rot">Cliente</div>
        <div className="cli">{c.nome}{c.fantasia && c.fantasia !== c.nome ? ` (${c.fantasia})` : ""}</div>
        {(c.celular || c.telefone) && <div className="sub">{[c.celular, c.telefone].filter(Boolean).join(" · ")}</div>}
        {os.tipoAtendimento === "VISITA" && (
          <>
            <div className="rot">Visita técnica no local</div>
            {os.descricaoVisita && <div className="def">{os.descricaoVisita}</div>}
          </>
        )}
        {os.equipamentos.map((e, i) => (
          <div key={e.id}>
            <div className="rot">Equipamento{os.equipamentos.length > 1 ? ` ${i + 1}/${os.equipamentos.length}` : ""}</div>
            <div className="eq">{[e.equipamento, e.marca, e.modelo].filter(Boolean).join(" · ")}</div>
            {e.serie && <div className="sub">Série: {e.serie}</div>}
            {e.defeitos && <div className="def"><span>DEFEITO RELATADO</span>{e.defeitos}</div>}
            {e.condicoes && <div className="lin"><b>Condições:</b> {e.condicoes}</div>}
            {e.acessorios && <div className="lin"><b>Acessórios:</b> {e.acessorios}</div>}
          </div>
        ))}
        {os.observacoes && <div className="lin"><b>Obs.:</b> {os.observacoes}</div>}
        <div className="rod">
          <div className="inf"><span>Atendente: <b>{os.vendedor?.nome ?? "—"}</b></span><span>Técnico: <b>{tecnicos || "—"}</b></span></div>
          <div className="ass"><div>{nomeEmpresa}</div><div>{c.nome}</div></div>
        </div>
      </div>
    </div>
  );
}
