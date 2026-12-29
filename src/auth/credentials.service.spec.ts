import { PasswordHasher } from '@nestjs/authentication';
import type { UsersRepository } from '../users/users.repository.js';
import { CredentialsService } from './credentials.service.js';

describe('CredentialsService', () => {
  it('checks a password even for an unknown email, so the answer takes as long', async () => {
    const hasher = new PasswordHasher({ logN: 10 });
    const verify = vi.spyOn(hasher, 'verify');
    const users = { findCredentials: () => Promise.resolve(null) };
    const service = new CredentialsService(
      users as unknown as UsersRepository,
      hasher,
    );

    const user = await service.verify({
      email: 'nobody@example.com',
      password: 'example password',
    });

    expect(user).toBeNull();
    expect(verify).toHaveBeenCalledOnce();
  });
});
