import {
  checkAuthorName,
  checkPrefix,
  createSchema,
  db,
  deskCategories,
  handle,
  HttpError,
  input,
  managesDesk,
  json,
  limit,
  listColumns,
  recruitmentValues,
  requireMember,
} from '../../../lib/server';
import { hashPassword } from '../../../lib/password';
import { searchSnippet } from '../../../lib/search';
import { attachImages, checkImages } from '../../../lib/images';
import { seoulToday } from '../../../lib/recruitment';
import { clubFor } from '../../../lib/clubs';
export const dynamic = 'force-dynamic';
const PAGE_SIZE = 30;
type ListRow = { id: string; created_at: number; content?: string };
export async function GET(request: Request) {
  return handle(async () => {
    const member = await requireMember(request);
    const url = new URL(request.url);
    const category = url.searchParams.get('category');
    if (category && !['board', 'inquiry', 'complaint', 'news', 'clubs', 'contests'].includes(category))
      throw new HttpError(400, '지원하지 않는 게시판이에요.');
    const where: string[] = [];
    const binds: (string | number)[] = [];
    // News lists only the member's own submissions; desks list the member's own, or all of them for admins.
    // The combined board never includes private boards.
    if (category && (category === 'news' || (deskCategories.includes(category) && !managesDesk(member, category)))) {
      where.push('category=? AND author_id=?');
      binds.push(category, member.userId);
    } else if (category) {
      where.push("status='published' AND category=?");
      binds.push(category);
    } else where.push("status='published' AND category NOT IN ('news','inquiry','complaint')");
    // "Open only" mirrors recruitmentState: open and not past its deadline.
    if ((category === 'clubs' || category === 'contests') && url.searchParams.get('open') === '1') {
      where.push("recruitment_status='open' AND (deadline IS NULL OR deadline>=?)");
      binds.push(seoulToday());
    }
    const club = url.searchParams.get('club');
    if (category === 'clubs' && club) {
      where.push('club_id=?');
      binds.push(club);
    }
    const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
    if (q) {
      // Scanning every body is the costliest query here, so searches get their own cap.
      await limit(request, 'search', 60, member.userId);
      where.push(
        // instr, not LIKE: D1 rejects LIKE patterns over 50 bytes (17 Korean characters).
        '(instr(lower(title),lower(?)) OR instr(lower(prefix),lower(?)) OR instr(lower(content),lower(?)) OR instr(lower(author_name),lower(?)))',
      );
      binds.push(...Array<string>(4).fill(q));
    }
    // "Waiting only" (oldest unanswered first) is for the staff who manage that desk; everyone else ignores it.
    const waiting =
      url.searchParams.get('waiting') === '1' &&
      !!category &&
      deskCategories.includes(category) &&
      managesDesk(member, category);
    if (waiting) where.push('resolved_at IS NULL');
    // Keyset cursor "createdAt:id" keeps pages stable while new posts arrive.
    const cursor = /^(\d+):([\w-]+)$/.exec(url.searchParams.get('cursor') || '');
    if (cursor) {
      where.push(waiting ? '(created_at>? OR (created_at=? AND id>?))' : '(created_at<? OR (created_at=? AND id<?))');
      binds.push(Number(cursor[1]), Number(cursor[1]), cursor[2]);
    }
    const columns = `${listColumns}${q ? ',content' : ''}`,
      filter = where.join(' AND ');
    // Pinned posts lead the first page; the paged feed skips them so nothing shows twice.
    const [pinned, result] = await Promise.all([
      cursor || waiting
        ? null
        : db()
            .prepare(`SELECT ${columns} FROM posts WHERE ${filter} AND pinned_at IS NOT NULL ORDER BY pinned_at DESC LIMIT 10`)
            .bind(...binds)
            .all<ListRow>(),
      db()
        .prepare(
          `SELECT ${columns} FROM posts WHERE ${filter} ${waiting ? 'ORDER BY created_at ASC, id ASC' : 'AND pinned_at IS NULL ORDER BY created_at DESC, id DESC'} LIMIT ?`,
        )
        .bind(...binds, PAGE_SIZE + 1)
        .all<ListRow>(),
    ]);
    const page = result.results.slice(0, PAGE_SIZE);
    const last = page[page.length - 1];
    // Bodies never leave the list endpoint; a search only returns the matching excerpt.
    const posts = [...(pinned?.results || []), ...page].map(({ content, ...post }) =>
      q && content ? { ...post, snippet: searchSnippet(content, q) } : post,
    );
    return json({ posts, nextCursor: result.results.length > PAGE_SIZE ? `${last.created_at}:${last.id}` : null });
  });
}
export async function POST(request: Request) {
  return handle(async () => {
    const member = await requireMember(request);
    const data = createSchema.parse(await input(request));
    checkAuthorName(data.author_name, member);
    checkPrefix(data.prefix, member);
    await limit(request, 'create', 10, member.userId);
    await limit(request, 'create-day', 30, member.userId, 86400000);
    const id = crypto.randomUUID(),
      salt = crypto.randomUUID(),
      now = Date.now();
    const [recruitmentStatus, deadline, headcount, roles] = recruitmentValues(data, data.category);
    const clubId = await clubFor(data.category, data.club_id);
    await checkImages(data.images, member.userId);
    // Private posts get no password; '!' is not a hex digest, so verifyPassword can never match it.
    const hash = data.password ? await hashPassword(data.password, salt) : '!';
    const status = data.category === 'news' ? 'pending' : 'published';
    await db()
      .prepare(
        'INSERT INTO posts (id,category,title,content,password_hash,salt,status,recruitment_status,deadline,headcount,roles,author_id,author_name,prefix,club_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .bind(
        id,
        data.category,
        data.title,
        data.content,
        hash,
        salt,
        status,
        recruitmentStatus,
        deadline,
        headcount,
        roles,
        member.userId,
        data.author_name,
        data.prefix,
        clubId,
        now,
        now,
      )
      .run();
    await attachImages(id, data.images, member.userId);
    return json({ id, status }, 201);
  });
}
