"use client";

import { useActionState, useState } from "react";
import { CampoCodigo } from "@/app/login/2fa/Forms";
import { ativarDuasEtapas, desativarDuasEtapas, iniciarDuasEtapas, novosCodigosRecuperacao, type EstadoDuasEtapas } from "./doisFatores";

const Erro = ({ e }: { e: EstadoDuasEtapas }) => (e?.erro ? <p className="text-sm text-red-700">{e.erro}</p> : null);

function Codigos({ codigos, fim }: { codigos: string[]; fim: () => void }) {
  const [copiado, setCopiado] = useState(false);
  const texto = `MXTECH ERP - códigos de recuperação (cada um vale uma vez)\n${codigos.join("\n")}`;
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">Guarde estes códigos. Se perder o celular, cada um entra uma vez no lugar do código do aplicativo. Eles não aparecem de novo.</p>
      <ul className="grid grid-cols-2 gap-2 rounded border border-slate-200 bg-slate-50 p-3 font-mono text-[15px] text-slate-800">
        {codigos.map((c) => <li key={c} className="text-center">{c}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-sec" onClick={() => { navigator.clipboard?.writeText(texto).then(() => setCopiado(true)).catch(() => {}); }}>{copiado ? "Copiado" : "Copiar"}</button>
        <a className="btn-sec" download="mxtech-codigos-recuperacao.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(texto)}`}>Baixar .txt</a>
        <button type="button" className="btn" onClick={fim}>Já guardei</button>
      </div>
    </div>
  );
}

/** Minha senha › Verificação em duas etapas: opcional, cada um liga ou desliga a sua. */
export default function DuasEtapas({ ativo: ativoInicial }: { ativo: boolean }) {
  const [ativo, setAtivo] = useState(ativoInicial);
  const [inicio, setInicio] = useState<EstadoDuasEtapas>(null);
  const [iniciando, setIniciando] = useState(false);
  const [codigos, setCodigos] = useState<string[] | null>(null);
  const [eAtivar, ativar, pAtivar] = useActionState<EstadoDuasEtapas, FormData>(async (a, f) => {
    const r = await ativarDuasEtapas(a, f);
    if (r?.codigos) { setCodigos(r.codigos); setInicio(null); }
    if (r?.ativo) setAtivo(true);
    return r;
  }, null);
  const [eDesativar, desativar, pDesativar] = useActionState<EstadoDuasEtapas, FormData>(async (a, f) => {
    const r = await desativarDuasEtapas(a, f);
    if (r?.ativo === false) setAtivo(false);
    return r;
  }, null);
  const [eNovos, novos, pNovos] = useActionState<EstadoDuasEtapas, FormData>(async (a, f) => {
    const r = await novosCodigosRecuperacao(a, f);
    if (r?.codigos) setCodigos(r.codigos);
    return r;
  }, null);
  const [acao, setAcao] = useState<"desativar" | "novos" | null>(null);

  return (
    <div className="cartao space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="font-medium">Verificação em duas etapas (Google Authenticator)</div>
        <span className={`rounded border px-2 py-0.5 text-xs ${ativo ? "border-emerald-300 bg-emerald-50 text-emerald-700" : "border-slate-300 bg-slate-50 text-slate-600"}`}>{ativo ? "Ativa" : "Desligada"}</span>
      </div>
      <p className="text-sm text-slate-600">Opcional. Ligada, o login pede também o código de 6 números do aplicativo no celular: mesmo que alguém descubra sua senha, não entra.</p>

      {codigos ? (
        <Codigos codigos={codigos} fim={() => setCodigos(null)} />
      ) : !ativo && !inicio?.qr ? (
        <div className="space-y-2">
          <button type="button" className="btn" disabled={iniciando} onClick={async () => { setIniciando(true); setInicio(await iniciarDuasEtapas()); setIniciando(false); }}>{iniciando ? "Gerando…" : "Ativar"}</button>
          <Erro e={inicio} />
        </div>
      ) : !ativo && inicio?.qr ? (
        <form action={ativar} className="space-y-3">
          <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-600">
            <li>Instale o <b>Google Authenticator</b> no celular (Play Store ou App Store).</li>
            <li>No aplicativo, toque em <b>+</b> e em <b>Ler código QR</b>.</li>
            <li>Aponte para o código abaixo e digite os 6 números que aparecerem.</li>
          </ol>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={inicio.qr} alt="QR code para o Google Authenticator" className="h-[200px] w-[200px] rounded border border-slate-200" />
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer">Não consegue ler o QR? Digite a chave</summary>
            <p className="mt-2 select-all break-all font-mono text-sm text-slate-800">{inicio.segredo}</p>
          </details>
          <div className="max-w-xs"><CampoCodigo rotulo="Código de 6 números do aplicativo" /></div>
          <Erro e={eAtivar} />
          <div className="flex gap-2">
            <button className="btn" disabled={pAtivar}>{pAtivar ? "Conferindo…" : "Confirmar e ativar"}</button>
            <button type="button" className="btn-sec" onClick={() => setInicio(null)}>Cancelar</button>
          </div>
        </form>
      ) : (
        <div className="space-y-3">
          {!acao && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-sec" onClick={() => setAcao("novos")}>Gerar novos códigos de recuperação</button>
              <button type="button" className="btn-sec" onClick={() => setAcao("desativar")}>Desativar</button>
            </div>
          )}
          {acao && (
            <form action={acao === "desativar" ? desativar : novos} className="space-y-3">
              <div className="max-w-xs"><CampoCodigo key={acao} rotulo={acao === "desativar" ? "Código do aplicativo ou de recuperação" : "Código do aplicativo"} recuperacao={acao === "desativar"} /></div>
              <Erro e={acao === "desativar" ? eDesativar : eNovos} />
              <div className="flex gap-2">
                <button className="btn" disabled={pDesativar || pNovos}>{acao === "desativar" ? "Desativar" : "Gerar códigos"}</button>
                <button type="button" className="btn-sec" onClick={() => setAcao(null)}>Cancelar</button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
