import {
  Body,
  Controller,
  HttpCode,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { Public, TokenService } from '@nestjs/authentication';
import type { TokenPair } from '@nestjs/authentication';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { loginLimits, signUpLimits } from '../config/throttling.js';
import { userSchema } from '../users/user.js';
import type { User } from '../users/user.js';
import {
  loginSchema,
  refreshTokenSchema,
  signUpSchema,
  tokenPairSchema,
} from './auth.schemas.js';
import type { Login, RefreshToken, SignUp } from './auth.schemas.js';
import { CredentialsService } from './credentials.service.js';

@Public()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly credentials: CredentialsService,
    private readonly tokens: TokenService,
  ) {}

  // Every sign-up names a new email, so only the limit per IP address helps.
  @SkipThrottle({ account: true })
  @Throttle(signUpLimits)
  @ApiCreatedResponse({ standardSchema: userSchema })
  @Post('sign-up')
  signUp(@Body({ schema: signUpSchema }) body: SignUp): Promise<User> {
    return this.credentials.signUp(body);
  }

  @Throttle(loginLimits)
  @ApiOkResponse({ standardSchema: tokenPairSchema })
  @Post('token')
  @HttpCode(200)
  async login(@Body({ schema: loginSchema }) body: Login): Promise<TokenPair> {
    const user = await this.credentials.verify(body);
    // One message for both mistakes, so nobody learns which emails exist.
    if (!user) throw new UnauthorizedException('Invalid email or password');
    return this.tokens.issue(String(user.id), { method: 'password' });
  }

  /** Swaps a refresh token for a new pair. Each one works once. */
  @ApiOkResponse({ standardSchema: tokenPairSchema })
  @Post('token/refresh')
  @HttpCode(200)
  refresh(
    @Body({ schema: refreshTokenSchema }) { refreshToken }: RefreshToken,
  ): Promise<TokenPair> {
    return this.tokens.refresh(refreshToken);
  }

  /** Log out. Always 204, so nobody learns whether a token exists. */
  @ApiNoContentResponse()
  @Post('token/revoke')
  @HttpCode(204)
  async logout(
    @Body({ schema: refreshTokenSchema }) { refreshToken }: RefreshToken,
  ): Promise<void> {
    await this.tokens.revoke(refreshToken);
  }
}
