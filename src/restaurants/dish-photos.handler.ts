import { Injectable } from '@nestjs/common';
import { OnOutboxMessage } from '@nestjs/outbox';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import { InjectDisk, StorageDisk } from '@nestjs/storage';
import { PHOTOS_DISK } from '../photos/photos.module.js';
import { PHOTO_DELETE } from './dish-photos.service.js';
import type { PhotoDelete } from './dish-photos.service.js';
import { RestaurantsRepository } from './restaurants.repository.js';

/** Deletes photos that no dish uses any more. */
@Injectable()
export class DishPhotosHandler {
  constructor(
    private readonly restaurants: RestaurantsRepository,
    @InjectDisk(PHOTOS_DISK) private readonly disk: StorageDisk,
  ) {}

  /**
   * Can run twice: deleting a missing file is fine. When storage is down this
   * throws, and the outbox tries again later.
   */
  @OnOutboxMessage(PHOTO_DELETE, { consumer: 'delete-photo' })
  async delete(
    { key }: PhotoDelete,
    { signal }: OutboxHandlerContext,
  ): Promise<void> {
    if (await this.restaurants.isPhotoUsed(key)) return;
    await this.disk.delete(key, { signal });
  }
}
