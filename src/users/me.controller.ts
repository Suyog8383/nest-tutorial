import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { userSchema } from './user.js';
import type { User } from './user.js';

@ApiBearerAuth()
@Controller('me')
export class MeController {
  @ApiOkResponse({ standardSchema: userSchema })
  @Get()
  @Can.Anyone()
  me(@CurrentUser() user: User): User {
    return user;
  }
}
