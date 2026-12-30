import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

const DESCRIPTION = `
To try an endpoint with a lock, call **POST /auth/token**, copy the
\`accessToken\` from the answer, and paste it under **Authorize**. The README
lists example accounts and their password.

Errors: 400 invalid request, 401 not logged in, 403 not allowed for your role,
404 missing or not yours, 409 conflict, 429 too many requests.
`;

/**
 * Serves the API docs on /docs, and as JSON on /docs-json. Both are open to
 * anyone who can reach the app, so call this only when API_DOCS is on.
 */
export function setupApiDocs(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Food delivery API')
    .setDescription(DESCRIPTION)
    .setVersion('1.0')
    .addBearerAuth()
    .addApiKey(
      {
        type: 'apiKey',
        in: 'header',
        name: 'webhook-signature',
        description: 'Only the payment provider can make this signature.',
      },
      'webhook-signature',
    )
    .build();
  SwaggerModule.setup(
    'docs',
    app,
    () => SwaggerModule.createDocument(app, config),
    { customSiteTitle: 'Food delivery API' },
  );
}
