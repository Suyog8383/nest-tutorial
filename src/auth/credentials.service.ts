import { ConflictException, Injectable } from '@nestjs/common';
import { PasswordHasher } from '@nestjs/authentication';
import type { User } from '../users/user.js';
import { UsersRepository } from '../users/users.repository.js';
import type { Login, SignUp } from './auth.schemas.js';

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

  /** The user, or null when the email or the password is wrong. */
  async verify({ email, password }: Login): Promise<User | null> {
    const found = await this.users.findCredentials(email);
    // Always hash, even for an unknown email. Returning early would answer
    // faster, and that tells an attacker which emails have an account.
    const isValid = await this.passwordHasher.verify(
      password,
      found?.passwordHash,
    );
    return found && isValid ? found.user : null;
  }
}
