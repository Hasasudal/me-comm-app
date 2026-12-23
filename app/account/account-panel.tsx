'use client';

import {
  deleteUser,
  EmailAuthProvider,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  updateProfile,
  verifyBeforeUpdateEmail,
} from 'firebase/auth';
import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api-client';
import { confirmDialog } from '../confirm-dialog';
import { firebaseAuth } from '../firebase-client';
import { clearLocalData } from '../local-data';
import { firebaseMessage, isSchoolEmail, normalizeSchoolEmail } from '../auth/firebase-errors';

type Session = { signedIn: boolean; email?: string; displayName?: string; newsletter?: boolean; emailVerified?: boolean };

export default function AccountPanel() {
  const [session, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmText, setConfirmText] = useState('');
  useEffect(() => {
    api<Session>('/api/session')
      .then(setSession)
      .catch(() => setError('계정 정보를 불러오지 못했어요. 새로고침한 뒤 다시 시도해주세요.'));
  }, []);
  async function currentUser() {
    const auth = await firebaseAuth();
    await auth.authStateReady();
    if (!auth.currentUser) throw new Error('보안을 위해 다시 로그인이 필요해요. 로그인한 뒤 다시 시도해주세요.');
    return { auth, user: auth.currentUser };
  }
  async function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const name = String(new FormData(event.currentTarget).get('name') || '').trim();
      if (name.length < 2 || name.length > 40) throw new Error('이름은 2자 이상 40자 이내로 입력해주세요.');
      const { user } = await currentUser();
      await updateProfile(user, { displayName: name });
      const idToken = await user.getIdToken(true);
      const result = await api<{ displayName: string }>('/api/account', { idToken }, 'PATCH');
      setSession((current) => (current ? { ...current, displayName: result.displayName } : current));
      setNotice('이름을 변경했어요.');
    } catch (cause) {
      setError(firebaseMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function saveNewsletter(newsletter: boolean) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api('/api/account', { newsletter }, 'PATCH');
      setSession((current) => (current ? { ...current, newsletter } : current));
      setNotice(newsletter ? '뉴스레터를 받아요.' : '이제 뉴스레터를 보내지 않아요.');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function changeEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const email = normalizeSchoolEmail(String(new FormData(event.currentTarget).get('email') || ''));
      if (!isSchoolEmail(email)) throw new Error('경성대학교 이메일(@ks.ac.kr)을 입력해주세요.');
      if (email === session?.email?.toLowerCase()) throw new Error('지금과 같은 주소예요.');
      const { user } = await currentUser();
      await verifyBeforeUpdateEmail(user, email, {
        url: `${window.location.origin}/login?verified=1`,
        handleCodeInApp: false,
      });
      setNotice('새 학교 이메일로 확인 링크를 보냈어요. 링크를 누른 뒤 다시 로그인하면 바뀌어요.');
    } catch (cause) {
      const code = typeof cause === 'object' && cause && 'code' in cause ? String(cause.code) : '';
      setError(
        code === 'auth/email-already-in-use'
          ? '이미 다른 계정에서 쓰는 학교 이메일이에요.'
          : firebaseMessage(cause),
      );
    } finally {
      setBusy(false);
    }
  }
  // Same flow as the verify-email page; the member must be signed in to Firebase on this device.
  async function resendVerification() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const auth = await firebaseAuth();
      await auth.authStateReady();
      if (!auth.currentUser) {
        setError('이 기기에서 로그인이 풀렸어요. 로그인 화면에서 로그인한 뒤 ‘인증 메일 다시 보내기’를 눌러주세요.');
        return;
      }
      await sendEmailVerification(auth.currentUser, {
        url: `${window.location.origin}/login?verified=1`,
        handleCodeInApp: false,
      });
      setNotice('인증 메일을 다시 보냈어요. 스팸함도 함께 확인해주세요.');
    } catch (cause) {
      setError(firebaseMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function resetPassword() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { auth, user } = await currentUser();
      if (!user.email) throw new Error('계정 이메일을 확인하지 못했어요. 다시 로그인한 뒤 시도해주세요.');
      await sendPasswordResetEmail(auth, user.email, {
        url: `${window.location.origin}/login`,
        handleCodeInApp: false,
      });
      setNotice('비밀번호 재설정 메일을 보냈어요. 비밀번호를 바꾼 뒤 새 비밀번호로 로그인해야 다른 기기의 로그인이 끊겨요.');
    } catch (cause) {
      setError(firebaseMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  // A password reset ends old sessions only at the next sign-in, so members can also end them all here right away.
  async function signOutEverywhere() {
    if (
      !(await confirmDialog('이 기기를 포함한 모든 기기에서 로그아웃돼요. 계속할까요?', {
        ok: '모두 로그아웃',
        danger: true,
      }))
    )
      return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api('/api/auth/session', { all: true }, 'DELETE');
      clearLocalData();
      await signOut(await firebaseAuth()).catch(() => {});
      try {
        sessionStorage.setItem('micom:flash', '모든 기기에서 로그아웃했어요.');
      } catch {}
      window.location.assign('/login');
    } catch (cause) {
      setError(firebaseMessage(cause));
      setBusy(false);
    }
  }
  async function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    const form = event.currentTarget;
    const data = new FormData(form);
    const passwordInput = form.elements.namedItem('password') as HTMLInputElement | null;
    try {
      const confirm = String(data.get('confirm') || '');
      const password = String(data.get('password') || '');
      if (!password) throw new Error('현재 비밀번호를 입력해주세요.');
      await api('/api/account', { confirm, dryRun: true }, 'DELETE');
      const { user } = await currentUser();
      if (!user.email) throw new Error('계정 이메일을 확인하지 못했어요. 다시 로그인한 뒤 시도해주세요.');
      // Fresh sign-in first: deleteUser rejects stale sessions, and by then the server data would already be gone.
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
      if (passwordInput) passwordInput.value = '';
      // The server checks this token's auth_time to confirm the password was just entered.
      const idToken = await user.getIdToken(true);
      await api('/api/account', { confirm, idToken }, 'DELETE');
      clearLocalData();
      let note = '탈퇴 처리됐어요.';
      try {
        await deleteUser(user);
      } catch {
        note = '탈퇴는 처리됐어요. 로그인 정보 삭제만 실패했어요. 학과 사무실에 알려주세요.';
      }
      try {
        sessionStorage.setItem('micom:flash', note);
      } catch {}
      window.location.assign('/');
    } catch (cause) {
      if (passwordInput) passwordInput.value = '';
      setError(firebaseMessage(cause));
      setBusy(false);
    }
  }
  if (!session)
    return error ? (
      <div className="join-action">
        <p className="form-error" role="alert">
          {error}
        </p>
        <button className="secondary full" type="button" onClick={() => window.location.reload()}>
          다시 시도
        </button>
      </div>
    ) : (
      <p className="join-state">계정 정보를 확인하고 있어요…</p>
    );
  if (!session.signedIn)
    return (
      <div className="join-action">
        <p>계정 관리는 로그인한 뒤 이용할 수 있어요.</p>
        <a className="primary full" href="/login?returnTo=/account">
          로그인
        </a>
      </div>
    );
  return (
    <div className="account-panel">
      {(notice || error) && (
        <div style={{ position: 'sticky', top: 8, zIndex: 5 }}>
          {notice && (
            <p className="form-success" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
      <div className="account-summary">
        <strong>{session.displayName}</strong>
        <span>{session.email}</span>
      </div>
      <form className="account-section" onSubmit={saveName}>
        <h2>이름 변경</h2>
        <label>
          이름
          <input name="name" defaultValue={session.displayName} minLength={2} maxLength={40} required />
        </label>
        <button className="secondary full" disabled={busy}>
          이름 저장
        </button>
      </form>
      <form className="account-section" onSubmit={changeEmail} noValidate>
        <h2>학교 이메일 변경</h2>
        <label>
          새 학교 이메일
          <input name="email" type="email" defaultValue={session.email} required placeholder="메일 아이디 또는 전체 주소" />
        </label>
        <button className="secondary full" disabled={busy}>
          확인 메일 보내기
        </button>
        <p className="field-hint">새 학교 이메일로 온 확인 링크를 누른 뒤 다시 로그인하면 바뀌어요.</p>
        {session.emailVerified === false && (
          <div className="email-unverified-hint">
            <p className="field-hint warn">
              학교 이메일 인증이 아직 안 됐어요. {session.email}이(가) 실제로 쓰는 학교 메일이 맞는지 확인해주세요.
              메일이 전달되지 않을 수 있어 뉴스레터와 안내 메일을 못 받을 수 있어요. 주소가 다르면 위에서 바꾸고, 맞다면
              인증 메일을 다시 받아 링크를 눌러주세요.
            </p>
            <button className="secondary full" type="button" disabled={busy} onClick={() => void resendVerification()}>
              인증 메일 다시 보내기
            </button>
          </div>
        )}
      </form>
      <section className="account-section">
        <h2>비밀번호</h2>
        <button className="secondary full" type="button" disabled={busy} onClick={() => void resetPassword()}>
          비밀번호 재설정 메일 받기
        </button>
      </section>
      <section className="account-section">
        <h2>뉴스레터</h2>
        <p>학교 이메일로 학과 소식 뉴스레터를 보내드려요. 원하지 않으면 끌 수 있어요.</p>
        <label className="check-row">
          <input
            type="checkbox"
            checked={!!session.newsletter}
            disabled={busy}
            onChange={(event) => void saveNewsletter(event.target.checked)}
          />
          미컴 라운지 뉴스레터 받기
        </label>
      </section>
      <section className="account-section">
        <h2>로그인 세션</h2>
        <p>다른 기기에 로그인이 남아 있다면 모든 기기에서 로그아웃해주세요.</p>
        <button className="secondary full" type="button" disabled={busy} onClick={() => void signOutEverywhere()}>
          모든 기기에서 로그아웃
        </button>
      </section>
      <form className="account-section danger-zone" onSubmit={remove}>
        <h2>회원 탈퇴</h2>
        <p>
          글과 댓글은 ‘탈퇴한 회원’ 이름으로 남고, 학사문의·학생회 건의와 검토 중인 뉴스 기사는 삭제돼요. 계정과 운영
          권한, 로그인 정보도 삭제돼요. 본인 확인을 위해 현재 비밀번호가 필요해요.
        </p>
        <label>
          현재 비밀번호
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        <label>
          확인을 위해 ‘회원탈퇴’ 입력
          <input
            name="confirm"
            required
            autoComplete="off"
            placeholder="회원탈퇴"
            value={confirmText}
            onChange={(event) => setConfirmText(event.target.value)}
          />
        </label>
        <button className="danger full" disabled={busy || confirmText.trim() !== '회원탈퇴'}>
          {busy ? '처리 중…' : '계정 삭제'}
        </button>
      </form>
    </div>
  );
}
