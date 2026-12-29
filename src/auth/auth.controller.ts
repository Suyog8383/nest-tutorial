import { Body, Controller, Post } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import type { User } from '../users/user.js';
import { signUpSchema } from './auth.schemas.js';
import type { SignUp } from './auth.schemas.js';
import { CredentialsService } from './credentials.service.js';

@Public()
@Controller('auth')
export class AuthController {
  constructor(private readonly credentials: CredentialsService) {}

  @Post('sign-up')
  signUp(@Body({ schema: signUpSchema }) body: SignUp): Promise<User> {
    return this.credentials.signUp(body);
  }
}
