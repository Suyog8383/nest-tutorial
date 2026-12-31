const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** Throws unless the URL points at PostgreSQL or Redis on this computer. */
export function assertLocal(serverUrl: string): void {
  const url = new URL(serverUrl);
  // pg prefers a host in the query (?host=...), so refuse that form too.
  const isLocal =
    LOCAL_HOSTS.includes(url.hostname) && !url.searchParams.has('host');
  if (!isLocal) {
    throw new Error(
      `Refusing to delete data: ${url.host}${url.pathname} is not on this computer.`,
    );
  }
}
