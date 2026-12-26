import type { getCompany, listActions, listCompanies, Staff } from './store.ts';

/** Plain pages without scripts, for our own staff. In English only. */
class Html {
  constructor(readonly text: string) {}
}
type Part = string | number | null | Html | Html[];
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const show = (part: Part): string => {
  if (part instanceof Html) return part.text;
  if (Array.isArray(part)) return part.map(show).join('');
  return String(part ?? '').replaceAll(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
};
/** Every value put into a page is escaped, unless it was made by this function. */
const html = (parts: TemplateStringsArray, ...values: Part[]) =>
  new Html(parts.reduce((text, part, i) => text + show(values[i - 1] ?? null) + part));

const day = (date: Date | null) =>
  date ? date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '-';

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;margin:0;color:#1b2430;background:#f5f6f8}main{max-width:1000px;margin:0 auto;padding:24px;display:grid;gap:20px}
header{background:#1b2430;color:#fff;padding:12px 24px;display:flex;gap:20px;align-items:center}header a{color:#fff}header form{margin-left:auto}
section{background:#fff;border:1px solid #d5dae1;border-radius:8px;padding:16px 20px;overflow-x:auto}h1,h2{margin:0 0 8px}h2{font-size:1.1rem}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:8px 12px 8px 0;border-top:1px solid #d5dae1}
label{display:grid;gap:4px;margin-bottom:12px}input,select,button{font:inherit;padding:8px 12px;border:1px solid #8a94a3;border-radius:6px}
button{background:#0b5d51;color:#fff;border-color:#0b5d51;cursor:pointer}header button{background:none;border-color:#fff}.bad{color:#a11b1b}.row{display:flex;gap:12px;align-items:end;flex-wrap:wrap}.row label{margin:0}`;

export interface Viewer {
  staff: Staff;
  csrf: string;
}
function page(title: string, viewer: Viewer | null, body: Html): string {
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title><style>${new Html(STYLE)}</style></head><body>${
    viewer
      ? html`<header><strong>Staff console</strong><a href="/">Companies</a><a href="/actions">What staff did</a>
<form method="post" action="/sign-out">${token(viewer)}<button>Sign out ${viewer.staff.name}</button></form></header>`
      : null
  }<main><h1>${title}</h1>${body}</main></body></html>`.text;
}
const token = (viewer: Viewer) => html`<input type="hidden" name="csrf" value="${viewer.csrf}">`;

export const signInPage = (error: string | null) =>
  page('Staff console', null, html`<section><form method="post" action="/sign-in">
<label>Email<input name="email" type="email" required autofocus autocomplete="username"></label>
<label>Password<input name="password" type="password" required autocomplete="current-password"></label>
<label>Code from your phone<input name="code" inputmode="numeric" pattern="[0-9]{6}" required autocomplete="one-time-code"></label>
${error ? html`<p class="bad" role="alert">${error}</p>` : null}<button>Sign in</button></form></section>`);

export const errorPage = (viewer: Viewer | null, message: string) =>
  page('This did not work', viewer, html`<section><p>${message}</p><a href="/">Back</a></section>`);

export const companiesPage = (viewer: Viewer, companies: Awaited<ReturnType<typeof listCompanies>>, search: string) =>
  page('Companies', viewer, html`<section><form class="row"><label>Name<input name="q" value="${search}"></label><button>Search</button></form></section>
<section><table><tr><th>Name</th><th>Since</th><th>Account</th><th>Plan</th><th>Users</th><th>Failed jobs</th></tr>${companies.map(
    (c) => html`<tr><td><a href="/companies/${c.id}">${c.name}</a></td><td>${day(c.created_at)}</td><td>${c.state}</td><td>${c.plan ?? '-'}</td>
<td>${c.people}${c.users ? ` of ${c.users}` : ''}</td><td${c.failed ? html` class="bad"` : null}>${c.failed}</td></tr>`,
  )}</table></section>`);

const actionsTable = (actions: Awaited<ReturnType<typeof listActions>>) =>
  actions.length === 0
    ? html`<p>Nothing yet.</p>`
    : html`<table><tr><th>When</th><th>Who</th><th>What</th><th>Company</th><th>Detail</th></tr>${actions.map(
        (a) => html`<tr><td>${day(a.created_at)}</td><td>${a.staff}</td><td>${a.action.replaceAll('_', ' ')}</td><td>${a.company}</td><td>${a.detail}</td></tr>`,
      )}</table>`;
export const actionsPage = (viewer: Viewer, actions: Awaited<ReturnType<typeof listActions>>) =>
  page('What staff did', viewer, html`<section>${actionsTable(actions)}</section>`);

export const companyPage = (viewer: Viewer, { company, jobs, payments, access, actions }: Awaited<ReturnType<typeof getCompany>>) =>
  page(company.name, viewer, html`<section><h2>Account: ${company.state}</h2>
<p>Trial until ${day(company.trial_ends_at)}. Paid until ${day(company.paid_until)}. Subscription: ${company.status}${company.plan ? `, ${company.plan}` : ''}. ${company.people} people${company.users ? `, paid for ${company.users}` : ''}.</p>
<form class="row" method="post" action="/companies/${company.id}/trial">${token(viewer)}
<label>Longer trial<select name="days"><option value="7">7 days</option><option value="14">14 days</option><option value="30">30 days</option></select></label>
<label>Reason<input name="reason" required minlength="3" maxlength="200"></label><button>Extend</button></form></section>
<section><h2>Payments</h2>${payments.length === 0 ? html`<p>None yet.</p>` : payments.map((p) => html`<p>${day(p.occurred_at)}: ₹${p.amount} (${p.payment_id})</p>`)}</section>
<section><h2>Failed jobs</h2>${
    jobs.length === 0
      ? html`<p>None.</p>`
      : html`${jobs.map((j) => html`<p>${j.type}: ${j.count}, since ${day(j.since)}</p>`)}
<form method="post" action="/companies/${company.id}/retry">${token(viewer)}<button>Try them again</button></form>`
  }</section>
<section><h2>Look inside</h2>${
    access.length === 0
      ? html`<p>Not allowed. An owner of the company can allow it under Settings, Support access.</p>`
      : access.map(
          (a) => html`<p>Until ${day(a.expires_at)}: ${a.reason}</p>
<form method="post" action="/companies/${company.id}/support">${token(viewer)}<input type="hidden" name="accessId" value="${a.id}"><button>Look inside</button></form>`,
        )
  }</section><section><h2>What staff did here</h2>${actionsTable(actions)}</section>`);

export const passPage = (viewer: Viewer, link: string) =>
  page('Look inside', viewer, html`<section><p>You can only look. The company sees your name in its log.</p>
<p><a href="${link}" target="_blank" rel="noopener noreferrer">Open the company</a> (works once, for one minute)</p></section>`);
