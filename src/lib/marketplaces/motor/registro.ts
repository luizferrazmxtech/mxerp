import type { AdaptadorMarketplace } from "./adaptador";
import type { CanalMotor } from "./canais";
import { adaptadorTikTok } from "../tiktok/tiktok";
import { adaptadorAmazon } from "../amazon/amazon";
import { adaptadorMagalu } from "../magalu/magalu";
import { adaptadorShein } from "../shein/shein";

/** Adaptador de cada canal do motor. Um marketplace novo entra aqui e em canais.ts. */
const ADAPTADORES: Record<CanalMotor, AdaptadorMarketplace> = {
  TIKTOK: adaptadorTikTok,
  AMAZON: adaptadorAmazon,
  MAGALU: adaptadorMagalu,
  SHEIN: adaptadorShein,
};

export const adaptador = (canal: CanalMotor) => ADAPTADORES[canal];
