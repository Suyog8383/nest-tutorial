import {
  HttpNetworkError,
  HttpResponseError,
  HttpTimeoutError,
} from '@nestjs/http-client';

/** Why the provider didn't refund, or null when it wasn't the provider. */
export function providerProblem(error: unknown): string | null {
  if (error instanceof HttpResponseError) {
    return `The provider answered ${error.status}`;
  }
  if (error instanceof HttpTimeoutError) {
    return "The provider didn't answer in time";
  }
  if (error instanceof HttpNetworkError) {
    return "The provider couldn't be reached";
  }
  return null;
}

const OUR_TEXTS =
  /The provider (answered \d{3}|didn't answer in time|couldn't be reached)$/;

/**
 * What an admin sees of a saved error. Only the texts above: any other error,
 * such as a failed query, could hold data that doesn't belong in an answer.
 */
export function errorForAdmin(savedError: string | null): string {
  return (
    OUR_TEXTS.exec(savedError ?? '')?.[0] ?? 'Something went wrong on our side'
  );
}
