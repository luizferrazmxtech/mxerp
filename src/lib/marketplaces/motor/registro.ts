import type { AdaptadorMarketplace } from "./adaptador";
import type { CanalMotor } from "./canais";
import { adaptadorTikTok } from "../tiktok/tiktok";
import { adaptadorAmazon } from "../amazon/amazon";

/** Adaptador de cada canal do motor. Um marketplace novo entra aqui e em canais.ts. */
const ADAPTADORES: Record<CanalMotor, AdaptadorMarketplace> = {
  TIKTOK: adaptadorTikTok,
  AMAZON: adaptadorAmazon,
};

export const adaptador = (canal: CanalMotor) => ADAPTADORES[canal];
