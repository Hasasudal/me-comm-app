import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { recentlyAuthenticated, verifyFirebaseIdToken } from '../../../lib/firebase-token';
import { expiredSessionCookie, requireMember, revokeMemberSessions } from '../../../lib/member-auth';
import { db, handle, HttpError, input, json } from '../../../lib/server';
import { deletePostImages, sweepUnattached } from '../../../lib/images';
import { newsletterToken } from '../../../lib/newsletter';

export const dynamic = 'force-dynamic';
// Firebase uids never take this form, so no account can claim the withdrawn member's content.
const WITHDRAWN_ID = 'withdrawn';
const WITHDRAWN_NAME = '탈퇴한 회원';
const LAST_ADMIN = '마지막 관리자는 다른 회원에게 관리자 직책을 준 뒤 탈퇴할 수 있어요.';
const REAUTH = '보안을 위해 비밀번호를 다시 확인해주세요.';

export async function PATCH(request: Request) {
  return handle(async () => {
    const member = await requireMember(request);
    const { idToken, newsletter } = z
      .object({ idToken: z.string().min(100).max(10000).optional(), newsletter: z.boolean().optional() })
      .refine((value) => value.idToken || value.newsletter !== undefined, '바꿀 내용을 선택해주세요.')
      .parse(await input(request));
    // The unsubscribe token is made with the first opt-in so every subscriber's footer link works.
    if (newsletter !== undefined)
      await db()
        .prepare('UPDATE users SET newsletter=?,newsletter_token=COALESCE(newsletter_token,?),updated_at=? WHERE id=?')
        .bind(newsletter ? 1 : 0, newsletterToken(), Date.now(), member.userId)
        .run();
    if (!idToken) return json({ ok: true, newsletter });
    const projectId = env.FIREBASE_PROJECT_ID?.trim();
    if (!projectId) throw new HttpError(503, '로그인 기능이 아직 준비되지 않았어요. 운영진에게 알려주세요.');
    const verified = await verifyFirebaseIdToken(idToken, { projectId });
    if (verified.userId !== member.userId) throw new HttpError(403, '현재 로그인한 계정과 일치하지 않아요.');
    const emailChanged = verified.email !== member.email;
    // Renaming works for admin-approved unverified members; only moving the address needs the new mailbox proven.
    if (emailChanged && !verified.emailVerified) throw new HttpError(403, '새 학교 이메일의 인증을 먼저 마쳐주세요.');
    const conflicts = await db()
      .prepare('SELECT status FROM users WHERE email=? AND id<>?')
      .bind(verified.email, member.userId)
      .all<{ status: string }>();
    if (conflicts.results.some((row) => row.status !== 'pending'))
      throw new HttpError(409, '이미 다른 계정에서 쓰고 있는 학교 이메일이에요. 다른 이메일을 입력해주세요.');
    // A pending sign-up only shows someone typed the address; the proven mailbox takes it over, as at sign-in.
    await db().batch([
      db()
        .prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email=? AND id<>? AND status='pending')")
        .bind(verified.email, member.userId),
      db().prepare("DELETE FROM users WHERE email=? AND id<>? AND status='pending'").bind(verified.email, member.userId),
      db()
        .prepare('UPDATE users SET email=?,display_name=?,updated_at=? WHERE id=?')
        .bind(verified.email, verified.displayName, Date.now(), member.userId),
    ]);
    if (emailChanged) await revokeMemberSessions(member.userId);
    return json(
      { ok: true, email: verified.email, displayName: verified.displayName, reauthenticate: emailChanged },
      200,
      emailChanged ? { 'Set-Cookie': expiredSessionCookie() } : undefined,
    );
  });
}

export async function DELETE(request: Request) {
  return handle(async () => {
    const member = await requireMember(request);
    const { confirm, dryRun, idToken } = z
      .object({
        confirm: z.literal('회원탈퇴', { errorMap: () => ({ message: '회원탈퇴 확인 문구를 정확히 입력해주세요.' }) }),
        dryRun: z.boolean().optional(),
        idToken: z.string().min(100).max(10000).optional(),
      })
      .parse(await input(request));
    void confirm;
    if (member.role === 'admin') {
      const count = await db()
        .prepare("SELECT COUNT(*) AS count FROM users WHERE role='admin' AND status='active'")
        .first<{ count: number }>();
      if ((count?.count || 0) <= 1) throw new HttpError(409, LAST_ADMIN);
    }
    if (dryRun) return json({ ok: true });
    // A stolen session cookie alone must not withdraw anyone: require a token from a password entry in the last
    // few minutes (the account page reauthenticates right before this call).
    if (!idToken) throw new HttpError(403, REAUTH);
    const projectId = env.FIREBASE_PROJECT_ID?.trim();
    if (!projectId) throw new HttpError(503, '로그인 기능이 아직 준비되지 않았어요. 운영진에게 알려주세요.');
    const verified = await verifyFirebaseIdToken(idToken, { projectId });
    if (verified.userId !== member.userId || !recentlyAuthenticated(verified))
      throw new HttpError(403, REAUTH);
    // Re-checked inside every statement so a concurrent demotion cannot withdraw the last admin; the member's own
    // row still counts until the final DELETE, hence >=2.
    const guard =
      member.role === 'admin' ? " AND (SELECT COUNT(*) FROM users WHERE role='admin' AND status='active')>=2" : '';
    // Posts and comments stay for the community, credited to a withdrawn member; unfinished news, inquiries and
    // complaints are dropped (with their photos) and approved news stays for the admin archive.
    const dropped = `author_id=? AND (category IN ('inquiry','complaint') OR (category='news' AND status<>'published'))${guard}`;
    const doomed = await db()
      .prepare(`SELECT id FROM posts WHERE ${dropped}`)
      .bind(member.userId)
      .all<{ id: string }>();
    const results = await db().batch([
      db().prepare(`DELETE FROM comments WHERE post_id IN (SELECT id FROM posts WHERE ${dropped})`).bind(member.userId),
      db().prepare(`DELETE FROM posts WHERE ${dropped}`).bind(member.userId),
      db()
        .prepare(`UPDATE posts SET author_id=?,author_name=? WHERE author_id=?${guard}`)
        .bind(WITHDRAWN_ID, WITHDRAWN_NAME, member.userId),
      db()
        .prepare(`UPDATE comments SET author_id=?,author_name=? WHERE author_id=?${guard}`)
        .bind(WITHDRAWN_ID, WITHDRAWN_NAME, member.userId),
      db().prepare(`DELETE FROM sessions WHERE user_id=?${guard}`).bind(member.userId),
      db().prepare(`DELETE FROM newsletter_deliveries WHERE user_id=?${guard}`).bind(member.userId),
      // Audit history keeps what happened but no longer says to whom (or by whom).
      db()
        .prepare(`UPDATE member_audit SET target_email='',target_name=? WHERE target_id=?${guard}`)
        .bind(WITHDRAWN_NAME, member.userId),
      db()
        .prepare(`UPDATE member_audit SET actor_name=? WHERE actor_id=?${guard}`)
        .bind(WITHDRAWN_NAME, member.userId),
      // Card news an admin uploaded stays in 시사 모음집, credited like posts.
      db()
        .prepare(`UPDATE card_news SET author_id=?,author_name=? WHERE author_id=?${guard}`)
        .bind(WITHDRAWN_ID, WITHDRAWN_NAME, member.userId),
      ...['created_by', 'started_by', 'scheduled_by'].map((column) =>
        db()
          .prepare(`UPDATE newsletters SET ${column}_name=? WHERE ${column}=?${guard}`)
          .bind(WITHDRAWN_NAME, member.userId),
      ),
      // Keep this last: its change count tells whether the guard let the withdrawal through.
      db().prepare(`DELETE FROM users WHERE id=?${guard}`).bind(member.userId),
    ]);
    if (!results[results.length - 1].meta.changes) throw new HttpError(409, LAST_ADMIN);
    // Photos go only once the batch went through (a rejected batch keeps the posts, so it must keep their photos);
    // image rows are keyed by post id and owner, which the batch leaves in place.
    await deletePostImages(doomed.results.map((row) => row.id));
    await sweepUnattached(member.userId);
    return json({ ok: true }, 200, { 'Set-Cookie': expiredSessionCookie() });
  });
}
