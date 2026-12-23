/**
 * 미컴 라운지 뉴스레터 발송용 Google Apps Script 웹 앱
 * - Cloudflare Worker가 POST(JSON, text/plain)로 호출합니다.
 * - 메일은 이 스크립트를 배포한 관리자 Gmail 계정으로 발송됩니다.
 * 설치 방법은 같은 폴더의 README.md를 보세요.
 */

var SENDER_NAME = '미컴 라운지';
var MAX_MESSAGES = 20;      // 한 번 호출에 보낼 수 있는 최대 메일 수
var MAX_HTML_BYTES = 190000; // 본문 HTML 최대 바이트 수 (MailApp 본문 한도가 약 200KB, 한글은 글자당 3바이트)
var EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

// 배포 확인용. 민감한 정보는 돌려주지 않습니다.
function doGet() {
  return json({ ok: true, service: 'micom-newsletter' });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json({ ok: false, error: 'bad_request' });
  }
  if (!req || typeof req !== 'object') return json({ ok: false, error: 'bad_request' });

  // 비밀값 확인 (속성이 비어 있으면 무조건 거부)
  var secret = PropertiesService.getScriptProperties().getProperty('NEWSLETTER_SECRET');
  if (!secret || typeof req.secret !== 'string' || !safeEqual(req.secret, secret)) {
    return json({ ok: false, error: 'unauthorized' });
  }

  if (req.action === 'quota') {
    return json({ ok: true, remaining: MailApp.getRemainingDailyQuota() });
  }

  if (req.action === 'send') {
    var list = req.messages;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_MESSAGES) {
      return json({ ok: false, error: 'bad_request' });
    }
    // 받는 사람 도메인 제한 (스크립트 속성 ALLOWED_DOMAINS, 예: ks.ac.kr). 비어 있으면 ks.ac.kr만 허용.
    var allowed = (PropertiesService.getScriptProperties().getProperty('ALLOWED_DOMAINS') || 'ks.ac.kr')
      .split(',').map(function (d) { return d.trim().toLowerCase(); }).filter(String);
    var results = [];
    var outOfQuota = false;
    for (var i = 0; i < list.length; i++) {
      var m = list[i] || {};
      var to = typeof m.to === 'string' ? m.to.trim() : '';
      var domain = to.slice(to.lastIndexOf('@') + 1).toLowerCase();
      if (!EMAIL_RE.test(to) || typeof m.subject !== 'string' || typeof m.html !== 'string' ||
          (allowed.length && allowed.indexOf(domain) < 0)) {
        results.push({ to: to, ok: false, error: 'invalid' });
        continue;
      }
      if (Utilities.newBlob(m.html).getBytes().length > MAX_HTML_BYTES) {
        results.push({ to: to, ok: false, error: 'too_large' });
        continue;
      }
      // 보내기 전에 남은 할당량 확인. 0이면 나머지는 보내지 않습니다.
      if (outOfQuota || MailApp.getRemainingDailyQuota() <= 0) {
        outOfQuota = true;
        results.push({ to: to, ok: false, error: 'quota' });
        continue;
      }
      try {
        MailApp.sendEmail({
          to: to,
          subject: m.subject.replace(/[\r\n]+/g, ' ').slice(0, 250),
          htmlBody: m.html,
          body: toPlainText(m.html),   // HTML을 못 보는 메일 앱용 텍스트
          name: SENDER_NAME
        });
        results.push({ to: to, ok: true });
      } catch (err) {
        var msg = String(err && err.message || err);
        // 구글의 하루 한도 초과 오류면 'quota'로 알리고 나머지는 보내지 않습니다.
        if (/too many times|limit exceeded|quota/i.test(msg)) {
          outOfQuota = true;
          results.push({ to: to, ok: false, error: 'quota' });
        } else {
          results.push({ to: to, ok: false, error: msg.slice(0, 200) });
        }
      }
    }
    return json({ ok: true, results: results, remaining: MailApp.getRemainingDailyQuota() });
  }

  return json({ ok: false, error: 'bad_request' });
}

// 길이와 상관없이 끝까지 비교해서 비교 시간으로 비밀값이 새지 않게 합니다.
function safeEqual(a, b) {
  var diff = a.length ^ b.length;
  var n = Math.max(a.length, b.length);
  for (var i = 0; i < n; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// HTML 태그를 걷어내 간단한 텍스트 본문을 만듭니다.
function toPlainText(html) {
  return html
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// [처음 한 번 실행] 비밀값을 새로 만들어 저장하고 로그에 보여줍니다.
// 다시 실행하면 비밀값이 바뀌므로 Cloudflare 쪽 값도 새로 넣어야 합니다.
// ALLOWED_DOMAINS가 비어 있으면 'ks.ac.kr'로 채웁니다. (이미 값이 있으면 그대로 둡니다)
function setup() {
  var props = PropertiesService.getScriptProperties();
  var secret = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  props.setProperty('NEWSLETTER_SECRET', secret);
  if (!(props.getProperty('ALLOWED_DOMAINS') || '').trim()) {
    props.setProperty('ALLOWED_DOMAINS', 'ks.ac.kr');
    Logger.log('ALLOWED_DOMAINS가 비어 있어 ks.ac.kr로 설정했습니다.');
  }
  Logger.log('받는 사람 허용 도메인(ALLOWED_DOMAINS): ' + props.getProperty('ALLOWED_DOMAINS'));
  Logger.log('오늘 남은 발송 가능 수: ' + MailApp.getRemainingDailyQuota());
  // 비밀값은 마지막에 한 줄로만 찍습니다. 이 실행 로그는 프로젝트에 남으니 프로젝트를 공유하지 마세요.
  Logger.log('[NEWSLETTER_SCRIPT_SECRET] ' + secret);
}

// 오늘 남은 발송 가능 수(받는 사람 수 기준)를 로그로 확인합니다.
function testQuota() {
  Logger.log('오늘 남은 발송 가능 수: ' + MailApp.getRemainingDailyQuota());
}
