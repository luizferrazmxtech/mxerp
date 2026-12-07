import { Pagina } from "@/components/ui/Pagina";
import { exigirUsuario } from "@/lib/auth/atual";
import TrocarSenha from "./TrocarSenha";
import DuasEtapas from "./DuasEtapas";

export const dynamic = "force-dynamic";
export const metadata = { title: "Minha senha" };

export default async function Conta() {
  const u = await exigirUsuario();
  return (
    <Pagina titulo="Minha senha" icone="senha" trilha={[{ rotulo: "Minha senha" }]}>
    <div className="max-w-md space-y-4">
      <TrocarSenha />
      <DuasEtapas ativo={u.totpAtivo && !!u.totpSegredo} />
    </div>
    </Pagina>
  );
}
