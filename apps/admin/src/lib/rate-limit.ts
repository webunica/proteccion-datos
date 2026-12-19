export interface RateLimitOptions {
  /** Número máximo de solicitudes permitidas dentro de la ventana */
  maxRequests: number;
  /** Duración de la ventana en milisegundos */
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  resetAt: number;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const CLEANUP_INTERVAL_MS = 60_000; // 1 minuto
const MAX_STORE_ENTRIES = 10_000;

const store = new Map<string, RateLimitEntry>();
let lastCleanupAt = Date.now();

function cleanupExpiredEntries(now: number): void {
  if (now - lastCleanupAt < CLEANUP_INTERVAL_MS && store.size < MAX_STORE_ENTRIES) {
    return;
  }

  for (const [key, entry] of store.entries()) {
    if (entry.resetAt <= now) {
      store.delete(key);
    }
  }

  // Salvaguarda adicional ante picos extremos de IPs únicas
  if (store.size >= MAX_STORE_ENTRIES) {
    const excess = store.size - Math.floor(MAX_STORE_ENTRIES * 0.8);
    let removed = 0;
    for (const key of store.keys()) {
      store.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }

  lastCleanupAt = now;
}

/**
 * Extrae la dirección IP del cliente desde cabeceras proxy estándar.
 */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const firstIp = forwarded.split(',')[0]?.trim();
    if (firstIp) return firstIp;
  }

  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  return 'unknown';
}

/**
 * Rate limiter liviano en memoria por clave (p. ej. IP + endpoint) con ventana fija
 * y limpieza periódica para evitar fugas de memoria.
 */
export function checkRateLimit(
  key: string,
  options: RateLimitOptions
): RateLimitResult {
  const now = Date.now();
  cleanupExpiredEntries(now);

  const existing = store.get(key);

  if (!existing || existing.resetAt <= now) {
    const resetAt = now + options.windowMs;
    store.set(key, { count: 1, resetAt });
    return {
      allowed: true,
      remaining: Math.max(0, options.maxRequests - 1),
      retryAfterSeconds: 0,
      resetAt,
    };
  }

  if (existing.count >= options.maxRequests) {
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
      resetAt: existing.resetAt,
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, options.maxRequests - existing.count),
    retryAfterSeconds: 0,
    resetAt: existing.resetAt,
  };
}
