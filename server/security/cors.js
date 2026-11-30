const DEFAULT_DEVELOPMENT_ORIGIN = 'http://localhost:5173';

function normalizeOrigin(value) {
  let parsed;

  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid WEB_ORIGIN entry: ${value}`);
  }

  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash ||
    !parsed.hostname
  ) {
    throw new Error(`Invalid WEB_ORIGIN entry: ${value}`);
  }

  return parsed.origin;
}

export function resolveAllowedOrigins({
  webOrigin = process.env.WEB_ORIGIN,
  nodeEnv = process.env.NODE_ENV
} = {}) {
  const rawValue = typeof webOrigin === 'string' ? webOrigin.trim() : '';

  if (!rawValue) {
    if (nodeEnv === 'production') {
      throw new Error('WEB_ORIGIN must be set in production');
    }

    return [DEFAULT_DEVELOPMENT_ORIGIN];
  }

  const entries = rawValue.split(',').map((entry) => entry.trim()).filter(Boolean);

  if (!entries.length) {
    throw new Error('WEB_ORIGIN must contain at least one origin');
  }

  return [...new Set(entries.map(normalizeOrigin))];
}

export function resolveCorsOptions(options) {
  const allowedOrigins = new Set(resolveAllowedOrigins(options));

  return {
    credentials: true,
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        return callback(null, true);
      }

      return callback(null, false);
    }
  };
}
