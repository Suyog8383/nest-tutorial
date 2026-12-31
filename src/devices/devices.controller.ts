import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { idSchema } from '../common/page.js';
import type { User } from '../users/user.js';
import { deviceSchema, registerDeviceSchema } from './devices.schemas.js';
import type { RegisterDevice, RegisteredDevice } from './devices.schemas.js';
import { DevicesService } from './devices.service.js';

/** Everyone manages only their own devices. */
@ApiBearerAuth()
@Can.Anyone()
@Controller('me/devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @ApiOkResponse({ standardSchema: deviceSchema })
  @Post()
  @HttpCode(200)
  register(
    @CurrentUser() user: User,
    @Body({ schema: registerDeviceSchema }) { token }: RegisterDevice,
  ): Promise<RegisteredDevice> {
    return this.devices.register(user.id, token);
  }

  @ApiNoContentResponse()
  @Delete(':id')
  @HttpCode(204)
  remove(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
  ): Promise<void> {
    return this.devices.remove(user.id, id);
  }
}
