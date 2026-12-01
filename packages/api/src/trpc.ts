import crypto from 'crypto';
import { initTRPC, TRPCError } from '@trpc/server';
import superjson from 'superjson';
import { z } from 'zod';

/**
 * XORAS // tRPC INITIALIZATION
 * Fail-closed HMAC-SHA256 bearer token verification (never trusts raw x-user-* headers).
 */

export interface AuthUser {
  id: string;
  role: 'ADMIN' | 'USER';
}

function verifyBearerToken(authHeader: string | null): AuthUser | null {
  const secret = process.env.XORAS_API_AUTH_SECRET;
  if (!secret || secret.trim().length < 16) return null;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;

  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sig] = parts;

  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    if (!header || header.alg !== 'HS256') return null;

    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(`${headerB64}.${payloadB64}`)
      .digest('base64url');

    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (typeof payload.exp === 'number' && Date.now() / 1000 > payload.exp) {
      return null;
    }
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    const role: 'ADMIN' | 'USER' = payload.role === 'ADMIN' ? 'ADMIN' : 'USER';
    return { id: payload.sub, role };
  } catch {
    return null;
  }
}

export async function createTRPCContext(opts: { req: Request }) {
  const authHeader = opts.req.headers.get('authorization');
  return {
    user: verifyBearerToken(authHeader),
  };
}

export type Context = Awaited<ReturnType<typeof createTRPCContext>>;

const t = initTRPC.context<Context>().create({
  transformer: superjson,
  errorFormatter({ shape, error }) {
    return {
      ...shape,
      data: {
        ...shape.data,
        zodError: error.cause instanceof z.ZodError ? error.cause.flatten() : null,
      },
    };
  },
});

export const router = t.router;
export const publicProcedure = t.procedure;

export const protectedProcedure = t.procedure.use(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Verified Bearer Credentials Required' });
  }
  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});
