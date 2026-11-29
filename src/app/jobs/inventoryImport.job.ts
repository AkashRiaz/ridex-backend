import { Job } from "bullmq";
import { QUEUE_NAMES, startWorker } from "../lib/queue";
import { IInventoryImportJob } from "../module/dealer/dealer.interface";
import { DealerService } from "../module/dealer/dealer.service";

/*
 * inventory-import queue:
 *   "import-rows"  a dealer confirmed a CSV upload → one DRAFT listing per valid row
 * The job claims the import (QUEUED → PROCESSING) first, so a repeated
 * job for the same import does nothing.
 */
export const processInventoryImportJob = async (job: Job) => {
  if (job.name === "import-rows") {
    return DealerService.processInventoryImport(
      job.data as IInventoryImportJob,
    );
  }

  return `skipped: unknown job ${job.name}`;
};

// one import at a time: each row writes a listing and may fetch 10 images
export const startInventoryImportWorker = () =>
  startWorker(QUEUE_NAMES.inventoryImport, processInventoryImportJob, 1);
