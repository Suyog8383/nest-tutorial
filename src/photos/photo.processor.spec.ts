import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import sharp from 'sharp';
import { PhotoProcessor } from './photo.processor.js';

const picture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#c63' } });

describe('PhotoProcessor', () => {
  const processor = new PhotoProcessor();
  const sizeOf = async (image: Buffer) => {
    const { format, width, height } = await sharp(image).metadata();
    return { format, width, height };
  };

  it.each([
    ['wide', 4000, 3000, 1200, 900],
    ['high', 3000, 4000, 900, 1200],
    ['small', 300, 200, 300, 200], // not made larger
  ])('makes a %s photo at most 1200 pixels', async (_, w, h, width, height) => {
    const cleaned = await processor.clean(
      await picture(w, h).jpeg().toBuffer(),
    );

    expect(await sizeOf(cleaned)).toEqual({ format: 'webp', width, height });
  });

  it('removes the GPS position and turns the photo the right way up', async () => {
    // Red on the left, blue on the right, and "turn me 90 degrees" in the EXIF.
    const photo = await picture(400, 200)
      .composite([
        {
          input: await sharp({
            create: { width: 200, height: 200, channels: 3, background: 'red' },
          })
            .png()
            .toBuffer(),
          left: 0,
          top: 0,
        },
      ])
      .withExif({
        IFD0: { Make: 'TestPhone' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '18/1 31/1 0/1' },
      })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const before = await sharp(photo).metadata();
    expect(before.exif?.includes('TestPhone')).toBe(true);
    expect(before.orientation).toBe(6);

    const cleaned = await processor.clean(photo);

    const after = await sharp(cleaned).metadata();
    expect(after).toMatchObject({ width: 200, height: 400 });
    expect([after.exif, after.xmp, after.iptc, after.orientation]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const pixels = await sharp(cleaned).raw().toBuffer();
    const [red, green] = pixels; // the first pixel: now the red half is on top
    expect(red).toBeGreaterThan(200);
    expect(green).toBeLessThan(60);
  });

  it('refuses an image that is cut off or only looks like one', async () => {
    const whole = await sharp({
      create: {
        width: 500,
        height: 500,
        channels: 3,
        background: 'white',
        noise: { type: 'gaussian', mean: 128, sigma: 30 },
      },
    })
      .jpeg()
      .toBuffer();

    for (const broken of [
      whole.subarray(0, whole.length / 2),
      Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex'),
      Buffer.alloc(0),
    ]) {
      await expect(processor.clean(broken)).rejects.toThrow(
        BadRequestException,
      );
    }
  });

  it('refuses a small file with more than 50 million pixels', async () => {
    const bomb = await picture(8000, 7000).png().toBuffer();
    expect(bomb.length).toBeLessThan(5 * 1024 * 1024);

    await expect(processor.clean(bomb)).rejects.toThrow(BadRequestException);
  });

  it('works on one photo at a time, and lets only 10 wait', async () => {
    const photo = await picture(2000, 1500).jpeg().toBuffer();
    let most = 0;
    const timer = setInterval(() => {
      const { queue, process } = sharp.counters();
      most = Math.max(most, queue + process);
    }, 1);

    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => processor.clean(photo)),
    );
    clearInterval(timer);

    expect(most).toBe(1);
    expect(results.map(({ status }) => status)).toEqual([
      ...Array<string>(10).fill('fulfilled'),
      'rejected',
      'rejected',
    ]);
    expect(results[11]).toMatchObject({
      reason: expect.any(ServiceUnavailableException) as unknown,
    });
  });

  it('goes on with the next photo after a broken one', async () => {
    const photo = await picture(100, 100).jpeg().toBuffer();
    const broken = Array.from({ length: 9 }, () =>
      processor.clean(Buffer.alloc(0)).catch(() => 'refused'),
    );
    const next = processor.clean(photo);

    expect(new Set(await Promise.all(broken))).toEqual(new Set(['refused']));
    expect(await sizeOf(await next)).toMatchObject({ width: 100 });
    // Their places are free again.
    await Promise.all(Array.from({ length: 10 }, () => processor.clean(photo)));
  });

  it('leaves the event loop free while it works on a large photo', async () => {
    const large = await picture(7000, 7000).jpeg().toBuffer();
    let isDone = false;
    let longestWait = 0;

    const work = processor.clean(large).finally(() => (isDone = true));
    let last = performance.now();
    const start = last;
    while (!isDone) {
      await new Promise((resolve) => setImmediate(resolve));
      const now = performance.now();
      longestWait = Math.max(longestWait, now - last);
      last = now;
    }
    await work;

    expect(longestWait).toBeLessThan((last - start) / 2);
  });
});
