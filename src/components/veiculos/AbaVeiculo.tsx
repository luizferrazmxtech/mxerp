"use client";

import { useState } from "react";
import Icone from "@/components/Icone";
import { Bloco, Campo } from "@/components/ui/Pagina";
import { Ajuda, LinhaToggle } from "@/components/itens/AbasVerticais";
import {
  CAMBIOS, COMBUSTIVEIS, CONDICOES, COND_VEIC, CORES_DENATRAN, OPCIONAIS, TIPOS_VEICULO, TP_OP, TP_REST, VEICULO_VAZIO,
  chassiValido, nomeSugerido, placaValida, renavamValido, type DadosVeiculo,
} from "@/lib/veiculos/tipos";

/** Aba "Veículo" do cadastro de produto (loja de veículos). `valor` null = o produto não é veículo. */
export default function AbaVeiculo({ valor, onChange, nome, onNome }: {
  valor: DadosVeiculo | null | undefined; onChange: (v: DadosVeiculo | null) => void;
  nome: string; onNome: (n: string) => void;
}) {
  const [novoOpcional, setNovoOpcional] = useState("");
  const v = valor ?? null;
  const set = <K extends keyof DadosVeiculo>(k: K, x: DadosVeiculo[K]) => v && onChange({ ...v, [k]: x });
  const sugerido = v ? nomeSugerido(v) : "";
  const txt = (k: keyof DadosVeiculo, rotulo: string, extra: { classe?: string; placeholder?: string; maiusculo?: boolean; ajuda?: string; erro?: string | false } = {}) => (
    <label className={`block ${extra.classe ?? ""}`}>
      <span className="rotulo">{rotulo}{extra.ajuda && <Ajuda texto={extra.ajuda} />}</span>
      <input className={`campo ${extra.erro ? "border-red-400" : ""}`} value={String(v?.[k] ?? "")} placeholder={extra.placeholder}
        onChange={(e) => set(k, (extra.maiusculo ? e.target.value.toUpperCase() : e.target.value) as never)} />
      {extra.erro && <span className="text-[11px] text-red-600">{extra.erro}</span>}
    </label>
  );
  const sel = (k: keyof DadosVeiculo, rotulo: string, lista: readonly { valor: string; nome: string }[], vazio?: string, classe = "") => (
    <Campo rotulo={rotulo} className={classe}>
      <select className="campo" value={String(v?.[k] ?? "")} onChange={(e) => set(k, e.target.value as never)}>
        {vazio !== undefined && <option value="">{vazio}</option>}
        {lista.map((o) => <option key={o.valor} value={o.valor}>{o.nome}</option>)}
      </select>
    </Campo>
  );

  return (
    <>
      <Bloco icone="veiculo" titulo={<>Este produto é um <b>veículo</b>?</>}>
        <LinhaToggle titulo="Cadastrar como veículo" texto="Cada veículo é um item único no estoque (quantidade 1), aparece na tela Veículos e leva chassi, placa e RENAVAM para a nota fiscal."
          ligado={!!v} onChange={(on) => onChange(on ? { ...VEICULO_VAZIO } : null)} />
      </Bloco>
      {v && (
        <>
          <Bloco icone="editar" titulo={<>Informe a <b>identificação</b> do veículo</>}>
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              {sel("condicao", "Condição", CONDICOES)}
              {sel("tipo", "Tipo", TIPOS_VEICULO)}
              {txt("marca", "Marca", { placeholder: "Ex.: Volkswagen" })}
              {txt("modelo", "Modelo", { placeholder: "Ex.: Gol" })}
              {txt("versao", "Versão", { placeholder: "Ex.: 1.0 MPI Trendline", classe: "lg:col-span-2" })}
              {txt("anoFabricacao", "Ano de fabricação", { placeholder: "2020" })}
              {txt("anoModelo", "Ano do modelo", { placeholder: "2021" })}
              {txt("placa", "Placa", { placeholder: "ABC1D23", maiusculo: true, erro: !!v.placa.trim() && !placaValida(v.placa) && "Placa inválida" })}
              {txt("chassi", "Chassi (VIN)", { maiusculo: true, classe: "lg:col-span-2", ajuda: "17 letras e números, sem I, O e Q.", erro: v.chassi.trim().length >= 5 && !chassiValido(v.chassi) && "O VIN tem 17 caracteres (sem I, O e Q)" })}
              {txt("renavam", "RENAVAM", { erro: !!v.renavam.trim() && !renavamValido(v.renavam) && "Dígito verificador não confere" })}
            </div>
            {sugerido && sugerido !== nome && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded border border-sky-200 bg-sky-50 px-3 py-2 text-[12px]">
                <Icone nome="detalhes" size={13} /> Nome sugerido: <b>{sugerido}</b>
                <button type="button" className="btn-sec ml-auto py-0.5 text-[12px]" onClick={() => onNome(sugerido)}>Usar este nome</button>
              </div>
            )}
          </Bloco>

          <Bloco icone="detalhes" titulo={<>Descreva as <b>características</b></>}>
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              {txt("cor", "Cor", { placeholder: "Ex.: Prata Sirius" })}
              {sel("corDenatran", "Cor (DENATRAN)", CORES_DENATRAN, "Selecione")}
              {sel("combustivel", "Combustível", COMBUSTIVEIS)}
              {sel("cambio", "Câmbio", CAMBIOS, "Selecione")}
              {txt("km", "Quilometragem", { placeholder: "0" })}
              {txt("portas", "Portas")}
              {txt("potencia", "Potência (CV)")}
              {txt("cilindradas", "Cilindradas (cc)")}
              {txt("numeroMotor", "Número do motor", { maiusculo: true })}
              {txt("lotacao", "Lotação (passageiros)", { ajuda: "Inclui o motorista." })}
              <Campo rotulo="Data de entrada na loja"><input type="date" className="campo" value={v.dataEntrada} onChange={(e) => set("dataEntrada", e.target.value)} /></Campo>
              <div />
              {txt("codigoFipe", "Código FIPE", { placeholder: "005340-6" })}
              {txt("valorFipe", "Valor FIPE (R$)")}
            </div>
            <div className="mt-4">
              <span className="rotulo">Opcionais</span>
              <div className="flex flex-wrap gap-1.5">
                {[...new Set([...OPCIONAIS, ...v.opcionais])].map((o) => {
                  const marcado = v.opcionais.includes(o);
                  return (
                    <button type="button" key={o} onClick={() => set("opcionais", marcado ? v.opcionais.filter((x) => x !== o) : [...v.opcionais, o])}
                      className={`rounded-full border px-2.5 py-0.5 text-[12px] ${marcado ? "border-marca bg-marca text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>
                      {marcado && "✓ "}{o}
                    </button>
                  );
                })}
              </div>
              <div className="mt-2 flex max-w-sm gap-2">
                <input className="campo" placeholder="Outro opcional" value={novoOpcional} onChange={(e) => setNovoOpcional(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (novoOpcional.trim()) { set("opcionais", [...v.opcionais, novoOpcional.trim()]); setNovoOpcional(""); } } }} />
                <button type="button" className="btn-sec" onClick={() => { if (novoOpcional.trim()) { set("opcionais", [...v.opcionais, novoOpcional.trim()]); setNovoOpcional(""); } }}>Adicionar</button>
              </div>
            </div>
            <Campo rotulo="Observações (estado, revisões, histórico)" className="mt-3">
              <textarea className="campo min-h-20" value={v.observacoes} onChange={(e) => set("observacoes", e.target.value)} />
            </Campo>
          </Bloco>

          <Bloco icone="fiscal" titulo={<>Dados do veículo para a <b>NF-e</b></>}
            subtitulo={v.condicao === "NOVO"
              ? "Veículo 0 km: a NF-e leva o grupo de veículo novo (veicProd) e todos os campos abaixo são exigidos pela SEFAZ. Veículo novo não sai em NFC-e."
              : "Usado e seminovo saem como mercadoria; marca/modelo, ano, placa, chassi, RENAVAM, cor e km vão nas informações do item da nota. Os campos abaixo só são usados no 0 km."}>
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              {sel("tpOp", "Tipo da operação", TP_OP, undefined, "lg:col-span-2")}
              {sel("tpRest", "Restrição", TP_REST)}
              {sel("condVeic", "Condição do veículo", COND_VEIC)}
              {txt("codigoCor", "Código da cor (montadora)", { maiusculo: true })}
              {txt("tpPint", "Tipo de pintura", { maiusculo: true, placeholder: "S, M, P…", ajuda: "Letra da montadora: S sólida, M metálica, P perolizada, F fosca." })}
              {txt("tpVeic", "Tipo de veículo (RENAVAM)", { placeholder: "06", ajuda: "Código da tabela RENAVAM. Ex.: 06 automóvel, 04 motocicleta, 13 caminhonete, 14 caminhão." })}
              {txt("espVeic", "Espécie (RENAVAM)", { placeholder: "1", ajuda: "1 passageiro, 2 carga, 3 misto, 4 corrida, 5 tração, 6 especial." })}
              {txt("cMod", "Código marca/modelo (RENAVAM)")}
              {txt("numeroSerie", "Número de série")}
              {txt("cmt", "Capacidade máx. de tração (t)")}
              {txt("distEixos", "Distância entre eixos (mm)")}
              <Campo rotulo="VIN remarcado?">
                <select className="campo" value={v.condVin} onChange={(e) => set("condVin", e.target.value)}><option value="N">Normal</option><option value="R">Remarcado</option></select>
              </Campo>
            </div>
            <p className="mt-2 text-[11px] text-slate-500">Na revenda de usado por empresa do regime normal em SP, use CST 20 com redução de 95% da base (aba Fiscal). No Simples Nacional, CSOSN 102. Confirme com o contador.</p>
          </Bloco>
        </>
      )}
    </>
  );
}

