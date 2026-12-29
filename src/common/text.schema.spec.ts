import { textSchema } from './text.schema.js';

describe('textSchema', () => {
  const schema = textSchema(5);

  it('trims spaces around the text', () => {
    expect(schema.parse('  Pune ')).toBe('Pune');
  });

  it('accepts text of exactly the maximum length', () => {
    expect(schema.parse('12345')).toBe('12345');
  });

  it.each([
    ['empty text', ''],
    ['only spaces', '   '],
    ['one character too many', '123456'],
    ['a NUL character', 'a\0b'],
    ['a number', 5],
  ])('refuses %s', (_, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});
