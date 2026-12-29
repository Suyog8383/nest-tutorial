import { assertLocalDatabase } from './seed-guard.js';

describe('assertLocalDatabase', () => {
  it.each([
    'postgres://food:food@localhost:5433/food_delivery',
    'postgres://food:food@127.0.0.1/food_delivery',
    'postgres://food:food@[::1]:5433/food_delivery',
  ])('accepts %s', (url) => {
    expect(() => assertLocalDatabase(url)).not.toThrow();
  });

  it.each([
    'postgres://u:secret@db.example.com/food_delivery',
    'postgres://u:secret@localhost.example.com/food_delivery',
    // pg connects to the host in the query, not the one before it.
    'postgres://u:secret@localhost/food_delivery?host=db.example.com',
  ])('refuses %s without repeating the password', (url) => {
    expect(() => assertLocalDatabase(url)).toThrow(/not on this computer/);
    expect(() => assertLocalDatabase(url)).not.toThrow(/secret/);
  });
});
