import type { NextFunction, Request, RequestHandler, Response } from "express";

type Bucket = { count: number; resetAt: number };

export type RateLimitOptions = {
  /** Sayaç adı (farklı limiter'lar birbirine karışmasın) */
  name: string;
  windowMs: number;
  max: number;
  /** null dönerse bu istek sayılmaz */
  key: (request: Request) => string | null;
  message?: string;
  /** Başarılı (<400) yanıtları sayma — yalnızca hatalı denemeler dolsun */
  skipSuccessful?: boolean;
};

const MAX_BUCKETS = 50_000;

/** İstemci IP'si — server.ts'de trust proxy=1 olduğundan nginx'in gördüğü gerçek adrestir */
export const requestIp = (request: Request) => String(request.ip || request.socket.remoteAddress || "unknown").replace(/^::ffff:/i, "");

export function bodyEmailKey(request: Request): string | null {
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  return email && email.length <= 255 ? email : null;
}

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const buckets = new Map<string, Bucket>();
  const prune = () => {
    const now = Date.now();
    for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
  };
  setInterval(prune, 60_000).unref();

  return (request: Request, response: Response, next: NextFunction) => {
    const id = options.key(request);
    if (!id) return next();
    const key = `${options.name}:${id}`;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (buckets.size >= MAX_BUCKETS) prune();
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    if (bucket.count >= options.max) {
      const retry = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      response.setHeader("Retry-After", String(retry));
      return void response.status(429).json({
        success: false,
        message: options.message || `Çok fazla deneme. Lütfen ${Math.ceil(retry / 60)} dakika sonra tekrar deneyin.`,
      });
    }
    bucket.count += 1;
    if (options.skipSuccessful) {
      const held = bucket;
      response.on("finish", () => {
        if (response.statusCode < 400 && held.count > 0) held.count -= 1;
      });
    }
    return next();
  };
}
