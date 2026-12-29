import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
} from '@nestjs/authentication';
import type { JwtClaims } from '@nestjs/authentication';
import type { User } from '../users/user.js';
import { UsersRepository } from '../users/users.repository.js';

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: User;
    refreshTokens: false;
  }
}

/** Finds the user for the token in the Authorization header. */
@Injectable()
export class JwtAuth extends JwtBearerProvider<User> {
  constructor(
    private readonly users: UsersRepository,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  /**
   * Runs on every request, after the signature and expiry were checked. Reading
   * the user each time makes a deleted account or a new role count at once.
   */
  async validate({ sub }: JwtClaims): Promise<User | null> {
    return sub ? this.users.findById(Number(sub)) : null;
  }
}
