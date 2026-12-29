import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { User } from './user.js';

@Controller('me')
export class MeController {
  @Get()
  @Can.Anyone()
  me(@CurrentUser() user: User): User {
    return user;
  }
}
