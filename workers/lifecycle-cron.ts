/**
 * Cloudflare Worker Scheduled Cron Trigger for BunkBy 30-Day Listing Lifecycle
 *
 * Executes Day 30 automatic expiry and bounded `whatsapp_outbound_dispatches`
 * retention cleanup directly against D1.
 *
 * Requires Cloudflare Worker deployment with `wrangler.cron.example.toml` configuration.
 */

import { cleanupExpiredWhatsAppDispatches, createD1AnalyticsAdapter } from "../shared/analytics";
import { runListingLifecycleSweep } from "../shared/listingLifecycle";
import { createD1SharedAdapter } from "../functions/_lib/security";

export interface LifecycleCronEnv {
  DB: any;
}

export default {
  async scheduled(
    _controller: { cron?: string; scheduledTime?: number },
    env: LifecycleCronEnv,
    ctx: { waitUntil: (promise: Promise<any>) => void }
  ) {
    const task = (async () => {
      if (!env.DB) return;
      const dbAdapter = createD1SharedAdapter(env.DB);
      const analyticsDb = createD1AnalyticsAdapter(env.DB);
      const nowMs = Date.now();

      const summary = await runListingLifecycleSweep(dbAdapter, { nowMs });

      await cleanupExpiredWhatsAppDispatches(analyticsDb, { nowMs });
      console.log("[BunkBy Lifecycle Cron]", JSON.stringify(summary));
    })();

    ctx.waitUntil(task);
  },
};
