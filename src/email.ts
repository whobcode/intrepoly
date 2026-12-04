/**
 * Game emails, sent with Cloudflare Email Sending (the same `send_email` binding and
 * structured `send()` call the 8hues app uses). The sender must be on a domain onboarded
 * to Email Sending; hwmnbn.me is.
 */

export interface EmailSendBinding {
  send(message: {
    to: string | string[];
    from: { email: string; name: string };
    subject: string;
    html?: string;
    text?: string;
  }): Promise<unknown>;
}

const NOREPLY = { email: 'noreply@hwmnbn.me', name: 'whoBmonopoly' };
const SIGNIN = { email: 'signin@hwmnbn.me', name: 'whoBmonopoly' };

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout(title: string, subtitle: string, body: string): string {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:24px;background:#0b0d12;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#e9ecf3">
  <div style="max-width:560px;margin:0 auto;background:#151a26;border:1px solid #2a3144;border-radius:14px;overflow:hidden">
    <div style="padding:28px 28px 20px;text-align:center;border-bottom:1px solid #2a3144">
      <div style="display:inline-block;width:44px;height:44px;line-height:44px;border-radius:12px;background:#f0b429;color:#1d1504;font-weight:800;font-size:16px">wB</div>
      <h1 style="margin:12px 0 4px;font-size:22px;color:#ffd166">${esc(title)}</h1>
      <p style="margin:0;color:#8a93a8;font-size:14px">${esc(subtitle)}</p>
    </div>
    <div style="padding:24px 28px;font-size:15px;line-height:1.6">${body}</div>
    <div style="padding:16px 28px;border-top:1px solid #2a3144;color:#6b7387;font-size:12px;text-align:center">whoBmonopoly · intrepoly.hwmnbn.me</div>
  </div>
</body>
</html>`;
}

function button(href: string, label: string): string {
  return `<p style="text-align:center;margin:26px 0"><a href="${esc(href)}" style="display:inline-block;background:#f0b429;color:#1d1504;text-decoration:none;padding:13px 26px;border-radius:10px;font-weight:700">${esc(label)}</a></p>`;
}

export async function sendVerificationEmail(email: EmailSendBinding, to: string, username: string, token: string, baseUrl: string): Promise<void> {
  const url = `${baseUrl}/auth/verify?token=${encodeURIComponent(token)}`;
  const html = layout('Verify your email', 'One click and you are in', `
    <p>Hey ${esc(username)}, thanks for signing up. Confirm this is your email address:</p>
    ${button(url, 'Verify email address')}
    <p style="color:#8a93a8;font-size:13px">Or paste this link into your browser:<br><span style="word-break:break-all">${esc(url)}</span></p>
    <p style="color:#8a93a8;font-size:13px">The link expires in 24 hours. If you didn't create an account, ignore this email.</p>`);
  const text = `Hey ${username}, thanks for signing up for whoBmonopoly.\n\nVerify your email address:\n${url}\n\nThe link expires in 24 hours. If you didn't create an account, ignore this email.`;
  await email.send({ to, from: NOREPLY, subject: 'Verify your whoBmonopoly account', html, text });
}

export async function sendWelcomeEmail(email: EmailSendBinding, to: string, username: string, baseUrl: string): Promise<void> {
  const url = `${baseUrl}/lobby.html`;
  const html = layout(`Welcome, ${username}`, 'Your account is ready', `
    <p>You're all set. Play friends or AI opponents, buy and trade properties, build houses and hotels, and ask the AI for strategy when you're stuck.</p>
    ${button(url, 'Start playing')}
    <p style="color:#8a93a8;font-size:13px">Good luck at the table.</p>`);
  const text = `Welcome to whoBmonopoly, ${username}!\n\nYour account is ready. Start playing: ${url}\n\nGood luck at the table.`;
  await email.send({ to, from: NOREPLY, subject: 'Welcome to whoBmonopoly', html, text });
}

export async function sendMagicLinkEmail(email: EmailSendBinding, to: string, username: string, magicLinkUrl: string): Promise<void> {
  const html = layout('Sign in to whoBmonopoly', 'No password needed', `
    <p>Hey ${esc(username)}, tap the button to sign in.</p>
    ${button(magicLinkUrl, 'Sign in')}
    <p style="color:#8a93a8;font-size:13px">The link expires in 15 minutes and works once. If you didn't ask for it, ignore this email.</p>`);
  const text = `Hey ${username},\n\nSign in to whoBmonopoly:\n${magicLinkUrl}\n\nThe link expires in 15 minutes and works once. If you didn't ask for it, ignore this email.`;
  await email.send({ to, from: SIGNIN, subject: 'Your whoBmonopoly sign-in link', html, text });
}

export async function sendLoginNotificationEmail(email: EmailSendBinding, to: string, username: string, ip: string, userAgent: string): Promise<void> {
  const when = new Date().toUTCString();
  const device = (userAgent || 'Unknown').slice(0, 80);
  const html = layout('New sign-in', `Hello ${username}`, `
    <p>Your whoBmonopoly account was just signed in.</p>
    <table style="width:100%;font-size:14px;color:#c4cada;border-collapse:collapse">
      <tr><td style="padding:4px 0;color:#8a93a8;width:70px">Time</td><td>${esc(when)}</td></tr>
      <tr><td style="padding:4px 0;color:#8a93a8">IP</td><td>${esc(ip)}</td></tr>
      <tr><td style="padding:4px 0;color:#8a93a8">Device</td><td>${esc(device)}</td></tr>
    </table>
    <p style="color:#8a93a8;font-size:13px;margin-top:18px">If this wasn't you, contact support@hwmnbn.me.</p>`);
  const text = `Hello ${username},\n\nYour whoBmonopoly account was just signed in.\n\nTime: ${when}\nIP: ${ip}\nDevice: ${device}\n\nIf this wasn't you, contact support@hwmnbn.me.`;
  await email.send({ to, from: SIGNIN, subject: 'New sign-in to whoBmonopoly', html, text });
}
