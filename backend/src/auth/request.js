export function getClientAddress(req) {
  if (process.env.VERCEL === '1') {
    const address = req.headers?.['x-real-ip'];

    if (typeof address === 'string' && address.length <= 64) {
      return address.trim();
    }

    return 'vercel-unknown';
  }

  const address = req.socket?.remoteAddress;

  if (typeof address === 'string' && address.length <= 64) {
    return address;
  }

  return 'local-unknown';
}
