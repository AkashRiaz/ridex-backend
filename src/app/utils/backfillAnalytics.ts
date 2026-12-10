/*
 * Fills listing_daily_stats from existing data (saves, chats, offers, test rides).
 * Run once after deploying analytics: npm run analytics:backfill
 * Safe to run again; views are tracked only from the deploy onwards.
 */
import { prisma } from "../lib/prisma";
import { AnalyticsService } from "../module/analytics/analytics.service";

const runBackfill = async () => {
  try {
    await prisma.$connect();

    const rows = await AnalyticsService.backfillListingStats();

    console.log(`Analytics backfill completed: ${rows} daily rows written.`);
  } catch (error) {
    console.error("Error running analytics backfill:", error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

runBackfill();
