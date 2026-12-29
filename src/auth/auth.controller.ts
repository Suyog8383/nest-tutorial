import {
  Body,
  Controller,
  HttpCode,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { Public, TokenService } from '@nestjs/authentication';
import type { AccessTokenResult } from '@nestjs/authentication';
import type { User } from '../users/user.js';
import { loginSchema, signUpSchema } from './auth.schemas.js';
import type { Login, SignUp } from './auth.schemas.js';
import { CredentialsService } from './credentials.service.js';

@Public()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly credentials: CredentialsService,
    private readonly tokens: TokenService,
  ) {}

  @Post('sign-up')
  signUp(@Body({ schema: signUpSchema }) body: SignUp): Promise<User> {
    return this.credentials.signUp(body);
  }

  @Post('token')
  @HttpCode(200)
  async login(
    @Body({ schema: loginSchema }) body: Login,
  ): Promise<AccessTokenResult> {
    const user = await this.credentials.verify(body);
    // One message for both mistakes, so nobody learns which emails exist.
    if (!user) throw new UnauthorizedException('Invalid email or password');
    return this.tokens.issue(String(user.id), { method: 'password' });
  }
}
