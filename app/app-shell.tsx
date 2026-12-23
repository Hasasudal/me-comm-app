'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Bell,
  CircleHelp,
  Inbox,
  Layers3,
  LogOut,
  Megaphone,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  MessageSquare,
  Newspaper,
  Presentation,
  DoorOpen,
  FileText,
  Package,
  Settings,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { api, NETWORK_ERROR } from './api-client';
import { confirmDialog } from './confirm-dialog';
import { clearLocalData } from './local-data';
import SiteNotice from './site-notice';
import ThemeToggle from './theme-toggle';

export type BoardId = 'all' | 'board' | 'inquiry' | 'complaint' | 'news' | 'clubs' | 'contests';
export const boards = [
  { id: 'all', label: '통합 게시판', href: '/', icon: Layers3, sub: '학과의 모든 이야기를 한곳에서 만나보세요.' },
  {
    id: 'board',
    label: '자유게시판',
    href: '/board',
    icon: MessageSquare,
    sub: '하고 싶은 이야기를 편하게 나눠보세요.',
  },
  {
    id: 'inquiry',
    label: '학사문의',
    href: '/inquiry',
    icon: Inbox,
    sub: '학과 사무실에 1:1로 문의하세요. 나와 학사 담당자만 볼 수 있어요.',
  },
  {
    id: 'complaint',
    label: '학생회 건의',
    href: '/complaint',
    icon: Megaphone,
    sub: '학생회에 건의하거나 불편을 알려주세요. 나와 학생회만 볼 수 있어요.',
  },
  { id: 'news', label: '학과 뉴스', href: '/news', icon: Newspaper, sub: '기사를 제출하고 검토 결과를 확인하세요.' },
  { id: 'clubs', label: '동아리', href: '/clubs', icon: Users, sub: '같은 관심사로 시작하는 새로운 연결.' },
  {
    id: 'contests',
    label: '공모전 모집',
    href: '/contests',
    icon: Trophy,
    sub: '아이디어를 함께 완성할 팀원을 만나보세요.',
  },
] as const;
// Equipment rental and student-council requests run through the 미컴봇 KakaoTalk channel.
// "/chat" opens the chat room straight away (in the KakaoTalk app on phones, as web chat on computers).
const MICOMBOT_URL = 'https://pf.kakao.com/_jaUxiG/chat';
// Rentals live outside the site: equipment on the Notion page, rooms through the 미컴봇 chat.
const rentalLinks = [
  {
    label: '기자재 대여',
    icon: Package,
    href: 'https://mecommbot.notion.site/3113a2e7a7a78123b592d3b83b9666fc?pvs=143',
  },
  { label: '호실 대여', icon: DoorOpen, href: MICOMBOT_URL },
];
export type Role = 'member' | 'academic' | 'council' | 'admin';
export const roleLabels: Record<Role, string> = {
  member: '일반',
  academic: '학사',
  council: '학생회',
  admin: '관리자',
};
// Private boards answered by their staff (or admins): the badge reads [waiting, answered].
export const deskStatus: Partial<Record<BoardId, [string, string]>> = {
  inquiry: ['답변 대기', '답변 완료'],
  complaint: ['처리 대기', '처리 완료'],
};
export const boardLabels = Object.fromEntries(boards.map((b) => [b.id, b.label])) as Record<BoardId, string>;
export const boardPaths = Object.fromEntries(boards.map((b) => [b.id, b.href])) as Record<BoardId, string>;

export type ShellIdentity = {
  loaded: boolean;
  signedIn: boolean;
  userId?: string;
  email?: string;
  displayName?: string;
  // false = this address never passed Firebase verification (admin-approved); undefined until /api/session answers.
  emailVerified?: boolean;
  newsReviewedAt?: number | null;
  repliedAt?: number | null;
  waiting?: Partial<Record<BoardId, number>>;
  pendingMembers?: number;
  admin?: boolean;
  // Set when /api/session refuses the account (403, e.g. suspended): the server's message, shown instead of a login prompt.
  blocked?: string;
};

// The plain api() helper drops the status, so a 403 would read as an ordinary failure and look signed out.
export async function loadSession<T extends object>(): Promise<T & { signedIn: boolean; blocked?: string }> {
  const response = await fetch('/api/session', { cache: 'no-store' }).catch(() => {
    throw new Error(NETWORK_ERROR);
  });
  const data = (await response.json().catch(() => ({}))) as T & { signedIn: boolean; error?: string };
  if (response.status === 403)
    return {
      signedIn: false,
      blocked: data.error || '이용이 정지된 계정이에요. 학과 사무실이나 미컴봇(카카오톡 ‘경성대 미컴봇’)으로 문의해주세요.',
    } as T & {
      signedIn: boolean;
      blocked: string;
    };
  if (!response.ok) throw new Error(data.error || '요청을 처리하지 못했어요. 잠시 후 다시 시도해주세요.');
  return data;
}
type Reply = {
  kind: 'reply' | 'answer' | 'desk' | 'followup' | 'signup';
  id: string;
  post_id: string;
  title: string;
  author_name: string;
  excerpt: string;
  created_at: number;
};
const replyKinds: Record<Reply['kind'], string> = {
  reply: '댓글',
  answer: '답변',
  desk: '새 글',
  followup: '추가 문의',
  signup: '가입 승인',
};

// "Seen" is a per-browser convenience: when the member last looked at review results ("news") or replies.
type SeenKind = 'news' | 'replies';
const seenKey = (kind: SeenKind, userId: string) => `micom:${kind}-seen:${userId}`;
export function seenAt(kind: SeenKind, userId: string) {
  try {
    return Number(localStorage.getItem(seenKey(kind, userId))) || 0;
  } catch {
    return 0;
  }
}
export function markSeen(kind: SeenKind, userId: string) {
  try {
    localStorage.setItem(seenKey(kind, userId), String(Date.now()));
  } catch {}
}
const formatWhen = (n: number) =>
  new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(n);

// Topbar bell: recent comments others left on my posts; opening it marks them seen.
function ReplyBell({ userId, repliedAt }: { userId: string; repliedAt?: number | null }) {
  const [seenBefore, setSeenBefore] = useState(() => seenAt('replies', userId));
  const [open, setOpen] = useState(false);
  const [replies, setReplies] = useState<Reply[] | null>(null);
  const [error, setError] = useState('');
  const fresh = (repliedAt || 0) > seenBefore;
  // How many items are newer than the last visit; null until counted (the dot stands in meanwhile, and if the fetch fails).
  const [unread, setUnread] = useState<number | null>(null);
  useEffect(() => {
    if (!fresh) return;
    let live = true;
    api<{ replies: Reply[] }>('/api/notifications')
      .then((data) => live && setUnread(data.replies.filter((reply) => reply.created_at > seenBefore).length))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [fresh, seenBefore]);
  const count = fresh && unread ? unread : 0;
  const root = useRef<HTMLDivElement>(null),
    bell = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);

  const close = useCallback(
    (refocus: boolean) => {
      setOpen(false);
      setSeenBefore(seenAt('replies', userId));
      if (refocus) bell.current?.focus();
    },
    [userId],
  );
  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') close(true);
    };
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open, close]);

  async function toggle() {
    if (open) {
      close(true);
      return;
    }
    setOpen(true);
    markSeen('replies', userId);
    await fetchReplies();
  }
  async function fetchReplies() {
    setError('');
    try {
      setReplies((await api<{ replies: Reply[] }>('/api/notifications')).replies);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="reply-bell" ref={root}>
      <button
        ref={bell}
        aria-label={count ? `새 알림 ${count}개` : fresh ? '새 알림' : '알림'}
        aria-expanded={open}
        onClick={() => void toggle()}
      >
        <Bell size={18} />
        {count ? (
          <span className="bell-count" aria-hidden="true">
            {count > 9 ? '9+' : count}
          </span>
        ) : (
          fresh && <span className="nav-alert" />
        )}
      </button>
      {open && (
        <div className="reply-panel" role="dialog" aria-label="알림" tabIndex={-1} ref={panel}>
          <strong>알림</strong>
          {error ? (
            <p className="reply-empty">
              {error}{' '}
              <button type="button" onClick={() => void fetchReplies()}>
                다시 시도
              </button>
            </p>
          ) : replies === null ? (
            <p className="reply-empty">불러오는 중…</p>
          ) : replies.length === 0 ? (
            <p className="reply-empty">아직 알림이 없어요.</p>
          ) : (
            <ul>
              {replies.map((reply) => (
                <li key={reply.id} className={reply.created_at > seenBefore ? 'unread' : undefined}>
                  <a
                    href={
                      reply.kind === 'signup'
                        ? '/admin/members?status=pending'
                        : `/posts/${reply.post_id}${reply.kind === 'desk' ? '' : `#comment-${reply.id}`}`
                    }
                  >
                    <small>
                      {replyKinds[reply.kind]} · {reply.author_name} · {formatWhen(reply.created_at)}
                    </small>
                    <span>{reply.excerpt}</span>
                    <em>{reply.title}</em>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function AppShell({
  active,
  breadcrumb,
  identity,
  mainClassName,
  children,
}: {
  active: BoardId | 'admin' | 'help' | 'privacy' | 'sisa' | null;
  breadcrumb: ReactNode;
  identity: ShellIdentity;
  mainClassName?: string;
  children: ReactNode;
}) {
  const [mobileNav, setMobileNav] = useState(false);
  const sidebar = useRef<HTMLElement>(null),
    menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!mobileNav) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMobileNav(false);
      menuButton.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!sidebar.current?.contains(target) && !menuButton.current?.contains(target)) setMobileNav(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [mobileNav]);
  // Desktop users can fold the sidebar away; the choice is remembered in this browser.
  const [sidebarClosed, setSidebarClosed] = useState(false);
  useEffect(() => {
    // Read after hydration so the server-rendered page and the first client render agree.
    const timer = setTimeout(() => {
      try {
        setSidebarClosed(localStorage.getItem('micom:sidebar-closed') === '1');
      } catch {}
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  function toggleSidebar() {
    const next = !sidebarClosed;
    setSidebarClosed(next);
    try {
      localStorage.setItem('micom:sidebar-closed', next ? '1' : '0');
    } catch {}
  }
  const [leaving, setLeaving] = useState(false);
  const botDialog = useRef<HTMLDialogElement>(null);
  const newsUpdated =
    active !== 'news' && !!identity.userId && (identity.newsReviewedAt || 0) > seenAt('news', identity.userId);

  async function logout() {
    setLeaving(true);
    try {
      await api('/api/auth/session', {}, 'DELETE');
    } catch {
      // The session cookie is still valid, so don't pretend to have left (matters on shared computers).
      setLeaving(false);
      if (
        await confirmDialog('로그아웃하지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해주세요.', {
          ok: '다시 시도',
          cancel: '닫기',
        })
      )
        void logout();
      return;
    }
    clearLocalData(); // before the slower Firebase step, in case the tab is closed meanwhile
    // Loaded on demand so every page's shell doesn't ship the Firebase SDK; a failure must not block leaving.
    await Promise.all([import('firebase/auth'), import('./firebase-client')])
      .then(async ([{ signOut }, { firebaseAuth }]) => signOut(await firebaseAuth()))
      .catch(() => {});
    window.location.assign('/');
  }

  return (
    <div className={`app-shell ${sidebarClosed ? 'sidebar-closed' : ''}`}>
      <aside id="app-sidebar" ref={sidebar} className={`sidebar ${mobileNav ? 'mobile-open' : ''}`}>
        <a className="brand" href="/" aria-label="미컴 라운지 홈">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="brand-logo" src="/logo.png" alt="" width={480} height={201} />
          <span>
            미컴<span className="brand-light">라운지</span>
          </span>
        </a>
        <div className="workspace">
          <span className="workspace-icon">
            <Users size={20} />
          </span>
          <div>
            학과 커뮤니티<small>함께 만드는 우리 공간</small>
          </div>
          <span className="online-dot" />
        </div>
        <p className="nav-caption">커뮤니티</p>
        <nav aria-label="주요 메뉴">
          {boards.map((board) => (
            <div key={board.id} className="nav-row">
              <a
                href={board.href}
                aria-current={active === board.id ? 'page' : undefined}
                className={active === board.id ? 'nav-item active' : 'nav-item'}
              >
                <board.icon size={20} />
                {board.label}
                {active === board.id && <span className="nav-dot" />}
                {board.id === 'news' && newsUpdated && (
                  <span className="nav-alert" role="status" aria-label="새 검토 결과" />
                )}
              </a>
              {!!identity.waiting?.[board.id] && (
                <a
                  className="nav-count"
                  href={`${board.href}?waiting=1`}
                  aria-label={`${deskStatus[board.id]?.[0]} ${identity.waiting[board.id]}건 보기`}
                >
                  {identity.waiting[board.id]}
                </a>
              )}
            </div>
          ))}
          <div className="nav-row">
            <a
              href="/sisa"
              aria-current={active === 'sisa' ? 'page' : undefined}
              className={active === 'sisa' ? 'nav-item active' : 'nav-item'}
            >
              <Presentation size={20} />
              시사 모음집
              {active === 'sisa' && <span className="nav-dot" />}
            </a>
          </div>
        </nav>
        <p className="nav-caption">대여 신청</p>
        <nav aria-label="대여 신청 바로가기">
          {rentalLinks.map((link) => (
            <a
              key={link.label}
              className="nav-item"
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                // Computers cannot open the KakaoTalk app from a link, so offer a QR code for the phone instead.
                if (link.href !== MICOMBOT_URL || !window.matchMedia('(hover: hover) and (pointer: fine)').matches)
                  return;
                e.preventDefault();
                botDialog.current?.showModal();
              }}
            >
              <link.icon size={20} />
              {link.label}
              <ArrowUpRight size={16} className="nav-external" />
            </a>
          ))}
        </nav>
        <dialog
          ref={botDialog}
          className="post-dialog bot-dialog"
          aria-label="미컴봇 채팅 열기"
          onClick={(e) => {
            if (e.target === botDialog.current) botDialog.current?.close();
          }}
        >
          <div className="dialog-inner">
            <button className="dialog-close icon-button" aria-label="닫기" onClick={() => botDialog.current?.close()}>
              <X size={20} />
            </button>
            <h2>미컴봇 채팅 열기</h2>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/micombot-qr.svg" alt="미컴봇 카카오톡 채널 QR코드" width={200} height={200} />
            <p>휴대폰 카메라로 찍으면 카카오톡에서 바로 채팅이 열려요.</p>
            <a className="primary" href={MICOMBOT_URL} target="_blank" rel="noopener noreferrer">
              웹에서 채팅 열기 <ArrowUpRight size={16} />
            </a>
            <small>PC 카카오톡에서는 ‘경성대 미컴봇’을 검색해도 돼요.</small>
          </div>
        </dialog>
        <div className="sidebar-bottom">
          <div className="sidebar-note">
            <Sparkles size={19} />
            <strong>작은 이야기가 연결이 되는 곳</strong>
            <p>
              우리 학과의 소식과 관심사를
              <br />
              함께 나눠보세요.
            </p>
          </div>
          <a
            href="/help"
            aria-current={active === 'help' ? 'page' : undefined}
            className={`nav-item ${active === 'help' ? 'active' : ''}`}
          >
            <CircleHelp size={20} />
            도움말
          </a>
          <a
            href="/privacy"
            aria-current={active === 'privacy' ? 'page' : undefined}
            className={`nav-item ${active === 'privacy' ? 'active' : ''}`}
          >
            <FileText size={20} />
            <strong>개인정보 처리방침</strong>
          </a>
          {identity.admin && (
            <a
              href="/admin"
              aria-current={active === 'admin' ? 'page' : undefined}
              className={`nav-item ${active === 'admin' ? 'active' : ''}`}
            >
              <ShieldCheck size={20} />
              뉴스 승인
            </a>
          )}
          <div className="sidebar-footer">
            MICOM LOUNGE <span>© {new Date().getFullYear()}</span>
          </div>
        </div>
      </aside>
      <div className="main-wrap">
        <header className="topbar">
          <div>
            <button
              className="icon-button sidebar-toggle"
              aria-label={sidebarClosed ? '메뉴 펼치기' : '메뉴 접기'}
              aria-expanded={!sidebarClosed}
              title={sidebarClosed ? '메뉴 펼치기' : '메뉴 접기'}
              onClick={toggleSidebar}
            >
              {sidebarClosed ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
            </button>
            <button
              ref={menuButton}
              className="icon-button mobile-menu"
              aria-label={mobileNav ? '메뉴 닫기' : '메뉴 열기'}
              aria-expanded={mobileNav}
              aria-controls="app-sidebar"
              onClick={() => setMobileNav(!mobileNav)}
            >
              <Menu size={22} />
            </button>
            <span className="breadcrumb">{breadcrumb}</span>
          </div>
          <div className="account-actions">
            <ThemeToggle />
            {!identity.loaded ? (
              <span className="account-name">계정 확인 중…</span>
            ) : identity.signedIn ? (
              <>
                <span className="account-name">{identity.displayName || identity.email}</span>
                {identity.userId && <ReplyBell userId={identity.userId} repliedAt={identity.repliedAt} />}
                <a href="/account" aria-label="계정 설정">
                  <Settings size={18} />
                </a>
                <button aria-label="로그아웃" disabled={leaving} onClick={() => void logout()}>
                  <LogOut size={18} />
                </button>
              </>
            ) : (
              <>
                <a href="/login">로그인</a>
                <a className="top-signup" href="/signup">
                  회원가입
                </a>
              </>
            )}
          </div>
        </header>
        <main className={mainClassName}>
          <SiteNotice />
          {children}
          <footer className="page-footer">
            <strong>미컴 라운지</strong>
            <span>서로를 존중하는 말이 좋은 커뮤니티를 만듭니다.</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
