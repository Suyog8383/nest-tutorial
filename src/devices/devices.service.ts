import { Injectable, NotFoundException } from '@nestjs/common';
import { DevicesRepository } from './devices.repository.js';
import type { Device } from './devices.repository.js';

const MAX_PER_USER = 10;
const UNSEEN_DAYS = 60;

/** The phones and browsers that get pushes, and whose they are. */
@Injectable()
export class DevicesService {
  constructor(private readonly devices: DevicesRepository) {}

  /**
   * An app calls this at each start. The token belongs to the phone, not to the
   * person, so the one who is logged in now takes it over.
   */
  async register(userId: number, token: string): Promise<{ id: number }> {
    const device = await this.devices.save(userId, token);
    await this.devices.keepNewest(userId, MAX_PER_USER);
    return device;
  }

  async remove(userId: number, id: number): Promise<void> {
    if (!(await this.devices.deleteOwned(userId, id))) {
      throw new NotFoundException('Device not found');
    }
  }

  find(id: number): Promise<Device | null> {
    return this.devices.find(id);
  }

  listIds(userId: number): Promise<number[]> {
    return this.devices.listIds(userId);
  }

  /** For a device that the push service doesn't know any more. */
  forget(id: number): Promise<void> {
    return this.devices.delete(id);
  }

  /** Forgets devices whose app wasn't opened for 60 days. Returns how many. */
  forgetUnseen(): Promise<number> {
    return this.devices.deleteUnseen(UNSEEN_DAYS);
  }
}
