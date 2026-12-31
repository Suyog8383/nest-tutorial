import { Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from '@nestjs/cache-manager';
import type { Menu } from './restaurants.responses.js';

/** How long a menu can be old, if we ever miss a change. */
const LIFETIME_MS = 60_000;
/** Redis normally needs about 1 ms. Longer than this, the database is faster. */
const PATIENCE_MS = 200;

/** Copies of the menus that customers see, so most requests skip the database. */
@Injectable()
export class MenuCache {
  private readonly logger = new Logger(MenuCache.name);
  private isRedisDown = false;

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  /** The saved menu. When there is none, loads it and saves it for later. */
  async get(
    restaurantId: number,
    load: () => Promise<Menu | null>,
  ): Promise<Menu | null> {
    const key = keyOf(restaurantId);
    const saved = await this.ask(() => this.cache.get<Menu>(key));
    if (saved.value) return saved.value;

    const menu = await load();
    // Null isn't saved: the restaurant may be approved a moment later.
    if (menu && saved.isAnswered) {
      await this.ask(() => this.cache.set(key, menu, LIFETIME_MS));
    }
    return menu;
  }

  /** Call it after the commit of a change. Never throws. */
  async forget(restaurantId: number): Promise<void> {
    await this.ask(() => this.cache.del(keyOf(restaurantId)));
  }

  /** A problem with Redis makes a request slower, but never makes it fail. */
  private async ask<T>(
    call: () => Promise<T>,
  ): Promise<{ isAnswered: boolean; value?: T }> {
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`No answer in ${PATIENCE_MS} ms`)),
        PATIENCE_MS,
      );
    });
    try {
      const value = await Promise.race([call(), patience]);
      if (this.isRedisDown) this.logger.log('Redis is back');
      this.isRedisDown = false;
      return { isAnswered: true, value };
    } catch (error) {
      // Once, not for every request while Redis is down.
      if (!this.isRedisDown) {
        this.logger.warn(`Menus come from the database: ${String(error)}`);
      }
      this.isRedisDown = true;
      return { isAnswered: false };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Another number for each change of what a menu contains. During a deploy the
 * old and new version of the app run together, and must not share menus.
 */
const keyOf = (restaurantId: number) => `menu:v2:${restaurantId}`;
