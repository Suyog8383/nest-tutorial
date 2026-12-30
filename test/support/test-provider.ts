/** Where the tests run the fake payment provider. All values are made up. */
export const TEST_PROVIDER = {
  port: 4010,
  apiKey: 'example key',
  webhookSecret: `whsec_${btoa('test-only webhook signing secret')}`,
};
