import { config } from '../config.js';
export const notFound = (_req, res) => res.status(404).json({ error: 'Not found.' });
// Never leak stack traces or internals to clients.
export function errorHandler(err, _req, res, _next) {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' });
  const status = err.status && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error('[error]', config.prod ? err.message : err);
  res.status(status).json({
    error: status >= 500 ? 'Something went wrong on our side. Please try again.' : err.message,
    ...(err.details ? { details: err.details } : {}),
  });
}
