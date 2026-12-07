"use server";
import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { exigirAdmin } from "@/lib/auth";
import { pedir, repetiveis, TIPOS, type TipoTarefa } from "@/lib/tarefas";
import { ler, salvar } from "@/lib/config";
import { diaSP } from "@/lib/datas";
import { REGUA_PADRAO } from "@/lib/regua";
import { cancelarBoleto, emitirBoleto, registrarWebhook, salvarInter, testarInter, atualizarBoleto } from "@/lib/inter";
import { salvarSmtp, enviarEmail } from "@/lib/email";
import { processar } from "@/lib/faturas";
import { erroDocumento } from "@/lib/documentos";
import { cancelarNfse, emitirNfseFatura, enviarNotaPorEmail, salvarConfigNfse } from "@/lib/notas";

const txt = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const num = (f: FormData, k: string) => Number(txt(f, k).replace(/\./g, "").replace(",", ".")) || 0;
const opc = (f: FormData, k: string) => txt(f, k) || null;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
function voltar(caminho: string, r: { ok?: string; erro?: string }): never {
  const q = new URLSearchParams(r.ok ? { ok: r.ok } : { erro: r.erro ?? "" });
  redirect(`${caminho}${caminho.includes("?") ? "&" : "?"}${q}`);
}

// ---------- planos

export async function salvarPlano(f: FormData) {
  await exigirAdmin();
  const id = txt(f, "id");
  const dados = { nome: txt(f, "nome"), descricao: opc(f, "descricao"), valorMensal: num(f, "valorMensal"), maxEmpresas: Math.max(1, Math.trunc(num(f, "maxEmpresas"))), maxUsuarios: Math.max(1, Math.trunc(num(f, "maxUsuarios"))), ativo: f.get("ativo") === "on" };
  if (!dados.nome) voltar("/planos", { erro: "Informe o nome do plano" });
  try {
    if (id) await prisma.plano.update({ where: { id }, data: dados });
    else await prisma.plano.create({ data: dados });
  } catch (e) { voltar("/planos", { erro: msg(e).includes("Unique") ? "Já existe um plano com esse nome" : msg(e) }); }
  revalidatePath("/planos");
  voltar("/planos", { ok: "Plano salvo" });
}

// ---------- clientes

const SLUG = /^[a-z][a-z0-9]{1,29}$/;
const DOMINIO = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

function dadosCliente(f: FormData) {
  const documento = txt(f, "documento").replace(/\D/g, "");
  return {
    nome: txt(f, "nome"), nomeFantasia: opc(f, "nomeFantasia"), inscricaoEstadual: opc(f, "inscricaoEstadual"), documento, email: txt(f, "email").toLowerCase(), telefone: opc(f, "telefone"),
    logradouro: opc(f, "logradouro"), numero: opc(f, "numero"), complemento: opc(f, "complemento"), bairro: opc(f, "bairro"),
    cidade: opc(f, "cidade"), uf: opc(f, "uf")?.toUpperCase() ?? null, cep: opc(f, "cep")?.replace(/\D/g, "") ?? null,
    planoId: txt(f, "planoId"), valorMensal: txt(f, "valorMensal") ? num(f, "valorMensal") : null,
    maxEmpresas: txt(f, "maxEmpresas") ? Math.trunc(num(f, "maxEmpresas")) : null, maxUsuarios: txt(f, "maxUsuarios") ? Math.trunc(num(f, "maxUsuarios")) : null,
    diaVencimento: Math.min(28, Math.max(1, Math.trunc(num(f, "diaVencimento")) || 10)),
    inicioCobranca: new Date(`${txt(f, "inicioCobranca") || diaSP().toISOString().slice(0, 10)}T00:00:00Z`),
    observacoes: opc(f, "observacoes"),
  };
}

function validar(d: ReturnType<typeof dadosCliente>) {
  if (!d.nome) return "Informe o nome";
  const erroDoc = erroDocumento(d.documento);
  if (erroDoc) return erroDoc;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) return "E-mail inválido";
  if (!d.planoId) return "Escolha o plano";
  return null;
}

export async function criarCliente(f: FormData) {
  const admin = await exigirAdmin();
  const slug = txt(f, "slug").toLowerCase();
  const dominio = txt(f, "dominio").toLowerCase();
  const d = dadosCliente(f);
  const erro = !SLUG.test(slug) ? "Nome interno: só letras minúsculas e números, começando com letra (ex.: jtecobio)"
    : ["mxtech", "mxerp", "central", "postgres"].includes(slug) ? "Esse nome interno é reservado"
    : !DOMINIO.test(dominio) ? "Endereço inválido (ex.: jtecobio.mxtech.inf.br)" : validar(d);
  if (erro) voltar("/clientes/novo", { erro });
  let id = "";
  try {
    const c = await prisma.cliente.create({ data: { ...d, slug, dominio, licencaToken: randomBytes(32).toString("base64url") } });
    id = c.id;
    await pedir("CRIAR", c.id, { slug, dominio, token: c.licencaToken, horarios: c.backupHorarios }, admin.email);
  } catch (e) { voltar("/clientes/novo", { erro: msg(e).includes("Unique") ? "Já existe cliente com esse nome interno" : msg(e) }); }
  voltar(`/clientes/${id}`, { ok: "Cliente cadastrado. A VPS está criando o banco e o sistema (leva uns 2 minutos)." });
}

export async function salvarCliente(f: FormData) {
  await exigirAdmin();
  const id = txt(f, "id");
  if ((await prisma.cliente.findUniqueOrThrow({ where: { id } })).interno) voltar(`/clientes/${id}`, { erro: "O sistema da MXTECH não tem cadastro de cobrança" });
  const d = dadosCliente(f);
  const erro = validar(d);
  if (erro) voltar(`/clientes/${id}?aba=dados`, { erro });
  await prisma.cliente.update({ where: { id }, data: d });
  // faturas em aberto ainda sem boleto acompanham o valor novo
  const valor = d.valorMensal ?? Number((await prisma.plano.findUniqueOrThrow({ where: { id: d.planoId } })).valorMensal);
  await prisma.fatura.updateMany({ where: { clienteId: id, situacao: "ABERTA", codigoSolicitacao: null }, data: { valor } });
  voltar(`/clientes/${id}?aba=dados`, { ok: "Dados salvos" });
}

export async function acaoCliente(f: FormData) {
  const admin = await exigirAdmin();
  const id = txt(f, "id"), acao = txt(f, "acao");
  const c = await prisma.cliente.findUniqueOrThrow({ where: { id } });
  const aqui = `/clientes/${id}`;
  // o sistema da casa não é suspenso, cancelado nem muda de endereço pela Central
  if (c.interno) voltar(aqui, { erro: "O sistema da MXTECH não tem essas ações na Central" });
  switch (acao) {
    case "suspender":
      await prisma.cliente.update({ where: { id }, data: { situacao: "SUSPENSO" } });
      await pedir("SUSPENDER", id, { slug: c.slug }, admin.email);
      voltar(aqui, { ok: "Suspensão pedida à VPS. Os dados ficam guardados." });
    case "reativar":
      await prisma.cliente.update({ where: { id }, data: { situacao: "ATIVO" } });
      await pedir("REATIVAR", id, { slug: c.slug }, admin.email);
      voltar(aqui, { ok: "Reativação pedida à VPS." });
    case "cancelar":
      await prisma.cliente.update({ where: { id }, data: { situacao: "CANCELADO" } });
      await prisma.fatura.updateMany({ where: { clienteId: id, situacao: "ABERTA", codigoSolicitacao: null }, data: { situacao: "CANCELADA" } });
      await pedir("BACKUP", id, { slug: c.slug }, admin.email);
      await pedir("SUSPENDER", id, { slug: c.slug }, admin.email);
      voltar(aqui, { ok: "Cliente cancelado: fiz um backup final e tirei do ar. Boletos já emitidos continuam válidos; cancele-os em Mensalidades se quiser." });
    case "liberar": {
      const dias = Math.min(60, Math.max(1, Math.trunc(num(f, "dias")) || 5));
      const ate = new Date(diaSP().getTime() + dias * 86400000);
      await prisma.cliente.update({ where: { id }, data: { liberadoAte: ate } });
      voltar(aqui, { ok: `Liberado por ${dias} dia(s) mesmo com atraso.` });
    }
    case "retirar-liberacao":
      await prisma.cliente.update({ where: { id }, data: { liberadoAte: null } });
      voltar(aqui, { ok: "Liberação retirada." });
    case "recriar":
      await pedir("CRIAR", id, { slug: c.slug, dominio: c.dominio, token: c.licencaToken, horarios: c.backupHorarios }, admin.email);
      voltar(aqui, { ok: "Pedido de criação reenviado à VPS." });
    case "dominio": {
      const dominio = txt(f, "dominio").toLowerCase();
      if (!DOMINIO.test(dominio)) voltar(aqui, { erro: "Endereço inválido" });
      await prisma.cliente.update({ where: { id }, data: { dominio } });
      await pedir("DOMINIO", id, { slug: c.slug, dominio }, admin.email);
      voltar(aqui, { ok: "Endereço novo pedido à VPS. Aponte o DNS para o IP da VPS antes." });
    }
  }
  voltar(aqui, { erro: "Ação desconhecida" });
}

// ---------- backups

export async function backupAgora(f: FormData) {
  const admin = await exigirAdmin();
  const c = await prisma.cliente.findUniqueOrThrow({ where: { id: txt(f, "id") } });
  await pedir("BACKUP", c.id, { slug: c.slug }, admin.email);
  voltar(`/clientes/${c.id}?aba=backups`, { ok: "Backup pedido. Atualize a página em instantes." });
}

export async function salvarHorarios(f: FormData) {
  const admin = await exigirAdmin();
  const c = await prisma.cliente.findUniqueOrThrow({ where: { id: txt(f, "id") } });
  const hs = [...new Set(f.getAll("horario").map(String).filter((h) => /^\d{2}:\d{2}$/.test(h)).map((h) => h.replace(":", "")))].sort();
  if (!hs.length || hs.some((h) => Number(h.slice(0, 2)) > 23 || Number(h.slice(2)) > 59)) voltar(`/clientes/${c.id}?aba=backups`, { erro: "Informe pelo menos um horário válido" });
  const horarios = hs.join(",");
  await prisma.cliente.update({ where: { id: c.id }, data: { backupHorarios: horarios } });
  await pedir("HORARIOS", c.id, { slug: c.slug, horarios }, admin.email);
  voltar(`/clientes/${c.id}?aba=backups`, { ok: "Horários salvos" });
}

export async function restaurar(f: FormData) {
  const admin = await exigirAdmin();
  const c = await prisma.cliente.findUniqueOrThrow({ where: { id: txt(f, "id") } });
  const arquivo = txt(f, "arquivo");
  if (txt(f, "confirmacao") !== c.slug) voltar(`/clientes/${c.id}?aba=backups`, { erro: `Para restaurar, digite o nome interno do cliente (${c.slug}) na confirmação` });
  if (!/^[a-z0-9]+-\d{8}-\d{4}-[a-z-]+\.dump$/.test(arquivo) || !arquivo.startsWith(`${c.slug}-`)) voltar(`/clientes/${c.id}?aba=backups`, { erro: "Arquivo inválido" });
  await pedir("RESTAURAR", c.id, { slug: c.slug, arquivo }, admin.email);
  voltar(`/clientes/${c.id}?aba=backups`, { ok: `Restauração de ${arquivo} pedida. A VPS guarda o estado atual antes.` });
}

// ---------- versão nova

export async function atualizarTodos() {
  const admin = await exigirAdmin();
  await pedir("ATUALIZAR_TODOS", null, {}, admin.email);
  voltar("/tarefas", { ok: "Atualização pedida: backup de todos, MXTECH primeiro, depois cada cliente." });
}

// ---------- faturas

export async function acaoFatura(f: FormData) {
  await exigirAdmin();
  const id = txt(f, "id"), acao = txt(f, "acao");
  const volta = txt(f, "volta") || "/faturas";
  let ok = "Feito";
  try {
    if (acao === "emitir") await emitirBoleto(id);
    else if (acao === "consultar") await atualizarBoleto(id);
    else if (acao === "pagar") {
      await cancelarBoleto(id, "Recebido por outro meio").catch(() => {});
      await prisma.fatura.update({ where: { id }, data: { situacao: "PAGA", pagaEm: diaSP(), valorPago: undefined, formaPagamento: "MANUAL" } });
    } else if (acao === "cancelar") {
      await cancelarBoleto(id, "Mensalidade cancelada");
      await prisma.fatura.update({ where: { id }, data: { situacao: "CANCELADA" } });
    } else if (acao === "nfse") {
      const n = await emitirNfseFatura(id);
      if (n.situacao !== "AUTORIZADA") throw new Error(`NFS-e recusada: ${n.motivo}`);
      ok = (await prisma.fatura.findUnique({ where: { id } }))?.nfseMsg ?? "NFS-e autorizada";
    } else if (acao === "nfseEmail") {
      await enviarNotaPorEmail(txt(f, "notaId"));
      ok = "NFS-e enviada por e-mail ao cliente";
    } else if (acao === "nfseCancelar") {
      await cancelarNfse(txt(f, "notaId"), "Mensalidade cancelada, servico nao sera cobrado");
      ok = "NFS-e cancelada";
    } else if (acao === "reabrir") {
      await prisma.fatura.update({ where: { id }, data: { situacao: "ABERTA", pagaEm: null, valorPago: null, formaPagamento: null } });
    }
  } catch (e) { voltar(volta, { erro: msg(e) }); }
  voltar(volta, { ok });
}

export async function processarAgora() {
  await exigirAdmin();
  const r = await processar();
  voltar("/faturas", r.erros.length ? { erro: `Feito com erros: ${r.erros.slice(0, 2).join(" · ")}` } : { ok: `${r.criadas} criada(s), ${r.boletos} boleto(s), ${r.emails} e-mail(s), ${r.lembretes} lembrete(s), ${r.pagas} paga(s), ${r.notas} NFS-e` });
}

// ---------- configurações

export async function salvarGeral(f: FormData) {
  await exigirAdmin();
  const geral = await ler("geral");
  const urlPublica = txt(f, "urlPublica").replace(/\/+$/, "");
  await salvar("geral", { ...geral, urlPublica, nomeEmpresa: txt(f, "nomeEmpresa") || "MXTECH", multaPct: num(f, "multaPct"), jurosMesPct: num(f, "jurosMesPct") });
  // campo vazio volta ao padrão; 0 vale onde a tela diz que desliga (aviso antes e só consulta)
  const dias = (nome: keyof typeof REGUA_PADRAO, minimo: number) => {
    const v = Math.trunc(num(f, nome));
    return txt(f, nome) === "" || !Number.isFinite(v) || v < minimo ? REGUA_PADRAO[nome] : v;
  };
  await salvar("regua", {
    diasAvisoAntes: dias("diasAvisoAntes", 0), diasAviso: dias("diasAviso", 1), diasLeitura: dias("diasLeitura", 0),
    diasBloqueio: dias("diasBloqueio", 1), diasAntecedencia: dias("diasAntecedencia", 1),
  });
  // com o Inter já conectado, o endereço público novo vai direto para o webhook (antes só ia no "Salvar e testar"
  // do Inter, e quem salvava o endereço depois ficava com "webhook não cadastrado")
  const inter = await ler("inter");
  if (inter && urlPublica && (urlPublica !== geral.urlPublica || !inter.webhookMsg)) {
    try { await registrarWebhook(urlPublica); } catch (e) { voltar("/configuracoes", { erro: `Salvo, mas o webhook do Inter falhou: ${msg(e)}` }); }
    voltar("/configuracoes", { ok: "Salvo. Webhook do Inter cadastrado." });
  }
  voltar("/configuracoes", { ok: "Salvo" });
}

export async function salvarInterTela(f: FormData) {
  await exigirAdmin();
  try {
    const arquivos: { nome: string; bytes: Buffer }[] = [];
    for (const a of f.getAll("arquivos")) if (a instanceof File && a.size) arquivos.push({ nome: a.name, bytes: Buffer.from(await a.arrayBuffer()) });
    await salvarInter({ clientId: txt(f, "clientId"), clientSecret: txt(f, "clientSecret") || undefined, contaCorrente: txt(f, "contaCorrente"), ambiente: txt(f, "ambiente") === "sandbox" ? "sandbox" : "producao", arquivos });
    await testarInter();
  } catch (e) { voltar("/configuracoes", { erro: msg(e) }); }
  const geral = await ler("geral");
  if (geral.urlPublica) {
    try { await registrarWebhook(geral.urlPublica); } catch (e) { voltar("/configuracoes", { erro: `Inter conectado, mas o webhook falhou: ${msg(e)}` }); }
    voltar("/configuracoes", { ok: "Banco Inter conectado e webhook cadastrado" });
  }
  voltar("/configuracoes", { ok: "Banco Inter conectado. Para a baixa na hora, preencha o Endereço público da Central (bloco Geral) e clique em Salvar lá." });
}

export async function salvarSmtpTela(f: FormData) {
  await exigirAdmin();
  try {
    await salvarSmtp({ host: txt(f, "host"), porta: Math.trunc(num(f, "porta")), seguro: f.get("seguro") === "on", usuario: txt(f, "usuario"), senha: txt(f, "senha") || undefined, remetente: txt(f, "remetente") });
    if (txt(f, "testar")) await enviarEmail({ para: txt(f, "testar"), assunto: "Teste da Central MXTECH", texto: "Se chegou, o e-mail da Central está funcionando." });
  } catch (e) { voltar("/configuracoes", { erro: msg(e) }); }
  voltar("/configuracoes", { ok: "E-mail salvo" });
}

export async function salvarNfseTela(f: FormData) {
  await exigirAdmin();
  const pct = (k: string) => (txt(f, k) ? num(f, k) : null);
  try {
    const a = f.get("pfx");
    const pfx = a instanceof File && a.size ? Buffer.from(await a.arrayBuffer()) : null;
    const op = Math.trunc(num(f, "opSimpNac"));
    const ap = Math.trunc(num(f, "apuracao"));
    const nat = Math.trunc(num(f, "natureza"));
    await salvarConfigNfse({
      automatica: f.get("automatica") === "on", quando: txt(f, "quando") === "PAGAR" ? "PAGAR" : "GERAR", enviarEmail: f.get("enviarEmail") === "on",
      ambiente: txt(f, "ambiente") === "2" ? 2 : 1, serie: Math.trunc(num(f, "serie")), numeroInicial: Math.trunc(num(f, "numeroInicial")) || 1,
      cnpj: txt(f, "cnpj"), inscricaoMunicipal: opc(f, "inscricaoMunicipal"), enviarIm: f.get("enviarIm") === "on", codigoMunicipio: txt(f, "codigoMunicipio"),
      telefone: opc(f, "telefone"), email: opc(f, "email"),
      opSimpNac: op === 1 || op === 2 ? op : 3, apuracao: ap === 2 || ap === 3 ? ap : 1, pTotTribSN: pct("pTotTribSN"), regEspTrib: Math.trunc(num(f, "regEspTrib")),
      natureza: nat === 2 || nat === 4 ? nat : 1, cTribNac: txt(f, "cTribNac"), cNBS: opc(f, "cNBS"), aliquotaIss: pct("aliquotaIss"), descricao: txt(f, "descricao"),
      pfx, senha: txt(f, "senha") || null,
    });
  } catch (e) { voltar("/configuracoes", { erro: msg(e) }); }
  voltar("/configuracoes", { ok: "Nota fiscal salva" });
}

// ---------- tarefas com erro

export async function repetirTarefa(f: FormData) {
  const admin = await exigirAdmin();
  const volta = txt(f, "volta").startsWith("/") ? txt(f, "volta") : "/tarefas";
  const t = await prisma.tarefa.findUnique({ where: { id: txt(f, "id") }, include: { cliente: true } });
  if (!t || !(await repetiveis([t])).has(t.id)) voltar(volta, { erro: "Essa tarefa não pode ser pedida de novo (já foi refeita ou não faz mais sentido)." });
  const c = t.cliente;
  // criar usa os dados atuais do cliente (endereço pode ter sido corrigido depois do erro)
  const parametros = t.tipo === "CRIAR" && c ? { slug: c.slug, dominio: c.dominio, token: c.licencaToken, horarios: c.backupHorarios }
    : Object.fromEntries(Object.entries((t.parametros ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
  await pedir(t.tipo as TipoTarefa, t.clienteId, parametros, admin.email);
  voltar(volta, { ok: `Pedido de novo à VPS: ${TIPOS[t.tipo as TipoTarefa] ?? t.tipo}. Atualize a página em instantes.` });
}
