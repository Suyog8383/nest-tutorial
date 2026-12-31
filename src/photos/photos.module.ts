import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Disk, StorageModule } from '@nestjs/storage';
import type { Env } from '../config/env.js';
import { PhotoProcessor } from './photo.processor.js';

/** The name of the disk with the photos, for `@InjectDisk()`. */
export const PHOTOS_DISK = 'photos';

/**
 * Photos live in S3, not on our own disk: every instance of the app needs them,
 * and a new version of the app starts with an empty disk. The access keys come
 * from the AWS_... environment variables.
 */
@Module({
  imports: [
    StorageModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const endpoint = config.get('S3_ENDPOINT', { infer: true });
        const photos = new S3Disk({
          bucket: config.get('S3_BUCKET', { infer: true }),
          region: config.get('S3_REGION', { infer: true }),
          publicUrl: config.get('PHOTOS_URL', { infer: true }),
          endpoint,
          // Floci has no address for each bucket, like AWS has.
          forcePathStyle: endpoint !== undefined,
          // An owner is waiting: at most 2 tries of 10 seconds.
          timeout: '10s',
          retry: 2,
        });
        return { disks: { [PHOTOS_DISK]: photos } };
      },
    }),
  ],
  providers: [PhotoProcessor],
  exports: [PhotoProcessor],
})
export class PhotosModule {}
