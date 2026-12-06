"use client";

import { useActionState, useState } from "react";
import Icone from "@/components/Icone";
import { ativarDoisFatores, cancelarEntrada, verificarCodigo, type EstadoCodigo } from "./actions";

// entrar no sistema recarregando a página inteira: o layout raiz passa a desenhar o menu (navegação sem recarga
// deixaria a tela do sistema sem menu, o contrário do bug do login dentro do menu)
const ir = (url: string) => window.location.assign(url);

function Erro({ e }: { e: EstadoCodigo }) {
  if (!e?.erro) return null;
  return <p className="flex items-start gap-2 rounded border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700"><Icone nome="alerta" size={15} className="mt-0.5 shrink-0" />{e.erro}</p>;
}

function CampoCodigo({ rotulo, recuperacao }: { rotulo: string; recuperacao?: boolean }) {
  return (
    <label className="block space-y-1.5 text-[13px] font-semibold text-slate-700">
      <span>{rotulo}</span>
      <input
        name="codigo" required autoFocus autoComplete="one-time-code"
        inputMode={recuperacao ? "text" : "numeric"} pattern={recuperacao ? undefined : "[0-9 ]{6,7}"} maxLength={recuperacao ? 11 : 7}
        placeholder={recuperacao ? "xxxxx-xxxxx" : "000000"}
        className="campo h-12 text-center text-[22px] font-normal tracking-[0.3em]"
      />
    </label>
  );
}

function Voltar() {
  return (
    <button type="button" onClick={async () => { await cancelarEntrada(); ir("/login"); }} className="w-full text-center text-[12px] text-slate-500 hover:underline">
      Voltar e entrar com outro usuário
    </button>
  );
}

/** Quem já tem o aplicativo: digita o código (ou um código de recuperação). */
export function DigitarCodigo({ voltar, nome }: { voltar: string; nome: string }) {
  const [estado, act, pendente] = useActionState<EstadoCodigo, FormData>(async (a, f) => {
    const r = await verificarCodigo(a, f);
    if (r?.ir && !r.erro) ir(r.ir);
    return r;
  }, null);
  const [recuperacao, setRecuperacao] = useState(false);
  return (
    <form action={act} className="cartao space-y-5 p-7 shadow-lg shadow-slate-200/60">
      <div>
        <h2 className="text-[22px] font-semibold text-slate-800">Verificação em duas etapas</h2>
        <p className="mt-1 text-[14px] text-slate-500">
          Olá, {nome.split(" ")[0]}. {recuperacao ? "Digite um dos códigos de recuperação que você guardou (cada um vale uma vez)." : "Abra o Google Authenticator no celular e digite o código de 6 números do MXTECH ERP."}
        </p>
      </div>
      <input type="hidden" name="voltar" value={voltar} />
      <CampoCodigo key={String(recuperacao)} rotulo={recuperacao ? "Código de recuperação" : "Código do aplicativo"} recuperacao={recuperacao} />
      <Erro e={estado} />
      <button className="btn-marca h-11 w-full text-[15px]" disabled={pendente || (!!estado?.ir && !estado.erro)}>{pendente || (estado?.ir && !estado.erro) ? "Entrando…" : "Entrar"}</button>
      <button type="button" onClick={() => setRecuperacao((v) => !v)} className="w-full text-center text-[12px] text-marca hover:underline">
        {recuperacao ? "Usar o código do aplicativo" : "Perdi o celular: usar código de recuperação"}
      </button>
      <Voltar />
      <p className="text-center text-[12px] text-slate-400">Sem o celular e sem os códigos? Peça ao administrador para zerar o seu Google Authenticator em Usuários.</p>
    </form>
  );
}

/** Primeiro acesso: QR code para o aplicativo, confirmação com o primeiro código e os códigos de recuperação. */
export function CadastrarApp({ voltar, qr, segredo }: { voltar: string; qr: string; segredo: string }) {
  const [estado, act, pendente] = useActionState<EstadoCodigo, FormData>(ativarDoisFatores, null);
  const [copiado, setCopiado] = useState(false);
  if (estado?.codigos) {
    const texto = `MXTECH ERP - códigos de recuperação (cada um vale uma vez)\n${estado.codigos.join("\n")}`;
    return (
      <div className="cartao space-y-5 p-7 shadow-lg shadow-slate-200/60">
        <div>
          <h2 className="text-[22px] font-semibold text-slate-800">Pronto! Guarde estes códigos</h2>
          <p className="mt-1 text-[14px] text-slate-500">Se você perder o celular, cada código abaixo entra uma vez no lugar do código do aplicativo. Eles não aparecem de novo.</p>
        </div>
        <ul className="grid grid-cols-2 gap-2 rounded border border-slate-200 bg-slate-50 p-3 font-mono text-[15px] text-slate-800">
          {estado.codigos.map((c) => <li key={c} className="text-center">{c}</li>)}
        </ul>
        <div className="flex gap-2">
          <button type="button" className="btn-sec flex-1" onClick={() => { navigator.clipboard?.writeText(texto).then(() => setCopiado(true)).catch(() => {}); }}>{copiado ? "Copiado" : "Copiar"}</button>
          <a className="btn-sec flex-1 text-center" download="mxtech-codigos-recuperacao.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(texto)}`}>Baixar .txt</a>
        </div>
        <button type="button" className="btn-marca h-11 w-full text-[15px]" onClick={() => ir(estado.ir ?? "/")}>Já guardei, entrar no sistema</button>
      </div>
    );
  }
  return (
    <form action={act} className="cartao space-y-4 p-7 shadow-lg shadow-slate-200/60">
      <div>
        <h2 className="text-[22px] font-semibold text-slate-800">Ative a verificação em duas etapas</h2>
        <p className="mt-1 text-[14px] text-slate-500">Obrigatória para entrar no sistema. Faça uma vez só:</p>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-[13px] text-slate-600">
        <li>Instale o <b>Google Authenticator</b> no celular (Play Store ou App Store).</li>
        <li>No aplicativo, toque em <b>+</b> e em <b>Ler código QR</b>.</li>
        <li>Aponte para o código abaixo e digite os 6 números que aparecerem.</li>
      </ol>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={qr} alt="QR code para o Google Authenticator" className="mx-auto h-[200px] w-[200px] rounded border border-slate-200" />
      <details className="text-center text-[12px] text-slate-500">
        <summary className="cursor-pointer">Não consegue ler o QR? Digite a chave</summary>
        <p className="mt-2 select-all break-all font-mono text-[14px] text-slate-800">{segredo}</p>
      </details>
      <input type="hidden" name="voltar" value={voltar} />
      <CampoCodigo rotulo="Código de 6 números do aplicativo" />
      <Erro e={estado} />
      <button className="btn-marca h-11 w-full text-[15px]" disabled={pendente}>{pendente ? "Conferindo…" : "Ativar e entrar"}</button>
      <Voltar />
    </form>
  );
}
