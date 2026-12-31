import { BadRequestException, Injectable } from '@nestjs/common';
import sharp from 'sharp';

/** Enough for a phone screen. */
const MAX_SIDE = 1200;
/** A phone takes 12 to 50 million. More is more likely an attack. */
const MAX_PIXELS = 50_000_000;

/**
 * Makes a new, small image out of an uploaded one. Nothing of the old file is
 * copied except what you can see: not the place where it was taken, and nothing
 * that hides in the file.
 */
@Injectable()
export class PhotoProcessor {
  /**
   * Always answers WebP. The work happens on other threads, so other requests
   * don't wait for it.
   */
  async clean(image: Buffer): Promise<Buffer> {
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
