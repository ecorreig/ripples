{
// =====================================================================
// Ripples: follow your citations and find ways to give your papers reach.
// Views: landing → setup (first time) → overview / papers / opportunities /
// citations / settings, switched with the URL hash.
// =====================================================================

// ---------- utilities ----------
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = id => String(id || '').split('/').pop();
const fmt = n => Number(n || 0).toLocaleString('en');
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const plural = (n, one, many = one + 's') => `${fmt(n)} ${n === 1 ? one : many}`;
const isHttp = u => /^https?:\/\//i.test(String(u || ''));
const ext = (url, text, cls = '') => isHttp(url) ? `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text);
const NOW = new Date();
const YEAR = NOW.getFullYear();
// fraction of the year elapsed, used to project this year's citations
const YEAR_FRAC = Math.max(0.08, (NOW - new Date(YEAR, 0, 1)) / (new Date(YEAR + 1, 0, 1) - new Date(YEAR, 0, 1)));

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

// ---------- OpenAlex ----------
const OA = 'https://api.openalex.org';
const WORK_FIELDS = 'id,doi,display_name,publication_year,publication_date,type,cited_by_count,counts_by_year,primary_location,topics,keywords,open_access,fwci,citation_normalized_percentile,abstract_inverted_index';
const CITE_FIELDS = 'id,doi,display_name,publication_date,authorships,primary_location,referenced_works';

async function oa(path, params = {}) {
  const u = new URL(OA + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const key = store.get('oaKey', '');
  if (key) u.searchParams.set('api_key', key);
  let r;
  try { r = await fetch(u); } catch { throw new Error('Could not reach OpenAlex. Check your connection.'); }
  if (!r.ok) {
    if (r.status === 404) throw new Error('This identifier was not found in OpenAlex. Check the ORCID and try again.');
    if (r.status === 429) throw new Error('The free daily OpenAlex limit has been reached. Add a free OpenAlex key in Settings.');
    if (r.status === 401 || r.status === 403) throw new Error('OpenAlex rejected the API key. Check it in Settings.');
    throw new Error(`OpenAlex returned an error (${r.status}).`);
  }
  return r.json();
}

async function listAll(path, params, max = 1000) {
  let cursor = '*'; const out = [];
  while (cursor && out.length < max) {
    const j = await oa(path, { ...params, 'per-page': 200, cursor });
    out.push(...j.results);
    cursor = j.meta?.next_cursor;
    if (!j.results.length) break;
  }
  return out;
}

function parseInput(s) {
  s = String(s || '').trim();
  if (/scholar\.google/i.test(s)) return { error: 'Google Scholar has no API and blocks automated access. Enter your ORCID instead: you can find it at orcid.org.' };
  const orcid = s.match(/(\d{4}-\d{4}-\d{4}-\d{3}[\dX])/i);
  if (orcid) return { path: `/authors/orcid:${orcid[1].toUpperCase()}`, id: orcid[1].toUpperCase() };
  const a = s.match(/\b(A\d{5,})\b/i);
  if (a) return { path: `/authors/${a[1].toUpperCase()}`, id: a[1].toUpperCase() };
  return { error: 'That does not look like an ORCID. It has 16 digits in four groups, like 0000-0002-1825-0097.' };
}

// ---------- state ----------
let current = null;   // the loaded profile: { author, works, citing, snap, aid, id }
let D = null;         // values derived from it and from the follow choices
let loading = null;   // { msg } while a profile loads
let loadError = '';

async function load(input) {
  const p = parseInput(input);
  if (p.error) { loadError = p.error; route(); return; }
  loading = { msg: 'Finding the profile…' }; loadError = ''; route();
  const step = msg => { loading.msg = msg; const el = $('#loading-msg'); if (el) el.textContent = msg; };
  try {
    const author = await oa(p.path);
    const aid = short(author.id);
    step(`Downloading the works of ${author.display_name}…`);
    const works = await listAll('/works', { filter: `author.id:${aid}`, select: WORK_FIELDS, sort: 'cited_by_count:desc' });
    step('Finding who cites these works…');
    const ids = works.filter(w => w.cited_by_count > 0).map(w => short(w.id));
    const seen = new Map();
    for (let i = 0; i < ids.length; i += 50) {
      const j = await oa('/works', { filter: `cites:${ids.slice(i, i + 50).join('|')}`, sort: 'publication_date:desc', 'per-page': 200, select: CITE_FIELDS });
      for (const w of j.results) seen.set(w.id, w);
    }
    const citing = [...seen.values()].sort((a, b) => String(b.publication_date).localeCompare(String(a.publication_date)));
    const snap = snapshot(aid, works, author.cited_by_count);
    current = { author, works, citing, snap, aid, id: p.id };
    store.set('lastId', p.id);
    try { history.replaceState(null, '', '?id=' + encodeURIComponent(p.id) + location.hash); } catch {}
    loading = null;
    derive();
    if (!store.get('setup:' + aid, false)) location.hash = '#setup';
    route(true);
  } catch (e) {
    loading = null; loadError = e.message; route();
  }
}

// Local snapshots: they let us say "+N citations since your last visit".
function snapshot(aid, works, total) {
  const k = 'snaps:' + aid;
  let s = store.get(k, []);
  const t = today();
  const base = [...s].reverse().find(x => x.date < t) || null;
  s = s.filter(x => x.date !== t);
  s.push({ date: t, total, w: Object.fromEntries(works.map(w => [short(w.id), w.cited_by_count])) });
  store.set(k, s.slice(-120));
  return base;
}

// ---------- analysis ----------
const cby = (w, y) => (w.counts_by_year || []).find(c => c.year === y)?.cited_by_count || 0;
const fieldOf = w => w.topics?.[0]?.field?.display_name || 'Other';
// Types that count as a "paper" (leaves out datasets, reports, errata…).
const PAPER = new Set(['article', 'preprint', 'review', 'book-chapter', 'book', 'letter']);
const TYPE_NAME = { article: 'Article', preprint: 'Preprint', review: 'Review', 'book-chapter': 'Book chapter', book: 'Book', letter: 'Letter', dataset: 'Dataset', other: 'Other' };

function enrich(works, base) {
  return works.map(w => {
    const sid = short(w.id);
    const cy = cby(w, YEAR), cp = cby(w, YEAR - 1);
    const proj = cy / YEAR_FRAC;
    return {
      ...w, sid, cy, cp, proj, field: fieldOf(w),
      delta: base && base.w[sid] != null ? w.cited_by_count - base.w[sid] : null,
      rising: cy >= 3 && proj >= 1.5 * Math.max(cp, 1),
      pct: w.citation_normalized_percentile?.value,
      venue: w.primary_location?.source?.display_name || '',
      url: w.doi || w.id, isOA: !!w.open_access?.is_oa,
    };
  });
}

// The topic profile is inferred from the topics OpenAlex assigns to each paper.
// Many researchers change field over time, so CURRENT research (recent papers
// weigh much more) is kept apart from older work.
function profile(works) {
  const add = (m, k, v) => { if (!k) return; const e = m.get(k) || { name: k, w: 0, n: 0 }; e.w += v; e.n++; m.set(k, e); };
  const top = (m, n) => [...m.values()].sort((a, b) => b.w - a.w).slice(0, n);
  const topics = new Map(), subs = new Map(), fields = new Map(), kws = new Map();
  const papers = works.filter(w => PAPER.has(w.type));
  // "Current" = last 3 years; the window widens if there are too few papers.
  let span = 2;
  while (span < 10 && papers.filter(w => YEAR - w.publication_year <= span).length < 4) span++;
  for (const w of papers) {
    const age = Math.max(0, YEAR - (w.publication_year || YEAR));
    if (age > span) continue;
    const rec = 0.5 ** (age / 1.5); // within the window, newer papers weigh more
    const t = w.topics?.[0];
    if (t) {
      add(topics, t.display_name, rec * (t.score || 1));
      add(subs, t.subfield?.display_name, rec);
      add(fields, t.field?.display_name, rec);
    }
    for (const k of w.keywords || []) add(kws, k.display_name, rec * (k.score || 0.5));
  }
  return {
    topics: top(topics, 6), subfields: top(subs, 3).map(x => x.name), fields: top(fields, 3).map(x => x.name),
    keywords: top(kws, 12).map(x => x.name), since: YEAR - span,
  };
}

// Where to deposit an open-access copy, by field.
function repoFor(field) {
  const f = (field || '').toLowerCase();
  if (/psycholog|neuro/.test(f)) return ['PsyArXiv', 'https://osf.io/preprints/psyarxiv'];
  if (/social|education|arts|humanit|econom|business/.test(f)) return ['EdArXiv / SocArXiv', 'https://osf.io/preprints/edarxiv'];
  if (/math|physic|computer|engineer/.test(f)) return ['arXiv', 'https://arxiv.org'];
  if (/medic|health|nursing/.test(f)) return ['medRxiv', 'https://www.medrxiv.org'];
  if (/bio|agri|immun|pharma|veter/.test(f)) return ['bioRxiv', 'https://www.biorxiv.org'];
  return ['Zenodo', 'https://zenodo.org'];
}

function citers(citing, aid) {
  const authors = new Map(), venues = new Map();
  for (const c of citing) {
    if ((c.authorships || []).some(a => short(a.author?.id) === aid)) continue; // self-citation
    for (const a of c.authorships || []) {
      const id = a.author?.id; if (!id) continue;
      const e = authors.get(id) || { name: a.author.display_name, inst: '', n: 0, id };
      e.n++; e.inst = a.institutions?.[0]?.display_name || e.inst;
      authors.set(id, e);
    }
    const v = c.primary_location?.source?.display_name;
    if (v) venues.set(v, (venues.get(v) || 0) + 1);
  }
  return {
    authors: [...authors.values()].sort((a, b) => b.n - a.n).slice(0, 10),
    venues: [...venues.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10),
  };
}

// Suggestions computed from citation data alone (no AI).
function quickWins(active, who) {
  const out = [];
  const works = active.filter(w => PAPER.has(w.type));
  for (const w of works.filter(w => w.rising).slice(0, 3)) out.push({ hot: true, kind: 'Rising paper', title: w.display_name, url: w.url,
    text: `${w.cy} citations this year (${w.cp} last year). A good moment to present it at a conference, ask for an invited talk or nominate it for a paper award.` });
  for (const w of works.filter(w => w.pct >= 0.9).slice(0, 2)) out.push({ hot: true, kind: 'Highly cited in its field', title: w.display_name, url: w.url,
    text: `Cited more than ${Math.floor(w.pct * 100)}% of comparable papers. Highlight it in your CV, grant applications and award nominations.` });
  for (const w of works.filter(w => w.publication_year >= YEAR - 2 && w.cited_by_count <= 2).slice(0, 3)) out.push({ kind: 'Recent, still few readers', title: w.display_name, url: w.url,
    text: 'Give it visibility: a social media thread with one key figure, a blog post, a piece for The Conversation, or a press release with your university press office.',
    links: [['Write for The Conversation', 'https://theconversation.com/become-an-author']] });
  for (const w of works.filter(w => !w.isOA && w.publication_year >= YEAR - 8).slice(0, 2)) {
    const [repo, repoUrl] = repoFor(w.field);
    out.push({ kind: 'Not open access', title: w.display_name, url: w.url,
      text: `No open version found. If your publisher allows it, deposit a copy in your university repository or on ${repo}: open papers tend to get more readers and citations.`,
      links: [[repo, repoUrl], ['Check the journal policy', 'https://openpolicyfinder.jisc.ac.uk/']] });
  }
  for (const a of who.authors.filter(a => a.n >= 3).slice(0, 2)) out.push({ kind: 'Potential collaborator', title: a.name, url: a.id,
    text: `Has cited you ${a.n} times${a.inst ? ` (${a.inst})` : ''}. A good contact to collaborate with, invite to a seminar or co-organise a symposium.` });
  return out;
}

function searchLinks(keywords) {
  const g = q => 'https://www.google.com/search?q=' + encodeURIComponent(q);
  return keywords.slice(0, 6).map(k => ({ k, links: [
    ['Conferences (WikiCFP)', 'http://www.wikicfp.com/cfp/servlet/tool.search?q=' + encodeURIComponent(k) + '&year=f'],
    [`Calls for papers ${YEAR + 1}`, g(`"${k}" conference "call for papers" ${YEAR + 1}`)],
    ['Special issues', g(`"${k}" "special issue" "call for papers"`)],
    ['Awards', g(`"${k}" award OR prize researchers ${YEAR + 1}`)],
  ] }));
}

// ---------- following ----------
// People choose which works Ripples follows: a whole research line (field) or single works.
// Unfollowed works stay in the totals but are left out of news, the profile,
// opportunities and the AI radar.
const getMute = aid => { const m = store.get('mute:' + aid, {}); return { works: m.works || [], fields: m.fields || [], keep: m.keep || [] }; };
const isMuted = (w, m) => !m.keep.includes(w.sid) && (m.works.includes(w.sid) || m.fields.includes(fieldOf(w)));

function saveMute(m) {
  store.set('mute:' + current.aid, m);
  // The view is redrawn, so keep keyboard focus on the switch that was used.
  const f = document.activeElement?.dataset || {};
  const sel = f.work ? `[data-work="${CSS.escape(f.work)}"]` : f.field ? `[data-field="${CSS.escape(f.field)}"]` : '';
  derive();
  rerender();
  if (sel) document.querySelector(sel)?.focus();
}

function setWorkFollowed(sid, follow) {
  const m = getMute(current.aid);
  const w = D.works.find(x => x.sid === sid);
  if (!w) return;
  m.works = m.works.filter(x => x !== sid);
  m.keep = m.keep.filter(x => x !== sid);
  const lineOff = m.fields.includes(w.field);
  if (follow && lineOff) m.keep.push(sid);
  if (!follow && !lineOff) m.works.push(sid);
  saveMute(m);
}

function setFieldFollowed(field, follow) {
  const m = getMute(current.aid);
  const inField = new Set(D.works.filter(w => w.field === field).map(w => w.sid));
  m.fields = m.fields.filter(x => x !== field);
  if (!follow) m.fields.push(field);
  m.works = m.works.filter(x => !inField.has(x));
  m.keep = m.keep.filter(x => !inField.has(x));
  saveMute(m);
}

// Research lines = fields of the works, with their counts and latest year.
function lines() {
  const map = new Map();
  for (const w of D.works) {
    const e = map.get(w.field) || { field: w.field, works: [], followed: 0, latest: 0 };
    e.works.push(w);
    if (!w.muted) e.followed++;
    e.latest = Math.max(e.latest, w.publication_year || 0);
    map.set(w.field, e);
  }
  return [...map.values()].sort((a, b) => b.latest - a.latest || b.works.length - a.works.length);
}

function derive() {
  const { author, works: raw, citing, snap, aid } = current;
  const mute = getMute(aid);
  const works = enrich(raw, snap).map(w => ({ ...w, muted: isMuted(w, mute) }));
  const active = works.filter(w => !w.muted);
  const activeIds = new Set(active.map(w => w.id));
  // Citing works count only if they cite at least one followed work.
  const citingActive = citing.filter(c => (c.referenced_works || []).some(r => activeIds.has(r)));
  const who = citers(citingActive, aid);
  D = {
    mute, works, active, activeIds, citingActive, who,
    prof: profile(active),
    wins: quickWins(active, who),
    titleOf: new Map(works.map(w => [w.id, w.display_name])),
    titleBySid: new Map(works.map(w => [w.sid, w.display_name])),
    institutions: (author.last_known_institutions || []).map(i => [i.display_name, i.country_code].filter(Boolean).join(', ')),
  };
}

// ---------- small view pieces ----------
function spark(w) {
  const ys = []; for (let y = YEAR - 7; y <= YEAR; y++) ys.push(cby(w, y));
  const m = Math.max(1, ...ys), W = 88, H = 24, st = W / (ys.length - 1);
  const y = v => (H - 2 - (v / m) * (H - 4)).toFixed(1);
  return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Citations per year, ${YEAR - 7} to ${YEAR}: ${ys.join(', ')}"><polyline fill="none" stroke="currentColor" stroke-width="1.6" points="${ys.map((v, i) => `${(i * st).toFixed(1)},${y(v)}`).join(' ')}"/><circle cx="${W - 1.5}" cy="${y(ys.at(-1))}" r="2.4" fill="var(--red)"/></svg>`;
}

const toggle = (attr, value, on, label) =>
  `<label class="switch"><input type="checkbox" role="switch" ${attr}="${esc(value)}" ${on ? 'checked' : ''}><span class="track" aria-hidden="true"></span><span class="lbl">${esc(label)}</span></label>`;

function card(o) {
  return `<article class="card ${o.hot ? 'hot' : ''}">
    <div class="kind">${esc(o.kind)}</div>
    <h3>${ext(o.url, o.title)}</h3>
    <p>${esc(o.text)}</p>
    ${o.links ? `<div class="links">${o.links.map(([t, u]) => ext(u, t)).join('')}</div>` : ''}
  </article>`;
}

// ---------- views ----------
const NAV = [['overview', 'Overview'], ['papers', 'Papers'], ['opportunities', 'Opportunities'], ['citations', 'Citations'], ['settings', 'Settings']];

function viewLanding() {
  const last = store.get('lastId', '');
  return `<section class="landing">
    <div class="wrap">
      <h1>See who cites your research, and where to take it next.</h1>
      <p class="lead">Ripples follows the citations of your papers and finds conferences, awards and special issues where they can reach more people. Start with your ORCID.</p>
      <form id="start" class="start" autocomplete="off" novalidate>
        <label for="orcid">Your ORCID</label>
        <div class="row">
          <input id="orcid" name="orcid" placeholder="0000-0000-0000-0000" value="${esc(last)}" inputmode="text" aria-describedby="orcid-help">
          <button type="submit">Start</button>
        </div>
        <p id="orcid-help" class="hint">Find it on <a href="https://orcid.org" target="_blank" rel="noopener">orcid.org</a>. An OpenAlex author ID (A123…) also works.</p>
        ${loadError ? `<p class="err" role="alert">${esc(loadError)}</p>` : ''}
      </form>
    </div>
    <ol class="steps wrap">
      <li><b>1</b><h3>Your papers</h3><p>Your works and their citations are pulled from OpenAlex, an open database.</p></li>
      <li><b>2</b><h3>Your research lines</h3><p>You choose which lines of research to follow, and leave out the ones you no longer work on.</p></li>
      <li><b>3</b><h3>Your next steps</h3><p>New citations, who cites you, and an AI radar of conferences, awards and special issues.</p></li>
    </ol>
  </section>`;
}

function viewLoading() {
  return `<section class="wrap loading" role="status" aria-live="polite"><div class="spinner" aria-hidden="true"></div><p id="loading-msg">${esc(loading.msg)}</p><p class="hint">This takes a few seconds.</p></section>`;
}

function viewSetup() {
  const L = lines();
  const first = !store.get('setup:' + current.aid, false);
  const m = D.mute;
  // First time: suggest following the lines with recent work only.
  const recentCut = YEAR - 4;
  const anyRecent = L.some(l => l.latest >= recentCut);
  const on = l => first && !m.fields.length && !m.works.length ? (!anyRecent || l.latest >= recentCut) : !m.fields.includes(l.field);
  return `<section class="wrap narrow page">
    <p class="eyebrow">Step 2 of 2</p>
    <h1>Which research lines do you still work on?</h1>
    <p class="lead">Ripples groups your ${plural(D.works.length, 'work')} into research lines. Keep on the lines you care about now. The others stay in your totals but are left out of news, opportunities and the AI radar.</p>
    ${first && anyRecent ? `<p class="hint">Lines with no work since ${recentCut} start switched off. Change anything you like.</p>` : ''}
    <form id="setup-form" class="lines">
      ${L.map(l => `<label class="line">
        <input type="checkbox" name="line" value="${esc(l.field)}" ${on(l) ? 'checked' : ''}>
        <span class="box" aria-hidden="true"></span>
        <span class="body"><b>${esc(l.field)}</b><span class="meta">${plural(l.works.length, 'work')} · latest ${l.latest || '–'}</span>
        <span class="examples">${l.works.slice(0, 2).map(w => esc(w.display_name)).join('<br>')}</span></span>
      </label>`).join('')}
      <div class="actions"><button type="submit">${first ? 'Continue' : 'Save'}</button>${first ? '' : '<a href="#papers" class="ghost-link">Cancel</a>'}</div>
    </form>
    <p class="hint">You can also follow or unfollow single papers later, in Papers.</p>
  </section>`;
}

function viewOverview() {
  const { author, snap } = current;
  const { active, works, prof, wins } = D;
  const st = author.summary_stats || {};
  const years = (author.counts_by_year || []).filter(c => c.year <= YEAR).sort((a, b) => a.year - b.year);
  const thisY = years.find(c => c.year === YEAR)?.cited_by_count || 0;
  const lastY = years.find(c => c.year === YEAR - 1)?.cited_by_count || 0;
  const totalDelta = snap ? author.cited_by_count - snap.total : 0;
  const changed = active.filter(w => w.delta > 0).sort((a, b) => b.delta - a.delta);
  const newCites = changed.reduce((n, w) => n + w.delta, 0);
  const maxY = Math.max(1, ...years.map(c => c.cited_by_count));
  const maxT = Math.max(0.01, ...prof.topics.map(t => t.w));
  const radar = store.get('radar:' + current.aid, null);
  const next = [];
  if (!radar) next.push({ href: '#opportunities', title: 'Run the AI opportunity radar', text: 'Find conferences, awards and special issues with real deadlines for the papers you follow.' });
  else {
    const soon = radar.opportunities.filter(o => o.deadline && daysLeft(o.deadline) >= 0).sort((a, b) => a.deadline.localeCompare(b.deadline))[0];
    if (soon) next.push({ href: '#opportunities', title: `Next deadline: ${soon.name}`, text: `${soon.deadline} · ${daysLeft(soon.deadline)} days left.` });
  }
  for (const w of wins.slice(0, 3 - next.length)) next.push({ href: '#opportunities', title: `${w.kind}: ${w.title}`, text: w.text });
  const mutedCount = works.length - active.length;

  return `<section class="wrap page">
    <div class="figs">
      <div class="fig big"><b>${fmt(author.cited_by_count)}</b><span>citations in total</span>${totalDelta > 0 ? `<span class="delta">+${fmt(totalDelta)} since ${esc(snap.date)}</span>` : ''}</div>
      <div class="fig"><b>${fmt(thisY)}</b><span>citations in ${YEAR}</span><span class="meta">${fmt(lastY)} in ${YEAR - 1}</span></div>
      <div class="fig"><b>${fmt(st.h_index)}</b><span>h-index</span><span class="meta">i10-index ${fmt(st.i10_index)}</span></div>
      <div class="fig"><b>${fmt(active.length)}</b><span>works followed</span><a class="meta" href="#papers">of ${fmt(works.length)} · manage</a></div>
    </div>

    <div class="cols">
      <div class="panel">
        <h2>What's new</h2>
        ${!snap ? `<p>This is your first visit from this browser. Come back in a few days and the new citations of each paper will show up here.</p>`
          : changed.length ? `<p><b>${plural(newCites, 'new citation')}</b> since ${esc(snap.date)}, on the papers you follow.</p>
            <ul class="list">${changed.slice(0, 6).map(w => `<li><span class="tag red">+${w.delta}</span>${ext(w.url, w.display_name)}</li>`).join('')}</ul>`
          : `<p>No new citations since your last visit on ${esc(snap.date)}.</p>`}
        ${mutedCount ? `<p class="hint">${plural(mutedCount, 'work')} you don't follow ${mutedCount === 1 ? 'is' : 'are'} not counted here.</p>` : ''}
      </div>
      <div class="panel">
        <h2>Next steps</h2>
        ${next.length ? `<ul class="next">${next.map(n => `<li><a href="${n.href}"><b>${esc(n.title)}</b><span>${esc(n.text)}</span></a></li>`).join('')}</ul>` : '<p>Nothing urgent. Check again in a few days.</p>'}
      </div>
    </div>

    <div class="cols">
      <div class="panel">
        <h2>Citations per year</h2>
        <div class="years">${years.map(c => `<div class="${c.year === YEAR ? 'now' : ''}"><b>${fmt(c.cited_by_count)}</b><i style="height:${(c.cited_by_count / maxY * 85).toFixed(1)}%"></i><span>${String(c.year).slice(2)}</span></div>`).join('')}</div>
        <p class="hint">All your works. ${YEAR} is not over yet.</p>
      </div>
      <div class="panel">
        <h2>Your current research</h2>
        ${prof.topics.length ? `<p>Since ${prof.since} you mostly work on <b>${esc(prof.subfields.slice(0, 2).join(' and ') || prof.fields[0] || 'several topics')}</b>.</p>
        <div class="bars">${prof.topics.map(t => `<div class="bar"><span>${esc(t.name)}</span><i style="width:${(t.w / maxT * 100).toFixed(0)}%"></i></div>`).join('')}</div>
        ${prof.keywords.length ? `<ul class="chips" aria-label="Keywords">${prof.keywords.slice(0, 10).map(k => `<li>${esc(k)}</li>`).join('')}</ul>` : ''}` : '<p>No recent papers among the works you follow.</p>'}
        <p class="hint">From the papers you follow. <a href="#setup">Change research lines</a></p>
      </div>
    </div>
  </section>`;
}

let papersFilter = 'all', papersSort = 'cited', papersQuery = '';

function viewPapers() {
  const n = D.works.length, f = D.active.length;
  return `<section class="wrap page">
    <h1>Papers</h1>
    <p class="lead">Switch off the papers or research lines you no longer want Ripples to follow. They stay in your totals, but are left out of news, opportunities and the AI radar.</p>
    <div class="toolbar">
      <div class="seg" role="group" aria-label="Show">
        ${[['all', `All ${n}`], ['following', `Following ${f}`], ['not', `Not following ${n - f}`]].map(([k, l]) => `<button type="button" data-filter="${k}" aria-pressed="${papersFilter === k}">${l}</button>`).join('')}
      </div>
      <label class="field"><span>Sort</span><select id="psort">
        ${[['cited', 'Most cited'], ['newest', 'Newest'], ['year', 'Most cited this year']].map(([k, l]) => `<option value="${k}" ${papersSort === k ? 'selected' : ''}>${l}</option>`).join('')}
      </select></label>
      <label class="field grow"><span>Search</span><input id="pq" type="search" value="${esc(papersQuery)}" placeholder="Title or journal"></label>
    </div>
    <div id="plist"></div>
    <p class="hint"><a href="#setup">Review all research lines at once</a></p>
  </section>`;
}

function drawPapers() {
  const el = $('#plist'); if (!el) return;
  const q = papersQuery.toLowerCase();
  const sorters = { cited: (a, b) => b.cited_by_count - a.cited_by_count, newest: (a, b) => (b.publication_date || '').localeCompare(a.publication_date || ''), year: (a, b) => b.cy - a.cy || b.cited_by_count - a.cited_by_count };
  const keep = w => (papersFilter === 'all' || (papersFilter === 'following') === !w.muted) && (!q || (w.display_name + ' ' + w.venue).toLowerCase().includes(q));
  const groups = lines().map(l => ({ ...l, shown: l.works.filter(keep).sort(sorters[papersSort]) })).filter(l => l.shown.length);
  el.innerHTML = groups.length ? groups.map(l => {
    const lineOn = !D.mute.fields.includes(l.field);
    return `<section class="group ${lineOn ? '' : 'off'}">
      <header>
        <div><h2>${esc(l.field)}</h2><span class="meta">${plural(l.works.length, 'work')} · ${fmt(l.followed)} followed · latest ${l.latest || '–'}</span></div>
        ${toggle('data-field', l.field, lineOn, lineOn ? 'Following this line' : 'Not following this line')}
      </header>
      <ul class="papers">${l.shown.map(w => `<li class="paper ${w.muted ? 'off' : ''}">
        ${toggle('data-work', w.sid, !w.muted, w.muted ? 'Not following' : 'Following')}
        <div class="pbody">
          ${ext(w.url, w.display_name, 'ptitle')}
          <div class="meta">${esc([w.venue, w.publication_year, TYPE_NAME[w.type] || w.type].filter(Boolean).join(' · '))}</div>
          <div class="badges">${w.delta > 0 ? `<span class="tag red">+${w.delta} new</span>` : ''}${w.rising ? '<span class="tag red">rising</span>' : ''}${w.pct >= 0.9 ? `<span class="tag">top ${100 - Math.floor(w.pct * 100) || 1}%</span>` : ''}${w.isOA ? '<span class="tag line">open access</span>' : ''}</div>
        </div>
        <div class="pnums"><b>${fmt(w.cited_by_count)}</b><span>citations</span><span class="meta">${fmt(w.cy)} in ${YEAR}</span>${spark(w)}</div>
      </li>`).join('')}</ul>
    </section>`;
  }).join('') : '<p class="empty">No papers match.</p>';
}

function viewOpportunities() {
  return `<section class="wrap page">
    <h1>Opportunities</h1>
    <p class="lead">Ways to give the papers you follow more reach.</p>
    <div id="radar" class="radar"></div>
    <h2 class="section">Quick wins from your citation data</h2>
    ${D.wins.length ? `<div class="cards">${D.wins.map(card).join('')}</div>` : '<p>Nothing to suggest from the citation data yet.</p>'}
    ${D.prof.keywords.length ? `<details class="more">
      <summary>Search the web yourself</summary>
      <p class="hint">Ready-made searches built from the keywords of your current research.</p>
      <ul class="list">${searchLinks(D.prof.keywords).map(s => `<li><b>${esc(s.k)}</b><div class="links">${s.links.map(([t, u]) => ext(u, t)).join('')}</div></li>`).join('')}</ul>
    </details>` : ''}
  </section>`;
}

function viewCitations() {
  const { citingActive, who, activeIds, titleOf } = D;
  const aid = current.aid;
  return `<section class="wrap page">
    <h1>Citations</h1>
    <p class="lead">Who cites the papers you follow, and where.</p>
    <div class="cols">
      <div class="panel">
        <h2>Latest citations</h2>
        <ul class="list">${citingActive.slice(0, 15).map(c => {
          const self = (c.authorships || []).some(a => short(a.author?.id) === aid);
          const names = (c.authorships || []).slice(0, 3).map(a => a.author?.display_name).filter(Boolean).join(', ') + ((c.authorships || []).length > 3 ? ' et al.' : '');
          const cited = (c.referenced_works || []).filter(r => activeIds.has(r)).map(r => titleOf.get(r));
          return `<li>${self ? '<span class="tag line">self-citation</span>' : ''}${ext(c.doi || c.id, c.display_name)}
            <div class="meta">${esc([names, c.primary_location?.source?.display_name, c.publication_date].filter(Boolean).join(' · '))}</div>
            ${cited.length ? `<div class="meta cites">Cites <i>${esc(cited.slice(0, 2).join('</i> and <i>'))}</i></div>` : ''}</li>`;
        }).join('') || '<li>No citations yet.</li>'}</ul>
      </div>
      <div class="panel">
        <h2>Who cites you most</h2>
        <ul class="list">${who.authors.map(a => `<li><span class="tag">${a.n}</span>${ext(a.id, a.name)}${a.inst ? `<div class="meta">${esc(a.inst)}</div>` : ''}</li>`).join('') || '<li>No data yet.</li>'}</ul>
        <h2 class="section">Where you are cited</h2>
        <ul class="list">${who.venues.map(([v, n]) => `<li><span class="tag">${n}</span>${esc(v)}</li>`).join('') || '<li>No data yet.</li>'}</ul>
        <p class="hint">The journals that cite you most are where your audience is. Based on the latest citing works, without self-citations.</p>
      </div>
    </div>
  </section>`;
}

// AI settings appear in Settings and inside the radar, so they share one builder.
const OR_DEFAULT = 'anthropic/claude-opus-5.5';
function aiConfig() {
  if (store.get('aiProvider', 'anthropic') === 'openrouter') {
    const model = store.get('orModel', '') || OR_DEFAULT;
    return { provider: 'openrouter', apiKey: store.get('orKey', ''), model, label: `${model} through OpenRouter` };
  }
  return { provider: 'anthropic', apiKey: store.get('anthKey', ''), model: null, label: 'Claude Opus 5.5 from Anthropic' };
}

function aiFields(p) {
  const prov = store.get('aiProvider', 'anthropic');
  return `<div class="ai-fields">
    <fieldset class="seg big" aria-label="AI provider">
      <legend>AI provider</legend>
      ${[['anthropic', 'Anthropic', 'Claude Opus 5.5'], ['openrouter', 'OpenRouter', 'Any model']].map(([v, t, s]) => `<label><input type="radio" name="${p}-prov" value="${v}" ${prov === v ? 'checked' : ''}><span><b>${t}</b><small>${s}</small></span></label>`).join('')}
    </fieldset>
    <div data-prov="anthropic" ${prov === 'anthropic' ? '' : 'hidden'}>
      <label for="${p}-akey">Anthropic API key</label>
      <input id="${p}-akey" type="password" autocomplete="off" placeholder="sk-ant-…" value="${esc(store.get('anthKey', ''))}" data-store="anthKey">
      <p class="hint">Create one in the <a href="https://platform.claude.com/" target="_blank" rel="noopener">Claude Console</a>. Runs are billed to your Anthropic account.</p>
    </div>
    <div data-prov="openrouter" ${prov === 'openrouter' ? '' : 'hidden'}>
      <label for="${p}-orkey">OpenRouter API key</label>
      <input id="${p}-orkey" type="password" autocomplete="off" placeholder="sk-or-…" value="${esc(store.get('orKey', ''))}" data-store="orKey">
      <label for="${p}-ormodel">Model</label>
      <input id="${p}-ormodel" list="ormodels" autocomplete="off" placeholder="${OR_DEFAULT}" value="${esc(store.get('orModel', ''))}" data-store="orModel">
      <p class="hint">Create a key on <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noopener">openrouter.ai</a>. Pick a model with tool support; the suggestions only show those. Runs are paid with your OpenRouter credits.</p>
    </div>
  </div>`;
}

function bindAiFields(root, onChange) {
  for (const r of root.querySelectorAll('input[type=radio]')) r.addEventListener('change', () => {
    store.set('aiProvider', r.value);
    for (const d of root.querySelectorAll('[data-prov]')) d.hidden = d.dataset.prov !== r.value;
    onChange?.();
  });
  for (const i of root.querySelectorAll('[data-store]')) i.addEventListener('change', () => { store.set(i.dataset.store, i.value.trim()); onChange?.(); });
  for (const i of root.querySelectorAll('[list=ormodels]')) i.addEventListener('focus', loadModels, { once: true });
}

// Suggest OpenRouter models that support tools.
let modelsLoaded = false;
async function loadModels() {
  if (modelsLoaded) return;
  modelsLoaded = true;
  try {
    const { data } = await (await fetch('https://openrouter.ai/api/v1/models')).json();
    $('#ormodels').innerHTML = data.filter(m => (m.supported_parameters || []).includes('tools') && !m.id.endsWith(':batch'))
      .map(m => m.id).sort().map(id => `<option value="${esc(id)}"></option>`).join('');
  } catch { modelsLoaded = false; }
}

function viewSettings() {
  return `<section class="wrap narrow page">
    <h1>Settings</h1>
    <p class="lead">Everything here is saved only in this browser. Keys are sent only to the service they belong to.</p>
    <div class="panel">
      <h2>AI for the opportunity radar</h2>
      <div id="s-ai">${aiFields('s')}</div>
    </div>
    <div class="panel">
      <h2>OpenAlex (citation data)</h2>
      <label for="s-oa">OpenAlex API key (optional, free)</label>
      <input id="s-oa" type="password" autocomplete="off" value="${esc(store.get('oaKey', ''))}" data-store="oaKey">
      <p class="hint">Without a key Ripples works with a small daily limit. A free key from <a href="https://openalex.org/settings/api" target="_blank" rel="noopener">openalex.org</a> raises it a lot.</p>
    </div>
    ${current ? `<div class="panel">
      <h2>This profile</h2>
      <p>${esc(current.author.display_name)} · ${plural(D.active.length, 'work')} followed of ${fmt(D.works.length)}.</p>
      <div class="actions"><a class="btn ghost" href="#setup">Change research lines</a><button type="button" class="ghost" id="s-reset">Follow everything again</button></div>
    </div>` : ''}
  </section>`;
}

// ---------- AI opportunity radar ----------
// The work itself is in radar.js, loaded only when a run starts.
const TYPE_LABEL = { conference: 'Conference', workshop: 'Workshop', award: 'Award', special_issue: 'Special issue', other: 'Opportunity' };
let radarRun = null, radarError = '';

// Recent followed papers drive the search; rising older ones are added because they are worth promoting now.
function radarPapers() {
  const P = D.active.filter(w => PAPER.has(w.type));
  const recent = P.filter(w => w.publication_year >= D.prof.since)
    .sort((a, b) => b.publication_year - a.publication_year || b.cited_by_count - a.cited_by_count).slice(0, 8);
  const rising = P.filter(w => !recent.includes(w) && w.rising).slice(0, 2);
  return [...recent, ...rising];
}

function daysLeft(d) {
  const [y, m, day] = d.split('-').map(Number);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, day) - t) / 864e5);
}

function radarCard(o) {
  const left = o.deadline ? daysLeft(o.deadline) : null;
  const dl = o.deadline
    ? `<div class="deadline ${left < 0 ? 'past' : left <= 30 ? 'soon' : ''}"><b>${esc(o.deadline)}</b><span>${left < 0 ? 'deadline passed' : `${plural(left, 'day')} left`}</span></div>`
    : '<div class="deadline none"><b>No fixed deadline</b></div>';
  const fits = o.paper_ids.map(id => D.titleBySid.get(id)).filter(Boolean);
  return `<article class="card ${o.fit >= 8 ? 'hot' : ''}">
    <div class="kind">${esc(TYPE_LABEL[o.type] || 'Opportunity')} <span class="fit" title="How well it fits">fit ${o.fit}/10</span></div>
    <h3>${ext(o.url, o.name)}</h3>
    <div class="meta">${esc([o.organizer, o.location, o.event_dates].filter(Boolean).join(' · '))}</div>
    ${dl}
    ${o.deadline_note ? `<p class="meta">${esc(o.deadline_note)}</p>` : ''}
    <p>${esc(o.why)}</p>
    ${o.action ? `<p class="todo"><b>Next step</b> ${esc(o.action)}</p>` : ''}
    ${fits.length ? `<p class="meta">For: ${esc(fits.join(' · '))}</p>` : ''}
  </article>`;
}

function drawRadar() {
  const el = $('#radar');
  if (!el || !current) return;
  const saved = store.get('radar:' + current.aid, null);
  const ai = aiConfig();
  const running = radarRun && radarRun.aid === current.aid;
  const list = saved ? [...saved.opportunities].sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999') || b.fit - a.fit) : [];
  const n = radarPapers().length;
  el.innerHTML = `
    <div class="radar-head">
      <div>
        <h2>AI opportunity radar</h2>
        <p>An AI model searches the web for conferences, awards and special issues with real deadlines that fit your ${plural(n, 'recent followed paper')}. A run takes a few minutes and uses your own API key.</p>
      </div>
      ${ai.apiKey || running ? `<button type="button" id="radar-btn" class="${running ? 'ghost' : ''}" ${n || running ? '' : 'disabled'}>${running ? 'Stop' : saved ? 'Run again' : 'Run the radar'}</button>` : ''}
    </div>
    ${!ai.apiKey && !running ? `<div class="setup-ai"><p><b>To start, add an API key.</b> It is saved only in this browser.</p>${aiFields('r')}<button type="button" id="radar-save">Save and run the radar</button></div>` : ''}
    ${ai.apiKey && !running ? `<p class="hint">Uses ${esc(ai.label)}. <a href="#settings">Change</a></p>` : ''}
    ${running ? `<div class="log" role="status" aria-live="polite"><div class="spinner small" aria-hidden="true"></div><div><b>Researching…</b> This usually takes a few minutes.<ul>${radarRun.log.slice(-5).map(l => `<li>${esc(l)}</li>`).join('')}</ul></div></div>` : ''}
    ${radarError && !running ? `<p class="err" role="alert">${esc(radarError)}</p>` : ''}
    ${saved && !running ? `
      ${saved.summary ? `<p class="summary">${esc(saved.summary)}</p>` : ''}
      ${list.length ? `<div class="cards">${list.map(radarCard).join('')}</div>` : '<p>No matching opportunities were found this time.</p>'}
      <p class="hint">Found by AI with web search on ${esc(saved.date)} · ${plural(saved.usage?.searches || 0, 'search', 'searches')} · ${saved.costKind === 'reported' ? `cost $${Number(saved.cost || 0).toFixed(2)}` : `about $${Number(saved.cost || 0).toFixed(2)} (estimate)`}${saved.model ? ` · ${esc(saved.model)}` : ''}. Check each call on its official page before you rely on a date.</p>` : ''}`;
  $('#radar-btn')?.addEventListener('click', toggleRadar);
  const setup = el.querySelector('.setup-ai');
  if (setup) {
    bindAiFields(setup);
    $('#radar-save').addEventListener('click', () => {
      for (const i of setup.querySelectorAll('[data-store]')) store.set(i.dataset.store, i.value.trim());
      if (aiConfig().apiKey) toggleRadar();
      else { radarError = 'Paste an API key first.'; drawRadar(); }
    });
  }
}

async function toggleRadar() {
  if (radarRun) { radarRun.ctrl.abort(); return; }
  const ai = aiConfig();
  if (!ai.apiKey || !current) return;
  const run = radarRun = { aid: current.aid, ctrl: new AbortController(), log: [] };
  radarError = '';
  drawRadar();
  try {
    const { runRadar } = await import('./radar.js');
    const res = await runRadar({
      provider: ai.provider, model: ai.model, apiKey: ai.apiKey, today: today(), signal: run.ctrl.signal,
      profile: { ...D.prof, institutions: D.institutions },
      papers: radarPapers(),
      onProgress: line => { run.log.push(line); drawRadar(); },
    });
    store.set('radar:' + run.aid, { date: today(), ...res });
  } catch (e) {
    radarError = e.message;
  }
  radarRun = null;
  drawRadar();
}

// ---------- router ----------
function route(toTop) {
  const h = location.hash.slice(1);
  let view;
  if (loading) view = 'loading';
  else if (!current) view = h === 'settings' ? 'settings' : 'landing';
  else if (h === 'setup' || (!store.get('setup:' + current.aid, false) && h !== 'settings')) view = 'setup';
  else view = NAV.some(([k]) => k === h) ? h : 'overview';

  // top bar
  $('#who').innerHTML = current && !loading
    ? `<span class="name">${esc(current.author.display_name)}</span><a href="?new" class="change">Change researcher</a>` : '';
  $('#nav').innerHTML = current && !loading && view !== 'setup'
    ? NAV.map(([k, l]) => `<a href="#${k}" ${k === view ? 'aria-current="page"' : ''}>${l}</a>`).join('')
    : (!current ? `<a href="#settings" ${view === 'settings' ? 'aria-current="page"' : ''}>Settings</a>` : '');

  const views = { landing: viewLanding, loading: viewLoading, setup: viewSetup, overview: viewOverview, papers: viewPapers, opportunities: viewOpportunities, citations: viewCitations, settings: viewSettings };
  $('#main').innerHTML = views[view]();
  document.title = view === 'landing' || !current ? 'Ripples' : `${NAV.find(([k]) => k === view)?.[1] || 'Setup'} · ${current.author.display_name} · Ripples`;
  bind(view);
  if (toTop) scrollTo(0, 0);
}

function rerender() {
  const y = scrollY;
  route();
  scrollTo(0, y);
}

function bind(view) {
  if (view === 'landing') {
    $('#start').addEventListener('submit', e => { e.preventDefault(); load($('#orcid').value); });
  }
  if (view === 'setup') {
    $('#setup-form').addEventListener('submit', e => {
      e.preventDefault();
      const on = new Set($$('#setup-form input[name=line]:checked').map(i => i.value));
      const m = getMute(current.aid);
      m.fields = lines().map(l => l.field).filter(f => !on.has(f));
      m.works = []; m.keep = [];
      store.set('setup:' + current.aid, true);
      store.set('mute:' + current.aid, m);
      derive();
      location.hash = '#overview';
    });
  }
  if (view === 'papers') {
    drawPapers();
    for (const b of $$('[data-filter]')) b.addEventListener('click', () => { papersFilter = b.dataset.filter; rerender(); });
    $('#psort').addEventListener('change', e => { papersSort = e.target.value; drawPapers(); });
    $('#pq').addEventListener('input', e => { papersQuery = e.target.value; drawPapers(); });
    // One listener for every switch in the list, which is redrawn often.
    $('#plist').addEventListener('change', e => {
      const t = e.target;
      if (t.dataset.work) setWorkFollowed(t.dataset.work, t.checked);
      if (t.dataset.field) setFieldFollowed(t.dataset.field, t.checked);
    });
  }
  if (view === 'opportunities') drawRadar();
  if (view === 'settings') {
    bindAiFields($('#s-ai'));
    $('#s-oa').addEventListener('change', e => store.set('oaKey', e.target.value.trim()));
    $('#s-reset')?.addEventListener('click', () => { saveMute({ works: [], fields: [], keep: [] }); });
  }
}

addEventListener('hashchange', () => route(true));

// ---------- start ----------
const params = new URLSearchParams(location.search);
const startId = params.has('new') ? '' : params.get('id') || params.get('orcid') || store.get('lastId', '');
if (startId) load(startId);
else route();
}
