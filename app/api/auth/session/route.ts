import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { recentlyAuthenticated, verifyFirebaseIdToken } from '../../../../lib/firebase-token';
import {
  expiredSessionCookie,
  issueMemberSession,
  optionalMember,
  revokeCurrentSession,
  revokeMemberSessions,
  sessionCookie,
} from '../../../../lib/member-auth';
import { handle, HttpError, input, json, limit } from '../../../../lib/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handle(async () => {
    // Origin/JSON checks first, so cross-site posts are refused without using up the shared IP's quota.
    const body = await input(request);
    // Campus Wi-Fi shares one IP, so the IP cap is loose and the tight cap is per verified account.
    await limit(request, 'member-session', 120);
    // passwordChangedAt comes from the browser (the Firebase key only works from the site). It can only end the
    // signer's own sessions, and only someone who just typed the current password gets that far.
    const { idToken, passwordChangedAt } = z
      .object({ idToken: z.string().min(100).max(10000), passwordChangedAt: z.number().nonnegative().optional() })
      .parse(body);
    const projectId = env.FIREBASE_PROJECT_ID?.trim();
    if (!projectId) throw new HttpError(503, '로그인 기능이 아직 준비되지 않았어요. 운영진에게 알려주세요.');
    const identity = await verifyFirebaseIdToken(idToken, { projectId });
    // Firebase keeps its own sign-in on the browser (after sign-up, a pending approval or a remote sign-out), so a
    // token alone must not open a session on a shared computer: the login form always sends a fresh password entry.
    if (!recentlyAuthenticated(identity)) throw new HttpError(401, '보안을 위해 비밀번호를 입력해 다시 로그인해주세요.');
    await limit(request, 'member-session', 10, identity.userId);
    const session = await issueMemberSession(identity, request, passwordChangedAt);
    return json({ ok: true, expiresAt: session.expiresAt }, 201, { 'Set-Cookie': sessionCookie(session.token) });
  });
}

export async function DELETE(request: Request) {
  return handle(async () => {
    // A bare DELETE signs out this browser; { all: true } (JSON, so input() checks Origin) signs out every device.
    const all =
      request.headers.get('content-type')?.includes('application/json') &&
      z.object({ all: z.boolean().optional() }).parse(await input(request)).all;
    const member = all ? await optionalMember(request) : null;
    if (member) await revokeMemberSessions(member.userId);
    else await revokeCurrentSession(request);
    return json({ ok: true }, 200, { 'Set-Cookie': expiredSessionCookie() });
  });
}
