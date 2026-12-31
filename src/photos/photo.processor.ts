import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import sharp from 'sharp';

/** Enough for a phone screen. */
const MAX_SIDE = 1200;
/** A phone takes 12 to 50 million. More is more likely an attack. */
const MAX_PIXELS = 50_000_000;
/** The one in work included. */
const MAX_WAITING = 10;

/**
 * Makes a new, small image out of an uploaded one. Nothing of the old file is
 * copied except what you can see: not the place where it was taken, and nothing
 * that hides in the file.
 */
@Injectable()
export class PhotoProcessor {
  private waiting = 0;
  private last: Promise<unknown> = Promise.resolve();

  /**
   * Always answers WebP. One photo at a time: a large one can take hundreds of
   * MB of memory, and checking a password uses the same few threads.
   */
  async clean(image: Buffer): Promise<Buffer> {
    if (this.waiting >= MAX_WAITING) {
      throw new ServiceUnavailableException(
        'Too many photos right now, try again later',
      );
    }
    this.waiting++;
    const result = this.last.then(() => this.convert(image));
    this.last = result.catch(() => {});
    try {
      return await result;
    } finally {
      this.waiting--;
    }
  }

  /** The work happens on another thread, so the event loop stays free. */
  private async convert(image: Buffer): Promise<Buffer> {
    try {
      return await sharp(image, {
        // Read from the header, before any memory is taken: a file of a few KB
        // can unpack to gigabytes.
        limitInputPixels: MAX_PIXELS,
        // Real phones make small mistakes in their files. Those are fine.
        failOn: 'error',
      })
        // Phones save a photo as it came, plus a note on how to turn it. The
        // note is about to go, so turn the photo first.
        .autoOrient()
        .resize({
          width: MAX_SIDE,
          height: MAX_SIDE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp()
        .timeout({ seconds: 10 })
        .toBuffer();
    } catch (error) {
      throw new BadRequestException("This photo can't be read", {
        cause: error,
      });
    }
  }
}
