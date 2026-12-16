import type { IncomingHttpHeaders } from 'node:http'
import { ACK_COOKIE, ACK_MAX_AGE_SECONDS, SKIP_WARNING_HEADER } from '../shared/constants.ts'
import { hasCookie } from '../shared/headers.ts'
import { PATH_CONTINUE, PATH_GATEWAY_PREFIX } from '../shared/protocol.ts'

/**
 * Show the warning page instead of the app: a browser page load (GET asking for HTML)
 * from a visitor who has not clicked Continue yet. Scripts can opt out with a header.
 */
export function shouldWarn(method: string | undefined, headers: IncomingHttpHeaders): boolean {
  if (method !== 'GET') return false
  if (!String(headers.accept ?? '').toLowerCase().includes('text/html')) return false
  if (headers[SKIP_WARNING_HEADER] !== undefined) return false
  return !hasCookie(headers.cookie, ACK_COOKIE)
}

/** A safe same-site path: printable ASCII, starts with one "/", no backslashes. */
const SAFE_TARGET = /^\/(?![/\\])[!-[\]-~]*$/

/** Where Continue should go: the `to` path if it is a safe same-site path, otherwise "/". */
export function continueTarget(rawUrl: string | undefined): string {
  let to: string | null
  try {
    to = new URL(rawUrl ?? '/', 'http://gateway.invalid').searchParams.get('to')
  } catch {
    return '/'
  }
  if (!to || !SAFE_TARGET.test(to) || to.startsWith(PATH_GATEWAY_PREFIX)) return '/'
  return to
}

/** The Set-Cookie value that remembers Continue for this tunnel host. */
export function ackCookie(secure: boolean): string {
  return `${ACK_COOKIE}=1; Path=/; Max-Age=${ACK_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)
}

/** Response headers for gateway-made HTML pages. */
export const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
} as const

/** The page visitors see before an anonymous tunnel's app. */
export function warningPage(host: string, path: string, abuseUrl: string): string {
  const site = escapeHtml(host)
  const next = escapeHtml(`${PATH_CONTINUE}?to=${encodeURIComponent(path)}`)
  const abuse = escapeHtml(abuseUrl)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Shared dev site: check before you continue</title>
<style>
  body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background: #f6f7f9; color: #1f2328; }
  main { max-width: 34rem; margin: 10vh auto; padding: 2rem; background: #fff; border: 1px solid #d0d7de; border-radius: 12px; }
  h1 { font-size: 1.35rem; margin: 0 0 1rem; }
  code { background: #eff1f3; padding: .1rem .35rem; border-radius: 4px; word-break: break-all; }
  .actions { display: flex; flex-wrap: wrap; gap: .75rem; margin: 1.5rem 0 1rem; }
  a.button { display: inline-block; padding: .6rem 1.1rem; border-radius: 8px; text-decoration: none; font-weight: 600; }
  a.primary { background: #1f6feb; color: #fff; }
  a.secondary { border: 1px solid #d0d7de; color: #1f2328; }
  small { color: #59636e; }
  @media (prefers-color-scheme: dark) {
    body { background: #0d1117; color: #e6edf3; }
    main { background: #161b22; border-color: #30363d; }
    code { background: #262c36; }
    a.secondary { border-color: #30363d; color: #e6edf3; }
    small { color: #9198a1; }
  }
</style>
</head>
<body>
<main>
  <h1>You're about to visit a shared dev site</h1>
  <p><code>${site}</code> is shared from someone's computer through an anonymous, temporary link.
  It is not run by the owner of this gateway, who can't vouch for what it shows.</p>
  <p><strong>Don't enter passwords, payment details or other personal information</strong>
  unless you know and trust the person who sent you this link.</p>
  <div class="actions">
    <a class="button primary" href="${next}">Continue to the site</a>
    <a class="button secondary" href="${abuse}" rel="noopener noreferrer">Report abuse</a>
  </div>
  <small>When reporting, include the address <code>${site}</code>.
  Developers: send the header <code>open-tunnel-skip-warning: 1</code> to skip this page in scripts.</small>
</main>
</body>
</html>
`
}
