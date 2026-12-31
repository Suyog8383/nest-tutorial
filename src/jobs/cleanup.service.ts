import { Injectable, Logger } from '@nestjs/common';
import { OutboxInbox } from '@nestjs/outbox';
import { DrizzleIdempotencyStore } from '../common/idempotency.store.js';
import { DevicesService } from '../devices/devices.service.js';

const BATCH = 1000;

/** Deletes records that have done their work, so their tables stay small. */
@Injectable()
export class CleanupService {
  private readonly logger = new Logger(CleanupService.name);

  constructor(
    private readonly idempotency: DrizzleIdempotencyStore,
    private readonly inbox: OutboxInbox,
    private readonly devices: DevicesService,
  ) {}

  async run(): Promise<void> {
    let keys = 0;
    let deleted: number;
    // Small batches: one huge delete would hold its locks for a long time.
    do {
      deleted = await this.idempotency.prune(BATCH);
      keys += deleted;
    } while (deleted === BATCH);
    // Much longer than the provider repeats a webhook.
    const messages = await this.inbox.prune('30d');
    const devices = await this.devices.forgetUnseen();
    this.logger.log(
      `Deleted ${keys} idempotency keys, ${messages} message ids, ${devices} devices`,
    );
  }
}
