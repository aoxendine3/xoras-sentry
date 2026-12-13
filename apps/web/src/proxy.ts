import { NextRequest, NextResponse } from 'next/server';
import { jwtVerify } from 'jose';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';

/**
 * XORAS // INSTITUTIONAL EDGE MIDDLEWARE
 * Nuance: Combined JWT Auth + Upstash Rate Limiting at the Edge.
 */


// Nuance: Initialize Upstash Redis for global rate limiting
const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL || '',
  token: process.env.UPSTASH_REDIS_REST_TOKEN || '',
});

const globalRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(10, '10 s'),
  analytics: true,
  prefix: 'ratelimit:global',
});

const authRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(5, '60 s'),
  analytics: true,
  prefix: 'ratelimit:auth',
});

// Fail closed: in production a missing/short JWT_SECRET rejects every token instead of
// verifying against a public fallback string (which would let anyone forge sessions).
// The dev-only fallback is never used when NODE_ENV === 'production'.
function getSecretKey(): Uint8Array | null {
  const secret = process.env.JWT_SECRET;
  if (secret && secret.length >= 32) return new TextEncoder().encode(secret);
  if (process.env.NODE_ENV !== 'production') return new TextEncoder().encode('dev-only-insecure-jwt-secret');
  console.error('[Proxy] FAIL-CLOSED: JWT_SECRET (min 32 chars) is not configured; rejecting authenticated requests.');
  return null;
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'anonymous';
  
  // 1. RATE LIMITING LAYER
  if (process.env.UPSTASH_REDIS_REST_URL) {
    try {
      let currentLimit = globalRatelimit;
      if (pathname.startsWith('/api/auth')) {
        currentLimit = authRatelimit;
      }

      const { success, limit, reset, remaining } = await currentLimit.limit(ip);
      if (!success) {
        return new NextResponse('Institutional Rate Limit Exceeded', {
          status: 429,
          headers: {
            'X-RateLimit-Limit': limit.toString(),
            'X-RateLimit-Remaining': remaining.toString(),
            'X-RateLimit-Reset': reset.toString(),
          },
        });
      }
    } catch (e) {
      console.warn('[Proxy] Redis rate-limit bypassed in local test mode:', e);
    }
  }

  // 2. AUTHENTICATION LAYER
  const publicPaths = ['/login', '/signup', '/api/auth', '/static', '/_next'];
  if (publicPaths.some(path => pathname.startsWith(path))) {
    return NextResponse.next();
  }

  const token = req.cookies.get('access_token')?.value 
    || req.headers.get('authorization')?.replace('Bearer ', '');

  if (!token) {
    if (pathname === '/') return NextResponse.next();
    return NextResponse.redirect(new URL('/login', req.url));
  }

  try {
    const secretKey = getSecretKey();
    if (!secretKey) throw new Error('JWT_SECRET not configured');
    const { payload } = await jwtVerify(token, secretKey, {
      algorithms: ['HS256'],
    });

    const requestHeaders = new Headers(req.headers);
    requestHeaders.set('x-user-id', payload.sub as string);
    requestHeaders.set('x-user-role', payload.role as string);

    return NextResponse.next({
      request: { headers: requestHeaders },
    });
  } catch (error) {
    const response = NextResponse.redirect(new URL('/login', req.url));
    response.cookies.delete('access_token');
    return response;
  }
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
