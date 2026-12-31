import type { INestApplication } from '@nestjs/common';
import { OutboxRelay } from '@nestjs/outbox';
import { getDiskToken, StorageServiceError } from '@nestjs/storage';
import type { InMemoryDisk } from '@nestjs/storage';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes } from '../src/db/schema.js';
import { PhotoProcessor } from '../src/photos/photo.processor.js';
import type { Dish, Menu } from '../src/restaurants/restaurants.responses.js';
import { RestaurantsRepository } from '../src/restaurants/restaurants.repository.js';
import { createTestApp, tokenFor } from './support/app.js';
import {
  addDish,
  addOwner,
  addRestaurant,
  openTestDb,
  resetDb,
} from './support/db.js';

const picture = sharp({
  create: { width: 40, height: 30, channels: 3, background: 'orange' },
});
const JPEG = await picture.clone().jpeg().toBuffer();
const PNG = await picture.clone().png().toBuffer();
const HTML = Buffer.from('<html><script>alert(1)</script></html>');
const MB = 1024 * 1024;

describe('Dish photos', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let disk: InMemoryDisk;
  let ownerId: number;
  let owner: string;
  let restaurantId: number;
  let dishId: number;
  let path: string;

  beforeAll(async () => {
    app = await createTestApp();
    disk = app.get<InMemoryDisk>(getDiskToken('photos'));
  });
  beforeEach(async () => {
    await resetDb(db);
    disk.clear();
    ownerId = await addOwner(db);
    owner = await tokenFor(app, ownerId);
    restaurantId = await addRestaurant(db, { ownerId });
    dishId = await addDish(db, { restaurantId });
    path = `/restaurants/${restaurantId}/dishes/${dishId}/photo`;
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const upload = (file: Buffer, to = path, token = owner) =>
    request(app.getHttpServer())
      .put(to)
      .set('Authorization', `Bearer ${token}`)
      .attach('photo', file, 'photo.jpg');
  const remove = (what = path) =>
    request(app.getHttpServer())
      .delete(what)
      .set('Authorization', `Bearer ${owner}`);
  /** A photo from some time ago: nothing about it waits in the outbox. */
  const uploaded = async (file: Buffer) => {
    const { body } = await upload(file).expect(200);
    await runWaiting();
    return (body as Dish).photoUrl;
  };
  const menuPhoto = async () => {
    const { body } = await request(app.getHttpServer())
      .get(`/restaurants/${restaurantId}/menu`)
      .expect(200);
    return (body as Menu).dishes[0].photoUrl;
  };
  /** Runs everything that waits in the outbox, also what is for later. */
  const runWaiting = async () => {
    await db.execute(sql`update nest_outbox.messages set available_at = 0`);
    await app.get(OutboxRelay).runOnce();
  };

  it('stores a photo, and the menu shows its address at once', async () => {
    expect(await menuPhoto()).toBeNull(); // and now it's in the cache

    const url = await uploaded(JPEG);

    const [key] = disk.keys();
    expect(key).toMatch(/^dishes\/[0-9a-f-]{36}\.webp$/);
    expect(url).toBe(`http://photos.test/bucket/${key}`);
    expect(await menuPhoto()).toBe(url);
    // Not the file that was sent: a clean copy.
    const stored = await sharp(await disk.getBuffer(key)).metadata();
    expect(stored).toMatchObject({ format: 'webp', width: 40, height: 30 });
    expect(await disk.stat(key)).toMatchObject({
      contentType: 'image/webp',
      cacheControl: 'public, max-age=31536000, immutable',
    });
  });

  it('gives a new photo a new address, and deletes the old file later', async () => {
    const first = await uploaded(JPEG);
    const { body } = await upload(PNG).expect(200);
    const second = (body as Dish).photoUrl;

    expect(second).not.toBe(first);
    // A menu that somebody just opened still shows the old one.
    await app.get(OutboxRelay).runOnce();
    expect(disk.keys()).toHaveLength(2);

    await runWaiting();
    expect(disk.keys().map((key) => disk.url(key))).toEqual([second]);
    expect(await menuPhoto()).toBe(second);
  });

  it('removes a photo, and answers 204 when there is none', async () => {
    const url = await uploaded(JPEG);
    expect(await menuPhoto()).toBe(url);

    await remove().expect(204);
    expect(await menuPhoto()).toBeNull();
    await remove().expect(204);

    await runWaiting();
    expect(disk.keys()).toEqual([]);
  });

  it('deletes the photo of a deleted dish', async () => {
    await uploaded(JPEG);

    await remove(`/restaurants/${restaurantId}/dishes/${dishId}`).expect(204);

    await runWaiting();
    expect(disk.keys()).toEqual([]);
  });

  it('keeps the photo when only the name of the dish changes', async () => {
    const url = await uploaded(JPEG);

    const { body } = await request(app.getHttpServer())
      .patch(`/restaurants/${restaurantId}/dishes/${dishId}`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ name: 'Veg Biryani' })
      .expect(200);

    expect(body).toMatchObject({ name: 'Veg Biryani', photoUrl: url });
  });

  it("answers 404 for somebody else's dish, and stores nothing", async () => {
    const otherId = await addOwner(db, 'other@example.com');
    const other = await tokenFor(app, otherId);
    const theirs = await addRestaurant(db, { ownerId: otherId });

    await upload(JPEG, path, other).expect(404);
    // Their own restaurant, but not a dish of it.
    const mixed = `/restaurants/${theirs}/dishes/${dishId}/photo`;
    await upload(JPEG, mixed, other).expect(404);
    await request(app.getHttpServer())
      .delete(mixed)
      .set('Authorization', `Bearer ${other}`)
      .expect(404);

    expect(disk.keys()).toEqual([]);
  });

  it('answers 413 over 5 MB, 415 for HTML named .jpg, 400 for a broken or missing file', async () => {
    const large = (size: number) => Buffer.concat([JPEG], size);

    await upload(large(5 * MB + 1)).expect(413);
    await upload(HTML).expect(415);
    await upload(Buffer.alloc(0)).expect(415);
    // Starts like a JPEG, but there is no picture in it.
    await upload(JPEG.subarray(0, 100)).expect(400);
    await request(app.getHttpServer())
      .put(path)
      .set('Authorization', `Bearer ${owner}`)
      .expect(400);
    expect(disk.keys()).toEqual([]);

    await upload(large(5 * MB)).expect(200);
  });

  it('answers 400 to anything but one photo, so nobody fills our memory', async () => {
    const processor = vi.spyOn(app.get(PhotoProcessor), 'clean');

    await upload(JPEG).field('text', 'x').expect(400);
    await request(app.getHttpServer())
      .put(path)
      .set('Authorization', `Bearer ${owner}`)
      .field('text', 'x'.repeat(MB))
      .field('more', 'x'.repeat(MB))
      .attach('photo', JPEG, 'photo.jpg')
      .expect(400);
    await upload(JPEG).attach('photo', JPEG, 'second.jpg').expect(400);

    expect(processor).not.toHaveBeenCalled();
    expect(disk.keys()).toEqual([]);
  });

  it('deletes the new file again when saving its key fails', async () => {
    const old = await uploaded(PNG);
    vi.spyOn(RestaurantsRepository.prototype, 'setPhoto').mockRejectedValueOnce(
      new Error('The database is gone'),
    );

    await upload(JPEG).expect(500);
    expect(disk.keys()).toHaveLength(2);

    await runWaiting();
    expect(disk.keys().map((key) => disk.url(key))).toEqual([old]);
  });

  it('stores nothing for a dish that was deleted during the upload', async () => {
    const put = disk.put.bind(disk);
    vi.spyOn(disk, 'put').mockImplementationOnce(async (...args) => {
      await db.delete(dishes).where(eq(dishes.id, dishId));
      return put(...args);
    });

    await upload(JPEG).expect(404);

    await runWaiting();
    expect(disk.keys()).toEqual([]);
  });

  it('answers 503 when storage is down, and the menu still works', async () => {
    const url = await uploaded(PNG);
    vi.spyOn(disk, 'put').mockRejectedValue(
      new StorageServiceError({ operation: 'put', code: 'NetworkError' }),
    );

    await upload(JPEG).expect(503);

    expect(await menuPhoto()).toBe(url);
  });

  it('tries again when storage is down while deleting', async () => {
    await uploaded(JPEG);
    await remove().expect(204);
    vi.spyOn(disk, 'delete').mockRejectedValue(
      new StorageServiceError({ operation: 'delete', code: 'NetworkError' }),
    );
    await runWaiting();
    expect(disk.keys()).toHaveLength(1);
    vi.restoreAllMocks();

    await runWaiting();

    expect(disk.keys()).toEqual([]);
  });
});
