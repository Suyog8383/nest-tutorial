import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Outbox } from '@nestjs/outbox';
import {
  detectContentType,
  InjectDisk,
  StorageDisk,
  StorageServiceError,
} from '@nestjs/storage';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Tx } from '../db/transaction.js';
import { PhotoProcessor } from '../photos/photo.processor.js';
import { PHOTOS_DISK } from '../photos/photos.module.js';
import { MenuCache } from './menu-cache.js';
import { RestaurantsRepository } from './restaurants.repository.js';
import type { Dish } from './restaurants.responses.js';

/** Deletes a file, unless a dish uses it. */
export const PHOTO_DELETE = 'photo.delete';
export type PhotoDelete = { key: string };

const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'];

@Injectable()
export class DishPhotosService {
  private readonly logger = new Logger(DishPhotosService.name);

  constructor(
    @InjectDrizzle() private readonly db: NodePgDatabase,
    @InjectDisk(PHOTOS_DISK) private readonly disk: StorageDisk,
    private readonly restaurants: RestaurantsRepository,
    private readonly outbox: Outbox<Tx>,
    private readonly menus: MenuCache,
    private readonly processor: PhotoProcessor,
  ) {}

  /** Stores a photo for a dish. A photo it already had is deleted later. */
  async replace(
    ownerId: number,
    restaurantId: number,
    dishId: number,
    image: Buffer,
  ): Promise<Dish> {
    // Before anything is stored, so nobody fills our storage for a dish that
    // isn't theirs.
    if (!(await this.restaurants.isOwnedDish(ownerId, restaurantId, dishId))) {
      throw new NotFoundException('Dish not found');
    }
    // The name and type that the client sends can be a lie. The bytes can't.
    if (!ACCEPTED.includes(detectContentType(image) ?? '')) {
      throw new UnsupportedMediaTypeException(
        'The photo must be a JPEG, PNG or WebP image',
      );
    }

    const photo = await this.processor.clean(image);

    // Always a new name: browsers keep a photo for a year, so changing the file
    // behind an old address would go unnoticed.
    const key = `dishes/${randomUUID()}.webp`;
    // S3 isn't part of our transaction. If we fail or crash after the upload,
    // this message, saved before it, deletes the file that nobody uses.
    await this.db.transaction((tx) => this.deleteUnused(tx, key));
    await this.upload(key, photo);
    const dish = await this.db.transaction((tx) =>
      this.change(tx, ownerId, restaurantId, dishId, key),
    );
    await this.menus.forget(restaurantId);
    return dish;
  }

  /** Fine when there is no photo. */
  async remove(
    ownerId: number,
    restaurantId: number,
    dishId: number,
  ): Promise<void> {
    await this.db.transaction((tx) =>
      this.change(tx, ownerId, restaurantId, dishId, null),
    );
    await this.menus.forget(restaurantId);
  }

  /**
   * Later, not now: a menu that somebody opened a moment ago still shows it,
   * and an upload may still be on its way.
   */
  async deleteUnused(tx: Tx, key: string): Promise<void> {
    await this.outbox.add<PhotoDelete>(tx, {
      topic: PHOTO_DELETE,
      payload: { key },
      delay: '5m',
    });
  }

  private async change(
    tx: Tx,
    ownerId: number,
    restaurantId: number,
    dishId: number,
    key: string | null,
  ): Promise<Dish> {
    const changed = await this.restaurants.setPhoto(
      tx,
      ownerId,
      restaurantId,
      dishId,
      key,
    );
    if (!changed) throw new NotFoundException('Dish not found');
    if (changed.oldKey) await this.deleteUnused(tx, changed.oldKey);
    return changed.dish;
  }

  private async upload(key: string, photo: Buffer): Promise<void> {
    try {
      await this.disk.put(key, photo, {
        contentType: 'image/webp',
        cacheControl: 'public, max-age=31536000, immutable',
      });
    } catch (error) {
      if (!(error instanceof StorageServiceError)) throw error;
      this.logger.error(`Can't store a photo: ${error.message}`);
      throw new ServiceUnavailableException(
        "Photos can't be stored right now, try again later",
        { cause: error },
      );
    }
  }
}
