"use client";

import { useRef, useState, type ReactNode } from "react";
import { consultarCnpj } from "@/app/consultas";
import { cnpjValido, digitos, erroDocumento, mascaraCep, mascaraDocumento, mascaraTelefone, sugerirSlug } from "@/lib/documentos";
import { Bloco, Campo } from "./ui";
import Icone from "./Icone";

const UFS = ["AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB", "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"];

/** Só dados simples passam do servidor para o formulário (Decimal e Date do Prisma não passam). */
export type ClienteForm = {
  documento: string; nome: string; nomeFantasia: string | null; inscricaoEstadual: string | null; email: string; telefone: string | null;
  cep: string | null; logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cidade: string | null; uf: string | null;
  planoId: string | null; valorMensal: number | null; maxEmpresas: number | null; maxUsuarios: number | null; diaVencimento: number; inicioCobranca: string; observacoes: string | null; emitirNota?: boolean;
};
export type PlanoForm = { id: string; nome: string; valorMensal: number; maxEmpresas: number; maxUsuarios: number };

type Status = { tipo: "ok" | "erro" | "info" | "carregando"; texto: ReactNode } | null;

/** Linha de retorno abaixo do campo (buscando…, preenchido pela Receita, erro). */
function Retorno({ s }: { s: Status }) {
  if (!s) return null;
  const cor = s.tipo === "erro" ? "text-red-700" : s.tipo === "ok" ? "text-emerald-700" : "text-slate-500";
  return (
    <p className={`mt-1 flex items-start gap-1 text-[12px] ${cor}`}>
      <Icone nome={s.tipo === "erro" ? "atrasado" : s.tipo === "ok" ? "ok" : s.tipo === "carregando" ? "carregando" : "buscar"} size={13} className={`mt-px shrink-0 ${s.tipo === "carregando" ? "animate-spin" : ""}`} />
      <span>{s.texto}</span>
    </p>
  );
}

/** Campo com botão de lupa colado à direita (CNPJ e CEP). */
function ComBusca({ children, onBuscar, ocupado, titulo }: { children: ReactNode; onBuscar: () => void; ocupado: boolean; titulo: string }) {
  return (
    <div className="flex">
      <div className="min-w-0 flex-1 [&_.campo]:rounded-r-none">{children}</div>
      <button type="button" onClick={onBuscar} disabled={ocupado} title={titulo} aria-label={titulo}
        className="-ml-px inline-flex items-center gap-1 rounded-r border border-slate-300 bg-[#f8f9fa] px-3 text-[13px] text-slate-700 hover:bg-[#e9ecef] disabled:opacity-60">
        <Icone nome={ocupado ? "carregando" : "buscar"} size={15} className={ocupado ? "animate-spin" : ""} />
        <span className="hidden sm:inline">Buscar</span>
      </button>
    </div>
  );
}

/**
 * Cadastro do cliente (novo e edição), em blocos: dados (com busca por CNPJ na Receita), endereço de cobrança
 * (com busca por CEP), sistema (só no novo: nome interno e endereço sugeridos pelo nome) e plano/cobrança.
 */
export default function FormCliente({ c, planos, novo }: { c?: ClienteForm | null; planos: PlanoForm[]; novo?: { dominioBase: string } }) {
  const v = (x: unknown) => (x == null ? "" : String(x));
  const [d, setD] = useState({
    documento: mascaraDocumento(v(c?.documento)), nome: v(c?.nome), nomeFantasia: v(c?.nomeFantasia), inscricaoEstadual: v(c?.inscricaoEstadual),
    email: v(c?.email), telefone: mascaraTelefone(v(c?.telefone)),
    cep: mascaraCep(v(c?.cep)), logradouro: v(c?.logradouro), numero: v(c?.numero), complemento: v(c?.complemento),
    bairro: v(c?.bairro), cidade: v(c?.cidade), uf: v(c?.uf).toUpperCase(),
    slug: "", dominio: "",
  });
  const [planoId, setPlanoId] = useState(c?.planoId ?? planos[0]?.id ?? "");
  const [stDoc, setStDoc] = useState<Status>(null);
  const [stCep, setStCep] = useState<Status>(null);
  const [buscandoDoc, setBuscandoDoc] = useState(false);
  const [buscandoCep, setBuscandoCep] = useState(false);
  const [saiuDoc, setSaiuDoc] = useState(false);
  // o nome interno e o endereço acompanham o nome até a pessoa mexer neles
  const slugManual = useRef(false), dominioManual = useRef(false);
  const ultimoCnpj = useRef(digitos(c?.documento));
  const numeroRef = useRef<HTMLInputElement>(null);

  /** Atualiza campos e, no cadastro novo, sugere o nome interno e o endereço de acesso. */
  function mudar(p: Partial<typeof d>) {
    setD((a) => {
      const n = { ...a, ...p };
      if (novo && !slugManual.current && ("nome" in p || "nomeFantasia" in p)) n.slug = sugerirSlug(n.nomeFantasia || n.nome);
      if (novo && !dominioManual.current && n.slug !== a.slug) n.dominio = n.slug ? `${n.slug}.${novo.dominioBase}` : "";
      return n;
    });
  }

  async function buscarDocumento(valor = d.documento) {
    const doc = digitos(valor);
    if (doc.length !== 14) { setStDoc({ tipo: "erro", texto: doc.length === 11 ? "A busca é só para CNPJ. Para CPF, preencha os dados à mão." : "Digite os 14 números do CNPJ para buscar." }); return; }
    if (!cnpjValido(doc)) { setStDoc({ tipo: "erro", texto: "CNPJ inválido: confira os dígitos." }); return; }
    ultimoCnpj.current = doc;
    setBuscandoDoc(true);
    setStDoc({ tipo: "carregando", texto: "Buscando na Receita…" });
    const r = await consultarCnpj(doc).catch((e: Error) => ({ ok: false as const, mensagem: e.message }));
    setBuscandoDoc(false);
    if (!r.ok) { setStDoc({ tipo: "erro", texto: r.mensagem }); return; }
    const x = r.dados;
    // só preenche o que veio; o que a base não tem fica como a pessoa digitou
    const p: Partial<typeof d> = {};
    const por = (k: keyof typeof d, val: string) => { if (val) p[k] = val; };
    por("nome", x.razaoSocial); por("nomeFantasia", x.nomeFantasia); por("inscricaoEstadual", x.inscricaoEstadual);
    por("email", x.email); por("telefone", mascaraTelefone(x.telefone));
    por("cep", mascaraCep(x.cep)); por("logradouro", x.logradouro); por("numero", x.numero); por("complemento", x.complemento);
    por("bairro", x.bairro); por("cidade", x.cidade); por("uf", x.uf);
    mudar(p);
    setStCep(null);
    setStDoc({
      tipo: x.avisos.length ? "info" : "ok",
      texto: <>Preenchido pela Receita ({x.fonte}){x.situacao ? ` · situação ${x.situacao.toLowerCase()}` : ""}.{x.avisos.map((a) => <span key={a} className="block text-amber-700">{a}</span>)}</>,
    });
  }

  async function buscarCep(valor = d.cep) {
    const n = digitos(valor);
    if (n.length !== 8) { setStCep({ tipo: "erro", texto: "Digite os 8 números do CEP." }); return; }
    setBuscandoCep(true);
    setStCep({ tipo: "carregando", texto: "Buscando o CEP…" });
    try {
      const r = await fetch(`https://viacep.com.br/ws/${n}/json/`).then((x) => x.json());
      if (r.erro) { setStCep({ tipo: "erro", texto: "CEP não encontrado. Preencha o endereço à mão." }); return; }
      mudar({ logradouro: r.logradouro || d.logradouro, bairro: r.bairro || d.bairro, cidade: r.localidade || d.cidade, uf: r.uf || d.uf, complemento: d.complemento || r.complemento || "" });
      setStCep({ tipo: "ok", texto: `${r.localidade}/${r.uf}${r.logradouro ? "" : " (CEP geral da cidade: informe a rua)"}` });
      numeroRef.current?.focus();
    } catch {
      setStCep({ tipo: "erro", texto: "Não consegui consultar o CEP agora. Preencha o endereço à mão." });
    } finally { setBuscandoCep(false); }
  }

  const docErro = saiuDoc && digitos(d.documento) ? erroDocumento(d.documento) : null;
  const plano = planos.find((p) => p.id === planoId);
  const moeda = (x: unknown) => `R$ ${Number(x).toFixed(2).replace(".", ",")}`;

  return (
    <>
      <Bloco icone="documento" titulo={<>Informe os <b>dados</b> do cliente</>} subtitulo="Digite o CNPJ e clique em Buscar: razão social, contato e endereço vêm da Receita">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
          <div className="col-span-2">
            <Campo rotulo="CPF/CNPJ (pagador)" obrig>
              <ComBusca onBuscar={() => buscarDocumento()} ocupado={buscandoDoc} titulo="Buscar dados do CNPJ na Receita">
                <input name="documento" className="campo" inputMode="numeric" autoComplete="off" placeholder="00.000.000/0000-00" required value={d.documento}
                  onChange={(e) => {
                    const m = mascaraDocumento(e.target.value);
                    mudar({ documento: m });
                    setStDoc(null);
                    setSaiuDoc(false);
                    // CNPJ completo e novo: busca sozinho
                    const n = digitos(m);
                    if (n.length === 14 && cnpjValido(n) && n !== ultimoCnpj.current) buscarDocumento(m);
                  }}
                  onBlur={() => setSaiuDoc(true)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); buscarDocumento(); } }} />
              </ComBusca>
            </Campo>
            {docErro && !stDoc ? <Retorno s={{ tipo: "erro", texto: docErro }} /> : <Retorno s={stDoc} />}
          </div>
          <Campo rotulo="Nome / razão social" obrig className="col-span-2 md:col-span-4"><input name="nome" className="campo" required value={d.nome} onChange={(e) => mudar({ nome: e.target.value })} /></Campo>
          <Campo rotulo="Nome fantasia" className="col-span-2 md:col-span-3"><input name="nomeFantasia" className="campo" value={d.nomeFantasia} onChange={(e) => mudar({ nomeFantasia: e.target.value })} /></Campo>
          <Campo rotulo="Inscrição estadual" className="col-span-2 md:col-span-1"><input name="inscricaoEstadual" className="campo" inputMode="numeric" placeholder="isento" value={d.inscricaoEstadual} onChange={(e) => mudar({ inscricaoEstadual: e.target.value })} /></Campo>
          <Campo rotulo="Telefone / WhatsApp" className="col-span-2 md:col-span-2"><input name="telefone" className="campo" inputMode="tel" placeholder="(00) 00000-0000" value={d.telefone} onChange={(e) => mudar({ telefone: mascaraTelefone(e.target.value) })} /></Campo>
          <Campo rotulo="E-mail (recebe as mensalidades)" obrig className="col-span-2 md:col-span-6"><input name="email" type="email" className="campo" required value={d.email} onChange={(e) => mudar({ email: e.target.value })} /></Campo>
        </div>
      </Bloco>

      <Bloco icone="local" titulo={<>Informe o <b>endereço</b> de cobrança</>} subtitulo="É o endereço do pagador que sai no boleto. Digite o CEP e o resto vem sozinho">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
          <div className="col-span-2 md:col-span-2">
            <Campo rotulo="CEP">
              <ComBusca onBuscar={() => buscarCep()} ocupado={buscandoCep} titulo="Buscar endereço pelo CEP">
                <input name="cep" className="campo" inputMode="numeric" placeholder="00000-000" value={d.cep}
                  onChange={(e) => { const m = mascaraCep(e.target.value); mudar({ cep: m }); setStCep(null); if (digitos(m).length === 8 && digitos(m) !== digitos(d.cep)) buscarCep(m); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); buscarCep(); } }} />
              </ComBusca>
            </Campo>
            <Retorno s={stCep} />
          </div>
          <Campo rotulo="Endereço" className="col-span-2 md:col-span-4"><input name="logradouro" className="campo" value={d.logradouro} onChange={(e) => mudar({ logradouro: e.target.value })} /></Campo>
          <Campo rotulo="Número" className="col-span-1"><input ref={numeroRef} name="numero" className="campo" value={d.numero} onChange={(e) => mudar({ numero: e.target.value })} /></Campo>
          <Campo rotulo="Complemento" className="col-span-1 md:col-span-2"><input name="complemento" className="campo" value={d.complemento} onChange={(e) => mudar({ complemento: e.target.value })} /></Campo>
          <Campo rotulo="Bairro" className="col-span-2 md:col-span-3"><input name="bairro" className="campo" value={d.bairro} onChange={(e) => mudar({ bairro: e.target.value })} /></Campo>
          <Campo rotulo="Cidade" className="col-span-1 md:col-span-4"><input name="cidade" className="campo" value={d.cidade} onChange={(e) => mudar({ cidade: e.target.value })} /></Campo>
          <Campo rotulo="UF" className="col-span-1 md:col-span-2">
            <select name="uf" className="campo" value={d.uf} onChange={(e) => mudar({ uf: e.target.value })}>
              <option value="">—</option>
              {UFS.map((u) => <option key={u}>{u}</option>)}
            </select>
          </Campo>
        </div>
      </Bloco>

      {novo && (
        <Bloco icone="internet" titulo={<>Informe o <b>sistema</b> do cliente</>} subtitulo="Sugeridos pelo nome do cliente. Pode trocar antes de criar">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <Campo rotulo="Nome interno (banco e sistema; não muda depois)" obrig>
                <input name="slug" className="campo font-mono" placeholder="polimodas" pattern="[a-z][a-z0-9]{1,29}" required autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  title="Só letras minúsculas e números, começando com letra" value={d.slug}
                  onChange={(e) => { slugManual.current = true; mudar({ slug: e.target.value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 30) }); }} />
              </Campo>
              <p className="mt-1 text-[12px] text-slate-500">Só letras minúsculas e números, sem espaço.</p>
            </div>
            <div>
              <Campo rotulo="Endereço de acesso" obrig>
                <input name="dominio" className="campo font-mono" placeholder={`polimodas.${novo.dominioBase}`} required autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  value={d.dominio} onChange={(e) => { dominioManual.current = true; mudar({ dominio: e.target.value.toLowerCase().replace(/\s/g, "") }); }} />
              </Campo>
              <p className="mt-1 text-[12px] text-slate-500">
                {d.dominio ? <>O cliente vai entrar em <b className="text-slate-700">https://{d.dominio}</b>. </> : null}
                Qualquer <b>*.{novo.dominioBase}</b> já funciona (DNS curinga). Domínio próprio do cliente precisa apontar para a VPS.
              </p>
            </div>
          </div>
        </Bloco>
      )}

      <Bloco icone="dinheiro" titulo={<>Informe o <b>plano</b> e a cobrança</>} subtitulo="Campos vazios usam o que está no plano">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
          <Campo rotulo="Plano" obrig className="col-span-2 md:col-span-3">
            <select name="planoId" className="campo" value={planoId} onChange={(e) => setPlanoId(e.target.value)} required>
              {planos.map((p) => <option key={p.id} value={p.id}>{p.nome} · {moeda(p.valorMensal)}</option>)}
            </select>
            {plano && <span className="mt-1 block text-[12px] text-slate-500">{moeda(plano.valorMensal)}/mês · até {plano.maxEmpresas} CNPJ(s) · {plano.maxUsuarios} usuário(s)</span>}
          </Campo>
          <Campo rotulo="Valor combinado" className="col-span-1 md:col-span-1"><input name="valorMensal" className="campo" inputMode="decimal" placeholder={plano ? Number(plano.valorMensal).toFixed(2).replace(".", ",") : ""} defaultValue={c?.valorMensal != null ? Number(c.valorMensal).toFixed(2).replace(".", ",") : ""} /></Campo>
          <Campo rotulo="Dia do vencimento" className="col-span-1 md:col-span-1"><input name="diaVencimento" type="number" min={1} max={28} className="campo" defaultValue={c?.diaVencimento ?? 10} /></Campo>
          <Campo rotulo="Cobrar a partir de" className="col-span-2 md:col-span-1"><input name="inicioCobranca" type="date" className="campo" defaultValue={c?.inicioCobranca ?? ""} /></Campo>
          <Campo rotulo="Máx. CNPJs" className="col-span-1 md:col-span-1"><input name="maxEmpresas" type="number" min={1} className="campo" placeholder={v(plano?.maxEmpresas)} defaultValue={v(c?.maxEmpresas)} /></Campo>
          <Campo rotulo="Máx. usuários" className="col-span-1 md:col-span-1"><input name="maxUsuarios" type="number" min={1} className="campo" placeholder={v(plano?.maxUsuarios)} defaultValue={v(c?.maxUsuarios)} /></Campo>
          <Campo rotulo="Observações" className="col-span-2 md:col-span-4"><input name="observacoes" className="campo" defaultValue={v(c?.observacoes)} /></Campo>
          <label className="col-span-2 flex items-center gap-2 pt-5 text-[13px] md:col-span-2" title="A nota sai pela VFX, com a configuração de Configurações › Nota fiscal"><input type="checkbox" name="emitirNota" defaultChecked={c?.emitirNota ?? false} /> <b>Emitir NFS-e</b> automática das mensalidades</label>
        </div>
      </Bloco>
    </>
  );
}
