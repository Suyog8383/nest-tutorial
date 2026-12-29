import { ConflictException, Injectable } from '@nestjs/common';
import { PasswordHasher } from '@nestjs/authentication';
import type { User } from '../users/user.js';
import { UsersRepository } from '../users/users.repository.js';
import type { SignUp } from './auth.schemas.js';

@Injectable()
export class CredentialsService {
  constructor(
    private readonly users: UsersRepository,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  async signUp({ password, ...account }: SignUp): Promise<User> {
    const passwordHash = await this.passwordHasher.hash(password);
    const user = await this.users.create({ ...account, passwordHash });
    if (!user) throw new ConflictException('Email already registered');
    return user;
  }
}
